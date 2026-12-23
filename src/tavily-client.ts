/**
 * Thin wrapper around the Tavily REST API.
 */

const TAVILY_BASE = "https://api.tavily.com";
const DEFAULT_TAVILY_TIMEOUT_MS = 60_000;

export function parseTavilyTimeoutMs(value: string | undefined): number {
  if (!value) return DEFAULT_TAVILY_TIMEOUT_MS;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TAVILY_TIMEOUT_MS;
}

export function normalizeExtractUrls(urls: string | string[]): string[] {
  if (Array.isArray(urls)) {
    return urls;
  }

  const value = urls.trim();
  if (!value.startsWith("[")) {
    return [value];
  }

  try {
    const parsed: unknown = JSON.parse(value);
    if (
      Array.isArray(parsed) &&
      parsed.length >= 1 &&
      parsed.length <= 20 &&
      parsed.every((item) => typeof item === "string")
    ) {
      return parsed;
    }
  } catch {
    // Fall through to the targeted validation error below.
  }

  throw new Error("Invalid urls: a stringified array must contain 1-20 URL strings");
}

async function tavilyRequest(
  endpoint: string,
  method: "GET" | "POST",
  apiKey: string,
  body?: Record<string, unknown>,
  options?: { timeoutMs?: number; baseUrl?: string }
): Promise<unknown> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  const timeoutMs = options?.timeoutMs ?? parseTavilyTimeoutMs(process.env.TAVILY_TIMEOUT_MS);
  const baseUrl = options?.baseUrl ?? TAVILY_BASE;

  let res: Response;
  try {
    res = await fetch(`${baseUrl}${endpoint}`, {
      method,
      headers,
      body: method === "POST" && body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err: unknown) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(`Tavily API request timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Tavily API error ${res.status}`);
  }

  return res.json();
}

export async function search(
  apiKey: string,
  params: Record<string, unknown>,
  options?: { timeoutMs?: number; baseUrl?: string }
) {
  return tavilyRequest("/search", "POST", apiKey, params, options);
}

export async function extract(
  apiKey: string,
  params: Record<string, unknown>,
  options?: { timeoutMs?: number; baseUrl?: string }
) {
  return tavilyRequest("/extract", "POST", apiKey, params, options);
}

export async function crawl(
  apiKey: string,
  params: Record<string, unknown>,
  options?: { timeoutMs?: number; baseUrl?: string }
) {
  return tavilyRequest("/crawl", "POST", apiKey, params, options);
}

export async function map(
  apiKey: string,
  params: Record<string, unknown>,
  options?: { timeoutMs?: number; baseUrl?: string }
) {
  return tavilyRequest("/map", "POST", apiKey, params, options);
}
