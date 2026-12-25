# 企业功能从这里开始

内部团队在仓库根目录的 `enterprise/` 开发。主线只自动加载两个可选入口，[Web 加载器](../apps/web/extensions/installed.ts) 读取 `enterprise/web/register.tsx`，[API 加载器](../apps/api/src/casepilot_api/extensions.py) 读取 `enterprise/api/register.py`。第一次自建功能时，只需创建本次业务需要的入口，可直接使用自己的模块名。已有入口就追加注册。**仅新建功能目录不会自动上线。**

## 工作台内部项目

在 `/workbench` 的新对话或集合工作台输入「为 Life Logger 设计测试」，项目下拉框会自动匹配。也可以输入 `LifeLogger`。发送后，对话会记住项目，后续消息无需重复项目名。可从下拉框手动选择、关闭绑定或恢复自动识别。项目目录没有单独的管理页面。

项目身份只用于提示模型区分内部产品与公开同名产品。实际功能和验收规则仍需从需求、资料或已有用例核实。

初次安装时，先完成主线数据库迁移，确认 `DATABASE_URL` 指向目标库。用有建表权限的账号从仓库根目录执行以下命令，将 `<空间 UUID>` 替换为目标空间编号。一次初始化多个空间可重复传入 `--space-id`。

```sh
PYTHONPATH=apps/api/src:apps/agent/src .venv/bin/python -m enterprise.api.features.internal_projects.install --space-id "<空间 UUID>"
```

[安装脚本](api/features/internal_projects/install.py) 在独立的 PostgreSQL 模式下创建 `casepilot_enterprise.internal_projects`。同一事务只为指定空间登记 `life-logger`，重复执行会保留已有记录和别名。新增空间需单独初始化。表未安装或空间未配置时，项目目录为空。API 和工作台 worker 使用独立数据库角色时，需授予其对应模式的 `USAGE` 和目录表的 `SELECT` 权限。

[API 注册](api/register.py) 导出 [internal_projects](api/features/internal_projects/service.py)。开启工作台 Agent 后，`GET /api/v1/generation-models?space_id=<空间 UUID>` 的 `internal_projects` 仅返回当前成员在该空间的项目。安装代码后重启 API 与工作台 worker，并重新构建 Web。可在隔离数据库上运行 `PYTHONPATH=apps/api/src:apps/agent/src .venv/bin/python -m pytest -q enterprise/tests/api/test_internal_projects.py` 验证安装、空间权限和接口。

### VoiceAI 需求梳理

在新对话或集合工作台开启 Context Build，输入需求。[术语表](api/features/internal_projects/context.py) 仅解释用户明确提到的缩写，如 SDZ 对应的说话人分段结果（每段的 speakerId、开始时间与结束时间）。不按产品名绑定流程。声源、声音用途、预期产物和判定口径由通用技能根据本次需求梳理。

词表经 [API 入口](api/register.py) 注册，在部署内共用，不能加入有空间权限限制的资料。变更后重启 API 和工作台 worker。运行 `PYTHONPATH=apps/api/src:apps/agent/src .venv/bin/python -m pytest -q enterprise/tests/api/test_voice_context_terms.py` 检查术语与别名匹配。

## 用例资产与 FR 关系

点击侧栏第三项叠层图标进入「用例资产」。`/cases` 默认显示「全部」，按最近更新时间倒序排列。FR 和 Other 分类可分别通过 `/cases/views/fr` 和 `/cases/views/other` 访问。旧书签 `/case-relations` 和 `/case-relations/other` 仍可打开相应分类。侧栏保留独立的 Playlist 和执行任务入口。

列表每行是一个用例集，空集合也会列出。在任一页签输入集合名、FR 编号、用例标题或编号，都会搜索当前空间下的全部分类。清空搜索后回到当前分类。用例数始终显示集合内的正式用例总数。更新时间取创建、集合编辑、现有用例加入及当前版本修订记录中的最新时间。点击整行进入 `/cases/<collectionId>`，点击具体用例进入 `/cases/<collectionId>/<caseId>`。「返回用例资产」回到进入集合前的页签。

在集合详情点「进入/继续工作区」后，可点工作区右上角的「返回用例集合」回到当前集合。若有未保存的用例编辑，离开前会提示确认。手机上先切到「结果与审阅」，再点左箭头。

「全部」首页显示最近从此列表打开的三个集合。本浏览器按账号和空间分别保存集合 ID，每次展示前向服务端重新查询。已删除或在当前空间无权查看的集合不会显示。

