# 使用 Tailscale Funnel 接入 ChatMCP

Funnel 会创建公网入口。请先按[首次启动步骤](deploy-aliyun.md#首次启动)准备独立的 `MCP_ACCESS_TOKEN`，确认本机健康检查成功，并在服务器上安装、登录 Tailscale，启用 Funnel 权限。

## 只转发 MCP

让本机 Nginx 筛选允许公开的路径。此方案使用[示例配置](../deploy/nginx.conf.example)默认的 `127.0.0.1:3100` 监听地址。后端 `3000` 端口还包含管理接口，请勿直接向 Funnel 转发。

在 Ubuntu / Debian 的项目目录下首次执行以下命令。已有同名站点时先检查原配置，避免覆盖。

```bash
sudo apt install -y nginx
sudo cp -n deploy/nginx.conf.example /etc/nginx/sites-available/tavily-proxy
sudo ln -s /etc/nginx/sites-available/tavily-proxy /etc/nginx/sites-enabled/tavily-proxy
sudo nginx -t && sudo systemctl reload nginx
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/mcp
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/api/keys
```

只有两次检查依次返回 `401` 和 `404` 时才继续。先查看已有 Funnel 配置，确认默认 HTTPS 端口可用。

```bash
sudo tailscale funnel status
sudo tailscale funnel --bg 3100
sudo tailscale funnel status
```

使用输出中的公网 HTTPS 地址重复检查上述两个路径。任何管理路径都应返回 `404`。

## 连接客户端

在 ChatMCP 等客户端选择 Streamable HTTP，按客户端能力配置。

- 支持自定义请求头时，在 HTTPS 地址后加 `/mcp`，将 `x-api-key` 设为 `MCP_ACCESS_TOKEN` 的值。
- 仅支持 URL 时，使用 `https://<Funnel 主机名>/mcp/<MCP_ACCESS_TOKEN>`，将尖括号及其中的内容替换为实际值。不要在路径中填写 `AUTH_KEY`。

连接后检查客户端能否列出四个 Tavily 工具。带令牌的完整 URL 属于敏感信息，可能出现在客户端历史、监控或网关日志里。请勿将它粘贴到浏览器、聊天记录或命令行。泄露后按[运维手册](operations-guide.md)更换令牌。

## 停止公开访问

若采用上面的默认端口配置，执行以下命令并确认对应入口已消失。保留其他应用的 Funnel 配置。

```bash
sudo tailscale funnel --https=443 off
sudo tailscale funnel status
```
