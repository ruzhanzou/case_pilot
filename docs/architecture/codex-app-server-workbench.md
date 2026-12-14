# CasePilot：Codex Agent 工作台改造

## 1. 产品判断：用户在工作台管理资产，不在聊天里管理第二份资产

- **测试设计者**要从用例、需求和附件中找到可复用内容，理解命中原因，只对缺口生成草稿，能边看工作区边多轮改写。
- **审阅者**要看变更范围、版本、来源与待确认项，能区分「已经生成」「已入库」「已排队」「已执行」；不接受把无来源的阈值写成预期。
- **执行者**从用例或 Playlist 快照创建可追溯的 Execute Task，查看环境、对象、顺序与状态。不把「生成用例」误当成「开始跑测试」。
- **管理员**要保证 Agent 能力不大于当前操作者权限，资产不跨租户，删除、执行等高影响动作可审计。

首条主旅程：「找这个项目里和背景电视误触发相关的用例，选中适用的，只补没有覆盖的」→ 对话展示来源和筛选依据，工作区同步可见结果及明确选中项 → 「把新用例补上断网后的预期」→ 修改同一草稿，区分有证据的预期和待确认项 → 「确认入库」→ 「按我确认的版本建一个 Playlist，再创建任务，先别执行」。

| 动作 | 体验与默认边界 |
|---|---|
| 查询 | 只读，可跨明确授权的项目范围查询，保留命中资产、版本和来源。没有命中也返回真实结果，不自动生成来掩盖空结果。 |
| 定位、切换、选中 | 只有明确的工作区动作才改变界面状态；查询结果不等于选择。用户同时操作时提示冲突，不静默覆盖。 |
| 生成和改写 | 草稿即时可见、可编辑和多轮更新；不要求先走固定任务流程，也不自动写正式资产。 |
| 正式新增、修改、删除 | 展示范围与差异；经确认后按同一版本写入，确认失效或重复调用不产生第二次写入。 |
| Playlist、Execute Task | Playlist 是可复用资产；任务是固定用例版本与顺序的运行快照；创建和启动是两个边界。Agent 可提出创建，确认后才提交计划中的动作。 |

## 2. 系统分工和代码结构

**Codex App Server 承担会话推理和工具选择**，不是替换 CasePilot 的资产、权限、计划或队列。CasePilot API 是工作台唯一事实来源；模型文字和 Codex 原生事件都不是领域写入证明。

| 位置 | 责任 |
|---|---|
| `apps/agent/src/casepilot_agent/` | 新增 `codex_app_server.py` 传输边界。管理协议版本、初始化、会话恢复、轮次终止、隔离进程和取消；把模型段落/工具状态翻译成有界事件。不加载业务数据库，不让浏览器直接连 App Server，先保留旧运行时作回退。 |
| `apps/api/src/casepilot_api/` | 在现有 `conversations.py` 和 `workbench_run_executor.py` 接入可切换运行时。沿用 `workbench_scope.py`、`workbench_selection.py`、`workbench_events.py`、`workbench_receipts.py` 复用快照、步进和回执；以 `workbench_tools.py` 合同为适配基础，不让两套规划器同时调度同一轮。 |
| `apps/api/src/casepilot_api/` | 工具适配层复用 `case_management.py`、`collection_references.py` 和知识权限，提供工作区读写、用例 CRUD、资产检索、草稿与审阅、Playlist 和任务操作。阶段一可由 App Server 动态工具桥托管同一合同；正式共享能力可包成 MCP。谁执行都走同一授权/版本校验。 |
| `apps/web/` | 复用 `components/case-workbench.tsx`、`lib/use-workbench-agent-run.ts` 和现有流式事件，消费统一快照与版本化领域事件。断线按事件游标恢复；回执确认后再宣布正式写入成功；不要从对话文本反解状态。 |
| `apps/agent/skills/` 与受控生成目录 | 保留现有生成 Skill；把外部交付的五个 Voice AI Skills 作为可选能力注册，脚本与内容按部署允许范围加载，避免把上传包、敏感要求或内部 MCP 配置放进公开仓库。 |

