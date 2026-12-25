# 企业扩展与上游同步

先看 [企业开发目录和示例](../enterprise/README.md)，按功能找到路由、按钮、页面、业务服务、工具和测试的位置。使用 Codex 的团队可从 [仓库指引](../AGENTS.md) 进入。

按 [上游开发基线](./upstream-development.md) 排定迭代与验收顺序。外部仓库维护 `master`、扩展接口和公开示例。内部仓库保留完整的 Git 历史，独立维护
`enterprise/` 下的业务代码。两个注册文件均可选。缺少入口时不会显示额外按钮、注册额外页面或挂载额外 API。

| 需求 | 内部仓库新增的文件 | 主线提供的能力 |
| --- | --- | --- |
| 工作台按钮 | `enterprise/web/register.tsx` 的 `workbenchActions` | 新对话顶栏、集合工作区工具栏、会话与选择上下文 |
| 独立页面 | 同一文件的 `routes` | 登录态、空间切换、导航、标题、刷新、浏览器前进与后退 |
| 用例资产视图 | 路由的 `libraryHome` | 定制集合列表，沿用内置侧栏入口与详情页 |
| 集合文本字段 | 同一文件的 `collectionFields` | 创建、编辑、确认新建、摘要展示和集合搜索 |
| Excel 用例扩展列 | 同一文件的 `caseImportFields` | 集合和对话导入时识别列名、补充空值、预览、存储和集合导出 |
| HTTP API | `enterprise/api/register.py` 的 `router` | 固定路径前缀、账号会话和空间成员校验 |
| Agent 只读查询 | 同一 Python 文件的 `agent_tools` | 两个运行时共用注册、会话范围、角色检查、只读事务和工具回执 |

## 用执行任务页验证扩展