- **集合编号** 在「创建用例集合」或「编辑集合」中选填一个 FR 编号。也可在对话确认新建、确认创建提案或从 Excel 新建集合时填写。保存后可按编号搜索集合。集合内已有和后续加入的用例都会关联该编号，清空时仅解除这一来源的关联。
- **导入编号** Excel 识别 `FR number`、`FR`、`FR No.`、`FR ID` 和 `FR 编号` 列。在预览窗口补填的编号只用于空白行，和新建集合的编号分开保存。编号按文本保存，建议将长编号列设置为文本。
- **分类规则** 汇总该集合的编号、成员用例的导入编号、所属项目的 FR 目标和已关联 FR。任一来源有编号就归入 FR，重复编号只显示一次。其余集合归入 Other。共享用例不会带入其他集合的项目或集合编号。
- **接口** [Web 注册](web/register.tsx) 声明首页、旧书签和字段，[API 注册](api/register.py) 提供集合列表 `GET /api/v1/spaces/{space_id}/extensions/case-relations/collections`。集合列表可传 `tab=all`，省略时保留原有 `fr` 默认值。`collection_ids` 可重复传至多三个 ID。按用例查询的 `GET /api/v1/spaces/{space_id}/extensions/case-relations` 仍只支持 `fr` 和 `other`。两者只读取当前空间的本地关系。

升级已有数据库时，先在仓库根目录运行 `.venv/bin/alembic -c apps/api/alembic.ini upgrade head`，再重启 Web、API 和工作台 worker。迁移 `20261217_0044` 给旧集合设置空字段，保留原有项目和导入关联。

启动隔离的 Web 和 API 后，设置 `CASEPILOT_E2E_BASE_URL`、`CASEPILOT_E2E_API_URL`，在仓库根目录运行 `pnpm --dir apps/web exec playwright test --config ../../enterprise/web/tests`。浏览器验收会注册临时账号，并检查集合创建、关系查询、详情跳转、清空编号和 Playlist 入口。

## 我要改什么，文件放哪里

以“缺陷中心”为例。下表路径都相对仓库根目录。两个注册文件的位置固定，其余是内部开发建议，已有模块可以保留现有结构。点击示例链接可查看相同职责的可运行代码。