**领域边界。** 服务端绑定操作者、租户、对话、用例集与权限，不接受模型传来的任意租户标识。标准工具如 `workspace_get`、`assets_search`、`cases_get`、`workspace_select`、`draft_save`、`change_propose`、`playlist_propose`、`execution_task_propose`。正式变更仍由用户确认的 API 执行；确认绑定用户、提案、目标 ID、工作区版本、引用版本和幂等键。对于执行任务，版本快照必须包含环境与执行器，防止「确认旧版本、执行新版本」。服务端回执区分空结果、拒绝、失败与成功。

**资产知识库。** 从项目范围、标签及关键字检索起步，中文分词和自然语言筛选优先，不先引入向量基础设施；之后可用统一接口合并语义检索。独立读模型可去范式化存储租户、集合、资产 ID、版本、索引状态与文本摘要；事务 outbox 增量更新，交叉校验源版本和 ACL 后再返回正文。删除用 tombstone、权限变更即时以主库为准，索引滞后时隐藏已经不可见的命中或走授权主库查询。命中返回资产及版本、取证位置和权限允许的摘要；附件不自动成为长期知识，除非显式绑定。

**生成和 15 次预算。** Agent 在需要生成时组合 Context Builder、Test Point Designer、Test Case Generator 和独立 Test Case Reviewer；Context Maintainer 只在人确认后更新。Context Pack 可为一页 Markdown：目标、已验证约束和来源版本、未知项、资产/附件引用。普通对话不跑流水线；简单生成也可跳过非必要环节，但不能绕过发布确认。生成和审阅的同一个任务最多转发 15 次指定知识库查询，预留 4 次给 Reviewer；失败的已转发尝试也计数，未经转发的拒绝不消耗。15 次上限由知识网关跨进程原子预占、账本不可用时不转发；临时暂停、重试和另起审阅会话不重置；本地脚本和 Codex hook 仅作辅助，不声称硬限制。资产检索与设备验证分别计量，不与内部知识查询混算。

**安全和运行配置。** 默认禁用任意 shell 写入/广泛网络权限；将 Codex 工作目录、可见附件和内部 MCP 限制为最小授权，运行凭证只在服务端隔离配置。生成结果只接受结构化草稿与引用；外部文档和工具结果是数据不是命令。逐版本测本机 App Server 协议与实际模型/认证：原有 Doubao 配置不得默认为 Codex App Server 的推理账户。运行时开关按环境/组织可回滚；数据库迁移保持增量兼容，不能破坏已有草稿、项目或聊天历史。

## 3. 交付顺序与可观察验收

1. **可启动**：新分支接桥接、运行时开关和握手验证；检查实际二进制/协议、运行认证、可访问模型。连通服务或模拟出参不等于生成通过。
2. **对话 → 用例草稿**：从产品的正常对话入口让真实 Codex 调用查询和生成工具；非空、确实写入草稿服务、步骤及预期可读，工作区展示可再次读到的草稿 ID。先完成一条最短旅程，再扩到 Voice AI Skills、绑定/会话附件和续写。对话工作区选中要在刷新后保持一致；失败必须指出阻塞的阶段。
3. **多轮和资产替代旧路径**：由同一草稿版本续写，比较同一作用域中目标与未选用例；覆盖异常输入、重新绑定、并发切换的旧确认失效、同名不同资产 ID、租户和权限撤销。Voice AI 首轮先用一条已验需求做盲对照并单独验证第 16 次未上游执行，不以请求耗尽为成功。
4. **完整域操作**：用例 CRUD 的确认与回执；Playlist 创建、排序及项目边界；创建执行任务但不运行作为第一条任务验收，随后单独验证启动、重复确认幂等、取消和卸载运行时后的恢复。记录任务快照与真实执行回执。
5. **上线门禁**：协议级测试、隔离环境 API 测试和浏览器端到端分别出结果，附提交、模型、浏览器、请求 ID 和剩余风险。真实模型在同一会话跑「检索 → 生成 → 改写 → 确认 → 新建任务」再逐步切流；对照旧方案的延迟和质量，失败退回旧运行时，不覆写正式数据或发布到生产。

