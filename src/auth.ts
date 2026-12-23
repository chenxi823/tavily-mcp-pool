import { timingSafeEqual } from "node:crypto";

const MCP_ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export function matchesSecret(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseMcpAccessToken(value: string | undefined): string | undefined {
  const token = value?.trim();
  if (!token) return undefined;
  if (!MCP_ACCESS_TOKEN_PATTERN.test(token)) {
    throw new Error("MCP_ACCESS_TOKEN must be 32-128 URL-safe characters (A-Z, a-z, 0-9, _ or -)");
  }
  return token;
}

export function isSecretMcpRequest(
  method: string,
  path: string,
  accessToken: string | undefined
): boolean {
  if ((method !== "POST" && method !== "GET" && method !== "DELETE") || !accessToken || !path.startsWith("/mcp/")) return false;

  return matchesSecret(path.slice("/mcp/".length), accessToken);
}
