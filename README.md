# CasePilot V1.0

CasePilot 是一个可本地部署的 AI 测试设计、正式用例管理与 QA 执行平台。

[运行依赖](#运行依赖) · [Docker 启动](#使用-docker-启动) · [Windows 本机启动](./scripts/windows/README.md) · [Linux、macOS 或 WSL 2](#不使用-docker-启动linuxmacos-或-wsl-2) · [本地验证](#本地验证)

[Codex App Server](#启用-codex-app-server-工作区) · [知识库、MCP 与 Skill 接入](#知识库mcp-与-skill-接入) · [用例知识库使用指南](./docs/case-knowledge/README.md) · [开放 API](./docs/open-api.md)

[企业开发从这里开始](./enterprise/README.md) · [当前开发基线与验收优先级](./docs/upstream-development.md) · [企业扩展与上游同步](./docs/enterprise-extensions.md)

常规生成路径为 `新对话 → 确认目标集合 → 按需澄清与规划 → 生成候选 → 人工采纳 → 正式用例 → QA 执行`。知识检索按需使用。以下原型与规格保留 V1.0 发布时的设计。

- [Figma V1.0 端到端原型](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-38)
- [Figma V1.0 组件页](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-30)
- [完整交互规格](./docs/product-interaction-design.md)
- [产品设计](./docs/product-design-v1.md)
- [V1.0 发布与验收记录](./docs/release-v1.0.0.md)

## 当前可用能力

- 本地账号注册、登录、退出与持久会话。
- 登录后的默认入口是“今天想测试什么？”。从新对话生成用例时，先确认已有集合或新建集合，再进入对应工作台。
- 在新对话点「查空间资产」并发送，或输入「查询 P0 登录用例」「查看我的进行中任务」。无需先选集合即可查询当前空间的正式用例、用例集、Playlist 和执行任务，按类别筛选、翻页或打开详情。查询保留在会话历史中，点刷新可查看当前结果。候选仍在原工作区审阅。
- 从左下角带 API 标记的头像打开「开放接口」，可创建当前空间的个人令牌。通过 [HTTP API 或 MCP](./docs/open-api.md) 查询正式用例、用例集、Playlist 和执行任务，按需授权生成草稿。
- 会话历史支持搜索、新建和恢复；恢复时一并恢复测试说明、候选结果与集合上下文。
- 空间知识库支持 PDF、DOCX、XLSX/XLS/CSV、MD/TXT、PNG/JPEG；可检索来源保留
  页码、章节、Sheet、行号或段落定位。
- Embedding 不可用时自动降级到全文、需求编号和错误码检索，并明确提示降级，
  不阻塞核心生成链路。
- 常规生成流程支持审阅测试说明和测试点。出现阻塞问题时，在对话中补充信息后继续。
- 候选与正式资产隔离。生成候选后由用户审阅并确认纳入正式集合。改写、删除正式用例也需明确确认。
- 正式集合支持搜索、列表/脑图、结构化编辑、软删除和修订历史；刷新不会丢失。
- QA 执行只读取正式用例，并冻结发起执行时的 Revision；结果、实际情况、证据和
  缺陷引用只属于当前 Execution Run。
- `未执行`、`通过`、`不通过`、`跳过`和`堵塞`不会写回用例资产状态。
- Chat 与 Embedding Provider 独立配置；默认 Mock 无需密钥，真实环境支持
  OpenAI-compatible 服务。

## V1.0 发布时的产品边界

- 已实现结构化测试说明、候选评审、正式资产交接与人工 QA 执行。
- 已实现文件型知识来源；Jira、ADO、Confluence、Drive 等连接器不在 V1.0。
- AI 改写和批量纳入始终经过人工门禁，不自动发布正式用例。
- V1.0 不生成或运行浏览器/API 自动化脚本，也不自动把执行结果回写为资产状态。
- 自动化脚本生成、CI 编排、缺陷系统双向同步和自动发布属于后续版本。

## 验收账号

登录、注册和添加空间成员时可以直接输入本地用户名，也可以使用完整邮箱。比如 `demo` 与 `demo@casepilot.local` 指向同一个账号。其他域名的邮箱仍需填全。API 的 `email` 字段接受这两种写法，返回值保留完整邮箱。

本地开发环境启用 `CASEPILOT_SEED_DEMO_DATA=true` 时，API 会在首次启动时创建示例账号。此时可点击「进入示例空间」使用共享示例账号。生产环境关闭示例入口。

登录和注册表单默认留空。本机体验时，可在启动或构建 Web 前设置 `NEXT_PUBLIC_CASEPILOT_DEFAULT_USERNAME=demo`，仅在登录页预填用户名。此配置公开可见，不要填写密码。它不会创建账号或开启免密登录。

```text
用户名：demo
密码：CasePilot123!
```

首次使用该账号进入工作台时，系统会在真实 PostgreSQL 数据库中准备：

- 用例集合：`账号登录验收用例集`
- 登录用例：`AUTH-001 使用正确邮箱与密码登录成功`
- 3 条前置条件
- 3 个执行步骤及对应预期结果

示例数据只在不存在时创建，刷新页面不会重复插入。

## 技术架构

| 组件 | 技术 | 责任 |
| --- | --- | --- |
| `web` | React 19、TypeScript、Vinext/Vite | 登录、用例管理和 QA 执行界面 |
| `api` | FastAPI、Uvicorn、SQLAlchemy、Pydantic | 会话、空间、用例和执行 REST API |
| `agent` | Celery worker | 执行用例生成、附件解析、知识索引等后台任务 |
| `workbench` | Celery worker，监听 `workbench` 队列 | 在前一步完成后继续执行工作台任务，处理规划评审 |
| `cleanup` | Celery beat | 定时派发任务，调度中断恢复、过期文件清理和回调 |
| `postgres` | PostgreSQL、pgvector、pg_trgm | 用例修订、知识检索、阶段产物和审计数据 |
| `redis` | Redis | 默认用库 `0` 做健康检查和事件通知，库 `1` 做 Celery 消息队列，库 `2` 作为结果后端 |
| `migrate` | Alembic | 启动时将数据库迁移到最新版本，成功后退出 |

## 运行依赖

**用 Docker 运行**时，宿主机只需能运行 Linux 容器的 Docker 和 Compose 2.24.0 或更高版本。
[Compose](./compose.yaml) 提供上表全部服务，默认占用本机端口 `3000`（Web）、`8000`（API）、`5432`（PostgreSQL）和 `6379`（Redis）。

**直接在本机运行**时，按下表准备环境。版本依据为项目依赖声明、[CI](./.github/workflows/ci.yml) 和容器镜像。

| 依赖 | 版本与要求 |
| --- | --- |
| Python | `>=3.13,<3.15`，推荐与 CI 和镜像一致的 3.13。用同一个虚拟环境安装 [API](./apps/api/pyproject.toml) 和 [Agent](./apps/agent/pyproject.toml) |
| Node.js、pnpm | [Web](./apps/web/package.json) 要求 Node.js `>=22.13.0`，CI 用 22.13.0，[Web 镜像](./apps/web/Dockerfile) 用 24。[根目录配置](./package.json)指定 pnpm `11.9.0` |
| PostgreSQL | Compose 和 CI 用 18。数据库服务器需安装支持 `halfvec(2048)` 和 HNSW 的 pgvector，以及 `pg_trgm`。Mock 模式下的数据库迁移也需要这两个扩展 |
| Redis | Compose 和 CI 用 8。一个 Redis 实例即可，默认使用三个逻辑库 |
| 文件存储 | API 与两个 worker 需读写同一个 `CASEPILOT_KNOWLEDGE_STORAGE_PATH`，用于附件和知识库文件。Compose 已挂载共享卷 `casepilot_knowledge` |

按[安装依赖](#2-安装依赖)执行后，pip 和 pnpm 会自动安装下列主要依赖。

| 组件 | 主要依赖与版本 |
| --- | --- |
| API 和 Agent 共用 | `celery[redis]>=5.6,<6`、`psycopg[binary]>=3.2,<4`、`redis>=6,<7`（Python 客户端）、`httpx>=0.28,<1`、`openai==2.44.0`、`openai-agents>=0.8,<0.9` |
| [API](./apps/api/pyproject.toml) | `fastapi>=0.116,<1`、`uvicorn[standard]>=0.35,<1`、`alembic>=1.16,<2`、`mcp>=1.22,<2` |
| [Agent](./apps/agent/pyproject.toml) | 文档解析使用 `markitdown==0.1.8`、PyMuPDF、python-docx、openpyxl 和 xlrd，OCR 使用 pytesseract |
| [Web](./apps/web/package.json) | React 和 React DOM 19.2.6、Next.js 16.2.6、TypeScript 5.9.3。开发与构建使用 Vinext 0.0.50 和 Vite 8.0.13 |

首次安装或构建需要访问 Python 和 npm 包源。Web 还会按 [pnpm 锁文件](./pnpm-lock.yaml) 从 `cdn.sheetjs.com` 下载 SheetJS `xlsx` 0.20.3。使用 Docker 时还需能拉取基础镜像。

### 按需准备的依赖

- **知识库图片和扫描版 PDF** 的文字提取依赖 Tesseract。在运行 Agent 的机器上执行 `tesseract --list-langs`，确认包含 `chi_sim` 和 `eng`。[Agent 镜像](./apps/agent/Dockerfile) 已安装 OCR 依赖。对话直接发送截图无需 OCR。
- **默认 Mock** 无需密钥或 Codex CLI。使用 [OpenAI 兼容服务](#配置火山方舟模型)时配置服务端地址、模型和密钥。
- **[Codex App Server](#启用-codex-app-server-工作区)** 需要在 API 和 `workbench` worker 的运行环境中单独安装并配置 Codex CLI。项目依赖和默认镜像均不包含它。[外部知识库 MCP](#让-casepilot-查询外部知识库) 和分阶段生成 Skill 包均为可选项。
- **[语音输入](#语音输入)** 需要在 API 所在机器上准备 `qwen_asr` 和模型权重，或配置远程转写服务。
- **浏览器端到端测试** 需要 Chrome 或指定的 Chromium，以及 Playwright 录屏用的 FFmpeg，详见[本地验证](#本地验证)。

## 目录

```text
apps/
  agent/                  独立 Agent、Mock Provider 和测试
  api/                    FastAPI 服务、模型、迁移和测试
  web/                    React Web 应用
enterprise/               内部开发目录和 Codex 指引，公开版未启用业务入口
examples/enterprise/      工作台按钮、执行任务页、API、Agent 查询工具及 Git 同步脚本
docs/
  acceptance-case-management-execution-v0.2.md
  upstream-development.md  当前开发优先级与协同验收
compose.yaml              本地 Docker Compose
```

## 内部发行版

内部团队先看 [企业开发目录和示例](./enterprise/README.md)。页面路由、菜单、工作台按钮和请求放在 `enterprise/web/features/<feature-name>/`，接口、权限、业务逻辑和 Agent 工具放在 `enterprise/api/features/<feature_name>/`。两个 `register` 文件负责统一注册。

在内部仓库使用 Codex 时，[仓库指引](./AGENTS.md) 和 [企业开发约定](./enterprise/AGENTS.md) 提供目录规则与验收要求。外部主线使用 `master`，未安装扩展时沿用现有界面和接口。同步方式见 [企业扩展与上游同步指南](./docs/enterprise-extensions.md)。

## Windows 本机启动（不用 Docker）

按[本机启动说明](./scripts/windows/README.md)准备 Python 3.13 或 3.14、x64 Node.js 24、pnpm 11、PostgreSQL 和 Redis。确认数据库连接后，在仓库根目录的 PowerShell 中运行以下命令之一。

```powershell
# 仅本机访问
.\scripts\windows\Start-CasePilotQGenie.ps1

# 可信局域网访问，将示例 IP 换成 ipconfig 显示的本机内网 IPv4
.\scripts\windows\Start-CasePilotQGenie.ps1 -LanAddress 192.168.1.100
```

脚本自动安装项目依赖、执行数据库迁移、构建 Web 并启动应用。等待终端打印访问地址，默认打开 <http://127.0.0.1:3000>，局域网模式统一使用打印的 IP 地址。启动成功后会更新 `.env.local` 中的地址配置，默认不改防火墙。

停止时可在启动窗口按 Ctrl+C，或在另一个 PowerShell 窗口从同一仓库根目录运行以下命令。PostgreSQL 和 Redis 会继续运行。

```powershell
.\scripts\windows\Stop-CasePilotQGenie.ps1
```

## 使用 Docker 启动

首次部署请从 [`.env.example`](./.env.example) 创建 `.env`。已有配置时，确认数据库和 Redis 地址使用容器服务名 `postgres` 和 `redis`。尤其要检查 `CELERY_BROKER_URL` 和 `CELERY_RESULT_BACKEND`，避免 API 把任务发到另一套队列。

### Windows 10/11（推荐）

Windows 上可使用 Docker Desktop 一起运行数据库、Redis 和应用。已备好本机环境时，
也可以使用上面的 [PowerShell 脚本](./scripts/windows/Start-CasePilotQGenie.ps1)。

要求：

- 已启用 BIOS/UEFI 硬件虚拟化和 WSL 2；建议 WSL 版本不低于 `2.1.5`
- Docker Desktop 使用 WSL 2 后端，并运行 Linux containers
- Docker Compose `2.24.0` 或更高版本
- Docker Desktop 已启动
- 需要从 GitHub 获取代码时，已安装 Git for Windows

在 PowerShell 中确认环境：

```powershell
wsl --version
docker version
docker compose version
```

如果 Docker Desktop 菜单显示“Switch to Linux containers”，需要先点击它；
如果显示“Switch to Windows containers”，说明当前已经在使用 Linux containers。

尚未获取代码时，在 PowerShell 中克隆仓库；如果已经下载或解压代码，可直接
进入现有项目根目录：

```powershell
git clone --branch master https://github.com/ruzhanzou/case_pilot.git
Set-Location .\case_pilot
```

首次部署且 `.env` 不存在时，复制示例配置，校验 Compose 文件并启动。默认使用
本地 Mock Provider，不需要 API Key；需要连接真实模型时再按后文修改
`.env.local`：

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose config --quiet
docker compose up --build -d
```

### macOS / Linux

启动 Docker Desktop 或 Docker Engine 后，在仓库根目录执行以下命令。已有 `.env` 时保留原配置。

```bash
test -f .env || cp .env.example .env
docker compose config --quiet
docker compose up --build -d
```

### 检查服务

各平台均可用以下命令查看全部服务，包括执行完成后退出的迁移容器。

```powershell
docker compose ps -a
```

正常状态应满足：

- `postgres`、`redis`、`api`、`web` 为 `healthy`
- `agent`、`workbench`、`cleanup` 为运行状态
- `migrate` 完成迁移后为 `Exited (0)`

启动后可访问以下地址。

- Web：<http://localhost:3000>
- API 健康检查：<http://localhost:8000/health/ready>
- OpenAPI：<http://localhost:8000/docs>

健康检查只验证 PostgreSQL 和 Redis 连通性。要确认异步任务能完成，请按[验收路径](#验收路径)上传文档并生成候选用例。

> 当前 `compose.yaml` 面向同一台电脑上的本地验收。Web API 地址和登录跨域来源
> 默认都是 `localhost`，不能直接作为局域网或公网部署方案。PostgreSQL 和 Redis
> 端口也会发布到宿主机，不要在防火墙中向局域网或公网开放 `5432` 和
> `6379`。需要让其他电脑访问时，应另外配置公开访问地址、CORS、反向代理、TLS
> 和正式密码。

### macOS + Colima 部署排障记录

下面汇总一次完整本地部署中实际遇到的问题。默认入口仍是
<http://localhost:3000>；只有明确把 Web 改到其他端口时，才需要同步修改端口和
CORS 配置。

#### 1. Docker 无法下载镜像或域名解析失败

现象通常是拉取 `node`、`postgres` 或 `redis` 镜像时出现 DNS、超时或代理连接
错误。先确认 Colima 和 Docker daemon 正常，再检查虚拟机内的 DNS/代理；宿主机
上的 `127.0.0.1:<代理端口>` 不能直接从 Colima 虚拟机访问，需要使用虚拟机可达
的宿主机地址。

可在 `~/.colima/default/colima.yaml` 中按本机网络填写，例如：

```yaml
docker:
  dns:
    - 192.168.0.1
    - 8.8.8.8
  proxies:
    http-proxy: http://<宿主机地址>:<代理端口>
    https-proxy: http://<宿主机地址>:<代理端口>
    no-proxy: localhost,127.0.0.1,::1,host.docker.internal
```

修改后重启 Colima，再单独拉取一个镜像验证网络：

```bash
colima stop
colima start
docker pull node:24-slim
```

不要照抄示例里的网关、宿主机地址或代理端口；它们随当前 Wi-Fi、VPN 和代理软件
变化。未使用代理时不要配置 `proxies`。

#### 2. Web 容器在 Alpine 中启动失败

前端构建依赖包含原生运行时，镜像使用 `node:24-slim` 的 glibc 环境。
Compose 默认先编译前端，再运行固定构建产物；不挂载源码或运行开发服务器。
更新前端后执行：

```bash
docker compose build web
docker compose up -d --no-deps web
```

API 地址通过构建参数 `NEXT_PUBLIC_CASEPILOT_API_URL` 写入浏览器资源，默认
`http://localhost:8000`。更换地址需要重新构建 Web 镜像，单纯重启不会改变它。
旧版本的前端依赖缓存卷不再使用；不要执行 `docker compose down -v`，否则会
删除 PostgreSQL、Redis 和知识库数据。

#### 3. 本地开发与稳定验收

日常验收使用 Compose 的已编译前端。开发模式依赖实时编译和热更新，不应用作
多人持续使用的服务；一个编译或连接错误可能向所有开发页面推送错误遮罩。
需要编辑界面时，可在宿主机准备 Node.js 和 pnpm，并在 `.env` 中将
`CASEPILOT_WEB_ORIGIN` 设为 `http://localhost:3000,http://localhost:13000`，再启动开发服务器。

```bash
docker compose up -d postgres redis migrate api agent workbench cleanup
pnpm install --frozen-lockfile
NEXT_PUBLIC_CASEPILOT_API_URL=http://localhost:8000 \
  pnpm --dir apps/web dev --hostname 127.0.0.1 --port 13000
```

开发页面使用 `13000` 端口，稳定验收页面仍为 `3000`。开发完成后重新构建 Web
镜像，再从 `3000` 验证正式构建的行为。

#### 4. 浏览器显示 `ERR_CONNECTION_REFUSED`

先核对浏览器地址与实际监听端口。Compose 默认发布 `3000:3000`，因此访问
`127.0.0.1:13000` 会被拒绝，除非已经按上一节把宿主机前端启动在 `13000`。

```bash
docker compose ps -a
curl -I http://127.0.0.1:3000
curl -I http://127.0.0.1:13000
```

固定使用 `13000` 时，也可以将 Web 的 Compose 端口映射改为 `13000:3000`；不要
额外启动一个长期端口转发进程来掩盖配置不一致。

#### 5. API 和数据库健康，但登录提示“本地数据服务尚未就绪”

这是端口改变后最容易误判的问题。先使用正确的健康检查地址：

```bash
curl http://localhost:8000/health/ready
```

返回 `status`、`postgres`、`redis` 均为 `ok`，但 API 日志中的
`OPTIONS /api/v1/auth/login` 是 `400` 时，实际原因通常是 CORS，而不是数据库。
`/health` 并不是本项目的健康检查端点，返回 `404` 属于预期行为。

`CASEPILOT_WEB_ORIGIN` 必须包含浏览器实际使用的端口，并支持用逗号配置多个本地
入口：

```dotenv
CASEPILOT_WEB_ORIGIN=http://localhost:3000,http://localhost:13000
```

修改环境变量后，`docker compose restart` 不会重新读取它，必须重新创建 API
容器：

```bash
docker compose up -d --no-deps --force-recreate api
curl http://localhost:8000/health/ready
```

若 `web` 显示 `Exited (137)`，检查容器日志和 Docker 可用内存。正常状态见[检查服务](#检查服务)。

### 是否需要保存 Docker 镜像

普通本地开发和联网部署不需要执行 `docker save`。`compose.yaml`、Dockerfile、
依赖锁文件和环境变量模板才是可重复部署的来源；下次运行 Compose 会复用本机镜像
或重新构建。

还要注意：`docker save` 只保存镜像，不会保存 PostgreSQL、Redis、知识库文件或
命名卷，因此不能当作业务数据备份。需要备份数据时，应分别导出 PostgreSQL，并
备份对应命名卷。

仅在以下场景才建议保存镜像：

- 需要搬到无法联网或网络不稳定的机器；
- 需要归档一套已经验收过的精确镜像用于回滚或审计；
- 镜像构建成本很高，且目标机器无法访问原镜像仓库。

这时可使用 `docker save -o casepilot-images.tar <镜像名...>`，目标机器用
`docker load -i casepilot-images.tar` 导入。镜像归档通常很大，可能包含运行时
配置痕迹，不应提交到 Git，也不应替代数据库备份。

### 查看日志与停止服务

查看状态：

```bash
docker compose ps -a
docker compose logs -f web api agent workbench cleanup
```

Windows PowerShell 和 Bash 使用相同的 Docker Compose 命令。需要排查首次迁移或
依赖启动问题时执行：

```powershell
docker compose logs --tail=200 migrate postgres redis api agent workbench cleanup web
```

Windows 端口冲突可在 PowerShell 中检查：

```powershell
Get-NetTCPConnection -LocalPort 3000,8000,5432,6379 -ErrorAction SilentlyContinue
```

如果 `migrate` 不是 `Exited (0)`，先检查 `migrate` 和 `postgres` 日志，不要直接
执行带 `-v` 的清理命令。镜像下载失败时，先检查 Docker Desktop 的网络或代理
配置，再重新执行 `docker compose up --build -d`。

停止服务：

```bash
docker compose down
```

保留数据时不要添加 `-v`。以下命令会删除本项目的命名卷，包括 PostgreSQL、Redis、知识库和附件数据。

```bash
docker compose down -v
```

## 不使用 Docker 启动（Linux、macOS 或 WSL 2）

按[运行依赖](#运行依赖)准备环境，启动 PostgreSQL 和 Redis。以下命令使用 Bash，各终端都从仓库根目录运行。

### 1. 准备数据库

首次使用时，用有权创建角色和数据库的管理员账号登录 `psql`。已有用户和数据库可跳过这两条语句。

```sql
CREATE USER casepilot WITH PASSWORD 'casepilot-local';
CREATE DATABASE casepilot OWNER casepilot;
```

切换到目标库，由有权限的管理员启用扩展。安装 Python 的 `pgvector` 包后，数据库服务器仍需提供对应扩展。

```sql
\connect casepilot
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

### 2. 安装依赖

API 会导入 Agent 的共享模块，两个 Python 项目需一起安装。`[dev]` 额外安装 pytest、Ruff 等测试和检查工具，只运行服务时可去掉两处 `[dev]`。
已有虚拟环境时，先用 `.venv/bin/python --version` 核对版本。下面以新建 Python 3.13 环境为例。

如果 Node.js 附带 Corepack，可先执行 `corepack enable`，在仓库根目录用 `pnpm --version` 确认版本为 `11.9.0`。
Web 启动和构建都需要 `devDependencies` 中的 Vinext 和 Vite，请保留完整的 pnpm 安装。

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install -e 'apps/api[dev]' -e 'apps/agent[dev]'
pnpm install --frozen-lockfile
mkdir -p tmp/knowledge
```

### 3. 配置本机连接并迁移

在仓库根目录新建或编辑 `.env`，让迁移、API、两个 worker 和 beat 使用相同的本机地址和可写目录。
[示例配置](./.env.example) 中的 `postgres`、`redis` 是 Compose 服务名，本机运行时按下例修改。
后端进程优先读取已导出的环境变量，其次是 `.env.local`、`.env`。如有同名配置，请一并核对。

```dotenv
DATABASE_URL=postgresql+psycopg://casepilot:casepilot-local@127.0.0.1:5432/casepilot
REDIS_URL=redis://127.0.0.1:6379/0
CELERY_BROKER_URL=redis://127.0.0.1:6379/1
CELERY_RESULT_BACKEND=redis://127.0.0.1:6379/2
CASEPILOT_KNOWLEDGE_STORAGE_PATH=./tmp/knowledge
CASEPILOT_WEB_ORIGIN=http://localhost:3000
```

确认目标数据库后执行迁移。切回 Docker 时，请将连接地址和存储路径恢复为示例中的容器配置。

```bash
.venv/bin/alembic -c apps/api/alembic.ini upgrade head
```

### 4. 启动服务

在四个终端中分别运行下列命令，保持各进程运行。`pnpm dev:agent` 已带 `--beat`，同一套队列只启动一个调度器。`pnpm dev` 只启动 Web。

```bash
# 终端 1 · API
pnpm dev:api

# 终端 2 · Agent worker 和 beat
pnpm dev:agent

# 终端 3 · 工作台 worker
.venv/bin/celery -A casepilot_api.workbench_run_executor:app worker \
  --queues=workbench --hostname=workbench@%h --concurrency=2 --loglevel=INFO

# 终端 4 · Web
pnpm dev:web
```

访问 <http://localhost:8000/health/ready>，确认 `status`、`postgres` 和 `redis` 均为 `ok`。
打开 <http://localhost:3000>，用[验收账号](#验收账号)登录。默认 Mock 可直接完成[验收路径](#验收路径)。

如果页面能打开但任务一直排队，在仓库根目录执行以下命令。正常时 `celery@` 和 `workbench@` 两个节点均返回 `pong`。另在终端 2 检查 beat 是否启动、是否有定期派发任务的日志。

```bash
.venv/bin/celery -A casepilot_api.workbench_run_executor:app inspect ping -t 4
```

## 知识库、MCP 与 Skill 接入

| 目标 | 从哪里开始 | 验收方法 |
| --- | --- | --- |
| 用需求、规则和缺陷资料设计用例 | [空间知识库](#接入空间知识库) | 在对话中查到刚上传的需求编号和文件名 |
| 复用已入库的用例 | [用例知识库使用指南](./docs/case-knowledge/README.md#复用已有用例) | 在新对话查到目标用例，核对集合和修订 |
| 让 CasePilot 查询已有知识服务 | [接入外部知识库 MCP](#让-casepilot-查询外部知识库) | 预检命中合成条目，工作台能看到工具调用 |
| 让外部助手查询 CasePilot 或生成草稿 | [配置资产 MCP](#让外部客户端访问-casepilot) | 客户端能列出当前空间的用例集 |
| 在 Codex 中使用用例生成规范 | [安装生成 Skill](#使用用例生成-skill) | 给出一段需求，检查候选的步骤、预期和待确认项 |

### 选择对话工具

在[新对话](http://localhost:3000/workbench)或集合工作台输入框底部点击「工具」，逐项开启当前空间允许使用的工具。工具默认关闭，按钮上的数字表示已开启的数量。没有可用工具时菜单显示空状态。新对话菜单下方还能选择生成方式。查询正式用例、Playlist 和执行任务等内置功能无需开启扩展工具。

已注册的只读扩展按角色和当前操作范围显示。集合工具在进入集合后可用，勾选工具还需等待正式用例选择保存成功。开关跟随本次对话从新对话进入集合，刷新或新建对话后需重新开启。普通对话按开关提供扩展工具，工作流快捷操作使用各自的工具集。详见[只读工具注册](docs/enterprise-extensions.md#注册-agent-只读工具)。

### 接入空间知识库

1. 按上文启动服务。API、Agent 和工作台 worker 需能访问同一份 `CASEPILOT_KNOWLEDGE_STORAGE_PATH`。Compose 已挂载共享卷，本机部署请使用同一个可读写目录。索引由 Agent worker 执行，beat 负责派发任务。
2. 登录后确认当前空间，打开左侧书本图标 [空间知识库](http://localhost:3000/knowledge)。点击「选择资料」，选取 [支付需求样例](./apps/agent/tests/fixtures/blocking-payment-requirement.md)，填写来源名称，点击「上传并建立索引」。等待「已保存来源」显示「可检索」。
3. 在普通生成模式下，回到 [AI 新对话](http://localhost:3000/workbench)，点击「工具」并开启「搜索知识库」，发送「根据 REQ-PAY-001，重复提交同一业务标识时应保证什么？请说明资料出处。」本地 Mock 可用文件名和编号检查检索链路。实际规则请对照原文核实。

长期来源对空间成员共享。上传、版本维护、引用核对与常见问题见[用例知识库使用指南](./docs/case-knowledge/README.md)。查正式资产可直接使用「查空间资产」，无需打开知识库搜索。使用 Codex App Server 时，「搜索知识库」取决于下节的外部 MCP 配置和空间授权。

### 让 CasePilot 查询外部知识库

此流程用于 **CasePilot 工作台 → 外部检索服务**。先按 [Codex App Server 工作区](#启用-codex-app-server-工作区) 准备 CLI 和服务账号。API 与 `workbench` worker 需要相同的运行时和 Redis。把以下配置写入仓库根目录的 `.env.local`，或注入两个进程的服务端环境。用实际服务地址替换示例地址，空间 UUID 取自登录后 `GET /api/v1/auth/me` 返回的 `spaces[].id`。

```dotenv
CASEPILOT_WORKBENCH_AGENT_ENABLED=true
CASEPILOT_WORKBENCH_AGENT_RUNTIME=codex_app_server
CASEPILOT_CODEX_APP_SERVER_COMMAND=codex
CASEPILOT_CODEX_KNOWLEDGE_MCP_URL=https://knowledge.example.test/mcp
CASEPILOT_CODEX_KNOWLEDGE_MCP_TOOL=search_knowledge
CASEPILOT_CODEX_KNOWLEDGE_MCP_SPACE_IDS=00000000-0000-4000-8000-000000000001
CASEPILOT_CODEX_KNOWLEDGE_MCP_TIMEOUT_SECONDS=12
```

- 服务器需提供 Streamable HTTP MCP 端点。使用无账号、查询串和片段的 HTTPS 地址。仅开发环境的回环地址允许 HTTP。客户端直连，不跟随重定向。超时范围为 2–45 秒。
- 多个空间 UUID 用英文逗号分隔。需要 Bearer 鉴权时，由服务端密钥管理注入 `CASEPILOT_CODEX_KNOWLEDGE_MCP_TOKEN`。**所有获准空间共用同一端点和凭据**，外发工具参数只有查询词与条数。上游可检索的资料应对这些空间的成员全部开放。
- 重启 API 与工作台 worker。使用已装好 CLI 的 Compose 镜像时，更新环境配置后执行 `docker compose up -d --force-recreate api workbench`。个人 Codex 客户端的 MCP 配置不会自动加载进工作台。

**检索工具契约**见 [MCP 适配器](./apps/api/src/casepilot_api/codex_knowledge_mcp.py)。工作台工具名为 `search_internal_knowledge`，它调用上方指定的远端工具，参数形如 `{"query":"CASEPILOT-SYNTHETIC-READ","limit":4}`。查询词为 1–300 字。远端工具返回结果的 `structuredContent` 字段应具有以下结构。

```json
{
  "hits": [
    {
      "title": "CASEPILOT-SYNTHETIC-READ",
      "revision": "v1",
      "locator": "支付规则 / 幂等性",
      "excerpt": "相同业务标识的重复请求不得重复扣款。"
    }
  ]
}
```

只读取前 4 条，缺少任一非空字符串字段的条目会被跳过。无结果时返回 `{"hits":[]}`。仅返回文本无法通过校验。查询词会发往外部服务，请勿包含密钥、个人信息或整段对话。检索结果用于提示待核对的规则，不能直接作为正式用例的证据引用。

**验证接入**时，在授权语料中准备一个标题或摘要含 `CASEPILOT-SYNTHETIC-READ` 的测试条目。以下命令在仓库根目录执行，将 `SPACE_ID` 替换为一个获准的空间 ID。

```bash
SPACE_ID=00000000-0000-4000-8000-000000000001
PYTHONPATH="$PWD/apps/api/src:$PWD/apps/agent/src" .venv/bin/python \
  scripts/qa/codex_workbench_preflight.py --mcp-space "$SPACE_ID" --mcp-marker CASEPILOT-SYNTHETIC-READ
```

确认输出中 `synthetic_mcp_marker` 为 `verified`。默认不发起模型对话。再到该空间的集合工作台，关闭「先梳理需求」，打开「工具 → 搜索知识库」，发送「用 search_internal_knowledge 查询 CASEPILOT-SYNTHETIC-READ 一次，只回答是否命中，不生成用例」。展开执行事件，核对「查询内部知识库（MCP）」和返回状态。开关可用只表示配置和空间范围通过检查，实际命中需看预检和查询结果。[Context 构建](#在-context-中组织生成依据)也遵循本次发送时的知识库开关。

### 让外部客户端访问 CasePilot

此流程用于 **外部客户端 → 本地 stdio MCP 进程 → CasePilot 开放 API**。服务端无需启用 Codex App Server。

1. 登录目标空间，点击左下角带 **API** 标记的头像 →「开放接口」→「创建令牌」。默认只读，明文仅显示一次。通过客户端的密钥设置向 MCP 进程传入 `CASEPILOT_OPEN_TOKEN`。
2. 客户端机器安装 [Python 依赖](#2-安装依赖)。按 [MCP 客户端配置示例](./docs/open-api.md#配置-mcp-客户端) 指定 Python 解释器、模块与环境变量。以下命令展示从仓库根目录启动子进程的方式。远程地址使用 HTTPS，填 API 服务根地址，不附加 `/api/open/v1`。

   ```bash
   CASEPILOT_OPEN_API_URL=http://127.0.0.1:8000 PYTHONPATH="$PWD/apps/api/src" \
     .venv/bin/python -m casepilot_api.asset_mcp
   ```

3. 由 MCP 客户端启动进程。手动运行时进程会等待标准输入。调用 `query_space_catalog`，传入 `{"kind":"collections"}`，核对返回的集合名称。默认还提供 `get_case`、`get_playlist`、`get_task`。
4. 要发起生成，签发令牌时勾选「额外允许生成草稿」，同时为客户端进程设置 `CASEPILOT_MCP_ENABLE_GENERATION=true` 并重启。用 `start_case_generation` 提交需求，`get_generation_job` 查询，同一令牌用 `answer_generation_questions` 补答。结果仅随任务返回，生成接口不检索空间知识库，也不自动入库。

### 使用用例生成 Skill

新用例默认用英文撰写，中文提问也适用。要切换语言，请明确写出“用中文生成用例”等要求。标题、前置条件、操作和预期按[统一格式](./docs/test-case-generation-standard.md#用例结构)输出。步数由实际流程决定，每步简明描述一个操作，关键状态变化和独立检查点都要保留。口令和要求逐字核对的文案保留原文。

**分享给其他 Codex 用户**时，可以直接[下载两个 Skill 的安装包](./docs/downloads/casepilot-codex-skills.zip?raw=true)，按[安装说明和示例](./docs/codex-skills.md)选用原版生成 Skill 或[独立对话版](./apps/agent/skills/casepilot-case-workflow/SKILL.md)。独立对话版可根据提供的需求和已有用例比对覆盖范围、规划测试点、补充或改写候选。访问工作台数据仍需单独接入。

**在 CasePilot 服务内使用**时，Agents SDK 生成流程按阶段读取仓库内的 [SKILL.md](./apps/agent/skills/test-case-generation/SKILL.md)、[输出契约](./apps/agent/skills/test-case-generation/references/output-contract.md)和[质量检查项](./apps/agent/skills/test-case-generation/references/quality-gates.md)。工作台另有[内置流程指引](./apps/api/src/casepilot_api/workbench_skills/)用于复用、规划、生成与改写。常规部署无需在个人目录安装 Skill。

**在个人 Codex 中使用**时，在仓库根目录运行[安装脚本](./scripts/install_casepilot_skill.py)。脚本固定写入当前用户的 `~/.codex/skills/casepilot-test-case-generation`，再次运行会替换整个同名目录。若做过本地修改，先备份。脚本会拒绝替换符号链接。

```bash
.venv/bin/python scripts/install_casepilot_skill.py
```

在新的 Codex 对话中输入以下请求。验收时检查每条候选是否有可执行的操作和可观察的预期，以及资料未说明的规则是否列为待确认项。

> 使用 $casepilot-test-case-generation，依据 REQ-PAY-001 生成候选用例。相同业务标识重复提交不能重复扣款。请覆盖首次提交和重复提交，列出待确认项，不写入正式库。

Skill 提供生成规范，访问 CasePilot 数据还需单独连接上节的 MCP。两者都配置好后，可以要求助手「先查当前空间的支付用例，读取相关步骤，再用 $casepilot-test-case-generation 只补缺失场景，标明参考用例和版本」。

<details>
<summary>可选配置 · Codex 工作区的分阶段生成 Skill 包</summary>

部署方需自行提供 [加载器](./apps/agent/src/casepilot_agent/codex_voice_generation.py)要求的五份文件。在 API 和工作台 worker 上设置 `CASEPILOT_CODEX_VOICE_SKILL_ROOT` 为包含 `.agents` 的目录，开启 `CASEPILOT_CODEX_VOICE_PHASES_ENABLED=true`。每份文件路径为 `.agents/skills/<名称>/SKILL.md`，名称分别为 `context-builder`、`test-point-designer`、`test-case-generator`、`test-case-reviewer`、`context-maintainer`。

文件需为 UTF-8，每份最多 16 KiB，使用实际文件，前两行分别为 `---` 和 `name: <名称>`。更新后重启相关服务，运行[工作台预检](#开启工作台并预检)，确认 `configured_skill_bundle` 为 `verified`。没有完整包时保留默认关闭并留空根目录。个人安装脚本只复制用例生成 Skill。

</details>

## 可选模型配置

### 启用 Codex App Server 工作区

工作台 Agent 默认关闭，运行时默认为 `agents_sdk`。启用 Codex 后，API 和 `workbench` worker 按需启动本地 `codex app-server` 子进程，通过[标准输入输出](./apps/agent/src/casepilot_agent/codex_app_server.py)交换 JSON 消息。无需手动启动常驻服务或开放额外端口。

**即使通用 Agent 仍配置为 Mock，启用 Codex 后的工作台对话也可能调用真实模型并产生费用。**

#### 安装 CLI 并配置服务账号

在 Linux、macOS 或 WSL 2 上，用运行 CasePilot 的服务账号[安装 CLI](https://github.com/openai/codex#quickstart)并[登录 Codex](https://learn.chatgpt.com/docs/developer-commands#codex-login)。已有可用 CLI 时跳过第一行。使用自定义提供商时，按[模型与工具配置](#模型与工具配置)设置凭据。

```bash
npm install -g @openai/codex
export CODEX_HOME="$HOME/.casepilot/codex"
mkdir -p -m 700 "$CODEX_HOME"
codex --version
codex app-server --help
codex login
codex login status
```

**API、工作台 worker 和预检必须使用同一份 Codex 状态。** 本机运行时，在每个终端都执行上面的 `export CODEX_HOME=...`。仅写入 `.env.local` 无法将此变量传给 CLI。使用进程管理器时，将持久目录的绝对路径写入服务环境。

仓库未锁定 CLI 版本。[共享 Thread 的手动压缩](#在集合工作台续聊压缩和重建)已用 Codex CLI 0.177.4 验证。更换版本时请在隔离环境复测恢复和压缩。

#### 开启工作台并预检

在仓库根目录的 `.env.local` 中设置以下三项，或将它们注入 API 和工作台 worker 的环境。

```dotenv
CASEPILOT_WORKBENCH_AGENT_ENABLED=true
CASEPILOT_WORKBENCH_AGENT_RUNTIME=codex_app_server
CASEPILOT_CODEX_APP_SERVER_COMMAND=codex
```

`CASEPILOT_CODEX_APP_SERVER_COMMAND` 只填可执行文件名或绝对路径。[工作台运行时](./apps/api/src/casepilot_api/codex_workbench_runtime.py)会自动追加 `app-server` 和启动参数。不要填 `codex app-server`、带参数的命令或 URL。

**Docker 部署**时，`api` 和 `workbench` 共用 [API 镜像](./apps/api/Dockerfile)。需在镜像内安装适用于容器平台的 CLI，为两个服务挂载同一份持久化目录，并将 `CODEX_HOME` 设为容器内路径。宿主机的 CLI 和登录状态不会自动传入。凭据在运行时提供，避免写入镜像或仓库。修改镜像和挂载配置后重新构建并创建这两个容器。

完成[数据库迁移](#3-配置本机连接并迁移)并启动 Redis 后，在仓库根目录用服务账号运行[预检脚本](./scripts/qa/codex_workbench_preflight.py)。容器部署需在有脚本和相同运行配置的环境中执行，默认 API 镜像未复制 `scripts/qa`。

```bash
PYTHONPATH="$PWD/apps/api/src:$PWD/apps/agent/src" .venv/bin/python \
  scripts/qa/codex_workbench_preflight.py
```

| 检查项 | 预期结果与排查方向 |
| --- | --- |
| `codex_runtime_selected` | `verified`。失败时检查两个开关和环境变量优先级 |
| `app_server_initialize` | `verified`。失败时检查服务账号的 `PATH`、CLI 版本、启动命令和目录权限 |
| `postgres_migration`、`redis_ping` | 均为 `verified`。检查数据库迁移是否到达 `head`，以及 `REDIS_URL` 是否可达 |
| `configured_skill_bundle` | 默认 `phased_generation_disabled`。开启分阶段生成后应为 `verified` |
| `synthetic_model_reply` | 默认 `not_run`。在命令末尾加 `--model-smoke` 会向配置的模型发送一次测试请求，可能计费。成功时为 `verified` |
| `synthetic_mcp_marker` | 默认 `not_run`。接入外部知识库后按 [MCP 预检步骤](#让-casepilot-查询外部知识库)单独验证 |

重新启动 API 和 `workbench` worker，登录 [工作台](http://localhost:3000/workbench)。可从已登录的 `GET /api/v1/generation-models` 响应确认 `models[].provider` 为 `Codex App Server`。模型列表读取失败时仍会显示默认选项，实际推理能力请用 `--model-smoke` 验证。要关闭工作台 Agent，将 `CASEPILOT_WORKBENCH_AGENT_ENABLED` 改回 `false` 并重启这两个进程。

#### 模型与工具配置

| 可选配置 | 默认值与作用 |
| --- | --- |
| `CASEPILOT_CODEX_APP_SERVER_MODEL` | 留空沿用 CLI 默认模型，填写模型 ID 可覆盖默认值 |
| `CASEPILOT_CODEX_APP_SERVER_MODELS` | 留空时通过 `model/list` 发现模型，缓存约 5 分钟。手动指定时用英文逗号分隔模型 ID |
| `CASEPILOT_CODEX_APP_SERVER_TIMEOUT_SECONDS` | 默认 180 秒，取值大于 0 且不超过 900 秒 |
| `CASEPILOT_CODEX_IMAGE_ENABLED` | 默认 `false`。仅在所选模型支持视觉输入时开启[截图分析](#对话截图) |
| `CASEPILOT_CODEX_BATCH_REASONING_EFFORT` | 留空沿用模型设置。模型支持时可选 `low`、`medium` 或 `high`，只影响空集合新对话中指定 10–20 条的纯文字直接生成。附件、参考和分阶段任务沿用原设置 |
| `CASEPILOT_WORKBENCH_AGENT_MAX_TOOL_CALLS` | 每个执行阶段默认最多调用工具 64 次，可设为 1–64。被工具拒绝的请求也计数 |

使用火山方舟等自定义提供商时，先在服务专用的 `$CODEX_HOME/config.toml` 中配置
`model_provider`、对应的 `base_url` 和 `wire_api = "responses"`，确认该端点支持所需的工具调用。
将账号可访问的模型 ID 填入上面的模型列表，即可在对话框下方选择。切换模型 ID 不会切换提供商。
CasePilot 只向 CLI 子进程传递限定的环境变量。如果提供商使用 `env_key`，可将
`CASEPILOT_CODEX_APP_SERVER_COMMAND` 指向服务专用的启动脚本，由脚本读取密钥、设置所需变量并将所有参数传给 CLI。

#### 生成与改写

连续 4 次用相同参数读取相同结果或收到相同拒绝时，工作台会停止重复请求。读取不同用例或不同分页可以继续。模型超时和知识库检索仍有各自的限制。

在集合工作台输入「重新生成所有用例」。当前集合有 1–100 条正式用例，范围明确且没有待处理候选、附加资料或选择冲突时，Codex 只需读取编号、标题和本轮有效的整批引用 `source_batch`。服务端保留完整内容，准备改写前重新核对范围和版本。分页未读完、内容被截断或目标与已选范围冲突时，不提供整批引用。

批量文本改写最多 3 批并行。普通改写每批最多 20 条，整组重新生成每批最多 5 条。每组最多审阅 5 条，用原用例和实际字段差异核对用户要求及证据。审阅完成后分批返回预览，按确认顺序排列。整组重新生成时，仅改标题、空白或来源会触发修复。长标识由服务端映射为短编号，重复或缺失的编号只重试对应条目，禁止按返回位置猜测。范围外编号会中止任务。审阅请求失败时优先重试审阅，内容有问题时只修复对应条目一次。未通过的条目保留原内容并标记待完善，正式变更仍须人工确认。

通过火山方舟 Responses 使用 `doubao-seed-2.1-turbo` 时，整组重新生成和改写约束审阅关闭深度思考。该模型的短文本重新生成请求最多等待 45 秒，有具体修改意见的修复请求最多等待 90 秒。改写请求遇到部分超时时，失败批次最多两批并行重试一次。限流、连接错误、服务异常或整轮没有结果时，改为串行重试。网络错误信息不进入提示词。可分别查看 `rewrite.batch` 和 `rewrite.constraints_validated` 的耗时及用量。

普通工作台确认结构化测试说明后，默认每批生成 5 条、最多 4 批并行。只省略与结构化规划完全一致的重复展示内容。上述方舟模型在每条场景和目标都由用户明确给出、无图片、无需额外证据或复用的首轮小批次中也会关闭深度思考。推导场景、修复与单独发起的候选 AI 审阅保留原推理配置。详见[百条用例实测](docs/test-reports/case-batch-performance-2026-12-24.md)。

聊天输入框按 Enter 发送，Shift+Enter 换行。输入框上方的「用例工作流」按生成与查找、查缺口、审阅、执行分组。各组可以独立使用。
多步任务中，Agent 用 `outline_work` 声明的规划会显示在聊天里。工具和 Skill 调用按服务端事件更新，
刷新后可查看已保存的步骤和回执。规划仅记录意图，入库、创建清单和创建任务仍需用户确认。

1. 从用例集合打开工作区。可直接输入“查找现场发言和录音播放的已有用例。现场发言应提醒一次，录音回放不应提醒，分析覆盖缺口”。
2. 在「查缺口」核对已有步骤、判断理由和未确定的需求。「补充生成」仅接受缺失或部分覆盖的测试点。改变范围后请重新分析。
3. 也可选中用例，输入新场景并点「参考生成」。默认直接进入「用例审阅」。如需先调整测试点，生成前打开「先确认测试点」。新候选与原用例分开保存。
4. 在候选列表勾选「加入对话」。如果同时引用着原正式用例，可点「仅引用候选」缩小修改范围。在对话中说明要调整的字段，连续改写会更新同一候选的版本。采纳范围单独勾选，包括筛选隐藏的候选。可在「核对入库」查看步骤与预期，确认条数后再入库。
5. 用本次入库的用例创建 Playlist，确认顺序和版本。再预览并确认创建执行任务。任务初始为未执行，创建操作不会自动运行测试。
6. 对话中的两张卡片分别打开清单和任务。侧栏的「Playlist 管理」（`/playlists`）支持查找、编辑、排序和删除。已创建的任务保留自己的快照。

查看消息元数据中的 `workbench_agent.completion.codex_input_sizes` 可分别核对指令、输入、工具定义和工具返回的字节数。证据绑定、内容摘要校验和审批记录由服务端维护。模型按需读取相关片段，用短 ID 标注依据。

### 在集合工作台续聊、压缩和重建

打开「用例集合」中的工作台，已启用 Codex 的对话栏顶部显示「共享 Thread #1」、使用状态和「压缩」「新建」按钮。点击「新建」可查看恢复范围，选择「新建并切换」后，整个集合切换到下一个编号。新线程首次完成普通对话后，聊天记录会标出切换位置、编号和原因。刷新后仍能看到这条记录。

同一集合的成员共用普通对话的模型上下文，后续回复可能提到其他成员说过的话。各自的聊天记录、勾选、候选和审批仍按当前账号显示。涉及个人附件、私有工作成果或受限工具结果时，其他会话会从自己的授权资料另起 Thread。集合只保留一个当前 Thread，切换成员或授权范围可能触发重建。

| 操作 | 对模型上下文的影响 |
| --- | --- |
| 继续聊天 | 沿用原生 Thread，发送本轮请求、最新范围和版本。状态未变化时省略重复的用例清单。历史回执和证据必须重新核验。指定工作流、批量任务和后台续跑使用独立的工具权限。 |
| 压缩 | 保持 Thread 和集合版本，等待 Codex 完成压缩。较早的细节可能被概括，下一轮会补充工作台当前状态。压缩不会清除敏感内容。 |
| 新建 Thread | 确认后切换整个集合的版本。下次普通消息创建新 Thread，带入集合说明、当前选择和设计状态、当前会话最近 20 轮内仍有权使用的对话片段，以及最多 5 个近期有效附件的索引。保留工作台历史和业务数据。其他页面若版本过期，需核对草稿后手动重发。 |

附件按需读原文。最近 5 个文件是快捷索引，较早且仍获授权的附件也可按文件或关键词查询。例如可要求“核对需求文档末尾的例外规则，列出尚未核对的部分”。文本工具每次最多读 6 段，每段最多 480 字，每轮最多 16 个不同片段。长文可在下一轮按文档版本和位置续读。截图使用独立的图片检查工具。搜索命中和压缩摘要都不能证明整份资料已核对。

可以在普通聊天中要求“把测试点 TP-… 的预期改为 30 秒内只提醒一次”或“在 Context 的限制中增加单次上传不超过 5 MB”。Agent 先读取对应版本，生成待确认的测试设计或待发布的 Context。已开启 Context 时，生成新用例可以沿用本轮读取、已发布且范围匹配的完整版本。部分范围仍需在 Context 中明确确认。编辑测试计划不会直接修改正式用例。

服务专用的 `CODEX_HOME` 包含模型历史和工具输出，需限制访问并按业务要求清理。只恢复数据库不能恢复原生 Thread。手动压缩依赖 CLI 的 `thread/compact/start` 和实验性 `defer_environment_context`，版本说明见[安装 CLI 并配置服务账号](#安装-cli-并配置服务账号)。

<details>
<summary>用真实模型验收共享 Thread、附件与工作台</summary>

请使用隔离的数据库、Redis、文件目录和 Codex 状态目录。完成数据库迁移，启动已配置真实模型的
Codex App Server 工作台、API、附件处理进程和指向该 API 的 Web。验收需要允许注册测试账号。
使用同一主机名设置 `CASEPILOT_E2E_BASE_URL` 和 `CASEPILOT_E2E_API_URL`，分别指向 Web 和 API 根地址。
测试会创建账号和业务数据，发起计费模型请求。请勿连接日常使用的实例。

```bash
cd apps/web
export CASEPILOT_CODEX_REAL_ACCEPTANCE=1
pnpm exec playwright test e2e/codex-*-live.spec.ts --trace off --workers=1
```

这组测试覆盖直接生成和参考生成、多轮改写与采纳、覆盖补缺和手工任务、Context 和测试点修订、
压缩与重建、跨成员接续和个人附件隔离，以及重建后检索最近 5 个附件之外的资料。
另设 `CASEPILOT_CODEX_LONG_THREAD=1` 可加跑长对话，连续发送 21 个随机批次编号，
再重建并询问第 1、2、21 批，共增加 22 轮真实推理。可用 `-g "after 21 real turns"` 单独运行。

</details>

### 在 Context 中组织生成依据

升级已有环境时，在仓库根目录执行 `alembic -c apps/api/alembic.ini upgrade head`。
迁移 `20261223_0046` 提供会话版本和设计关联，`20261224_0047` 增加集合与 Codex Thread 的绑定。
集合的长期资料和当前会话的引用文件在右侧「Context」管理。输入框只保留待发附件。

| 方式 | 操作 |
| --- | --- |
| 需求生成 | 在输入框描述测试目标，选择「需求生成」。上传需求和截图后，关闭需求梳理时也可直接点「用附件生成」。 |
| 参考 Excel | 上传 XLSX 或 XLS，可同时上传本次需求。点「参考 Excel 生成」创建新候选，或开启需求梳理后点「用 Excel 构建上下文」。要导入原表时用「预览导入」。 |
| 参考已有资产 | 点击「查询已有资产」，在对话中选择检索结果，也可在用例列表勾选目标，再选择「参考已有资产」。 |

**工作台默认直接为简单需求生成候选用例。** 在 `/workbench` 发送需求，选择目标集合后点击「直接生成候选」。对话已绑定集合时可以直接发送。候选仍需审阅和采纳才会进入正式集合。

- 常规工作台的纯文字新需求可直接生成。带资料、复用、已有候选或正在修订的计划仍沿用测试说明流程。使用 Agents SDK 的审批流程保持不变。
- 打开「先确认测试点」，可以先调整测试设计或仅勾选需要的测试点。浏览器按账号和空间记住这一选择，切换开关不会提交已有计划。
- 在 Codex 工作台，如需先澄清需求，另行打开「先梳理需求」。核对需求后，根据「先确认测试点」的设置进入候选或测试设计。

如需指定条数，在「用例工作流 → 生成与找用例 → 本次新增」选 1–20 条，再点生成按钮。这里填的是新候选的数量。已有 2 条要补到 5 条，选择新增 3 条即可。选「自动」时按需求判断。普通聊天回车不带此设置。梳理需求时数量保留到确认需求并生成，成功后自动清空。资料不足时可补充需求或减少条数，不会把不符指定数量的批次写进候选列表。

在新建的空集合中，直接用文字生成 10–20 条时，可以把每个场景单独写一行，行首加唯一编号，如 A01、A02。编号个数与指定数量相同时，工作台可并行生成、按原顺序合并。首轮少返回了用例且能根据编号确定缺项时，Codex 会保留合格条目，只补生成缺失或未通过校验的条目一次。若同批仅换标题，前置、操作与预期相同，系统会列出重复位置，整批不保存。

审阅一批修改建议时，如果其中一条用例已被别人修订，可以先单独采纳仍与原版本一致的建议。提交中包含冲突用例时，该次提交不会写入。请刷新后核对最新内容，再决定是否重新改写冲突用例。

上传 Excel 后可点「参考 Excel 生成」来写新用例。需要把原表存入集合时再点「预览导入」，在预览窗口填写可选信息并确认。

在 `/workbench` 的 Codex 新对话中，选择「从需求新建」，打开「先梳理需求」，发送需求后确认目标集合。已进入集合时，打开对话区「先梳理需求」。开关随会话保存。需求生成、参考 Excel、参考已有资产都可以单独选择梳理深度。

**内部项目先说明背景。** 如果已经绑定内部项目，或在需求中明确说是内部工具，先用一两句话说明谁在使用、用它完成什么工作。可以一次说完，例如“这是供仓库审核员核对入库单的工具。请验证点击通过后，单据从待复核变成已复核。”已经说明背景时直接梳理具体需求。缺少背景时，标准档和深入档先单独问背景，这一轮计入追问额度。快速档保留原始需求，等你主动补充背景。

**外部项目可以参考模型知识。** 明确是外部项目或可识别的公开产品时，Agent 可以解释专业术语、常见流程和材料的用途，给出供选择的判定建议。右侧「模型知识 · 仅供参考」单独显示这些说明。实际通过标准以用户说明或适用资料为准。未绑定且无法判断的普通需求直接按已有信息梳理。

| 深度 | 什么时候追问 |
| --- | --- |
| 快速 | 不追问。按现有依据梳理，标明缺少判定标准的范围。 |
| 标准（默认） | 最多 3 轮，每轮最多 3 问。优先确认影响通过判定的分支、条件与对照基准。 |
| 深入 | 在模型调用额度内继续核实与需求相关的状态转换、失败恢复和组合风险。每轮最多 3 问。 |

1. 每个新会话独立开始。通常一次说明一个平台，例如 Android、Windows 或 Linux。要沿用已确认的需求，打开右侧「Context → 历史版本与差异」，在同账号、项目和集合内选择「沿用」。之后发布的新版不会覆盖当前选择。
2. Agent 先核对原文、用户补充和引用资料，再参考所选用例、Excel 和已开启且获授权的知识库。知识库结果仅提供线索。需要补充时，相关问题合并在一轮内发出。可以点选后编辑，也可以按编号分行回答，例如第一行填「1. 立即停止」，第二行填「2. 暂不确定」。自动检索和复核不占追问轮次。
3. 在「生成依据」逐项核对待测能力、输入、产物、验收对照和外部依赖。每条规则列出条件、触发、观察项和通过标准。点击来源可核对原文或补充记录，确认前可直接输入更正。此时尚未生成测试点或用例。
4. 核对后点「确认需求并生成候选」。开启「先确认测试点」时，点「确认需求并生成测试点」进入测试设计。追问期间，若已有可独立验证的规则，可在输入框为空时只确认已明确范围。缺口保留在当前版本中。所有规则都缺少依据时暂停生成。关闭 Context 后保留版本历史，本轮直接生成不使用旧版需求。

单次构建支持最多 32 项待测能力和 64 条规则。较大的需求建议按可独立验收的能力拆分。规则超过 3 条时，「生成依据」优先展示本轮问题和受影响的分支，点击各条摘要可查看细节与原始依据。

追问轮次和模型调用次数分别显示。三档均为每次构建最多 15 次模型调用。首次分析、每次独立截图识别、工具结果复核和回答后的复核各计一次。普通文件读取、知识库查询、录音转写和查看版本不计。刷新或重复提交不会重置。第 13 次起集中解决阻塞项，第 15 次结束并保留缺口。需要调整深度、变更资料或重新开始时，点击「重新构建」开启新额度。

开启 `CASEPILOT_CODEX_IMAGE_ENABLED` 后最多识别两张截图，补充时复用已读结果。截图用于核对可见名称、状态和数量，行为规则需要需求文档或用户说明。未读截图会在待补充区标明。

#### 语音输入

新对话和集合工作台的麦克风均支持点击录音、停止并转写、取消和编辑。最长 2 分钟、8 MB。转写结果追加到输入框，手动确认发送。未配置服务或转写失败时可继续输入文字。

ASR 默认使用 [Qwen/Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)。配置下方任一方式并重启 API。浏览器通过 HTTPS 或 localhost 访问并允许麦克风权限。Qwen 模式会在浏览器内把录音转换为 16 kHz 单声道 PCM16 WAV。CasePilot 不持久化原始录音。

<details>
<summary>配置本地 Qwen3-ASR 或远程转写服务</summary>

**本地 CPU**　在 API 所在的机器上编译 [qwen-asr](https://github.com/antirez/qwen-asr/tree/924694251d9e0f18e5d86bbd06aa3ab5f870002d)，macOS 使用 Accelerate，Linux 需 OpenBLAS。下例在独立目录构建，1.7B 权重约 4.7 GB。

```sh
git clone https://github.com/antirez/qwen-asr.git
cd qwen-asr
git checkout 924694251d9e0f18e5d86bbd06aa3ab5f870002d
make blas
bash download_model.sh --model large --dir model
pwd
```

在仓库根目录 `.env.local` 中设置 `CASEPILOT_QWEN_ASR_HOME` 为上一步输出的绝对路径。该目录应包含可执行文件 `qwen_asr`、子目录 `model/` 下的权重分片、`vocab.json` 和 `merges.txt`。如使用容器，需在容器内配置适用的程序和路径。音频经标准输入传递，每个 API 进程同时运行一次本地识别。设置本地目录后优先使用本地模型，失败时不会把录音转发到远程服务。

**远程服务**　清空 `CASEPILOT_QWEN_ASR_HOME`。使用[支持 Qwen3-ASR 的 vLLM](https://github.com/vllm-project/recipes/blob/main/Qwen/Qwen3-ASR.md) 时，可在安装了音频依赖的推理主机运行 `vllm serve Qwen/Qwen3-ASR-1.7B --host 127.0.0.1 --port 8091`。若服务与 API 共享回环网络，配置如下。

```dotenv
CASEPILOT_TRANSCRIPTION_URL=http://127.0.0.1:8091/v1/audio/transcriptions
CASEPILOT_TRANSCRIPTION_MODEL=Qwen/Qwen3-ASR-1.7B
```

跨机器访问使用完整 HTTPS 地址。服务端可配置 `CASEPILOT_TRANSCRIPTION_TOKEN` 作为 Bearer 令牌。上游接收 multipart 字段 `file`、`model`，返回 `{"text":"转写结果"}`。使用其他模型时按实际部署名修改 `CASEPILOT_TRANSCRIPTION_MODEL`。部署前请核对转写服务的音频留存设置。

[浏览器真模型验收](apps/web/e2e/dictation-live.spec.ts)使用隔离的 Web 和 API。设置 `CASEPILOT_E2E_BASE_URL`、`CASEPILOT_E2E_API_URL`，并把 `CASEPILOT_QWEN_ASR_TEST_WAV` 指向一段包含「打开音乐」的合成普通话 WAV 文件绝对路径。运行 `pnpm --dir apps/web exec playwright test e2e/dictation-live.spec.ts`。测试将该音频作为麦克风输入，检查转写和编辑，避免自动发送。

</details>

#### 验证 Context Build

示例需求为「参考 Excel 的用例格式，已开启主题提醒并配置『火车换乘』，现场说出该主题只提醒一次，也要测试音箱回放」。
若 Agent 询问回放规则，补充「只有外置音箱回放同一句话时不触发提醒」。核对两条规则后即可生成候选，或先确认测试点。
[Context Pack 浏览器测试](apps/web/e2e/context-pack.spec.ts)覆盖 Excel 引用、深度切换、会话复用、开关状态和模拟录音转写。
[真实模型回归](apps/web/e2e/context-live.spec.ts)使用合成的语音转写、Android 语音插话和单据复签需求，检查分组追问、材料角色、提前确认部分规则、平台传递、关闭 Context 的直接生成和测试设计确认。运行时使用隔离数据库、可调用真实模型的 Codex App Server 和未配置知识库 MCP 的测试空间，另设 `CASEPILOT_CONTEXT_LIVE=1`。该测试会发起真实模型请求。

<details>
<summary>用本地模拟模型复现示例</summary>

在隔离的测试数据库、Redis 和文件目录中按上文完成迁移。下面的
[测试服务](scripts/qa/codex_workbench_fixture.py) 只在本机接收预设场景的请求，
模拟规划、工具调用和模型回答。Codex App Server 仍会实际运行工作台工具。
请仅使用测试数据，避免在正常工作环境中启用该服务。

在仓库根目录运行 `python scripts/qa/codex_workbench_fixture.py`。在另一个终端设置以下环境，
让 API 和工作进程继承相同配置，再按上文启动服务。本场景不配置知识库 MCP，以便触发人工追问。

```bash
export CODEX_HOME="$(mktemp -d)"
cat > "$CODEX_HOME/config.toml" <<'TOML'
model_provider = "local_test"
model = "gpt-5.4"
check_for_update_on_startup = false
[model_providers.local_test]
name = "Offline synthetic Responses"
base_url = "http://127.0.0.1:55949/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
TOML
export CASEPILOT_WORKBENCH_AGENT_ENABLED=true
export CASEPILOT_WORKBENCH_AGENT_RUNTIME=codex_app_server
export CASEPILOT_CODEX_APP_SERVER_MODELS=gpt-5.4,gpt-5.3-codex
```

在安装了 Chrome 和 Web 依赖的终端执行以下命令。请让 Web 和 API 使用同一主机名。
若已有 Web 服务，可额外将 `CASEPILOT_E2E_BASE_URL` 指向其地址。

```bash
cd apps/web
export CASEPILOT_E2E_API_URL=http://localhost:8000
export CASEPILOT_CHAT_PLAN_FIXTURE=1
pnpm exec playwright test e2e/context-pack.spec.ts --output=../../output/context-playwright
```

运行结束后，在 `output/context-playwright` 的场景子目录查看输入表格、追问、上下文、
候选截图和 `example.json`。脚本还会关闭 Context Build 再验证一次直接生成。
测试完成后停止测试服务，退出设置临时 `CODEX_HOME` 的终端。

</details>

### 配置火山方舟模型

在仓库根目录新建或编辑已被 Git 忽略的 `.env.local`。只添加或更新下面的模型配置，
保留原有的数据库、队列和文件路径。这里的模型变量会覆盖 `.env` 中的同名值。
将密钥占位符替换为自己的方舟 Coding Plan API Key。

```dotenv
CASEPILOT_AI_MODE=real
CASEPILOT_AGENT_PROVIDER=openai_compatible
CASEPILOT_AGENT_PROVIDER_LABEL=火山方舟 Coding Plan
CASEPILOT_AGENT_BASE_URL=https://ark.cn-beijing.volces.com/api/coding/v3
CASEPILOT_AGENT_API_KEY=替换为你的服务端密钥

# 默认模型与工作台可选模型；逗号顺序就是下拉框显示顺序。
CASEPILOT_AGENT_MODEL=doubao-seed-2.0-lite
# 意图与范围解析；留空使用上面的默认模型。
CASEPILOT_AGENT_ROUTING_MODEL=
CASEPILOT_AGENT_ROUTING_TIMEOUT_SECONDS=45
CASEPILOT_AGENT_PRO_MODEL=deepseek-v4-pro
CASEPILOT_AGENT_LOCAL_MODEL=ark-code-latest
CASEPILOT_AGENT_MODELS=ark-code-latest,doubao-seed-2.0-lite,glm-5.2,kimi-k2.7-code,deepseek-v4-pro,deepseek-v4-flash,minimax-m3,minimax-m2.7,kimi-k2.6,doubao-seed-2.1-turbo

# 知识库向量模型；留空 CASEPILOT_EMBEDDING_API_KEY 时复用 Agent 密钥。
CASEPILOT_EMBEDDING_PROVIDER=openai_compatible
CASEPILOT_EMBEDDING_BASE_URL=https://ark.cn-beijing.volces.com/api/coding/v3
CASEPILOT_EMBEDDING_API_KEY=
CASEPILOT_EMBEDDING_MODEL=doubao-embedding-vision
CASEPILOT_EMBEDDING_DIMENSIONS=2048
CASEPILOT_EMBEDDING_TIMEOUT_SECONDS=60
CASEPILOT_EMBEDDING_FALLBACK_ENABLED=true
CASEPILOT_AGENT_TIMEOUT_SECONDS=120
# 用例批量生成/增强输出更长，单独给予更充足的响应时间。
CASEPILOT_AGENT_GENERATION_TIMEOUT_SECONDS=300
# 非默认模型在结构化生成阶段超过此时间后，立即切换默认模型。
CASEPILOT_AGENT_MODEL_FALLBACK_TIMEOUT_SECONDS=45
# 豆包等非 OpenAI Provider 默认关闭 OpenAI tracing。
CASEPILOT_AGENT_TRACING_ENABLED=false
```

模型变量的作用：

| 变量 | 作用 |
| --- | --- |
| `CASEPILOT_AGENT_MODELS` | 工作台模型下拉框的数据源和服务端允许列表，使用逗号分隔 |
| `CASEPILOT_AGENT_MODEL` | 默认模型，也是未指定或旧任务模型无法解析时的回退模型 |
| `CASEPILOT_AGENT_ROUTING_MODEL` | 意图与范围解析专用模型；留空使用默认模型。实际生成、改写和对改写要求的补充解释仍使用任务所选模型 |
| `CASEPILOT_AGENT_ROUTING_TIMEOUT_SECONDS` | 解析等待窗口，默认 45 秒且不超过通用超时；意图解析关闭 SDK 自动重试，范围纠错重试共用一个窗口。超时进入澄清，不执行写操作 |
| `CASEPILOT_AGENT_PRO_MODEL` | 兼容旧任务中的 `pro`、`test-design-pro` 模型别名 |
| `CASEPILOT_AGENT_LOCAL_MODEL` | 兼容旧任务中的 `local` 模型别名 |
| `CASEPILOT_AGENT_MODEL_FALLBACK_TIMEOUT_SECONDS` | 非默认模型在需求、功能点、测试点、用例与质量修复阶段的首选等待窗口；超时后切换默认模型 |
| `CASEPILOT_AGENT_PROVIDER_LABEL` | 工作台中显示的 Provider 名称 |
| `CASEPILOT_AGENT_TRACING_ENABLED` | 是否开启 Agents SDK tracing；非 OpenAI Provider 默认关闭 |
| `CASEPILOT_EMBEDDING_MODEL` | 知识库索引和语义检索使用的向量模型 |
| `CASEPILOT_EMBEDDING_DIMENSIONS` | 当前数据库和 Agent 固定使用 `2048` 维，向量模型需支持该维度 |

修改配置后重启 API、Agent、工作台 worker 和 beat。工作台会通过
`GET /api/v1/generation-models` 动态加载模型，无需重新构建 Web。

`openai_compatible` 仍使用上述 CasePilot 豆包/方舟 Base URL、密钥和模型名，
但 Chat 编排由 OpenAI Agents SDK 的 `OpenAIChatCompletionsModel` 执行；会话历史
继续以 CasePilot 数据库为唯一上下文源，不启用 SDK Session 的重复持久化。

Docker Compose 用户修改环境变量后，应重新创建相关容器；只执行
`docker compose restart` 不会应用新的环境变量：

```powershell
docker compose up -d --force-recreate api agent workbench cleanup
docker compose logs --tail=100 api agent workbench cleanup
```

若向量接口不可用且降级开关为 `true`，资料仍会标记为可检索，但界面会显示
“仅全文检索”。密钥只应配置在 API/Agent 服务端环境中，不要放入 Web 环境
或提交到仓库。

## API 概览

认证：

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `GET /api/v1/auth/me`
- `POST /api/v1/auth/logout`

用例集合：

- `GET /api/v1/spaces/{space_id}/collections`
- `POST /api/v1/spaces/{space_id}/collections`
- `PATCH /api/v1/collections/{collection_id}`
- `DELETE /api/v1/collections/{collection_id}`

用例：

- `GET /api/v1/collections/{collection_id}/test-cases`
- `POST /api/v1/collections/{collection_id}/test-cases`
- `GET /api/v1/test-cases/{case_id}`
- `PATCH /api/v1/test-cases/{case_id}`
- `DELETE /api/v1/test-cases/{case_id}`
- `POST /api/v1/test-cases/{case_id}/automation-cases/upload`：上传自动化用例绑定清单，字段和示例见 [接口文档](./docs/automation-case-binding-api.md)。

AI 生成：

- `POST /api/v1/generation-jobs`
- `GET /api/v1/generation-jobs/{job_id}`
- `GET /api/v1/generation-jobs/{job_id}/events`
- `POST /api/v1/generation-jobs/{job_id}/answers`
- `POST /api/v1/generation-jobs/{job_id}/retry`
- `POST /api/v1/test-cases/{case_id}/candidate-revisions`

空间知识库：

- `POST /api/v1/spaces/{space_id}/knowledge-sources`
- `GET /api/v1/spaces/{space_id}/knowledge-sources`
- `POST /api/v1/spaces/{space_id}/knowledge-documents`
- `POST /api/v1/knowledge-sources/{source_id}/reindex`
- `DELETE /api/v1/knowledge-sources/{source_id}`

执行：

- `GET /api/v1/spaces/{space_id}/test-cases?q={query}`
- `GET /api/v1/spaces/{space_id}/playlists`
- `POST /api/v1/spaces/{space_id}/playlists`
- `GET /api/v1/playlists/{playlist_id}`
- `PATCH /api/v1/playlists/{playlist_id}`
- `DELETE /api/v1/playlists/{playlist_id}`
- `POST /api/v1/spaces/{space_id}/execution-runs`
- `GET /api/v1/collections/{collection_id}/execution-runs`
- `POST /api/v1/collections/{collection_id}/execution-runs`
- `GET /api/v1/execution-runs/{run_id}`
- `PATCH /api/v1/execution-runs/{run_id}`
- `PATCH /api/v1/execution-records/{record_id}`

除注册、登录等认证入口外，上述站内接口使用登录会话，并按资源校验权限。外部应用使用个人 Bearer 令牌访问 [`/api/open/v1`](./docs/open-api.md)，可查询正式用例、用例集、Playlist 和执行任务，按权限生成草稿。

## 验收路径

1. 打开 <http://localhost:3000>。
2. 注册并登录，或在已启用示例数据的本地环境使用示例账号。
3. 需要本地知识检索时，在「空间知识库」上传需求并等待「可检索」，回到新对话开启「搜索知识库」。使用 Codex App Server 时先[配置外部 MCP](#让-casepilot-查询外部知识库)。
4. 从新对话发送生成需求，选择已有集合或输入新集合名，点击“确认并进入工作台”。
5. 若提示信息不足，在对话中补齐测试对象和成功标准。审阅规划，确认选择并生成候选。
6. 评审候选并点击“纳入正式集合”，刷新后确认对应集合可查到正式用例。
7. 选中一条正式用例，请求修改并核对差异。确认后验证版本递增，取消时验证原版本保持不变。
8. 从正式用例发起执行，记录步骤、结果、证据和缺陷引用。

历史版本的 Figma 节点和自动化结果见 [V1.0 发布记录](./docs/release-v1.0.0.md)。

## 本地验证

对话与工作区的日常回归清单见 [主线回归命令](./docs/upstream-development.md#可重复执行的主线回归)。

以下开发验证命令使用 Bash 语法，适用于 Linux、macOS 或 WSL 2。Windows
Docker Desktop 部署可先执行 `docker compose ps -a`，再按“验收路径”完成业务
验证。

后端测试需要两个 Python 项目的 `[dev]` 依赖。请使用独立的测试数据库、Redis 和文件目录，在仓库根目录执行。
下方将 pytest 的临时目录设在仓库内，避免 macOS 的系统临时路径触发[采样测试的文件路径检查](./scripts/qa/workbench_planning_quality_probe.py)。

```bash
.venv/bin/python -m pip check
.venv/bin/ruff check apps/api apps/agent
.venv/bin/alembic -c apps/api/alembic.ini upgrade head
.venv/bin/alembic -c apps/api/alembic.ini check
mkdir -p tmp
TMPDIR="$PWD/tmp" .venv/bin/python -m pytest -q apps/api/tests apps/agent/tests
```

前端检查与 CI 一致。`pnpm test:web` 包含生产构建和单元测试，单独验证构建可运行 `pnpm build:web`。

```bash
pnpm lint:web
pnpm typecheck:web
pnpm test:web
```

[Playwright](./apps/web/playwright.config.ts) 默认使用本机 Chrome，也可将 `CASEPILOT_E2E_CHROMIUM_PATH` 设为 Chromium 可执行文件的绝对路径。
首次运行先安装录屏用的 FFmpeg。启动 API、两个 worker 和 beat，启用示例账号和 Mock。
下面的命令会复用已启动的 Web，验证文档索引、候选生成和采纳。省略 `CASEPILOT_E2E_BASE_URL` 时，Playwright 可自行构建并启动 Web。

```bash
pnpm --dir apps/web exec playwright install ffmpeg
CASEPILOT_E2E_BASE_URL=http://localhost:3000 \
CASEPILOT_E2E_API_URL=http://localhost:8000 \
  pnpm --dir apps/web exec playwright test e2e/agent-knowledge-flow.spec.ts
```

要运行全部浏览器测试，去掉命令末尾的 `e2e/agent-knowledge-flow.spec.ts`。需要真实模型或特定配置的场景按各自的开关运行。

## 数据与安全说明

- 密码使用 PBKDF2-SHA256 和随机盐保存，不存储明文密码。
- 会话 Cookie 为 HttpOnly，默认有效期 7 天。
- 删除集合和用例采用软删除，避免直接破坏审计链路。
- 所有更新都会校验空间成员关系。
- 用例更新必须携带 `base_revision_id`，冲突时返回 `409`，防止覆盖他人修订。
- 示例账号只适用于本地验收，生产环境应禁用或替换自动示例账号。

## 许可证

[Apache License 2.0](./LICENSE)

### Excel 附件与离线转换

对话可上传 PDF、TXT、Markdown、DOCX、CSV、XLSX、XLS、PNG、JPEG、MP4、MOV 和 WebM。
启动 worker 和定时调度服务后，待上传文件处理完成即可单独发送或附带文字发送。
单独发送只保存附件消息。点击图片可放大，点击文档或视频可在「上传文件」中预览、下载。
新对话通过「工作区文件」弹窗预览。视频仅供播放，播放能力取决于浏览器和编码格式。
图片分析需按运行时配置[对话截图](#对话截图)。仅供预览的附件不会作为后续模型输入。
对话临时文件默认 7 天过期，单个文件默认上限 25 MiB。取消引用会保留已发送的附件记录。

Excel 预览最多展示 20 个工作表、每表 200 行、每行 52 列，内容过长时请下载原文件。
旧文件缺少表格预览数据时展示已提取的文本。知识库也支持两种 Excel 格式。Excel 使用
openpyxl / xlrd 提取原始数据，再通过 MarkItDown 0.1.8 的本地表格转换器生成 Markdown。
每个工作表按最多 40 个非空行分块，保留工作表名、原始行号和列字母；不做自动数字推断，
文本编号的前导零及 NA/NULL 字面量保留。公式优先读取已保存结果，XLSX 没有缓存结果时
保留公式文本，不执行计算。合并单元格仅保留原始锚点值，不复制到其他单元格；图片、
图表及 Excel 显示格式不在本次解析范围。

安装依赖后，Excel 原文转换本身不联网，不启用远程转换或插件。上传 `.xlsx` / `.xls`
后，在索引阶段使用已配置的 Agent 模型整理用例布局：支持自定义列名、纵向卡片、
合并标题及跨行用例。模型只返回单元格引用，程序按引用提取原文，保留工作表、行范围
和原用例编号；不自动补写缺失预期。解析和整理完成后，附件才变为可用。
模型引用不存在或为空的单元格时，最多重新核对一次；仍不合法的结果列为待核对。

发起参考、复用或改写时，资产确认面板展示识别结果、待核对行和来源预览；完整且
测试对象匹配的用例才可选择。模型超时、模拟模式或单批上下文超出预算时，保留标准
表格解析并明确提示降级；未明确识别的行不自动复用。原始文件仍可查看。
整理按每 40 个非空行处理，读取前后相邻批次作为上下文，每批最多 48,000 字符，
最多两批并行；超长跨批次用例和并排多用例可能需要人工核对。此流程针对新上传的
对话附件与知识库文件，旧文件需重新索引或上传。向量化和用例生成是否联网取决于模型配置，部署代码后需重启 worker。

### 直接导入 Excel 用例

在用例集合中点击「从 Excel 导入用例」，或在对话中上传用例表并点击待发送区的「预览导入」。新对话可以选择已有集合或新建集合。集合工作台导入到当前集合。核对预览并确认后才会写入，附件仍可用于发送消息。

支持不超过 10 MB 的 `.xlsx` 和 `.xls`，读取首个工作表，首行为表头，每行一条用例，最多 1000 条。可按下表准备文件，列顺序不限。

| 字段 | 常见表头 | 导入要求 |
| --- | --- | --- |
| 用例标题 | 用例标题、用例名称、Title、Test_Case_Name | 入库前需要有标题 |
| 操作步骤 | 操作步骤、测试步骤、Steps、Test Procedure | 入库前需要有具体操作 |
| 预期结果 | 预期结果、Expected Result、Validation、Test Validation、Vaildtion | 需要可核对的结果，不能只写「符合预期」 |
| 模块 | 模块、功能模块、所属模块、Module | 选填，用 `/` 表示脑图层级 |
| 其他 | 前置条件、用例描述、优先级、用例类型、标签、automation_info | 选填，优先级默认 P1，用例类型默认「功能」 |

**自定义表头或缺少模块时**，在预览窗口点「AI 识别与补齐」。对话附件未匹配标准表头时，点「识别『文件名』中的用例」打开同一窗口。标准表可直接导入。导入窗口仅在点击 AI 按钮后请求模型，对话附件原有的索引流程独立运行。

1. 先在本地读取已知列。模型接收最多 64 个未识别列的表头及每列最多 3 个非空样本，判断列的用途。预览会列出匹配关系，已知列有值时优先保留。
2. 每批向模型发送最多 40 行待补齐用例的相关字段和本表已有模块名。模型可以归纳标题和一至三级模块路径，例如 `账号/登录`。操作、预期和前置条件只能从本行用例描述中逐字提取。AI 建议带有标记，模块可以修改。点击「恢复原表」可放弃建议。
3. 核对预览后确认导入。用例详情的「Excel 导入原文」保留原表中有值的标题、描述、步骤、预期和 automation_info。AI 补齐内容只进入用例字段。导出时已编辑字段以当前修订为准。

当部分行缺项时，预览会列出原表行号和原因。点击「仅导入 … 条完整用例」可先保存合格行。点击「下载待补齐用例」可取得只含问题行的工作簿，第二张表列有原行号和原因。补齐第一张表后，单独导入这份文件即可。直接从集合导入时，请在确认前下载待补齐用例。对话附件还可点击「填写 AI 补齐指令」，核对并补充需求后再发送。

AI 识别使用 API 服务的 Agent 模型配置。仅当服务明确返回默认模型不受支持或不存在时，才尝试同一服务允许列表中的 `CASEPILOT_AGENT_LOCAL_MODEL`。模拟模式或识别失败时仍可按标准表头导入。超过文件大小或行数限制时请先拆分文件。

### 对话截图

对话附件支持 PNG/JPEG，可选择图片或在输入区粘贴剪贴板图片（Mac Command+V，Windows Ctrl+V）。图片上传后保留原图，不依赖 OCR。单次发送的图片总大小默认不超过 25 MiB，可通过 `CASEPILOT_AGENT_MAX_IMAGE_BYTES` 调整。

- **Codex App Server** 需设置 `CASEPILOT_CODEX_IMAGE_ENABLED=true` 并选择支持视觉的模型。[截图工具](./apps/api/src/casepilot_api/codex_image_evidence.py)按需在独立会话中分析图片，每轮最多读取 2 张，每张最多 8 MiB。
- **普通 Agent** 在 `CASEPILOT_AGENT_IMAGE_MODELS` 中用英文逗号列出已确认支持图片输入的模型 ID。示例配置包含 `doubao-seed-2.0-lite`，请按实际端点能力调整。

API 和对应的 worker 需使用相同配置，修改后重启。当前模型不支持图片时仍可上传，发送前须切换模型或移除图片。