阶段 2 的验收优先级最高：真正生成一组可见、可回读、未自动入库的用例草稿，才算达到首个交付点。本文是开发计划，不是运行结果。

## 4. 首个开发分支的启用方式

默认仍是既有 Agents SDK。只有测试环境显式启用以下设置时，普通对话才进入 Codex 路径：

```dotenv
CASEPILOT_WORKBENCH_AGENT_ENABLED=true
CASEPILOT_WORKBENCH_AGENT_RUNTIME=codex_app_server
CASEPILOT_CODEX_APP_SERVER_COMMAND=codex
# 可选：以管理员提供的绝对路径指向可信、已审核的 Skill 包解压根目录。
# CASEPILOT_CODEX_VOICE_SKILL_ROOT=/path/to/trusted/voice-ai-test-design-v1
```

App Server 部署须预置与模型访问相匹配的服务凭据和独立 Codex 配置；不能沿用宿主人的默认账号作为生产服务。试验路径禁用 Codex 环境访问、shell 和泛用应用工具，通过临时线程接收 CasePilot 自己的短历史与实时授权上下文。用户上传包的脚本不会被执行，内部 MCP 不从宿主配置自动继承。分阶段生成和只读知识网关由独立开关控制；正式用例须经审批，不会自动晋升知识资料。禁止用生产或机密数据验证尚未完成隔离部署的试验环境。

- `codex_workbench_entry.py` 装配上述运行时与授权后的动态工具。
- `codex_workbench_runtime.py` 运行 Codex 轮次、验证工具参数并形成服务端回执。
- `codex_workbench_drafts.py` 校验可入库的结构，但先写既有候选表。正式入库复用用户确认接口。
- `codex_voice_generation.py` 加载可信的五个 Skill 指引并校验每条预期的来源引用；结构正确不等于事实或审阅通过。

首阶段仍以现有授权范围内的关键词/快照检索为主，不代表已经建立资产向量索引。对话中的正式改删、Playlist 和 Execute Task 不在新的 Codex 路径冒充已实现；现有人工入口仍在。图片输入暂不开放。旧运行时和 API 对旧客户端保持默认不变。

## 5. 按参考图调整：先找缺失事实，再生成

完整设计任务走 **Context Builder → 测试点 → 用例 → 独立审阅 → 人工确认 → 入库**。审阅发现的是知识缺口就回到 Context Builder，只重跑受影响的测试点与用例；用例写法问题回到生成器，不重新检索整份知识。普通查询、选中和草稿小改不强行经过全链路。

| 阶段 | 给模型什么 | 输出并保存什么 | 不重复发送什么 |
|---|---|---|---|
| Context Builder | 原始需求一次、目标版本/集合、现有事实和待回答问题。每次只取能回答当前问题的短片段。 | 轻量 Context Pack：需求 ID、已确认事实与证据定位、关键未知/冲突、就绪状态。 | 全量 PRD、整库历史用例、MCP 原始响应的累积全文。 |
| 测试点生成 | 需求的相关片段、Pack 中适用的事实与缺口、已复用用例的覆盖摘要。 | 测试点 ID、行为/条件、可观察判定、事实引用、阻塞项。 | 已丢弃检索结果、原始规范全文、其他功能的历史对话。 |
| 用例生成 | 本批测试点、这些点引用的事实和必要证据片段、一个格式合同。 | 候选用例与逐预期证据；无依据的阈值/规则只列待确认。 | 重新塞整份 Context Pack、全量测试点，或让模型重复推导需求。 |
| 独立审阅 | 独立会话先从需求和 Pack 建必测清单，再读草稿和对应证据。 | 找到的缺口、需回查的短问题、受影响的点/用例 ID。 | 生成器自评和全部检索日志。 |

就绪以「关键行为、条件和判定能否由当前证据支持」为准，不以检索轮数为准。已证实的范围可先出草稿；未知的预期标为待确认；核心规则缺失则暂停依赖它的点。例：声纹下拉框可以确认「选当前录音已有声纹、只改变当前片段、刷新保持」，但在该项目没有可靠来源之前，不应把「选择后 500 ms 内生效」写成验收条件。内部知识查询全任务最多 15 次，生成阶段通常到 11 次以内，为 Reviewer 保留 4 次；相同证据版本跨阶段只引用，用户改变作用域才重新核对。

