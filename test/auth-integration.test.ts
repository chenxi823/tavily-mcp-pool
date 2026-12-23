import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const authKey = randomBytes(32).toString("hex");
const accessToken = randomBytes(32).toString("hex");
const toolsListRequest = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

async function reservePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  server.close();
  await once(server, "close");
  return port;
}

test("secret URL authorizes only MCP while legacy header auth remains available", { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "tavily-auth-integration-"));
  const port = await reservePort();
  const entry = process.env.TEST_BUNDLE;
  const child = spawn(process.execPath, entry
    ? [resolve(workspaceRoot, entry)]
    : ["--import", "tsx", "src/index.ts"], {
    cwd: entry ? directory : workspaceRoot,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      AUTH_KEY: authKey,
      MCP_ACCESS_TOKEN: accessToken,
      DB_PATH: join(directory, "test.db"),
    },
    stdio: "ignore",
  });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        await delay(50);
      }
    }
    assert.equal(ready, true, "local proxy did not start");

    const mcpHeaders = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    const secretResponse = await fetch(`http://127.0.0.1:${port}/mcp/${accessToken}`, {
      method: "POST",
      headers: mcpHeaders,
      body: toolsListRequest,
    });
    assert.equal(secretResponse.status, 200);
    assert.match(await secretResponse.text(), /tavily-search/);

    const secretGetResponse = await fetch(`http://127.0.0.1:${port}/mcp/${accessToken}`);
    assert.equal(secretGetResponse.status, 405);

    const secretDeleteResponse = await fetch(`http://127.0.0.1:${port}/mcp/${accessToken}`, {
      method: "DELETE",
    });
    assert.equal(secretDeleteResponse.status, 405);

    const mcpClient = new Client({ name: "integration-test", version: "1.0.0" });
    const mcpTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp/${accessToken}`)
    );
    await mcpClient.connect(mcpTransport);
    const tools = await mcpClient.listTools();
    assert.equal(tools.tools.length, 4);
    assert.equal(tools.tools.some((tool) => tool.name === "tavily-search"), true);
    for (const tool of tools.tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} should declare readOnlyHint=true`);
      assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} should declare destructiveHint=false`);
      assert.equal(tool.annotations?.idempotentHint, true, `${tool.name} should declare idempotentHint=true`);
    }
    await mcpClient.close();

    const wrongSecretResponse = await fetch(`http://127.0.0.1:${port}/mcp/wrong-token`, {
      method: "POST",
      headers: mcpHeaders,
      body: toolsListRequest,
    });
    assert.equal(wrongSecretResponse.status, 401);

    const wrongSecretGetResponse = await fetch(`http://127.0.0.1:${port}/mcp/wrong-token`);
    assert.equal(wrongSecretGetResponse.status, 401);

    const wrongSecretDeleteResponse = await fetch(`http://127.0.0.1:${port}/mcp/wrong-token`, {
      method: "DELETE",
    });
    assert.equal(wrongSecretDeleteResponse.status, 401);

    const adminResponse = await fetch(`http://127.0.0.1:${port}/api/keys`);
    assert.equal(adminResponse.status, 401);

    const headerResponse = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders, "x-api-key": accessToken },
      body: toolsListRequest,
    });
    assert.equal(headerResponse.status, 200);
    assert.match(await headerResponse.text(), /tavily-search/);

    for (const [method, path] of [["GET", "/api/keys"], ["POST", "/api/keys"],
        ["POST", "/api/keys/refresh"], ["DELETE", "/api/keys"]]) {
      const denied = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, headers: { "x-api-key": accessToken },
      });
      assert.equal(denied.status, 401);
    }
    const allowed = await fetch(`http://127.0.0.1:${port}/api/keys`, {
      headers: { "x-api-key": authKey },
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), { keys: [] });

    const legacyResponse = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders, "x-api-key": authKey },
      body: toolsListRequest,
    });
    assert.equal(legacyResponse.status, 200);
    assert.match(await legacyResponse.text(), /tavily-search/);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
