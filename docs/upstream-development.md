# CasePilot 上游开发基线

2026-12-16 更新，适用于公开主线 `master` 和基于它开发的内部仓库。新需求、代码审查与回归以本页的优先级和验收条件为准。V1 设计、原型与历次报告记录各自版本的行为。变更交互时，在同一个 PR 更新对应实现、自动化断言和本页。若三者不一致，记录可复现的差异，修正后再标为通过。

内部团队可直接查看 [企业功能目录、注册方法与 Codex 任务示例](../enterprise/README.md)。

## 本轮优先级

| 顺序 | 本轮交付 | 完成条件 |
| --- | --- | --- |
| P0 | 自然语言生成、查询与维护，保持对话和工作区同步 | 下面每一行都能复测。任何越权、误写正式用例、跨集合复用选择或错误显示成功都阻断合并 |
| P1 | 企业按钮、页面、API 和 Agent 查询工具 | 无扩展时主线行为不变。装入公开示例后，两个 Agent 入口都能在授权范围内查询，失败可恢复 |
| P2 | 企业系统适配、业务权限细分和内部页面 | 业务代码与凭据留在内部仓库。主线仅承接可复用接口、公开示例和契约测试 |

## P0 协同验收

| 用户操作 | 对话区 | 工作区与写入条件 | 主要回归 |
| --- | --- | --- | --- |
| 从新对话发起生成 | 保留首条需求，提示确认目标集合 | 选择已有集合或确认新建后进入对应工作台。重复确认不得重复建会话或任务 | [确认重放](../apps/api/tests/test_collection_confirmation_replay.py) |
| 在新对话或已有工作区添加附件 | 待发送区显示文件卡片或图片缩略图，可预览、逐项移除。发送后附件在消息正文上方独立展示 | 上传不创建消息。刷新保留已发送的附件，停止引用后历史消息仍可预览 | [附件收发](../apps/web/e2e/attachment-composer.spec.ts) · [多附件](../apps/web/e2e/attachment-compatibility.spec.ts) · [图片预览](../apps/web/e2e/image-attachment-capability.spec.ts) |
| 从集合或对话导入 Excel 用例 | 待发送的用例表可直接预览，普通资料仍可发送。新对话选择已有集合或新建集合 | 预览和取消不写入。确认后保留原始字段和结构化步骤，后续修订保留导入原文，导出反映当前修订 | [对话导入](../apps/web/e2e/excel-case-import.spec.ts) · [集合导入与编辑](../apps/web/e2e/case-description.spec.ts) · [导出](../apps/web/e2e/excel-export.spec.ts) |
| 查看自动化用例 | 查询结果按快照标记自动化用例 | 用例集合、工作台和执行任务对自动化类型、已绑定脚本或有非空 `automation_info` 的用例显示机器人。详情分开展示导入原文和脚本绑定，创建任务后解绑不影响执行快照 | [标识判定](../apps/web/tests/case-automation.test.ts) · [列表和详情](../apps/web/e2e/case-automation.spec.ts) |
| 在 Playlist 管理页或创建执行任务时筛选用例 | 工作台的勾选和待确认提案保持不变 | 按集合、优先级、自动化状态和 AND / OR 条件先筛选再分页。切换条件保留已选顺序，「加入全部匹配」跨页去重，超出 500 条或加载失败时保留原选择。已保存清单的筛选只影响查看，执行仍使用整份清单 | [跨页筛选](../apps/web/e2e/playlist-filters.spec.ts) · [切换与恢复](../apps/web/tests/playlist-picker-lifecycle.test.ts) · [空间搜索](../apps/api/tests/test_playlist_batch_loading.py) |
| 筛选并用 ↑ ↓ 连续审阅用例 | 输入框和编辑器保留原生按键行为，筛选和切换用例不改变已勾选的对话目标 | 工作区、任务和用例集合支持 AND / OR 组合，忽略空条件。方向键按结果顺序移动，查询列表可跨页，未保存的修改受保护。切换和筛选不触发采纳或执行 | [工作区与任务](../apps/web/e2e/case-review-navigation.spec.ts) · [查询结果](../apps/web/e2e/workspace-query-role.spec.ts) · [用例集合](../apps/web/e2e/case-navigation.spec.ts) · [执行任务](../apps/web/e2e/execution-compact.spec.ts) |
| 从列表或审阅结果打开用例详情 | 审阅期间保留当前对话、筛选条件和勾选范围 | 审阅抽屉在桌面右侧、手机底部展开，短内容自适应高度。可用按钮或方向键切换。关闭或按 Esc 回到当前条目。变更保留逐字段勾选，查询和执行显示对应快照。宽屏列表保留编辑和调宽操作，筛选外有勾选时提示数量 | [抽屉与键盘](../apps/web/e2e/case-review-navigation.spec.ts) · [长文本](../apps/web/e2e/long-review-accessibility.spec.ts) · [编辑](../apps/web/e2e/case-inline-edit.spec.ts) · [批量审阅](../apps/web/e2e/bulk-review-recovery.spec.ts) |
| 打开用例工作流 | 工作流随消息滚动，输入框旁的工作流按钮可定位到操作区。提交后按收到的事件纵向更新步骤，向上阅读历史时保留滚动位置 | 展开工作流不挤压输入框或消息区。任务步骤与正式写入结果分别展示 | [对话内工作流](../apps/web/e2e/workflow-in-conversation.spec.ts) |
| 在 Codex 工作区生成候选 | 「先梳理需求」默认关闭，可点「用附件生成」。开启后有关键缺口先查授权资料，无法确定就追问，补充后自动显示结果 | 「生成依据」展示范围、规则、约束与依据，标明未读截图，暂不生成测试点。一次操作生成候选并跳到列表。候选记录所用版本，直接生成不引用 Pack，入库仍需明确确认 | [上下文与引用](../apps/web/e2e/context-pack.spec.ts) · [真实模型](../apps/web/e2e/context-live.spec.ts) · [开关与检索](../apps/api/tests/test_codex_context_build.py) |
| 指定新增数量 | 「生成与找用例」选择自动或 1–20 条。普通聊天和改写不带数量，成功生成后清空 | 仅对指定数量的生成操作校验整批条数。已有候选保持顺序，新批次追加。大批按编号并行，合并后检查重复，拒绝部分写入 | [批次完整性](../apps/api/tests/test_codex_batch_generation.py) · [数量约束](../apps/api/tests/test_codex_requested_case_count.py) · [请求范围](../apps/web/tests/workbench-agent-stream.test.ts) |
| 参考已有用例生成 | 待发送区区分「预览导入」与「参考 Excel 生成」。同时提供表格和需求时，两者都可查阅。也可选择工作区用例后点「参考生成」 | 新候选保留参考来源，不替换示例。导入支持中英文表头，预览不入库，导入选填项仅在预览弹窗显示 | [混合附件](../apps/api/tests/test_codex_context_build.py) · [参考生成](../apps/web/e2e/codex-workflow.spec.ts) · [表头](../apps/web/tests/test-case-excel.test.ts) |
| 审阅并改写 Codex 候选 | 勾选「改写或参考」后可直接改写。等待输入草稿保存完毕再发送，刷新后不恢复已发送的草稿 | 列表和详情展示测试点，分阶段生成按批次匹配，历史缺失时明确标为末步预期。改写保留测试点、未改的预期和引用。「纳入集合」单独决定入库范围，按钮标明总数 | [测试点和来源](../apps/web/e2e/candidate-point-navigation.spec.ts) · [改写与自动保存](../apps/web/e2e/context-pack.spec.ts) · [分阶段](../apps/api/tests/test_codex_phased_draft_tool.py) |
| 需求不完整，随后补充测试对象 | 追问缺失信息，允许继续提问 | 阻塞项未解决时禁止确认规划。补充后按新版本审阅测试点，旧版本不能覆盖当前规划 | [知识与澄清](../apps/web/e2e/agent-knowledge-flow.spec.ts) |
| 审阅规划脑图 | 保留当前请求的进度和失败提示 | 首屏可见脑图。模型覆盖建议、生成策略和生成范围默认收起，待补充、待澄清和待补齐的数量在有对应项时直接显示。已确认的测试说明不再提示待确认 | [规划工作区布局](../apps/web/e2e/planning-responsive.spec.ts) · [覆盖建议](../apps/web/tests/planning-coverage-review.test.ts) |
| 选择测试点并生成 | 进度、完成与失败对应当前请求 | 候选保留测试点归属，可单独审阅。只有用户明确采纳的内容才进入正式集合，刷新可追溯 | [语音通话](../apps/web/e2e/doubao-voice-flow.spec.ts) · [部分采纳](../apps/api/tests/test_partial_generation_commit.py) |
| 对已生成的候选发起 AI 审阅 | 普通工作台确认规划后，生成通过基础校验即返回候选。语义校验和需求依据核对由用户单独发起，不占用对话 | 「用例工作区」审阅本批，列表和脑图审阅全部可审阅候选。仅核对有风险的额外断言，按版本显示问题。刷新、取消、重试均保留候选，审阅期间可编辑或采纳 | [生成与审阅分离](../apps/agent/tests/test_deferred_candidate_review.py) · [审阅任务](../apps/api/tests/test_candidate_review_jobs.py) · [独立按钮](../apps/web/e2e/candidate-ai-review.spec.ts) · [实测](test-reports/candidate-ai-review-2026-12-16.md) |
| 生成 VoiceAI 候选并连续改写 | 说清话轮、触发条件与可观察结果，缺少时延口径时不猜测阈值。Codex 标注疑似重复与未关联候选的测试点 | 局部修改以选中的最新版本为准，只改操作时保留原预期和引用。改写失败不扩大范围，正式写入仍需确认 | [生成规范](test-case-generation-standard.md) · [批量生成](../apps/agent/tests/test_compact_review.py) · [连续改写](../apps/api/tests/test_codex_draft_revision.py) · [真实模型](../apps/api/tests/test_codex_voice_workflow.py) |
| 勾选后连续调整、切换或刷新 | 发起操作时使用已确认的范围和版本 | 保存中禁止带旧目标执行。失败后恢复服务端选择，失效或混合选择禁止扩展按子集执行 | [选择恢复](../apps/web/e2e/workbench-selection-recovery.spec.ts) · [示例扩展](../apps/web/e2e/enterprise-example.spec.ts) |
| 查询、改写或删除用例 | 查询只读。范围有歧义时先澄清，写入必须有可核对的目标、差异和确认 | 查询保留待确认的修改。取消不写入，确认时复核范围与版本。失败不显示为成功 | [待确认时查询](../apps/web/e2e/qa-dialogue-depth.spec.ts)（真实模型） · [修改验收](../apps/web/e2e/case-modification-acceptance.spec.ts) |