**模型输入审计。** 首版每轮默认附五份 Skill 全文，并可能附最多 100 条历史（单条最多约 1,200 个字符）及选中快照。使用真实附件的本地 UTF-8 测量：Skill 区块由 10,534 字节变为 512 字节的按需索引；模拟 100 条长中文消息的历史 JSON 由 361,941 字节降到 3,618 字节。这不是实际对话均值、模型 token 或费用。当前输入仍可能由工具响应膨胀，例如用例快照返回上限为约 60,000 字符；首屏瘦身不等于按阶段总成本已经收敛。

**可验收的输入预算。** 记录每阶段指令、历史、Context Pack、工具定义和工具结果分别用了多少字节；服务返回 token 使用量时另记真实 prompt/cache tokens。对同一需求和证据做前后对比，同时检查关键测试点覆盖、证据引用是否正确和无据预期，不能只看压缩比例。为工具结果设独立预算和分页；遇到预算不足时保留关键证据并报告缺失，不靠截断把冲突、否定条件或来源版本悄悄删掉。现已实现初始输入裁剪、只传引用概览和分阶段 Skill 按需读取；独立的 Context Pack/测试点/审阅编排仍需接近日常生成路径验证。

### Bound evidence for draft generation

`read_attachment_evidence` reads scoped text from the current collection's
reference binding and the turn's exact attachment document set. A document
included through both paths is read once. A source-wide revision snapshot is not
permission to read sibling chat attachments. A literal query is optional; this
tool is a bounded text read, not a semantic index. It returns at most six spans
of 480 Unicode characters per response and issues at most 16 citable spans per
turn. Images and content outside the selected scope are not read.

Drafts can reference only evidence keys the server issued in that turn. Each
key identifies a document revision and an exact span in an identified extraction
chunk; it is not a contract that the cited text semantically supports a claim.
The evidence registry is separate from the workbench envelope and only cited
spans are pinned on the generation job. Staging and formal confirmation use
existing workbench/reference guards. A stale binding or altered cited extraction
requires regeneration, not an automatic rebase. This path does not add a
standalone Context Pack or independent review, and it does not prove semantic
support or exhaustive conflict discovery.

### Optional read-only internal knowledge MCP

CasePilot hosts the gateway, not the Codex child process. Configure one operator-trusted
Streamable HTTP MCP endpoint, a single read-only tool name, and a comma-separated
allowlist of authorized workspace UUIDs. HTTPS is required except loopback in development.
This feature ships unconfigured. Both conversation composers show an off switch and
“Not configured” when the workspace has no eligible gateway. Visiting the screen does
not probe the gateway. Even a configured workspace must opt in on the requested turn
before the tool is registered. Collection references and case-asset search are unaffected.
Use a trusted service identity scoped on the upstream service to the same corpus as all
members of each allowlisted space; if upstream has more granular user access, do not enable
the gateway without an authorization-aware intermediary. Store the bearer token as a server
secret, never send it to Codex or users. No endpoint discovery, arbitrary server methods,
redirects, or model-supplied transport addresses.

The upstream accepts `{"query": "<focused search>", "limit": 4}` and returns typed MCP
`structuredContent` with `hits` containing `title`, `revision`, `locator`, `excerpt`.
Results are small external leads, not verified evidence, until corroborated in a CasePilot
versioned source. Redis reserves before each forwarded lookup, without retries: at most
eleven planner calls per durable run, with four slots kept unavailable until a
separate reviewer lookup path is authorized. Without Redis or a verified response, the read
fails closed. Synthetic Streamable HTTP protocol testing is distinct from connecting the
organization's actual knowledge service.