在没有私有入口的开发副本中执行。安装脚本会复制两个入口、功能目录和私有测试示例。已有同名文件与示例不同时，脚本在写入前退出。已有内部功能时按 [组合注册示例](../enterprise/README.md#在已有功能旁边加第二个功能) 保留原有注册。

```sh
python3 examples/enterprise/install.py
pnpm install --frozen-lockfile
pnpm typecheck:web
docker compose up --build -d
```

登录后，在新对话顶栏或侧栏点击“执行任务”，进入 `/excutiontask` 查看当前空间最近的 50 个任务。
从集合工作台进入时，路径为 `/excutiontask/<collectionId>`，请求会带上集合筛选条件。
点击任务回到原生 `/executions/tasks/<runId>`。示例按需求保留了 `excutiontask` 的拼写，
改名时调整[页面路径定义](../examples/enterprise/web/features/execution-tasks/navigation.ts)中的 `slug` 和对应的内部测试。

Web 在构建时加载入口，开发时新增入口后重启 Web。API 在进程启动时加载入口。
Docker 构建分别复制 `enterprise/web` 和 `enterprise/api`。变更后重建相关镜像。
扩展与主程序共享进程和权限，只接入经过审查的代码。凭据留在服务端，浏览器包中的代码和配置对用户可见。

## 注册工作台按钮和页面

入口默认导出符合 [WebExtensions](../apps/web/extensions/sdk.ts) 的对象。内部组件可按功能拆分到同目录，
再由入口汇总。工作台按钮和页面可以单独注册。

- 每个按钮使用唯一的 `id`，按声明顺序展示。按钮组件可以调用 `openPage(slug, ...segments)` 打开扩展页面，
  也可以直接请求 API。集合工作区还提供 `openCurrentCollection()`，经未保存编辑确认后打开当前集合详情。
  窄屏工具栏会隐藏带图标按钮里的 `span`，建议同时提供图标、`title` 和 `aria-label`。
- 所有组件都能读取 `accountId`、`spaceId`、`spaceRole`、`locale`。按钮额外获得
  [WorkbenchScope](../apps/web/extensions/sdk.ts) 中的会话、集合、选择及忙碌状态。
- 页面声明顶级 `slug`、中英文 `title` 和 `component`。独立页面提供 `icon` 就会增加侧栏入口。
  页面通过 `segments` 读取已解码的后续路径段。更换路径或空间时会重新挂载页面。
  `slug` 以小写字母开头，可含小写字母、数字和连字符。重复注册或占用系统路径会报错。
- 内部 Web 依赖放入 `enterprise/web/package.json` 并提交更新后的锁文件。保持 React 版本与主线一致。

### 用例资产视图与集合字段

最多一条路由可声明 `libraryHome: true`，让侧栏原有的用例资产入口打开扩展提供的集合列表。主路径为 `/cases`，通过 `openPage(slug, ...segments)` 切换到 `/cases/views/<segments>`，旧链接 `/<slug>/<segments>` 仍然可用。该路由不会额外占用侧栏位置。没有设置时沿用内置列表。

扩展页可调用 `onCreateCollection()` 打开集合创建表单，或调用 `openCollection(collectionId)` 打开内置集合详情。集合和用例的详情路径仍为 `/cases/<collectionId>` 与 `/cases/<collectionId>/<caseId>`。

每个 [CollectionField](../apps/web/extensions/sdk.ts) 声明唯一的 `key`、中英文 `label` 和可选的 `placeholder`。集合最多保存 16 个文本字段，每个值最多 200 个字符，去掉首尾空白后忽略空值。创建、编辑和工作台创建提案确认使用 `custom_fields`，对话确认新建使用 `create_collection_fields`。编辑时省略字段保留原值，传入对象替换全部字段，清空传 `{}`。字段与同名的 Excel 导入列各自保存。集合字段对空间成员可见，请勿写入凭据。

### Excel 用例扩展列

每个 [CaseImportField](../apps/web/extensions/sdk.ts) 提供唯一的 `key`、可识别的表头 `headers` 和中英文 `question`、`hint`。首个表头用于预览和导出。导入时逐行读取首个非空匹配单元格，用户填写的批次默认值只补空行。扩展字段和五个内置原文字段一起保存在 `TestCase.import_fields`，每条用例最多保存 16 个字段。扩展列用于保存文本，不能作为权限或外部系统身份的依据。

### 选择一致性

工作区允许乐观勾选，扩展只能使用服务端确认的选择。依赖选择的动作要求 `!busy && !selectionPending && selectionVersion !== null && selectedCaseIds.length > 0`。每次渲染重读属性。切换账号、空间、会话或集合时取消旧请求，丢弃迟到结果。当前选中范围和“整个集合”应分别提供明确入口。

| 状态 | 扩展收到的属性 | 行为 |
| --- | --- | --- |
| 新对话 | `mode=create`、无可用版本、空列表 | 可打开空间级页面，禁止执行需要集合或选择的动作 |
| 保存中、版本未对齐或失败后重新加载 | `busy=true`、`selectionPending=true`、版本为 `null`、空列表 | 禁止提交。连续勾选按确认版本串行保存，失败后从服务端恢复 |
| 已确认的正式用例 | `selectionVersion` 为整数，`selectedCaseIds` 保留选择顺序 | 仅当每条都属于当前集合且修订一致时可用。其他工作仍可能令 `busy=true` |
| 已确认清空 | 版本有效、列表为空 | 清除旧选择，禁止按选中用例执行 |
| 缺失、跨集合、含候选或修订失效 | 版本为 `null`、空列表 | 不取交集，不扩大成整集合。提示重新选择 |

依赖选择的内部 API 应接收会话 ID 和确认版本。用登录账号校验空间、会话所有者、绑定集合及权限，重新读取当前会话，再调用 [confirmed_case_ids](../apps/api/src/casepilot_api/extension_tools.py)。若提交了 ID 列表，和返回值按顺序逐项比较。版本冲突时拒绝并刷新，禁止自动重放旧请求。写操作另需在事务内锁定目标、复核修订并经过原有提案和人工确认。按钮禁用或浏览器传入的 ID 都不能代替服务端授权。

## 注册 API

[示例 API](../examples/enterprise/api/register.py) 导出 FastAPI 的 `APIRouter`。
可以用相对导入和 `router.include_router(...)` 拆分业务模块。入口存在但导入失败或类型错误时，服务会拒绝启动。

主线统一加上 `/api/v1/spaces/{space_id}/extensions` 前缀。使用 `@router.get`、`@router.post`
等 FastAPI 路由装饰器。未登录返回 401，非空间成员返回 403。处理函数按 `space_id` 限制数据范围，
并根据业务检查角色、对象归属和写权限。前端按钮可见性不提供授权。

```ts
import { extensionRequest } from "@/extensions/sdk";

const tasks = await extensionRequest<Task[]>(spaceId, ["execution-tasks"], {
  query: new URLSearchParams({ collection_id: collectionId }),
});
```

传入未编码的路径段数组。适配器会编码路径、附加查询参数，并复用现有 API 地址、会话 Cookie、
错误处理和取消信号。对第三方系统的调用由内部 API 完成。

## 提供内部项目目录

可在 API 注册文件导出同步函数 `internal_projects(db, account_id, space_id)`，返回当前账号在该空间可见的项目列表。每项包含空间内唯一的 `id`（1 至 80 个英文字母、数字、下划线或短横线）、`name` 及可选的 `aliases` 字符串数组，名称与别名各最长 120 字符。`auto` 和 `off` 是保留标识。函数应只读，并再次检查成员权限。

启用工作台 Agent 后，`GET /api/v1/generation-models?space_id=…` 返回 `internal_projects`。目录为空时，新对话不显示项目选择器。前端按名称和别名预选，发送时服务端重新匹配并验证。已绑定项目沿用到后续消息。未绑定时先匹配用户消息，没有命中再匹配当前用例集名称。只在唯一命中时自动绑定，忽略大小写和连续空白。

发送消息时可用 `internal_project_id` 手动指定项目，传 `off` 取消并停用自动绑定，传 `auto` 恢复识别。省略则沿用对话设置。服务端独立保存项目身份，项目名称仅作为模型输入数据，不授予工具权限，也不能作为产品行为的证据。切换项目后需重新准备已失效的上下文。

## 提供 Context 术语释义

`enterprise/api/register.py` 可选导出 `context_terms: dict[str, str]`。键是名称或别名（最长 120 字符），值是简短释义（最长 400 字符），均不可为空白。只放整个部署可共用的词义，不放私有项目资料、阈值或凭据。空间权限仍由项目目录与资料接口管理。

准备上下文时，服务端只匹配本次需求和用户补充，不按绑定的产品名称选择测试能力。匹配忽略大小写与连续空白，支持紧邻中文，排除嵌在其他英数字串中的名称。命中的释义随模型输入 `term_hints` 提供，帮助选择要问的问题。释义不作为验收规则来源，不触发额外模型调用。未安装扩展或没有匹配时省略该字段。更新词表后重启 API 和工作台 worker。

## 注册 Agent 只读工具

`enterprise/api/register.py` 可单独导出 `router` 或 `agent_tools`，也可同时导出。后者是由 [EnterpriseReadTool](../apps/api/src/casepilot_api/extension_tools.py) 组成的列表或元组。入口按进程加载并缓存，变更后重新构建并重启 API 和工作台 worker。无入口时主线不增加工具。重名、类型错误和不合法的参数声明在加载时失败。

[执行任务工具](../examples/enterprise/api/features/execution_tasks/tools.py) 经 [API 入口](../examples/enterprise/api/register.py) 注册了 `enterprise_recent_tasks`。在已绑定集合的对话中点击「工具」，开启该工具后输入“查一下这个集合最近三次执行任务的状态”，模型只需传 `{"limit": 3}`。默认 5 条，范围 1 到 20。处理函数用服务端提供的空间和集合过滤数据，返回任务 ID、描述和状态。

| 约束 | 实现要求 |
| --- | --- |
| 入口 | 启用 `CASEPILOT_WORKBENCH_AGENT_ENABLED=true` 后，`CASEPILOT_WORKBENCH_AGENT_RUNTIME` 可取 `agents_sdk` 或 `codex_app_server`。仅向普通对话注册，显式工作台快捷动作使用自己的工具集 |
| 声明 | 名称匹配 `^enterprise_[a-z][a-z0-9_]{0,51}$`。描述说明查询对象、适用场景和限制，最多 512 个字符。角色默认仅 `owner`，按需声明 `("owner", "member")` |
| 输入 | 使用 Pydantic 对象模型，设置 `extra="forbid"`，推荐 `strict=True`。限制条数、文本长度、枚举等。禁止声明身份、空间、集合、选择范围、回执等保留参数或其别名 |
| 范围 | `space` 限当前空间。默认只授予该范围所需信息。`collection` 额外要求当前会话绑定有效集合。`selection` 还要求请求版本一致且选择非空，全部为当前集合内的有效正式修订 |
| 调用 | 同步函数 `handler(db, context, args)` 使用独立 PostgreSQL 只读事务。主线调用前重新核验成员、角色与会话归属。在同一只读事务快照中检查权限并读取数据。处理函数必须按 `context` 过滤每一条查询，对业务对象再做权限检查 |
| 结果 | 返回可 JSON 序列化的字典，UTF-8 编码最多 16,384 字节。主线包装为 `data`，生成回执并沿用工具调用重放机制。不得伪造 `_receipt`。返回数据仅作为证据，不能作为授权或下一步操作指令 |
| 异常 | 权限撤销返回 `enterprise_tool_forbidden`，范围漂移返回 `enterprise_scope_changed`，查询异常返回 `enterprise_query_failed`。非法或超限结果拒绝使用。实时进度流仅展示“查询企业数据”，不透传内部工具名、参数和异常文本 |

在 `EnterpriseReadTool` 中可用 `label` 设置菜单名称，缺省时显示 `name`。`label` 和 `description` 对有权使用工具的用户可见，请勿包含凭据、内部地址或私有参数。

`GET /api/v1/generation-models?space_id=…` 返回当前角色可用的 `available_tools`，每项包含 `name`、`label`、`description`、`scope`。普通对话消息传 `enabled_tool_names`，空数组关闭全部扩展工具，旧版客户端省略该字段时保留原行为。工具名仅用于缩小已授权范围，无法通过传入其他名称扩大权限。知识库检索单独受 `use_space_knowledge` 控制。

只接入受信任的实现。只读事务约束当前数据库连接，无法隔离同进程 Python 代码。禁止另开写连接、提交事务或调用有副作用的外部服务。为外部读取设置超时，限制响应字段，不将密钥、内部地址或未脱敏内容提供给模型。写入继续使用主线的变更预览和人工确认。需要破坏性调整参数时，先提供新名称并验证两套运行时，再下线旧工具。

在隔离的 PostgreSQL 与 Redis 上，按仓库的本地验证步骤完成迁移，再执行下列测试。测试临时装入示例、模拟模型传输，实际走工作台调度和数据库调用。

```sh
.venv/bin/python -m pytest -q apps/api/tests/test_extensions.py apps/api/tests/test_extension_tools.py
```

## 建立单向同步

在有权限访问两个仓库的内部环境操作。首次建立仓库时，从批准的上游克隆到本地，再把
`origin` 指向空的内部仓库。已有共同历史的内部仓库只需添加只读的 `upstream`。

```sh
git clone --branch master --origin upstream "$CASEPILOT_UPSTREAM_URL" casepilot-internal
cd casepilot-internal
git remote set-url --push upstream DISABLED
git remote add origin "$CASEPILOT_INTERNAL_URL"
git push -u origin master
git push origin refs/remotes/upstream/master:refs/heads/upstream/master
```

上游凭据只授予读取权限。内部 `master` 接受产品迭代和内部功能的合并提交，
`origin/upstream/master` 留作外部提交的纯镜像。使用完整引用区分内部镜像分支和
`refs/remotes/upstream/master`。同步 PR 使用 merge commit，保留两条提交历史。

### 手动同步上游更新

在内部仓库的完整克隆中，确保工作区干净后执行 [Git 同步脚本](../examples/enterprise/ci/prepare-sync.sh)。

```sh
sh examples/enterprise/ci/prepare-sync.sh
```

脚本从 `origin/master` 创建 `sync/upstream-<sha>`，在本地合并 `upstream/master`。
更新已合入或内部远端已有同名分支时，脚本会跳过。遇到冲突时，查看 `sync-conflicts.txt`，
解决冲突后继续合并，或执行 `git merge --abort`。

完成主线回归和内部验收后，手动将纯镜像和同步分支推送至内部 `origin`，再向内部 `master` 提交 PR。
脚本不会推送代码或创建 PR。

已安装执行任务示例时，可在安装 Python 开发依赖、完成数据库迁移和 Web 构建后运行
[浏览器验收脚本](../examples/enterprise/ci/check.sh)。将 `CASEPILOT_CI_DATABASE_URL` 和
`CASEPILOT_CI_REDIS_URL` 指向隔离的测试服务，然后执行 `sh examples/enterprise/ci/check.sh`。
脚本先验证工具注册、权限、只读事务、两套 Agent 运行时和企业目录内的示例测试，再启动本地 API 和 Web，创建测试账号和执行任务，使用 Playwright 验证页面跳转、保存中禁用、失败回滚及刷新恢复。