| 需求 | 内部文件 | 写什么 | 公开示例 |
| --- | --- | --- | --- |
| 添加页面路径、中文名、英文名 | `enterprise/web/features/defect-center/navigation.ts` | 定义 `slug = "defect-center"` 和 `title` | [路径与名称](../examples/enterprise/web/features/execution-tasks/navigation.ts) |
| 注册路由、侧栏菜单和按钮 | `enterprise/web/features/defect-center/index.ts` | 路由绑定页面，加 `icon` 可出现在侧栏。按钮绑定唯一 ID 和组件 | [功能声明](../examples/enterprise/web/features/execution-tasks/index.ts) |
| 加工作台按钮、决定点击行为 | `enterprise/web/features/defect-center/action.tsx` | 判断位置、权限提示、禁用条件，调用 `openPage` 或发起请求 | [工作台按钮](../examples/enterprise/web/features/execution-tasks/action.tsx) |
| 写页面、表格、筛选、详情 | `enterprise/web/features/defect-center/page.tsx` | 从 `segments` 读取路径参数，处理加载、失败与空数据 | [页面](../examples/enterprise/web/features/execution-tasks/page.tsx) |
| 请求企业接口 | `enterprise/web/features/defect-center/client.ts` | 通过 `@/extensions/sdk` 的 `extensionRequest` 发送请求 | [请求封装](../examples/enterprise/web/features/execution-tasks/client.ts) |
| 发布前端功能 | `enterprise/web/register.tsx` | 按需汇总 `routes`、`workbenchActions` | [Web 总入口](../examples/enterprise/web/register.tsx) |
| 定义 HTTP 路径和参数 | `enterprise/api/features/defect_center/routes.py` | 定义 `APIRouter`，校验参数，调用服务 | [HTTP 路由](../examples/enterprise/api/features/execution_tasks/routes.py) |
| 写企业规则、对象授权、数据查询 | `enterprise/api/features/defect_center/service.py` | 按空间、集合与角色限制数据，供 API 与 Agent 复用 | [业务服务](../examples/enterprise/api/features/execution_tasks/service.py) |
| 对接企业系统 | `enterprise/api/features/defect_center/client.py` | 按需封装服务端凭据、超时、字段映射和异常脱敏 | [接入边界](../docs/enterprise-extensions.md#注册-api) |
| 提供 Agent 只读查询 | `enterprise/api/features/defect_center/tools.py` | 声明 `EnterpriseReadTool`、参数、角色及范围，调用同一服务 | [工具](../examples/enterprise/api/features/execution_tasks/tools.py) |
| 发布后端功能 | `enterprise/api/features/defect_center/__init__.py` 和 `enterprise/api/register.py` | 按需导出并合并 `router`、`agent_tools` | [功能导出](../examples/enterprise/api/features/execution_tasks/__init__.py) · [API 总入口](../examples/enterprise/api/register.py) |
| 写私有测试 | `enterprise/web/tests/defect-center.test.ts`、`enterprise/tests/api/test_defect_center.py` | 验证实际注册、请求范围、登录与权限 | [Web 测试](../examples/enterprise/web/tests/execution-tasks.test.ts) · [API 测试](../examples/enterprise/tests/api/test_execution_tasks.py) |

## 从一个按钮追到业务逻辑

假设只在集合工作台展示「缺陷中心」。`action.tsx` 里对 `mode !== "workspace"` 或缺少集合的情况返回 `null`。点击时调用 `openPage("defect-center", collectionId)`。工作台目前提供新对话顶栏、集合工作区工具栏两个按钮位置。其他内置位置需要主线提供相应扩展点。

建议按钮使用图标和包在 `span` 内的文字，同时设置 `aria-label` 与 `title`。窄屏会收起图标旁的说明文字。纯文字按钮使用短名称，同时检查相邻按钮能否独立点击。

1. 浏览器进入 `/defect-center/<collectionId>`。页面从 `segments[0]` 取得集合。如果也注册了侧栏入口，直接访问 `/defect-center` 时要处理集合缺省的情况。
2. `client.ts` 调用 `extensionRequest(spaceId, ["defects"], { query, signal })`，其中 `query` 为带 `collection_id` 的 `URLSearchParams`。切换空间或页面时取消旧请求。
3. 后端在 `routes.py` 声明 `@router.get("/defects")`。主线自动加前缀，完整地址为 `GET /api/v1/spaces/{space_id}/extensions/defects`。
4. `service.py` 在已授权空间内核对集合和业务权限，再读数据库或调用 `client.py`。若需要对话查询，`tools.py` 从服务端 `ToolContext` 获取范围后调用同一服务。**网页路由、HTTP 路径和 Agent 工具名各自独立。**

只加按钮就只注册按钮。只提供页面时可省略按钮，去掉路由的 `icon` 可隐藏侧栏入口。只提供后端工具时可只导出 `agent_tools`。若动作依赖勾选的用例，遵循 [选择一致性约束](../docs/enterprise-extensions.md#选择一致性)，避免把空选择理解为全量。

## 在已有功能旁边加第二个功能

以下示例假定已安装「执行任务」，新模块导出了 `defectCenter`、`defect_center.router` 和 `defect_center.agent_tools`。实际开发时保留内部仓库的原有注册项，只添加需要的部分。

`enterprise/web/register.tsx`

```tsx
import type { WebExtensions } from "@/extensions/sdk";
import { executionTasks } from "./features/execution-tasks";
import { defectCenter } from "./features/defect-center";

export default {
  workbenchActions: [executionTasks.action, defectCenter.action],
  routes: [executionTasks.route, defectCenter.route],
} satisfies WebExtensions;
```

`enterprise/api/register.py`

```python
from fastapi import APIRouter
from .features import defect_center, execution_tasks

router = APIRouter()
router.include_router(execution_tasks.router)
router.include_router(defect_center.router)
agent_tools = (*execution_tasks.agent_tools, *defect_center.agent_tools)
```

## 用 Codex 开发

在内部仓库根目录打开 Codex。[根目录指引](../AGENTS.md) 指向 [企业开发约定](AGENTS.md)。可以直接复制下面这段需求，把功能名称、数据源和权限替换成实际业务。

> 按仓库 AGENTS.md 和 enterprise/README.md，在内部版新增「缺陷中心」。仅在集合工作台显示按钮，点击进入 /defect-center/<collectionId>，显示当前集合未关闭的缺陷。复用现有企业数据源，并让 Agent 可只读查询同一数据。先检查现有注册项，再实现需要的功能文件，保留其他模块。若缺少真实接口，指出需要补充的契约，使用隔离测试数据验证可运行部分。完成后列出文件、URL、按钮位置和测试结果。

## 验证与交付

- 首次体验可在独立副本运行 `python3 examples/enterprise/install.py`，它会复制公开「执行任务」示例及测试。加 `web` 或 `api` 只装对应部分。发现同名但内容不同的文件会在写入前退出。已有企业入口时按上面的组合示例手动接入即可。
- 浏览器入口变更后重启 Web 开发进程，发布时重建 Web。后端变更后重启 API 与工作台 worker。使用 Docker 时重建对应镜像。Web 依赖放在 `enterprise/web/package.json`，使用工作区锁文件。
- 已安装示例的副本可在仓库根目录执行下列命令。使用隔离的数据库和 Redis。开发新功能时将测试文件替换成相应的企业测试。

```sh
pnpm typecheck:web
pnpm --dir apps/web exec tsx --test ../../enterprise/web/tests/execution-tasks.test.ts
.venv/bin/python -m pytest -q enterprise/tests/api/test_execution_tasks.py
```

验收时从工作台点击、直接访问 URL、刷新和切换空间，验证可见数据、未登录拒绝、无权限拒绝以及原功能仍然可用。示例端到端命令和上游合并流程见 [企业扩展与上游同步](../docs/enterprise-extensions.md)。私有业务代码和测试仅进入内部仓库。