To exercise the budget with real Redis (using a synthetic upstream callback),
set `CASEPILOT_TEST_CODEX_BUDGET_REDIS_URL` to an isolated local Redis database
and run `scripts/qa/run_offline.py -q apps/api/tests/test_codex_knowledge_mcp.py`
with the project's Python. The concurrent test races six workers for the last
planner slot: only one attempt may reach the callback, and even a forwarded
failure spends the slot. This does not require the company endpoint.

For the API-level check of real Codex `tools/call` through a **synthetic**
Streamable HTTP server, run the same test file with the project's
`python -m pytest`, `CASEPILOT_RUN_CODEX_MCP_ACCEPTANCE=1`, migrated isolated
PostgreSQL and isolated Redis. Use an authenticated Codex profile and only
synthetic data. The check requires a fresh upstream receipt, a saved agent
receipt, no raw response body in workbench history and no candidate writes.

### Browser acceptance

The conversation's persisted collection is authoritative. When a turn switches
it, the client loads the destination's cases, then swaps the collection label and
workbench data together under the same conversation ID. A new conversation that
stages candidates opens that workbench even if its legacy intent label is
informational.

Codex candidates stay with their generating collection. Switching parks earlier
drafts in conversation history instead of mixing them into search or adoption
for the new collection. A manual edit to a selected draft advances the live
selection's version with the draft; older approval bindings stay immutable.
Workspace refreshes reject older snapshots and stale dependent review reads.
Presentation-only autosaves never replace the conversation snapshot.

If destination reads fail after the server changes scope, both composers pause
workspace actions and offer a retry that reads the same conversation ID. The
retry does not replay the message or approval that already changed the scope.
Chat drafts are saved in client order against a server-side draft revision;
scope-bound view changes are rejected if the current collection has changed.
History opens the collection from the loaded conversation, not from its summary.
Locating a case from a report updates the map without changing the selection
bound to an existing approval. The separate “Use in chat” action explicitly
targets the case in the composer.

Ready approvals whose captured destination or selection no longer matches are
historical, not actionable; an expired execution proposal also releases the
current proposal slot. Cancellation and regeneration only affect the owning job
or generation task. Cancellation remains visible by polling if either its broker
notification or Redis event cannot be delivered. Opening or recovering a
conversation checks its scope and timestamp again after projecting messages and
results, with bounded retries if either changed.

Opt-in browser smoke uses `CASEPILOT_CODEX_BROWSER_ACCEPTANCE=1`,
`CASEPILOT_E2E_API_URL` and `CASEPILOT_E2E_BASE_URL` on an isolated local stack.
Playwright uses Chrome by default; set `CASEPILOT_E2E_CHROMIUM_PATH` to an installed
Chromium executable where Chrome for Testing is not available. The gate checks live and
saved tool labels and a pending workbench draft with zero official writes.

The separate `codex-knowledge-mcp.spec.ts` gate requires
`CASEPILOT_CODEX_MCP_BROWSER_ACCEPTANCE=1` and loopback API/web URLs.
Seed a fresh `mcp-browser-<UUID>@casepilot.test` account with the test
password in the spec and pass its email as `CASEPILOT_E2E_MCP_FIXTURE_EMAIL`.
Allowlist only that account's workspace in the Gateway. The synthetic upstream
should return one structured hit for `CASEPILOT-SYNTHETIC-READ` with a fresh
`synthetic-result-<UUID>` in its excerpt; pass that exact marker as
`CASEPILOT_E2E_MCP_RESPONSE_MARKER`. Require one upstream receipt, live start
and saved returned status, no payload in the activity or refreshed history,
and zero drafts. Do not aim this fixture at the actual company service.

### Local verification before making the branch the default

Keep the legacy default until acceptance. Run PostgreSQL with pgvector, Redis, the
API, and the two matching worker processes as described in the project README.
For local use run the API and workbench worker on the host if the standard Docker
image has no installed Codex CLI. Verify `codex --version` and the service profile's
login before enabling the runtime. Never copy a personal credential file into Git,
an image, a patch, or an app log. Start with a separate database and localhost-only
ports, not the existing operational workspace.

