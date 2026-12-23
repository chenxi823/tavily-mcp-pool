import { Hono, type Context } from "hono";
import { serve, type HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { resolve } from "node:path";
import * as tavilyClient from "./tavily-client.js";
import { isSecretMcpRequest, matchesSecret, parseMcpAccessToken } from "./auth.js";
import { KeyStore } from "./database.js";
import {
  KeyRateLimiter,
  addKey,
  deleteKey,
  listKeys,
  refreshAllKeys,
  deductCredit,
  invalidateKey,
} from "./key-pool.js";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const hostname = process.env.HOST ?? "127.0.0.1";
const authKey = process.env.AUTH_KEY;
const mcpAccessToken = parseMcpAccessToken(process.env.MCP_ACCESS_TOKEN);
const dbPath = resolve(process.env.DB_PATH ?? "./data/tavily-proxy.db");

if (!authKey?.trim()) {
  throw new Error("AUTH_KEY environment variable is required");
}
if (matchesSecret(authKey, mcpAccessToken)) {
  throw new Error("AUTH_KEY and MCP_ACCESS_TOKEN must be different");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const store = new KeyStore(dbPath);
const keyRateLimiter = new KeyRateLimiter();
const app = new Hono<{ Bindings: HttpBindings }>();

// ---------------------------------------------------------------------------
// The client token grants MCP access only. Administration needs AUTH_KEY.
// ---------------------------------------------------------------------------
app.use("*", async (c, next) => {
  // Allow health check without auth
  if (c.req.path === "/" && c.req.method === "GET") {
    return next();
  }
  if (isSecretMcpRequest(c.req.method, c.req.path, mcpAccessToken)) {
    return next();
  }

  const provided = c.req.header("x-api-key");
  const mcpOnly = c.req.path === "/mcp" && matchesSecret(provided, mcpAccessToken);
  if (!mcpOnly && !matchesSecret(provided, authKey)) {
    return c.json({ error: "Unauthorized: invalid or missing x-api-key header" }, 401);
  }

  return next();
});

// ---------------------------------------------------------------------------
// Helper: schedule Tavily calls across keys and retry recoverable key errors.
// ---------------------------------------------------------------------------
async function withKeyFallback(
  store: KeyStore,
  toolName: string,
  fn: (apiKey: string) => Promise<unknown>,
  postSuccess: (apiKey: string) => Promise<void>
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const triedKeys = new Set<string>();
  let rateLimitRetries = 0;

  while (true) {
    const apiKey = await keyRateLimiter.acquire(store, triedKeys);
    if (!apiKey) {
      return {
        content: [{ type: "text", text: "Error: No available API keys in the pool. Please add keys or manually refresh balances." }],
        isError: true,
      };
    }
    triedKeys.add(apiKey);
    const startedAt = Date.now();
    try {
      const result = await fn(apiKey);
      await postSuccess(apiKey);
      console.log(`[MCP] ${toolName} completed in ${Date.now() - startedAt}ms`);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const elapsedMs = Date.now() - startedAt;
      // Invalidate key and retry on auth errors
      if (/Tavily API error (401|403)/.test(message)) {
        console.error(`[MCP] ${toolName} auth error after ${elapsedMs}ms, invalidating and retrying`);
        await invalidateKey(store, apiKey);
        continue;
      }
      if (/Tavily API error 429/.test(message)) {
        rateLimitRetries += 1;
        const availableKeyCount = store.list().filter((key) => key.remainingCredit > 0).length;
        if (rateLimitRetries <= Math.max(1, availableKeyCount)) {
          console.error(`[MCP] ${toolName} rate limited after ${elapsedMs}ms, rescheduling`);
          triedKeys.delete(apiKey);
          continue;
        }
      }
      const reason = /^Tavily API (error \d{3}|request timed out after \d+ms)$/.test(message)
        ? message : "Request failed";
      console.error(`[MCP] ${toolName} failed after ${elapsedMs}ms: ${reason}`);
      return {
        content: [{ type: "text", text: `Error calling Tavily ${toolName}: ${reason}` }],
        isError: true,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Helper: create a fresh MCP server with Tavily tools bound to the key store
// ---------------------------------------------------------------------------
const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function createMcpServer(store: KeyStore) {
  const server = new McpServer({
    name: "tavily-proxy",
    version: "1.0.0",
  });

  // -- tavily-search --------------------------------------------------------
  server.registerTool(
    "tavily-search",
    {
      description:
        "Search the public web for current or broad information when the relevant URLs are not known yet. Best for factual research, recent news, source discovery, and domain-scoped searches. Returns ranked results with title, URL, relevance score, and a content snippet; it can optionally return an answer, cleaned page content, or images. Use tavily-extract instead when URLs are already known, tavily-map to discover a site's URL structure without content, and tavily-crawl to traverse and extract many pages from one site. Keep domain filters short and max_results focused because larger result sets may reduce relevance.",
      inputSchema: {
      query: z.string().describe("The search query to execute with Tavily."),
      search_depth: z
        .enum(["advanced", "basic", "fast", "ultra-fast"])
        .optional()
        .default("basic")
        .describe(
          "Relevance/latency tradeoff. Use 'basic' for most searches, 'advanced' for the highest relevance and reranked chunks (slower and 2 credits), 'fast' for lower latency, or 'ultra-fast' for minimum latency."
        ),
      topic: z
        .enum(["general", "news", "finance"])
        .optional()
        .default("general")
        .describe("Search category. Use 'general' for most queries, 'news' for current events and recent reporting, or 'finance' for financial information."),
      max_results: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .default(5)
        .describe("Number of ranked results to return (1-20, default 5). Prefer a focused value; higher values may include less relevant results."),
      time_range: z
        .enum(["day", "week", "month", "year", "d", "w", "m", "y"])
        .optional()
        .describe("Relative publish/update recency filter: day, week, month, or year (or d/w/m/y). Use when freshness matters; omit for unrestricted historical coverage."),
      include_answer: z
        .union([z.boolean(), z.enum(["basic", "advanced"])])
        .optional()
        .default(false)
        .describe("Also return a synthesized answer. Use true or 'basic' for a concise answer, 'advanced' for a more detailed answer, or false when source results alone are preferred."),
      include_raw_content: z
        .union([z.boolean(), z.enum(["markdown", "text"])])
        .optional()
        .default(false)
        .describe("Also return cleaned page content for each result. Use true or 'markdown' for Markdown, 'text' for plain text, or false for shorter snippets and lower payload size."),
      include_images: z
        .boolean()
        .optional()
        .default(false)
        .describe("Also perform image search and include image results. Leave false for text-only research."),
      include_image_descriptions: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include a description for each returned image. Effective only when include_images is true."),
      include_domains: z
        .array(z.string())
        .optional()
        .describe("Restrict results to these domains, for example ['who.int', 'cdc.gov']. Keep the list short for best relevance."),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("Exclude results from these domains. Keep the list short and use only when unwanted sources are predictable."),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(3)
        .optional()
        .describe("Maximum relevant content chunks per source (1-3). Only use with search_depth='advanced'; omit for other depths."),
      country: z
        .string()
        .optional()
        .describe("Boost results from a country, such as 'china' or 'united states'. Only use with topic='general'; this boosts rather than strictly filters."),
      },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (params) => {
      const cost = params.search_depth === "advanced" ? 2 : 1;
      return withKeyFallback(store, "tavily-search",
        (apiKey) => tavilyClient.search(apiKey, params),
        async (apiKey) => {
          await deductCredit(store, apiKey, cost);
        }
      );
    }
  );

  // -- tavily-extract -------------------------------------------------------
  server.registerTool(
    "tavily-extract",
    {
      description:
        "Extract clean, LLM-ready Markdown or text from known URLs without performing a web search or traversing links. Accepts one URL or a batch of up to 20, making it suitable for articles, documentation, selected site pages, and batch ingestion after tavily-search or tavily-map identifies the pages. Returns results per URL plus failed_results for pages that could not be extracted. Use query with chunks_per_source for targeted snippets; omit query to return full page content. Use tavily-crawl instead when linked pages must be discovered and extracted automatically.",
      inputSchema: {
      urls: z
        .union([z.string(), z.array(z.string()).min(1).max(20)])
        .describe("One known URL or a batch of 1-20 known URLs. Pass only pages whose content is needed; use tavily-search or tavily-map first if URLs are unknown."),
      query: z
        .string()
        .optional()
        .describe("Optional natural-language extraction intent used to rerank page chunks, for example 'installation requirements and authentication'. Use for targeted retrieval; omit to extract the full page."),
      extract_depth: z
        .enum(["basic", "advanced"])
        .optional()
        .default("basic")
        .describe("Use 'basic' for static HTML such as blogs, articles, and documentation, especially for fast or high-volume jobs (1 credit per 5 URLs). Use 'advanced' for JavaScript-rendered apps, tables, charts, embedded content, complex pages, or the highest success rate (2 credits per 5 URLs)."),
      include_images: z
        .boolean()
        .optional()
        .default(false)
        .describe("Also include images found on the requested pages. Leave false when only textual content is needed."),
      format: z
        .enum(["markdown", "text"])
        .optional()
        .default("markdown")
        .describe("Output content as 'markdown' to preserve headings, lists, links, and tables, or 'text' for plain text."),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("Maximum relevant chunks returned per URL (1-5). Only use when query is provided; omit when extracting full pages."),
      },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (params) => {
      const urls = tavilyClient.normalizeExtractUrls(params.urls);
      const normalizedParams = { ...params, urls };
      const urlCount = urls.length;
      const costPer5 = params.extract_depth === "advanced" ? 2 : 1;
      const cost = Math.max(1, Math.ceil(urlCount / 5) * costPer5);
      return withKeyFallback(store, "tavily-extract",
        (apiKey) => tavilyClient.extract(apiKey, normalizedParams),
        async (apiKey) => {
          await deductCredit(store, apiKey, cost);
        }
      );
    }
  );

  // -- tavily-crawl ---------------------------------------------------------
  server.registerTool(
    "tavily-crawl",
    {
      description:
        "Traverse links from one root URL and extract clean content from many pages in the same operation. Best for documentation ingestion, selective site crawling, and retrieval pipelines. Unlike tavily-map, Crawl returns page content; unlike tavily-extract, it discovers linked pages automatically. Start with max_depth=1 and a conservative limit, inspect results, then expand. For unfamiliar or large sites, use tavily-map first to learn the URL structure and choose path filters and a realistic limit. Check failed_results in the response and retry with adjusted filters or extract_depth when needed.",
      inputSchema: {
      url: z.string().describe("The root URL to begin the crawl."),
      instructions: z
        .string()
        .optional()
        .describe("Natural-language guidance for semantic page selection, for example 'Find Search and Extract API documentation'. Use when regex path filters are insufficient. Also enables chunks_per_source and increases cost."),
      max_depth: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .default(1)
        .describe("Link depth from the root (1-5, default 1). Each additional level can increase crawl time and page count sharply; start at 1 and increase only after checking results."),
      max_breadth: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .default(20)
        .describe("Maximum links followed per page level (1-500, default 20). Lower values keep broad sites focused and predictable."),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(50)
        .describe("Hard cap on total pages processed (default 50). Always set a conservative limit to control runtime, response size, and credits."),
      select_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for URL paths to include, for example ['/docs/.*']. Patterns match URL paths, not page content."),
      select_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for domains or subdomains to include when link discovery can cross domain boundaries."),
      exclude_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for URL paths to skip, for example ['/blog/.*'] or changelog paths."),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for domains or subdomains that must not be crawled."),
      allow_external: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether links to external domains may be followed. Set false for a domain-bounded crawl; keep true only when external pages are intentionally required."),
      include_images: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include images found on crawled pages. Leave false for text-only ingestion and smaller responses."),
      extract_depth: z
        .enum(["basic", "advanced"])
        .optional()
        .default("basic")
        .describe("Use 'basic' for standard pages and faster crawling. Use 'advanced' for tables, embedded content, or JavaScript-rendered pages; it is slower and consumes more credits per page."),
      format: z
        .enum(["markdown", "text"])
        .optional()
        .default("markdown")
        .describe("Return page content as 'markdown' to preserve structure or 'text' for plain text."),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("Maximum relevant chunks per crawled page (1-5). Only use when instructions is provided; omit when full page content is needed."),
      },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (params) => {
      return withKeyFallback(store, "tavily-crawl",
        (apiKey) => tavilyClient.crawl(apiKey, params),
        async (apiKey) => {
          await deductCredit(store, apiKey, 2);
        }
      );
    }
  );

  // -- tavily-map -----------------------------------------------------------
  server.registerTool(
    "tavily-map",
    {
      description:
        "Discover a website's URL structure by traversing links from a root URL without extracting page content. Best for site reconnaissance, locating relevant sections, planning a bounded crawl, or producing a URL list for a later tavily-extract call. Map is faster and lighter than tavily-crawl when content is not yet needed. Start with max_depth=1 and a conservative limit; use path regexes for structural filtering or instructions for semantic filtering. Set allow_external=false when mapping only the root domain.",
      inputSchema: {
      url: z.string().describe("The root URL to begin the mapping."),
      instructions: z
        .string()
        .optional()
        .describe("Natural-language guidance for semantic URL discovery, for example 'Find pages related to the Python SDK'. Use when regex path patterns are insufficient; it increases cost."),
      max_depth: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .default(1)
        .describe("Link depth from the root (1-5, default 1). Higher values discover more URLs but take longer; start at 1 and expand only if needed."),
      max_breadth: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .default(20)
        .describe("Maximum links followed per page level (1-500, default 20). Lower values keep broad sites focused."),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(50)
        .describe("Total URL discovery cap (default 50). Set a realistic limit to control runtime and response size."),
      select_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for URL paths to include, for example ['/documentation/.*', '/sdk/.*']. Patterns filter URL paths, not page content."),
      select_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for domains or subdomains to include when external discovery is enabled."),
      exclude_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for URL paths to omit, for example ['/blog/.*'] or ['/changelog/.*']."),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns for domains or subdomains to exclude from discovery."),
      allow_external: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether URLs on external domains may be discovered. Set false for a site-only map; keep true only when external links are intentionally needed."),
      },
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async (params) => {
      return withKeyFallback(store, "tavily-map",
        (apiKey) => tavilyClient.map(apiKey, params),
        async (apiKey) => {
          await deductCredit(store, apiKey, 1);
        }
      );
    }
  );

  return server;
}

// ---------------------------------------------------------------------------
// MCP endpoint - /mcp
// Matches the Tavily official MCP endpoint path
// ---------------------------------------------------------------------------
async function handleMcpRequest(c: Context<{ Bindings: HttpBindings }>) {
  const server = createMcpServer(store);

  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    await server.connect(transport);
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      void transport.close();
      void server.close();
    };
    c.env.outgoing.once("finish", cleanup);
    c.env.outgoing.once("close", cleanup);
    await transport.handleRequest(c.env.incoming, c.env.outgoing, await c.req.json());

    return RESPONSE_ALREADY_SENT;
  } catch {
    console.error("MCP request failed");
    if (c.env.outgoing.headersSent) {
      c.env.outgoing.end();
      return RESPONSE_ALREADY_SENT;
    }
    return c.json({ error: "Internal MCP server error" }, 500);
  }
}

app.post("/mcp", handleMcpRequest);
app.post("/mcp/:accessToken", handleMcpRequest);

const handleUnsupportedMcpGet = async (c: Context<{ Bindings: HttpBindings }>) => {
  return c.json({ error: "Method not allowed. MCP requires POST." }, 405);
};

app.get("/mcp", handleUnsupportedMcpGet);
app.get("/mcp/:accessToken", handleUnsupportedMcpGet);

const handleUnsupportedMcpDelete = async (c: Context<{ Bindings: HttpBindings }>) => {
  return c.json({ error: "Method not allowed." }, 405);
};

app.delete("/mcp", handleUnsupportedMcpDelete);
app.delete("/mcp/:accessToken", handleUnsupportedMcpDelete);

// ---------------------------------------------------------------------------
// HTTP API: Key Management
// ---------------------------------------------------------------------------

// Check the balance before saving a key in SQLite.
app.post("/api/keys", async (c) => {
  try {
    const body = await c.req.json<{ apiKey: string }>();
    if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
      return c.json({ error: "Missing 'apiKey' in request body" }, 400);
    }
    const info = await addKey(store, body.apiKey.trim());
    return c.json({ success: true, key: info });
  } catch {
    return c.json({ error: "Unable to verify or save this Tavily key" }, 500);
  }
});

// Delete a key
app.delete("/api/keys", async (c) => {
  try {
    const body = await c.req.json<{ apiKey: string }>();
    if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
      return c.json({ error: "Missing 'apiKey' in request body" }, 400);
    }
    await deleteKey(store, body.apiKey);
    return c.json({ success: true, deleted: body.apiKey });
  } catch {
    return c.json({ error: "Unable to delete this key" }, 500);
  }
});

// Refresh every cached balance from Tavily. Failed keys keep their cached value.
app.post("/api/keys/refresh", async (c) => {
  try {
    const keys = await refreshAllKeys(store);
    const refreshed = keys.filter((key) => key.refreshed).length;
    return c.json({ keys, refreshed, failed: keys.length - refreshed });
  } catch {
    return c.json({ error: "Unable to refresh key balances" }, 500);
  }
});

// ---------------------------------------------------------------------------
// HTTP API: Query all keys status
// ---------------------------------------------------------------------------
app.get("/api/keys", async (c) => {
  try {
    const keys = await listKeys(store);
    return c.json({ keys });
  } catch {
    return c.json({ error: "Unable to read keys" }, 500);
  }
});

// ---------------------------------------------------------------------------
// Health check / root
// ---------------------------------------------------------------------------
app.get("/", (c) => {
  return c.json({
    service: "tavily-proxy",
    version: "1.0.0",
    endpoints: {
      mcp: "POST /mcp",
      addKey: "POST /api/keys { apiKey: string }",
      deleteKey: "DELETE /api/keys { apiKey: string }",
      listKeys: "GET /api/keys",
      refreshKeys: "POST /api/keys/refresh",
    },
  });
});

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`tavily-proxy listening on http://${info.address}:${info.port}`);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE"
    ? `端口 ${port} 已被占用。请停止已有服务或在 .env 修改 PORT。`
    : "监听失败。请检查 HOST 和 PORT。");
  store.close();
  process.exitCode = 1;
});

if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
}

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
