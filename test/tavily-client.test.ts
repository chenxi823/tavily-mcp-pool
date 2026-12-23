import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { normalizeExtractUrls, parseTavilyTimeoutMs, search } from "../src/tavily-client.js";

test("upstream errors never echo credentials or response bodies", async () => {
  const server = createServer((req, res) => {
    res.writeHead(403).end(req.headers.authorization);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await assert.rejects(
      search("unit-test", {}, { baseUrl: `http://127.0.0.1:${address.port}` }),
      { message: "Tavily API error 403" }
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("normalizeExtractUrls wraps a single URL", () => {
  assert.deepEqual(normalizeExtractUrls("https://example.com/page"), [
    "https://example.com/page",
  ]);
});

test("normalizeExtractUrls preserves an URL array", () => {
  const urls = ["https://example.com/one", "https://example.com/two"];
  assert.deepEqual(normalizeExtractUrls(urls), urls);
});

test("normalizeExtractUrls parses a stringified URL array", () => {
  const urls = '["https://example.com/one", "https://example.com/two"]';
  assert.deepEqual(normalizeExtractUrls(urls), [
    "https://example.com/one",
    "https://example.com/two",
  ]);
});

test("normalizeExtractUrls rejects malformed stringified arrays", () => {
  assert.throws(
    () => normalizeExtractUrls('["https://example.com"'),
    /stringified array must contain 1-20 URL strings/
  );
  assert.throws(
    () => normalizeExtractUrls("[]"),
    /stringified array must contain 1-20 URL strings/
  );
});

test("parseTavilyTimeoutMs falls back to 60s for missing or invalid values", () => {
  assert.equal(parseTavilyTimeoutMs(undefined), 60_000);
  assert.equal(parseTavilyTimeoutMs("0"), 60_000);
  assert.equal(parseTavilyTimeoutMs("abc"), 60_000);
  assert.equal(parseTavilyTimeoutMs("15000"), 15_000);
});

test("tavilyRequest aborts hung upstream calls with a clear timeout error", async () => {
  const server = createServer((_req, _res) => {
    // Intentionally never respond to trigger client-side timeout.
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  try {
    await assert.rejects(
      () => search("tvly-test", { query: "ping" }, { timeoutMs: 100, baseUrl: `http://127.0.0.1:${address.port}` }),
      /Tavily API request timed out after 100ms/
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