知识索引按需启用。普通生成路径可先审阅测试说明与规划。启用工作台 Agent 后，按实际运行时验证工具调用、提案及回执，允许直接准备候选。可选的上下文构建流程单独验收。各路径共用正式写入的人工确认要求。执行任务读取冻结的正式修订，执行结果不改变资产状态。

## 开发与验收顺序

1. 在干净的主线上验证无扩展启动、类型检查、单元测试和本次涉及的 P0 浏览器场景。使用隔离数据库和 Redis，按 [本地验证](../README.md#本地验证) 启动对应服务。涉及异步生成或索引时同时启动 worker 和 beat。
2. 按 [企业扩展规范](./enterprise-extensions.md) 在单独副本装入公开示例。回归选择中、失败回滚、刷新恢复、非成员拒绝、权限变更、版本失效和只读限制。测试覆盖 [注册与双运行时](../apps/api/tests/test_extension_tools.py) 和 [扩展页面](../apps/web/e2e/enterprise-example.spec.ts)。
3. 变更模型、提示词或工具路由时，另用获准的真实模型复测代表性请求，记录模型、运行时、输入、预期、实际回执及正式数据变化。模拟模型验证协议和状态流转，真实模型验证意图与内容质量。
4. 内部仓库合并上游后再验证内部连接器及其权限。报告分别列出通过、失败、跳过和未运行项，附运行配置与证据。单条演示、历史报告或跳过的测试不能作为当前全量验收结论。

### 可重复执行的主线回归

以下命令从仓库根目录运行。后端服务与测试使用同一套隔离配置，启用示例账号、Mock Provider、异步 worker 和 beat，使用普通对话路径。浏览器测试会创建临时集合和执行数据。

```sh
.venv/bin/python -m pytest -q apps/api/tests apps/agent/tests
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
CASEPILOT_E2E_BASE_URL=http://localhost:3000 \
CASEPILOT_E2E_API_URL=http://localhost:8000 \
CASEPILOT_WORKBENCH_MVP_ACCEPTANCE=1 \
pnpm --dir apps/web exec playwright test --workers=1 \
  e2e/agent-knowledge-flow.spec.ts e2e/doubao-voice-flow.spec.ts \
  e2e/case-modification-acceptance.spec.ts e2e/case-intent-workflows.spec.ts \
  e2e/workbench-selection-recovery.spec.ts e2e/workbench-use-case-mvp.spec.ts \
  e2e/candidate-point-navigation.spec.ts e2e/candidate-ai-review.spec.ts e2e/test-planning.spec.ts \
  e2e/attachment-composer.spec.ts e2e/attachment-compatibility.spec.ts e2e/image-attachment-capability.spec.ts \
  e2e/excel-case-import.spec.ts e2e/case-description.spec.ts e2e/excel-export.spec.ts e2e/case-automation.spec.ts \
  e2e/case-navigation.spec.ts e2e/case-review-navigation.spec.ts e2e/case-task-workspace.spec.ts \
  e2e/workspace-query-role.spec.ts e2e/long-review-accessibility.spec.ts e2e/execution-compact.spec.ts \
  e2e/case-inline-edit.spec.ts e2e/case-polish.spec.ts e2e/bulk-review-recovery.spec.ts e2e/workspace-user-flow.spec.ts
```

以上浏览器清单覆盖日常主线回归。安装示例后另跑 [示例验收脚本](../examples/enterprise/ci/check.sh)。真实模型场景需单独启用，例如 [待确认改写期间查询](../apps/web/e2e/qa-dialogue-depth.spec.ts) 的 S1，验收时检查原提案和追问目标是否保持不变。
