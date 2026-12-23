# 在阿里云 ECS 或 Linux 主机上部署

以下命令适用于 Ubuntu / Debian，假定已安装 Docker、Compose 插件和 Python 3，当前用户可以运行 Docker。安全组仅允许受信任地址登录 SSH。服务端口 `3000` 和反向代理端口 `3100` 都只用于本机。

## 首次启动

下载 `main` 运行版或 `build-one` 源码，解压后进入包含 `compose.yaml` 的目录。以下命令为两项凭据分别生成随机值。若已存在 `.env`，创建会中止，请保留已有配置。

```bash
(
  umask 077
  python3 - <<'PY'
import secrets
with open(".env", "x", encoding="utf-8") as env:
    for name in ("AUTH_KEY", "MCP_ACCESS_TOKEN"):
        print(name, secrets.token_hex(32), sep="=", file=env)
    print("PORT=3000", file=env)
PY
)
```

确认 `.env` 只允许部署账户读取。`AUTH_KEY` 拥有全部管理权限，`MCP_ACCESS_TOKEN` 仅用于调用 MCP。

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/
```

健康检查应返回包含 `tavily-proxy` 的 JSON。请按 [README](../README.md) 添加自己的 Tavily Key。若只在本机使用，到此即可。需要公网访问时，在下方的 HTTPS 方案和 [Tailscale Funnel](tailscale-funnel-chatmcp.md) 之间选择一种。

## 通过 Nginx 提供 HTTPS

将域名解析到服务器，在安全组放行 TCP 443。准备该域名的有效 TLS 证书、私钥和自动续期方案。以下示例使用 `tavily.example.com`，请替换为自己的域名及证书路径。

```bash
sudo apt install -y nginx
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/tavily-proxy
sudoedit /etc/nginx/sites-available/tavily-proxy
```

在复制出的配置中，将 `listen 127.0.0.1:3100;` 和 `server_name localhost;` 两行替换为以下配置。保留其余内容，只将 MCP 路由转发给后端。

```nginx
listen 443 ssl;
server_name tavily.example.com;
ssl_certificate /etc/letsencrypt/live/tavily.example.com/fullchain.pem;
ssl_certificate_key /etc/letsencrypt/live/tavily.example.com/privkey.pem;
```

首次启用站点时创建软链接。以后修改配置仅需检查并重新加载。

```bash
sudo ln -s /etc/nginx/sites-available/tavily-proxy /etc/nginx/sites-enabled/tavily-proxy
sudo nginx -t && sudo systemctl reload nginx
curl -sS -o /dev/null -w '%{http_code}\n' https://tavily.example.com/mcp
curl -sS -o /dev/null -w '%{http_code}\n' https://tavily.example.com/api/keys
```

未携带凭据时两次请求应依次返回 `401` 和 `404`。MCP 客户端使用 `https://tavily.example.com/mcp`，将 `x-api-key` 设为 `MCP_ACCESS_TOKEN` 的值。示例关闭了该站点的访问日志并丢弃错误日志，避免路径令牌落盘。排查问题可参考[运维手册](operations-guide.md)。