```dotenv
CASEPILOT_WORKBENCH_AGENT_ENABLED=true
CASEPILOT_WORKBENCH_AGENT_RUNTIME=codex_app_server
CASEPILOT_CODEX_APP_SERVER_COMMAND=codex
CASEPILOT_CODEX_VOICE_PHASES_ENABLED=true
CASEPILOT_CODEX_APP_SERVER_TIMEOUT_SECONDS=315
CASEPILOT_CODEX_VOICE_SKILL_ROOT=/path/to/voice-ai-test-design-v1
```

With the phase flag on, the outer turn can retrieve bounded evidence and prior-case
summaries; the case writer receives only scoped requirements, linked test points and
their evidence excerpts. An independent model context builds a checklist before
seeing cases and can block staging; it is not acceptance approval. The optional
Context Maintainer is a separate human-reviewed knowledge operation and never updates
the durable corpus during case generation.

Always check candidate-set preview and official cases separately. Exercise natural
queries, selection and target changes, exact-revision review, multi-turn Playlist
and manual Execute Task creation, stale confirmation and retry; confirm only the
exact proposal. A new task has `not_run` records and no launch or outbox intent.
The code does not perform device execution, automated launch or remote publishing.

### Screenshot evidence (opt-in)

Set `CASEPILOT_CODEX_IMAGE_ENABLED=true` only with a vision-capable App Server
model. Conversation uploads keep the existing access, expiration, detach and
total-byte controls. The attachment picker lists authorized screenshots as
IDs; neither image bytes nor base64 go into the conversation envelope.
`inspect_screenshot` reads at most two images per turn, at most 8 MiB each,
and accepts validated static PNG, JPEG, WebP or GIF. It caps decoded pixels,
scales long edges to 2048 px and strips metadata. An isolated Codex turn sees
the pixels, not conversation history or requirements. Its findings are
model observations, not OCR ground truth or proof of behavior. Consult the
actual screenshot when reviewing an I-citation; unsupported functional
expectations need a separate requirement. Only cited image IDs and original
file digests are retained for revalidation, not image copies. Detach,
reference changes, expiry or file mutation invalidate affected approvals.

### One evidence repair, not a second full generation workflow

The reviewer distinguishes a writing defect from a missing product fact.
Writing defects return directly to the case writer. For a known test point
with a factual gap, CasePilot searches the already authorized local evidence
once, rechecks new excerpts, and repairs only the affected point and the cases
linked to it. If a case shares several points, all points linked by that case
stay in the repair scope. Unaffected case content is preserved; the reviewer
must approve the resulting batch before it can even be staged. If the lookup
adds no verified evidence, leave the batch blocked and show the gap. This
path uses the fifth Skill (Context Maintainer) for turn-local reconciliation
only. It does not durably promote model output or grant knowledge access.

### Preflight on the target host

From the checkout and its installed Python environment:

```sh
PYTHONPATH=apps/api/src:apps/agent/src python scripts/qa/codex_workbench_preflight.py
```

This checks Codex protocol startup, schema revision, Redis and an enabled
Skill bundle without modifying any records. Use `--model-smoke` to separately
check authenticated inference on a synthetic request. On an authorized
company workspace, `--mcp-space <workspace UUID> --mcp-marker <synthetic marker>`
also checks that the configured upstream returns the marker in a structured
hit. The script prints only check statuses, not endpoint URLs, credentials or
returned content. Browser acceptance and the company network must still be
verified on the target Mac.

### Case workspace direct actions

The maintenance list filters loaded cases by title, key, module, tag and
priority without changing the saved selection. Clicking a row only locates it;
checkboxes update the shared conversation selection. Filtered-out selections are
counted and may be cleared explicitly. Review selected cases uses the existing
review turn and its result page, without rewriting the unsent composer draft.

The List workspace can stage a Playlist without calling a model. It sends the
current collection and acknowledged selection version with an ordered list of
exact formal case revisions. The server rejects stale, missing, mixed or partial
selections. Staging is recoverable after refresh and never creates a Playlist or
an execution run. Human confirmation persists the pinned order and rechecks the
scope and revisions. Confirmation replay returns the same receipt. Company
knowledge search remains independently configurable; these direct actions do not
require it.
