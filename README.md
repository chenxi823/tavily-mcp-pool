# Tavily MCP Pool · 源码

自托管的 Tavily MCP 代理。一个 Streamable HTTP 地址提供搜索、提取、抓取和站点地图四个工具。SQLite 保存 Tavily Key 和额度缓存。

**[下载运行版](https://github.com/chenxi823/tavily-mcp-pool/tree/main)** · [Windows x64 便携包](https://github.com/chenxi823/tavily-mcp-pool/releases/latest/download/tavily-mcp-pool-windows-x64.zip) · [客户端配置](release/README.md#连接-mcp-客户端)

`build-one` 保存 TypeScript 源码、测试、部署配置和打包脚本。`main` 提供已打包的程序，无需安装 npm 依赖。两个版本都需要自行添加有权使用的 Tavily API Key。

## 本地开发

使用 Node.js 22.13 或更高版本，在仓库根目录执行以下命令。

```sh
npm ci
npm test
npm run build
npm start
```

首次启动会在当前目录生成私有的 `.env`，已有配置会保留。服务默认监听 `127.0.0.1:3000`。在同一目录新开终端，执行 `npm start -- add`，粘贴 Tavily Key 后按回车。也可以运行 `npm run dev` 监听源码变更。

## 生成运行版

```sh
npm run bundle
node out/tavily-proxy.cjs
```

`scripts/bundle.mjs` 先用 esbuild 将程序及运行依赖打包为一个 CommonJS 文件，再从依赖元数据收集许可声明，并按清单复制运行文档和启动器。输出目录为 `out/`。发布时使用干净的工作目录，避免混入已有的 `.env` 或 SQLite 数据。

验证成品时，将环境变量 `TEST_BUNDLE` 设为 `out/tavily-proxy.cjs` 再运行 `npm test`。集成测试使用临时目录和随机凭据，检查 MCP 工具清单、鉴权边界与管理接口，无需真实 Tavily 账户。

Windows 便携包在运行版上增加 `runtime/node.exe` 和 `runtime/LICENSE`。发布时使用官方 Windows x64 二进制文件，按对应版本的 `SHASUMS256.txt` 核对 SHA-256，并附带该版本许可文件。

## 服务行为

- `src/index.ts` 注册 `tavily-search`、`tavily-extract`、`tavily-crawl` 和 `tavily-map`。
- `src/key-pool.ts` 在有额度的 Key 之间轮询。每个 Key 的调度间隔为 1.1 秒，忙时排队。401 或 403 会标记该 Key 失效，429 会触发有限次数的重试。
- `src/database.ts` 管理 SQLite。添加 Key 时查询 Tavily 余额，普通调用按估算值扣减，可手动刷新余额。
- `src/auth.ts` 区分管理凭据和 MCP 访问令牌。`src/cli.ts` 负责初始化配置和交互式添加 Key。

## 部署

按 [Linux / Docker 部署指南](docs/deploy-aliyun.md) 创建 `.env` 后运行 `docker compose up -d --build`，再执行 `docker compose exec tavily-proxy node dist/cli.js add`。有关余额、备份和远程接入，请参阅[运维手册](docs/operations-guide.md)和 [Tailscale Funnel 指南](docs/tailscale-funnel-chatmcp.md)。

不要提交 `.env`、数据库、日志、备份、客户配置或密钥文件。管理接口返回完整 Key，只应通过可信的本地连接访问。

## 来源与许可

基于 [sunwu51/tavily-proxy](https://github.com/sunwu51/tavily-proxy/tree/8f6e3d7aec983c462640796ad930b2ed4b0e05c8) 的 Cloudflare Workers 版本改造，沿用上游 package.json 声明的 [ISC 许可](LICENSE)。此版本采用 Node.js 和 SQLite，增加本地启动、密钥调度、权限分离、部署和测试支持。
