# 日常运维

通过 SSH 登录服务主机，进入包含 `compose.yaml` 和 `.env` 的目录。以下命令使用默认端口 `3000` 和 Linux 终端。部署步骤见[首次启动](deploy-aliyun.md#首次启动)。

## 查看状态

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/
docker compose logs --tail=50 tavily-proxy
```

分享日志前请检查并移除可能出现的密钥、令牌、主机名和个人路径。`docker compose config` 和容器环境变量中可能含有完整凭据。

## 查询、刷新与删除

管理接口只接受 `AUTH_KEY`，响应中可能包含完整 Tavily Key。请在服务主机的交互式终端使用以下 Python 3 示例。它从[首次启动](deploy-aliyun.md#首次启动)生成的 `.env` 读取无引号的配置，绕过系统 HTTP 代理，并只显示编号、额度和操作结果。

首行的 `list` 表示查看缓存。将其改为 `refresh` 可从 Tavily 逐个刷新余额，改为 `delete` 可隐藏输入待删除的完整 Key，并在确认后删除。添加 Key 的步骤见 [README](../README.md)。

```bash
python3 - list <<'PY'
import getpass, json, sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

env = {}
for line in Path(".env").read_text(encoding="utf-8").splitlines():
    name, sep, value = line.partition("=")
    if sep and name in ("AUTH_KEY", "PORT"):
        env[name] = value.strip()
if not env.get("AUTH_KEY"):
    sys.exit("缺少 AUTH_KEY")
port = int(env.get("PORT") or 3000)
base = f"http://127.0.0.1:{port}/api/keys"
client = build_opener(ProxyHandler({}))

def call(method, suffix="", data=None):
    headers = {"x-api-key": env["AUTH_KEY"], "Content-Type": "application/json"}
    body = None if data is None else json.dumps(data).encode()
    req = Request(base + suffix, data=body, headers=headers, method=method)
    try:
        with client.open(req, timeout=600) as response:
            return json.load(response)
    except HTTPError as err:
        sys.exit(f"请求失败，HTTP {err.code}")
    except (URLError, TimeoutError, ValueError):
        sys.exit("请检查本机服务、端口和配置")

mode = sys.argv[1]
if mode == "delete":
    with open("/dev/tty", "r") as tty:
        key = getpass.getpass("待删除的完整 Tavily Key（输入隐藏）").strip()
        print("输入 DELETE 确认删除", file=sys.stderr, flush=True)
        if not key or tty.readline().strip() != "DELETE":
            sys.exit("已取消")
    call("DELETE", data={"apiKey": key})
    print("删除请求已完成")
elif mode in ("list", "refresh"):
    if mode == "refresh":
        result = call("POST", "/refresh")
        print("刷新成功", result["refreshed"], "失败", result["failed"])
    keys = call("GET")["keys"]
    for i, item in enumerate(keys, 1):
        value = item["remainingCredit"]
        print(i, "已失效" if value < 0 else value)
    print("数量", len(keys), "可用额度合计", sum(max(0, k["remainingCredit"]) for k in keys))
else:
    sys.exit("请选择 list、refresh 或 delete")
PY
```

普通工具调用会扣减本地估算额度。月度额度重置或余额明显不符时，请运行 `refresh`。刷新失败的 Key 保留原缓存，先检查主机到 Tavily 的网络和凭据状态。

## 更新与备份

SQLite 数据存放在 `tavily-proxy-data` 卷中，包含完整 Key。更新前可在项目目录外保存副本。以下命令会短暂停服，备份结束或失败时自动尝试重新启动容器。

```bash
(
  set -eu
  umask 077
  backup=$(mktemp -d "$HOME/tavily-backup.XXXXXXXX")
  cp .env "$backup/.env"
  docker compose stop
  trap 'docker compose start' EXIT
  docker run --rm -v tavily-proxy-data:/data:ro alpine tar czf - -C /data . > "$backup/data.tar.gz"
  tar tzf "$backup/data.tar.gz" >/dev/null
  printf '已备份到 %s\n' "$backup"
)
```

妥善保管整个备份目录。更新时保留 `.env` 和数据卷，使用同一分支的新版本替换程序文件，再执行以下命令。`docker compose down -v` 会删除数据卷，请勿用于常规更新。

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/
```

## 处理凭据问题

- 返回 `401` 时，检查管理请求使用的 `AUTH_KEY` 是否与容器一致。仅供 MCP 使用的令牌没有管理权限。
- 更换凭据时，在受信任的编辑器或密码管理器中生成新的随机值，建议使用 32 个随机字节编码成 64 个十六进制字符。更新 `.env` 后运行 `docker compose up -d --force-recreate` 并同步更新客户端。
- 如果 `AUTH_KEY` 或数据库泄露，还需在 Tavily 撤销受影响的 Key，再逐个添加新 Key。
