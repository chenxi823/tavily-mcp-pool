import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { loadEnvFile, stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { KeyStore } from "./database.js";
import { addKey } from "./key-pool.js";

function loadConfiguration() {
  process.umask(0o077);
  if (!existsSync(".env") && !process.env.AUTH_KEY) {
    const settings = [
      `AUTH_KEY=${randomBytes(32).toString("hex")}`,
      `MCP_ACCESS_TOKEN=${randomBytes(32).toString("hex")}`,
      "HOST=127.0.0.1",
      "PORT=3000",
      "",
    ];
    writeFileSync(".env", settings.join("\n"), { flag: "wx", mode: 0o600 });
    console.log("已在当前目录生成 .env。请妥善保管，客户端使用 MCP_ACCESS_TOKEN。");
  }
  if (existsSync(".env")) loadEnvFile(".env");
}

async function promptForKey() {
  if (!stdin.isTTY) throw new Error("Interactive terminal required");
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: stdin, output: silent, terminal: true, historySize: 0 });
  stdout.write("粘贴 Tavily API Key 后按回车（输入隐藏） ");
  try {
    return (await reader.question("")).trim();
  } finally {
    reader.close();
    stdout.write("\n");
  }
}

async function main() {
  const command = process.argv[2];
  if (command && command !== "add") {
    console.error("Usage: node tavily-proxy.cjs [add]");
    process.exitCode = 1;
    return;
  }
  loadConfiguration();
  if (command === "add") {
    const key = await promptForKey();
    if (!key) return;
    const db = new KeyStore(process.env.DB_PATH ?? "./data/tavily-proxy.db");
    try {
      const info = await addKey(db, key);
      console.log(`Tavily Key 已保存，可用额度 ${info.remainingCredit}。`);
    } finally {
      db.close();
    }
    return;
  }
  await import("./index.js");
}

main().catch(() => {
  console.error(process.argv[2] === "add"
    ? "添加失败。请在交互终端检查 Tavily Key、网络和本地数据库权限。"
    : "启动失败。请检查 .env、目录权限和 Node.js 版本，确保两个凭据互不相同。");
  process.exitCode = 1;
});
