# Tavily MCP Pool

用一个 MCP 地址管理多个 Tavily API Key，提供网页搜索、正文提取、站点抓取和站点地图。服务会轮流分配请求，忙时排队，并用 SQLite 保存密钥和余额。

**[下载 Windows x64 便携版](https://github.com/chenxi823/tavily-mcp-pool/releases/latest/download/tavily-mcp-pool-windows-x64.zip)** · [跨平台运行版 ZIP](https://github.com/chenxi823/tavily-mcp-pool/archive/refs/heads/main.zip) · [完整源码与测试](https://github.com/chenxi823/tavily-mcp-pool/tree/build-one)

## 启动

| 环境 | 启动代理 | 添加 Tavily Key |
| --- | --- | --- |
| Windows x64 便携版，已含 Node.js | 解压到可写目录，双击 `start.cmd` | 双击 `add-key.cmd` |
| 已装 Node.js 22.13+ 的 Windows、macOS 或 Linux | 解压后在该目录执行 `node tavily-proxy.cjs` | 同一目录另开终端，执行 `node tavily-proxy.cjs add` |
| Docker Compose | 先按[部署指南](../docs/deploy-aliyun.md)生成配置，再运行 `docker compose up -d --build` | `docker compose exec tavily-proxy node tavily-proxy.cjs add` |

1. 启动后保留服务窗口。访问 [本地健康检查](http://127.0.0.1:3000/) 应看到包含 `tavily-proxy` 的 JSON。
2. 添加自己有权使用的 Tavily API Key，粘贴时输入隐藏，按回车完成验证。可重复添加多个 Key，无需重启。
3. 按下表连接客户端。服务可以在空密钥池下启动和列出工具，实际调用需要有效的 Key 和可用额度。

## 连接 MCP 客户端

直接运行时，首次启动会在当前目录生成 `.env`。用文本编辑器在本机查看，复制 `MCP_ACCESS_TOKEN` 等号右侧的值。Docker 用户使用部署时创建的 `.env`。

| 客户端设置 | 填写内容 |
| --- | --- |
| 传输类型 | Streamable HTTP |
| 地址 | `http://127.0.0.1:3000/mcp` |
| 请求头名称 | `x-api-key` |
| 请求头值 | `MCP_ACCESS_TOKEN` 的实际值 |

连接后应能看到 `tavily-search`、`tavily-extract`、`tavily-crawl`、`tavily-map`。客户端无法设置请求头时，可使用 `http://127.0.0.1:3000/mcp/<MCP_ACCESS_TOKEN>`，将尖括号及其中的内容替换成实际值。带令牌的 URL 可能保存在历史记录和代理日志中，请勿分享。

## 配置与数据

| 环境变量 | 用途 |
| --- | --- |
| `AUTH_KEY` | 管理凭据，可读取全部 Tavily Key，也兼容旧客户端的请求头鉴权。仅供管理员保存 |
| `MCP_ACCESS_TOKEN` | 仅授权 MCP，支持 32–128 位字母、数字、下划线及短横线。须与管理凭据不同 |
| `PORT` / `HOST` | 默认 `3000` / `127.0.0.1`。Compose 仅在宿主机回环地址发布端口 |
| `DB_PATH` | 本地默认 `./data/tavily-proxy.db`。Compose 将数据保存在 `tavily-proxy-data` 卷 |
| `TAVILY_TIMEOUT_MS` | 工具请求超时，默认 60000 毫秒 |

已有环境变量优先于 `.env`。修改后重启服务。请保护 `.env`、SQLite 数据库和备份，它们含完整凭据。升级时保留这些本地文件，不要把用过的目录整体打包分享。

## 运维

`GET /` 仅用于健康检查。管理请求在 `x-api-key` 中使用 `AUTH_KEY`。可通过 `GET /api/keys` 查看缓存，`POST /api/keys/refresh` 刷新余额，`POST` 或 `DELETE /api/keys` 传入含 `apiKey` 的 JSON 对象以添加或删除 Key。管理响应可能包含完整密钥，勿将管理接口开放到公网。

- [Linux、Docker 和 Nginx 部署](../docs/deploy-aliyun.md)
- [查询、刷新、删除和备份](../docs/operations-guide.md)
- [使用 Tailscale Funnel 接入 ChatMCP](../docs/tailscale-funnel-chatmcp.md)

基于 [sunwu51/tavily-proxy](https://github.com/sunwu51/tavily-proxy) 改造，采用 [ISC 许可](../LICENSE)。第三方依赖许可见 [THIRD_PARTY_NOTICES.txt](https://github.com/chenxi823/tavily-mcp-pool/blob/main/THIRD_PARTY_NOTICES.txt)。
