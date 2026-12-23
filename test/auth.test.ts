import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { isSecretMcpRequest, parseMcpAccessToken } from "../src/auth.js";

const token = randomBytes(32).toString("hex");

test("accepts only the exact secret MCP transport path", () => {
  assert.equal(isSecretMcpRequest("POST", `/mcp/${token}`, token), true);
  assert.equal(isSecretMcpRequest("GET", `/mcp/${token}`, token), true);
  assert.equal(isSecretMcpRequest("DELETE", `/mcp/${token}`, token), true);
  assert.equal(isSecretMcpRequest("POST", "/mcp/wrong-token", token), false);
  assert.equal(isSecretMcpRequest("GET", "/mcp/wrong-token", token), false);
  assert.equal(isSecretMcpRequest("DELETE", "/mcp/wrong-token", token), false);
  assert.equal(isSecretMcpRequest("PUT", `/mcp/${token}`, token), false);
  assert.equal(isSecretMcpRequest("POST", `/api/keys/${token}`, token), false);
  assert.equal(isSecretMcpRequest("DELETE", `/api/keys/${token}`, token), false);
});

test("validates optional MCP access tokens", () => {
  assert.equal(parseMcpAccessToken(undefined), undefined);
  assert.equal(parseMcpAccessToken(""), undefined);
  assert.equal(parseMcpAccessToken(` ${token} `), token);
  assert.throws(() => parseMcpAccessToken("too-short"), /MCP_ACCESS_TOKEN/);
  assert.throws(() => parseMcpAccessToken(`${token}/suffix`), /MCP_ACCESS_TOKEN/);
});
