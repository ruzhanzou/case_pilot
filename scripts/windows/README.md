# Windows 本机启动（不用 Docker）

如果使用脚本压缩包，请将其解压到 CasePilot 仓库根目录，保留 `scripts/windows/` 目录结构。
在 Windows PowerShell 5.1 或 PowerShell 7 中，从仓库根目录运行
[启动脚本](./Start-CasePilotQGenie.ps1)。先安装 Python 3.13 或 3.14、
x64 版 Node.js 24 和 pnpm 11。准备好运行中的 PostgreSQL（需支持 `vector`、
`pg_trgm`）和 Redis。脚本不会安装或停止这两个服务。

首次使用可在 PostgreSQL 管理员会话中创建本地测试库，已有数据库可跳过。

```sql
CREATE USER casepilot WITH PASSWORD 'casepilot-local';
CREATE DATABASE casepilot OWNER casepilot;
```

连接到该库后，由有权限的用户启用扩展。

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

启动时会自动对配置的数据库执行迁移。使用默认测试库和本机 Redis 时不必创建配置文件。
如需自定义连接，在仓库根目录的 `.env.local` 里按实际情况调整以下值。已设置的进程环境变量优先。

```dotenv
DATABASE_URL=postgresql+psycopg://casepilot:casepilot-local@127.0.0.1:5432/casepilot
REDIS_URL=redis://127.0.0.1:6379/0
CELERY_BROKER_URL=redis://127.0.0.1:6379/1
CELERY_RESULT_BACKEND=redis://127.0.0.1:6379/2
```

附件默认存放在 `%LOCALAPPDATA%\CasePilot\knowledge`，可通过 `CASEPILOT_KNOWLEDGE_STORAGE_PATH` 指定其他可写目录。
脚本保留现有模型配置。首次使用默认 Mock，无需模型密钥。

## 启动和停止

```powershell
.\scripts\windows\Start-CasePilotQGenie.ps1
```

首次运行会创建 `.venv` 并安装缺少的依赖，更新依赖后可加 `-InstallDependencies`。
脚本会构建 Web，启动 API、Agent 和工作台两个单进程 worker、独立的 Beat 调度器及 Web。
等待终端打印访问地址，打开 <http://127.0.0.1:3000>。API 检查入口为
<http://127.0.0.1:8000/health/ready>。

在原窗口按 Ctrl+C，或在另一个 PowerShell 窗口进入同一仓库，运行[停止脚本](./Stop-CasePilotQGenie.ps1)。

```powershell
.\scripts\windows\Stop-CasePilotQGenie.ps1
```

停止时无需重复指定 IP 或端口。脚本通知当前仓库的启动进程关闭 Web、API、两个 worker 和 Beat，
并清理本次创建的防火墙规则。PostgreSQL 和 Redis 继续运行。正在执行的后台任务可能中断。

安装依赖、迁移数据库或构建 Web 期间收到停止请求，会先完成当前步骤。默认等待 120 秒，
可用 `-TimeoutSeconds 300` 延长。超时后请求仍有效，可查看启动窗口或再次执行停止脚本。
旧版启动脚本没有停止接口，升级后首次切换请先在原窗口按 Ctrl+C，再用新版启动。

## 局域网访问

在 `ipconfig` 中找到本机正在使用的内网 IPv4，将示例地址换成该地址。

```powershell
.\scripts\windows\Start-CasePilotQGenie.ps1 -LanAddress 192.168.1.100
```

- Web 和 API 监听 `0.0.0.0`。本机和其他设备都用终端显示的同一个网址，例如
  `http://192.168.1.100:3000`。只在可信网络上使用，注意默认演示账号和明文 HTTP。
- 防火墙默认不变。确需放行时，在管理员 PowerShell 中给上面的命令加 `-OpenFirewall`。
  规则限专用网络、本地子网和指定 IP 的 Web、API 端口，正常退出时删除。
- 端口被占用可加 `-WebPort 13000 -ApiPort 18000`。脚本将本次监听地址、API 端口、
  浏览器 API 地址、平台链接和跨域来源传给进程，启动成功后更新根目录 `.env.local`
  的对应设置。下次省略 `-LanAddress` 即切回本机访问。
