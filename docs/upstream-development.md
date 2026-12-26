# CasePilot 上游开发基线

当前生成、版本隔离、分批采纳和覆盖口径见[测试设计与用例生命周期](./test-design-lifecycle.md)。

2026-12-26 更新，适用于公开主线 `master` 和基于它开发的内部仓库。新需求、代码审查与回归以本页的优先级和验收条件为准。V1 设计、原型与历次报告记录各自版本的行为。变更交互时，在同一个 PR 更新对应实现、自动化断言和本页。若三者不一致，记录可复现的差异，修正后再标为通过。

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
| 用中文需求生成新用例，或明确指定用例语言 | 对话说明跟随用户语言。用例默认英文，明确指定时切换。独立 Skill 使用相同的[固定模板](codex-skills.md) | 按实际流程确定步数，每步写一个明确操作。对话预览转为候选后保留关键状态变化、原始输入和独立检查点。直接复用和局部改写保留未修改字段 | [安装包](../apps/agent/tests/test_generation_skill.py) · [多步预览与生成](../apps/api/tests/test_codex_chat_preview.py) · [批量生成](../apps/api/tests/test_codex_batch_generation.py) · [真实模型](../apps/api/tests/test_codex_voice_workflow.py) |
| 在已绑定的 Codex 工作台续聊、压缩或新建 Thread | 顶部提示共享范围和编号。操作前确认，切换后标出原因并保留聊天、草稿与审阅状态。旧页面核对后重发 | 同一集合串行写入，跨账号不继承私有资料。压缩后恢复当前状态。新建时提取当前会话最近 20 轮内的可用片段、最多 5 个近期文件索引，按需读取其他授权资料 | [集合与事务](../apps/api/tests/test_collection_codex_threads.py) · [界面](../apps/web/e2e/shared-codex-thread.spec.ts) · [压缩、切换与连续修订](../apps/web/e2e/context-pack.spec.ts) |
| 对话修订测试计划或 Context | 明确要修改的测试点或需求。展示新版本和确认入口 | 本轮先读再写，按版本校验。保留历史证据，变更触发条件、预期或需求事实时校验用户原文。引用文档按权限分页和续读 | [设计维护](../apps/api/tests/test_codex_design_tools.py) · [附件](../apps/api/tests/test_codex_evidence_pages.py) |
| 首次打开工作台、审阅或新建用例 | 未设置显示语言时默认使用英文。切换中英文后，同一浏览器刷新保留选择 | 新建用例的默认类型和来源随界面语言显示。切换语言保留已有用例原文 | [工作区语言和新建默认值](../apps/web/e2e/workspace-case-tags.spec.ts) |
| 登录并开始新对话 | 可用本地用户名或完整邮箱。登录页仅在构建时显式配置后预填用户名，密码和注册表单留空。示例入口仅在服务端允许时显示。新对话支持多行输入，长草稿在输入框内滚动，窄屏上仍可操作工具和发送按钮 | 「工具」只列当前可用项，搜索知识库和各扩展工具独立控制。一次性复用操作会展示将随消息发送的指令 | [首次使用](../apps/web/e2e/new-conversation-first-use.spec.ts) · [账号与登录开关](../apps/api/tests/test_auth_security.py) |
| 在用例资产、执行任务、Playlist 点击右下角的「打开 CasePilot 对话」 | 右侧半屏或手机底部面板只读查询。每页保留对话和未发送文字，可另开新对话。涉及修改或创建时，通过卡片带着引用和草稿转到完整工作台 | 进入工作台不发送。发送后核对用例版本、清单成员和范围，确认前不改资产、不创建清单或任务。返回来源页保留筛选。空间切换隔离对话 | [全局对话端到端](../apps/web/e2e/quick-chat.spec.ts) · [查询与范围](../apps/web/tests/quick-chat.test.ts) |
| 在工作台等其他页面点击右下角的「新建对话」 | 打开当前空间的 `/workbench`。新对话首页隐藏重复入口，输入后收起示例。未发送文字按账号、空间与对话保留在当前标签页。窄屏上仍可点击发送 | 工作台用例或执行记录有未保存的修改时先询问，取消后保留当前编辑 | [工作台导航](../apps/web/e2e/workbench-navigation-ownership.spec.ts) |
| 在工作台 Agent 中开启「优先复用已有用例」 | 同一浏览器按账号和空间记住偏好。新对话和集合工作台都可关闭，刷新和点击示例不会重置。消息保留原文 | 每轮普通对话单独提醒模型优先复用，当轮要求优先。勾选来源只提示本轮，准备上下文和显式操作保持原流程。关闭后停止附加提示 | [偏好传递与取消](../apps/api/tests/test_asset_preference.py) · [跨对话操作](../apps/web/e2e/new-conversation-first-use.spec.ts) |
| 在未绑定集合的新对话查询空间 | 「查空间资产」可查询正式用例、用例集、Playlist 和执行任务，按类别查看总数、搜索、翻页、刷新和打开详情 | 只读当前账号有权访问的会话所属空间。正式用例按有效集合成员去重，排除候选。查询不绑定集合、不创建任务，后续生成仍确认目标。已绑定会话和已有选择沿用原范围 | [范围、隔离及重放](../apps/api/tests/test_space_catalog.py) · [查询后生成](../apps/web/e2e/space-catalog.spec.ts) |
| [通过 API 或 MCP 使用用例资产](open-api.md) | 左下角头像管理个人令牌。默认只读当前空间，生成需另行授权 | 明文仅显示一次。失效、撤销、越空间请求均被拒绝。生成只返回本令牌任务的草稿，补答不重复入队，正式集合不变 | [令牌入口](../apps/web/e2e/access-tokens.spec.ts) · [资产范围](../apps/api/tests/test_open_assets.py) · [生成与补答](../apps/api/tests/test_open_generation.py) · [MCP](../apps/api/tests/test_asset_mcp.py) |
| 从新对话发起生成 | 保留首条需求，提示确认目标集合，允许编辑建议的新集合名称 | 选择已有集合或确认新建后进入对应工作台。重复确认不得重复建会话或任务 | [确认重放](../apps/api/tests/test_collection_confirmation_replay.py) |
| 在上传、发送或编辑过程中切换对话和空间 | 上传、移除、跨集合续办、取消和历史请求的迟到回执只能更新原页面。新建空白对话保留新输入。未绑定会话从侧栏重进时刷新服务端消息，用户可继续发送。发送等待保存时离开，返回可找回原文。已发送内容按原版本清理。其他窗口已有新版草稿时可核对两份内容，发送本地稿保留新版 | 离开未保存的正式用例或候选编辑先确认，取消时保留内容。侧栏重进绑定会话仍携带当前引用、选择版本及共享 Thread 版本 | [导航与编辑保护](../apps/web/e2e/workbench-navigation-ownership.spec.ts) · [草稿与回执](../apps/web/e2e/workspace-tool-routing.spec.ts) |
| 从工作区发起润色、补缺或确认设计 | 引用保存成功即同步对话与勾选，后续操作失败仍显示实际目标。历史设计链接仅打开当前范围内对应版本 | 普通消息引用覆盖报告、确认补缺前均复核项目、集合、选择版本和所依赖的附件与资料。失效报告仅供回看，补缺需重新分析。确认设计后手动关闭或切换页签，回执更新消息和候选，保留用户选定的视图 | [润色](../apps/web/e2e/case-polish.spec.ts) · [报告](../apps/web/e2e/coverage-plan.spec.ts) · [结果与引用](../apps/web/e2e/workspace-tool-routing.spec.ts) |
| 从对话手动进入或关闭工作区 | 右上角「进入工作区」优先定位已有的集合确认或草案审阅卡片。普通对话可选已有集合或确认新建，保留未发送的文字和附件。取消选择不绑定，手动绑定不发送消息或启动生成 | 已绑定时，点工作区右上角 × 回到单栏对话。当前页面内重新进入保留页签、筛选、勾选和编辑状态，手机用「结果与审阅」重新进入。关闭不解绑集合或取消正在运行的任务 | [首次进入与确认](../apps/web/e2e/new-conversation-first-use.spec.ts) · [关闭与重开](../apps/web/e2e/workspace-case-tags.spec.ts) |
| 从对话自动定位新结果 | 普通问答、辅助检索、澄清、失败和后台轮询不主动打开工作区。等待回复期间手动关闭优先，收到回复后仍可点击结果链接。关闭后发起的下一次有结果的请求可重新打开工作区 | 独立查询进入「查询用例」，新候选、修改或删除方案进入「用例审阅」，原地改写保留同批审阅或当前列表、脑图。覆盖测试点进入「测试设计」，切到历史查询再返回仍可查看本次覆盖计划。结构化测试说明保留完整规划审阅流程。质量、去重和覆盖分析报告进入「质量」，Playlists 可手动切换 | [消息跳转](../apps/web/e2e/workspace-tool-routing.spec.ts) · [覆盖计划](../apps/web/e2e/coverage-plan.spec.ts) · [结果分类](../apps/web/tests/workspace-tasks.test.ts) |
| 在同一对话分批生成百条候选，跨批连续改写 | 每批显示技能、工具及结果。支持按标题点名、沿用范围、改选和原位重新生成。「所选正式用例」可精确修改优先级 | 审阅页跳到新批次，「用例工作区」→「历史结果」→「查看全部候选」的列表及脑图可检索全部待审批次。列表来源隐藏内部消息定位符。每轮只更新目标，正式用例先审阅后写入。参考生成与删除候选均保留正式来源 | [验收设计](acceptance-workbench-hundred.md) · [浏览器回归](../apps/web/e2e/workbench-hundred-journey.spec.ts) · [真实模型](../apps/web/e2e/workbench-hundred-model.spec.ts) |
| 创建和编辑用例集合 | 新建集合时可填写已注册的文本字段，选择已有集合时不写入这些字段 | 集合支持保存、搜索和清空字段。扩展可通过原入口定制集合列表，保留集合和用例详情链接、独立页面与 Playlist 入口。工作区扩展可返回当前集合，离开前确认未保存的编辑，返回同空间同集合时保留列表搜索和分页。未注册时沿用内置导航和表单 | [注册契约](../apps/web/tests/extensions.test.ts) · [表单提交](../apps/web/tests/collection-fields.test.ts) · [保存与查询](../apps/api/tests/test_collection_batch_loading.py) |
| 在新对话或已有工作区添加附件 | 待发送区显示文件卡片或图片缩略图，可预览、逐项移除。发送后附件在消息正文上方独立展示 | 上传不创建消息。刷新保留已发送的附件，停止引用后历史消息仍可预览。文件页按工作表展示 Excel，解析失败后已删除的附件重新打开时提示文件不存在 | [文件预览与隔离](../apps/web/e2e/workspace-files-acceptance.spec.ts) · [附件收发](../apps/web/e2e/attachment-composer.spec.ts) · [多附件](../apps/web/e2e/attachment-compatibility.spec.ts) · [图片预览](../apps/web/e2e/image-attachment-capability.spec.ts) |
| 从集合或对话导入 Excel 用例 | 用例表上传成功后即可预览和确认导入，附件索引就绪后才能随消息发送或用于生成。索引完成时保留导入结果。新对话选择已有集合或新建集合 | 超限时整表暂停。自定义列或缺项可在导入窗口点「AI 识别与补齐」，保留原表已有值，按行归纳模块，核对脑图路径。只允许从同一行描述摘录操作、预期与前置条件，恢复原表或取消不写入。行内缺项、只有编号或预期只写「符合预期」时，标出原行号，允许仅导入完整行。待补齐文件可单独修正再导入。对话附件可追加补齐指令，保留已有输入。预览、填写指令和取消均不写入。确认后保留原始字段和结构化步骤，后续修订保留导入原文，导出反映当前修订。导入和参考复用均保留小数、版本号与负号。复用整段步骤时，只有操作和预期逐行编号一致且连续才拆分 | [AI 预览与权限](../apps/api/tests/test_excel_import.py) · [对话导入](../apps/web/e2e/excel-case-import.spec.ts) · [集合导入与编辑](../apps/web/e2e/case-description.spec.ts) · [导出](../apps/web/e2e/excel-export.spec.ts) · [缺项识别](../apps/agent/tests/test_reuse.py) |
| 从正式集合导出用例 | 保留对话中的候选和改写范围 | 有筛选条件时分别显示导出筛选结果和全部用例的条数，包含跨页结果。筛选无命中时不能导出筛选结果。下载前复核集合中的用例及版本，失效时提示刷新 | [导出范围](../apps/web/tests/excel-export.test.ts) · [浏览器下载](../apps/web/e2e/excel-export.spec.ts) |
| 查看自动化用例 | 查询结果按快照标记自动化用例 | 用例集合、工作台和执行任务对自动化类型、已绑定脚本或有非空 `automation_info` 的用例显示机器人。详情分开展示导入原文和脚本绑定，创建任务后解绑不影响执行快照 | [标识判定](../apps/web/tests/case-automation.test.ts) · [列表和详情](../apps/web/e2e/case-automation.spec.ts) |
| 在 Playlist 管理页或创建执行任务时筛选用例 | 工作台的勾选和待确认提案保持不变 | 按集合、优先级、自动化状态和 AND / OR 条件先筛选再分页。切换条件保留已选顺序，「加入全部匹配」跨页去重，超出 500 条或加载失败时保留原选择。已保存清单的筛选只影响查看，执行仍使用整份清单 | [跨页筛选](../apps/web/e2e/playlist-filters.spec.ts) · [切换与恢复](../apps/web/tests/playlist-picker-lifecycle.test.ts) · [空间搜索](../apps/api/tests/test_playlist_batch_loading.py) |
| 在「执行任务」查看进度与筛选 | 从侧栏进入 `/executions`，或从对话直达 `/executions/tasks/<runId>` | 列表可组合搜索、任务状态、参与成员、执行进度和结果。结果条件匹配包含该结果的任务，汇总和 Excel 均覆盖命中任务的全部用例。详情可将状态快捷筛选与当前执行人、组合条件叠加，分别显示筛选范围和整项任务进度。切换筛选保留草稿，详情导出和结束任务仍按整项任务处理 | [进度计算](../apps/web/tests/execution-progress.test.ts) · [任务筛选](../apps/web/tests/execution-search.test.ts) · [浏览器回归](../apps/web/e2e/execution-progress.spec.ts) · [导出范围](../apps/web/e2e/excel-export.spec.ts) |
| 在笔记本上批量审阅候选 | 桌面端可收起对话面板。点击「对话修改」自动展开并聚焦输入框，保留对话与选择范围 | 1366 × 768 英文界面中，使用 15 条短标题样例时，候选审阅、列表和侧栏编辑状态首屏均至少完整显示 8 条。列表标题与测试点分行展示。Codex 草稿行隐藏候选编号和版本，仍可按编号搜索。详情保留编号、版本和模块名，操作步骤与预期结果分区独立编号。来源可单独展开，改写选择与入库勾选相互独立 | [工作区布局与勾选](../apps/web/e2e/workspace-case-tags.spec.ts) |
| 筛选并用 ↑ ↓ 连续审阅用例 | 输入框和编辑器保留原生按键行为，筛选和切换用例不改变工作区勾选范围 | 工作区、任务和用例集合支持 AND / OR 组合，忽略空条件。方向键按结果顺序移动，查询列表可跨页，未保存的修改受保护。切换和筛选不触发采纳或执行 | [工作区与任务](../apps/web/e2e/case-review-navigation.spec.ts) · [查询结果](../apps/web/e2e/workspace-query-role.spec.ts) · [用例集合](../apps/web/e2e/case-navigation.spec.ts) · [执行任务](../apps/web/e2e/execution-compact.spec.ts) |
| 在「测试用例」或工作区的「查看全部候选」切换列表与脑图 | 对话和已保存的选择保持不变。长列表分段渲染，搜索涵盖全部用例，滚动和方向键可到达末行 | 一级导航带图标，窄屏优先保留文字。「用例列表」和「用例脑图」固定在当前分区下方一行，方向键和 Home / End 可切换视图。刷新恢复上次视图。只切换视图不触发业务工具。共享父模块只计算一次高度。保留真实模块层级，按明确的功能归属或可区分的测试类型补足二三级展示分组。分组可搜索，不写入模块或改变选择。默认以 100% 阅读当前分支，“全局显示”缩放至整棵树。「只看模块」隐藏用例及其详情，重新排列模块和分组，切回时保留选中项和展开状态。搜索和缩放工具不覆盖画布。点击候选标题查看详情，单独编辑或展开结构时不勾选 AI 目标 | [只读分组](../apps/web/e2e/case-map-branches.spec.ts) · [多层模块](../apps/web/e2e/module-mind-map.spec.ts) · [工作台导航](../apps/web/e2e/workspace-tool-routing.spec.ts) · [保留编辑](../apps/web/e2e/case-inline-edit.spec.ts) |
| 从对话查询、生成、重新生成、参考生成、修改或删除用例 | 输入原文和工作区范围交给服务端。问答增量和运行事件到达即显示，Skill、MCP 及工具按调用顺序记录。已完成的调用默认收起。业务回复在服务端校验后展示 | 纯查询展示当次工具读取的引用和版本，部分结果明确标注。问答中的辅助检索不改变当前页签。参考生成保留原用例，原位重新生成只改已核对版本的候选。正式修改、删除或丢弃候选先审阅，确认后才写入 | [自然语言工具](../apps/api/tests/test_codex_natural_case_tools.py) · [展示与跳转](../apps/web/e2e/workspace-tool-routing.spec.ts) · [实时过程](../apps/web/e2e/workflow-in-conversation.spec.ts) |
| 在「用例工作区」按页签查看结果 | 点击对话中的结果或从历史记录选择任务，自动定位到对应页签 | 一级「测试设计」位于「测试用例」和「用例工作区」之间，提供列表和脑图，共享测试点筛选、勾选、定位和覆盖口径。脑图可按分支查看候选和正式修订，单模块按已有测试类型分组，不写回设计。「用例工作区」下的「用例审阅」集中处理候选与修改。「质量」集中展示本批和其他批次的核对说明、AI 审阅和分析报告。手动打开「查询用例」时显示「当前集合」中的正式用例。对话链接和历史结果打开对应查询快照，按行区分候选与正式用例。可切换回当前集合核对实时数量。按候选编号搜索可进入候选列表，部分采纳后其余候选保留原编号。「Playlists」只列出关联本集合的清单，预览沿用已确认的正式用例版本。切换页签不修改入库范围。从查询返回时保留已选的生成批次和历史版本 | [分区与历史批次](../apps/web/e2e/workspace-section-navigation.spec.ts) · [设计脑图、勾选范围与键盘导航](../apps/web/e2e/workspace-case-tags.spec.ts) · [测试范围](../apps/web/e2e/generation-workspace-ui.spec.ts) · [任务跳转](../apps/web/e2e/case-intent-workflows.spec.ts) |
| 在「用例工作区」和「用例列表」按标签查看用例 | 勾选只控制操作范围。切换标签、搜索和看详情保留工作区选择。筛选或切换批次后仍有隐藏勾选时，审阅页显示总数、隐藏数量及清空选择入口 | 「已生成 / Generate」显示新生成的候选，「复用 / Reuse」显示有参考用例、Excel 示例或复用记录的用例，「已采纳 / Adopted」显示已入库的候选或本次对话有采纳回执的正式用例。已采纳项只计入「已采纳」，并保留生成、参考改写、复用或导入来源。能匹配采纳快照时，用例列表进一步区分「Excel 参考生成」和「参考已有用例」。正式用例按回执匹配集合、候选版本和当前修订，从原快照显示参考用例或文档。无法核实来源时标为「来源不明」。标签计数随搜索和组合条件更新。勾选「纳入」独立决定采纳范围。宽屏可在右侧查看详情并继续操作列表。新回执按集合、候选和正式修订关联，历史快照缺少对应关系或正式修订已变化时不能从快照勾选正式用例 | [标签与布局](../apps/web/e2e/workspace-case-tags.spec.ts) · [标签判定](../apps/web/tests/workspace-case-tags.test.ts) · [批次归属](../apps/web/tests/workspace-tasks.test.ts) · [采纳回执](../apps/api/tests/test_partial_generation_commit.py) |
| 分批采纳生成的候选 | 生成、勾选、审阅和修改候选均不写入正式集合。明确采纳后按回执确认实际加入的用例 | 独立采纳时按本次候选的身份、版本、来源和目标集合校验。无关改写引用发生修订时仍能采纳，原选择保持原版本。「测试用例」的列表、脑图、数量和「当前集合」查询只读取正式集合成员，保留已有用例。未采纳项留在「用例工作区」的「用例审阅」和全部候选列表，可继续修改或采纳。测试设计按关联目标分别打开正式用例或候选 | [分批采纳和刷新](../apps/web/e2e/candidate-adoption-recovery.spec.ts) · [集合查询与导航](../apps/web/e2e/workspace-case-tags.spec.ts) · [生成与入库](../apps/api/tests/test_partial_generation_commit.py) · [候选版本](../apps/api/tests/test_candidate_adoption_selection.py) |
| 核对入库结果 | 采纳回执可展开本批标题、打开正式用例，或点「查看正式集合」。导出本批按回执中的正式用例和修订核对，有变化则停止下载 | 变更改写选择后可继续审阅。入库响应丢失时按会话、集合、候选 ID 和版本核对服务端回执，恢复联网后自动核对，也可手动核对，避免重复提交 | [入库范围](../apps/api/tests/test_candidate_adoption_selection.py) · [断网恢复与跳转](../apps/web/e2e/candidate-adoption-recovery.spec.ts) |
| 筛选后采纳本批候选 | 「加入对话」与纳入集合的勾选独立。输入框上方显示对话引用，可移除单条或清空，刷新后与服务端范围一致 | 「用例审阅」中的全选和全部排除仅更新筛选命中的可编辑候选，按会话、集合、候选编号和版本整批校验。排除可撤回，只有确认采纳才写入正式集合。「用例审阅」和全部候选列表存在筛选外勾选时可仅纳入匹配且已勾选的候选，或提交当前批次或列表的全部勾选项。分别显示数量，空范围不能提交。两种操作均校验实际提交的候选 ID 和版本 | [批量勾选校验](../apps/api/tests/test_codex_candidate_sync.py) · [筛选内采纳](../apps/web/e2e/workspace-case-tags.spec.ts) · [批次范围](../apps/web/e2e/candidate-adoption-scope.spec.ts) |
| 连续编辑候选或正式用例 | 手工更新候选后可继续对话改写。正式用例勾选范围未变时，后续修改沿用上一轮方案，采纳前不写入正式库 | 用例审阅可直接编辑候选，列表可编辑候选和正式用例。Ctrl/⌘ + S 保存，「保存并下一条」沿筛选结果进入同类用例。关闭候选抽屉可继续编辑，切换勾选保留在写草稿。脑图与详情分别修改不同字段时合并，同一字段冲突时保留输入并提示 | [连续编辑](../apps/web/e2e/case-review-navigation.spec.ts) · [多轮与正式修订](../apps/web/e2e/case-modification-acceptance.spec.ts) |
| 分批审阅改写方案 | 在工作区统一勾选和提交。详情仅应用本条勾选字段，筛选时默认只应用匹配项，跨筛选提交需显式选择全部勾选。整条未勾选的用例保留待审，明确丢弃的建议结束审阅 | 在同一浏览器页签刷新后按会话、方案和版本恢复字段勾选。「应用已选修改」只提交实际勾选的字段和用例。「采纳当前结果」可结束无需变更的审阅，不创建修订 | [批量审阅](../apps/web/e2e/bulk-review-recovery.spec.ts) · [选择范围](../apps/web/tests/workbench-review.test.ts) |
| 从列表或审阅结果打开用例详情 | 审阅期间保留当前对话、筛选条件和勾选范围 | 桌面单空间的会话与结果共用集合标题，输入区按文字高度伸缩。审阅区显示本批勾选数及总数，选择 AI 参考不影响是否入库。用例审阅列表在标题旁显示来源，支持通过「添加条件 → 来源」按全新生成、参考已有用例、Excel 参考生成、参考改写、直接复用或导入筛选。详情保留可展开的来源证据。列表省略自动草稿序号和重复模块，保留正式编号。草稿序号可搜索并在详情显示。鼠标悬停、键盘聚焦时显示行操作，触屏和窄列表常显，纳入勾选框始终可见。桌面工作台使用较紧凑的字号和控件。工作区可用宽度达到 740px 时，候选详情与列表并排，独立滚动。详情默认占工作区的 42%（360–480px）。拖动分隔线或聚焦后按左右方向键调宽，浏览器记住设置，双击分隔线恢复默认。左侧对话和集合标题宽度不变，当前行随键盘切换保持可见，关闭详情恢复列表宽度。空间不足时改用浮层，手机上从底部展开。↑ ↓ 切换用例，焦点在候选详情正文或纳入勾选框时，Enter 切换当前用例的纳入状态。长按、组合键、输入法选词和编辑正文不触发切换。关闭或按 Esc 回到当前条目。变更保留逐字段勾选，查询和执行显示对应快照。宽屏列表保留编辑和调宽操作，筛选外有勾选时提示数量 | [抽屉与键盘](../apps/web/e2e/case-review-navigation.spec.ts) · [长文本](../apps/web/e2e/long-review-accessibility.spec.ts) · [编辑](../apps/web/e2e/case-inline-edit.spec.ts) · [批量审阅](../apps/web/e2e/bulk-review-recovery.spec.ts) |
| 从对话输入框的「工具」打开用例操作 | 生成、检索和覆盖分析收在工具菜单中。对话区保留「先确认测试点」「先梳理需求」和附件快捷操作。提交后按收到的事件纵向更新步骤，向上阅读历史时保留滚动位置 | 工具菜单不挤压输入框或消息区，提交后自动关闭。任务步骤与正式写入结果分别展示 | [对话内工作流](../apps/web/e2e/workflow-in-conversation.spec.ts) |
| 在新对话或集合工作台查看 Agent 处理过程 | 发送后自动展开，显示本次等待时长、当前阶段、规划和最近的调用。手动收起后仍可查看阶段或停止任务，新事件保持收起。收到模型处理事件时，普通问答也能展开回看 | 结束后默认收起。历史耗时取自服务端本轮处理记录，不含跨轮等待，旧消息无计时则省略。只展示公开事件、计划和核验过的结果，不显示模型内部推理或工具参数 | [实时与历史展示](../apps/web/e2e/workflow-in-conversation.spec.ts) · [阶段与耗时](../apps/web/tests/workbench-progress.test.ts) · [取消和重放](../apps/api/tests/test_workbench_progress_integration.py) |
| 工作台识别内部项目 | 目录可用时输入名称或别名自动预选。发送后按对话保留，允许手动切换、取消或恢复识别。开启需求梳理后，内部项目先核对用户说明的用途与使用对象，外部项目可单列模型知识参考 | 服务端验证空间权限和项目身份。用户自述项目类型不改变授权范围。内部项目背景追问计入轮次，已给出时跳过。模型知识不作为验收证据。两个 Agent 运行时按当前集合、项目与有效资料读取历史。切换后仅可编辑、勾选和采纳当前范围的设计候选。旧异步任务不得跨项目使用 | [自动绑定](../apps/api/tests/test_conversation_projects.py) · [项目背景](../apps/api/tests/test_context_project.py) · [模型与上下文](../apps/api/tests/test_workbench_internal_project.py) · [项目选择器](../apps/web/e2e/new-conversation-first-use.spec.ts) |
| 普通工作台新建用例 | 未开启 Agent 时，纯文字新需求可直接进入候选审阅。开启「先确认测试点」会先生成结构化测试说明。已有候选、修订计划、引用资料与复用流程保留规划确认 | `generation-models` 声明可用性。直达流程仍执行需求分析、自动规划、质量检查和必要的澄清，不生成用户确认记录，不直接入库 | [新对话与已绑定集合](../apps/api/tests/test_candidate_adoption_selection.py) |
| 从 Codex 通用草案生成候选 | 未绑定用例集、未绑定内部项目且未开启「先梳理需求」时，可按明确目标生成通用草案。被追问后回复「继续」沿用最近指定的数量和平台。选择已有集合或新建集合后默认直接生成候选。若打开「先确认测试点」，点「审阅测试点」进入原对话的「测试设计」。在树中按功能审阅测试点，刷新或只读查询后仍可回到待审计划。点「确认并生成候选」后进入「用例审阅」 | 新界面直达候选时显式传 `direct_generation: true`。省略该参数仍需确认测试点。确认时复核集合、选择版本、项目与规划，每个勾选的测试点生成一条待审候选。一次确认只处理选中范围，未选项保留在原对话。同范围重试返回原结果，更换范围重试返回冲突。保留来源消息，标明待核实，正式入库需另行采纳。已转入的旧草案按原平台和场景回看测试点。指定的必要资料有缺口时先澄清 | [候选与项目隔离](../apps/api/tests/test_codex_chat_preview.py) · [对话转入审阅](../apps/web/e2e/new-conversation-first-use.spec.ts) |
| 在新对话与集合工作台口述需求 | 点麦克风开始、取消或停止转写。Qwen3-ASR-1.7B 接收 16 kHz 单声道 WAV。结果追加到草稿，编辑后手动发送 | 转写按空间鉴权。本地识别失败不会转发到远端。未配置或失败时保留输入。原始录音不落库，不占 Context 额度 | [本地与远程](../apps/api/tests/test_qwen_asr.py) · [两个输入框](../apps/web/e2e/context-pack.spec.ts) · [真实转写](../apps/web/e2e/dictation-live.spec.ts) |
| 在新对话梳理需求 | 启用「先梳理需求」后选快速、标准（默认）或深入。确认集合前可取消。新会话独立构建，可在历史中手动沿用同账号、项目、集合内的已确认版本 | 仅启用的知识检索可在准备时调用，普通扩展仍须单独开启。确认前不执行模型调用 | [准备与取消](../apps/api/tests/test_landing_context_prepare.py) · [可选工具](../apps/api/tests/test_conversation_tool_switches.py) |
| 在工作台准备语音测试需求 | 开启 Context Build，按任务展示声源、声音用途、输入方式与时机、输出产物、对照基准和判定口径。点击每条来源核对原文 | 区分唤醒、建模、转录、合成和说话人分段。只追问影响所选范围的决策。普通登录不引入语音要求，术语释义不提供通过标准 | [技能](../apps/api/src/casepilot_api/workbench_skills/context-builder.md) · [回归](../apps/api/tests/test_voice_context.py) · [可选术语](enterprise-extensions.md#提供-context-术语释义) |
| 在 Codex 工作区生成候选 | 「先梳理需求」默认关闭，可点「用附件生成」。先查授权资料。快速档不追问，标准档最多 3 轮，深入档在调用额度内继续核对。每轮最多 3 问。每次构建跨消息累计 15 次模型调用，包含截图和复核。第 13 次起只处理阻塞项，第 15 次停止。未决范围须排除，部分设计需明确确认 | Context Build 关闭时仍可查看共享版本与历史，新设计只使用本轮需求。开启后先展示测试目标和待补充问题，再按待测能力展示规则状态、完整通过标准与触发条件。展开规则可核对条件、观察项和来源。梳理设置、模型知识与测试资料可展开查看，排除项、部分范围及未读截图保持可见。测试点及候选关联已核实的规则编号。只在确认后发布共享需求。携带 Context 版本的快捷消息核对原集合与项目，旧窗口遇到范围变化时保留输入，不能发布另一范围的同号版本。「先确认测试点」默认关闭，按账号和空间保存。直接生成保留设计和证据，人工采纳后才加入正式集合 | [需求摘要](../apps/web/tests/context-review.test.ts) · [上下文与引用](../apps/web/e2e/context-pack.spec.ts) · [真实模型](../apps/web/e2e/context-live.spec.ts) · [开关与检索](../apps/api/tests/test_codex_context_build.py) · [规则校验](../apps/api/tests/test_context_rules.py) |
| 指定新增数量 | 在「工具」→「生成与找用例」选择自动或 1–20 条。普通聊天和改写不带数量，成功生成后清空 | 仅对指定数量的生成操作校验整批条数。已有候选保持顺序，新批次追加。Codex 直接分批生成时，若首轮可按编号唯一定位缺项，只重试缺失或校验失败的条目一次。合并后检查数量和重复，拒绝部分写入 | [批次完整性](../apps/api/tests/test_codex_batch_generation.py) · [数量约束](../apps/api/tests/test_codex_requested_case_count.py) · [请求范围](../apps/web/tests/workbench-agent-stream.test.ts) |
| 参考已有用例生成 | 待发送区区分「预览导入」与「参考 Excel 生成」。同时提供表格和需求时，两者都可查阅。也可选择工作区用例后点「参考生成」 | 按集合名检索时先解析集合，再限定范围查找用例。跨集合引用显示所选标题，多条参考按数量汇总，详情保留各条来源。逐条复用或改写时，若已指定本轮选中且读取过的正式用例版本，按标题、前置条件、操作和预期逐字比对。相同标为「直接复用」，不同标为「参考改写」。按原表用例编号混合生成时，工作台只接受本轮从已授权 Excel 中读取的唯一编号，按具体行区分直接复用、参考改写，并将独立新增的用例计入全新生成。仅参考表格写法时保留「Excel 参考生成」。新候选保留参考来源，不替换示例。导入支持中英文表头，预览不入库，导入选填项仅在预览弹窗显示 | [混合附件](../apps/api/tests/test_codex_context_build.py) · [参考生成](../apps/web/e2e/codex-workflow.spec.ts) · [表头](../apps/web/tests/test-case-excel.test.ts) |
| 审阅并改写 Codex 候选 | 在对话中直接说明用例编号、标题和修改要求，也可在工作区勾选后输入修改要求。「对话修改」定位到输入框。对话区不再提供选定、移除或单独改写按钮。发送等待当前选择及输入草稿保存成功，刷新后不恢复已发送的草稿 | 工作区按回执更新当前候选、版本和勾选状态，同批次改写保留审阅页签。列表和详情展示测试点，分阶段生成按批次匹配。缺少测试点时省略该行，步骤预期保留在详情中。改写保留测试点、未改的预期和引用。「待采纳」勾选框单独决定采纳范围，点击采纳按钮后才入库 | [对话与工作区同步](../apps/web/e2e/workspace-case-tags.spec.ts) · [无预选改写](../apps/api/tests/test_codex_draft_revision.py) · [测试点和来源](../apps/web/e2e/candidate-point-navigation.spec.ts) · [改写与自动保存](../apps/web/e2e/context-pack.spec.ts) · [分阶段](../apps/api/tests/test_codex_phased_draft_tool.py) |
| 需求不完整，随后补充测试对象 | 追问缺失信息，允许继续提问 | 阻塞项未解决时禁止确认规划。补充后按新版本审阅测试点，旧版本不能覆盖当前规划 | [知识与澄清](../apps/web/e2e/agent-knowledge-flow.spec.ts) |
| 审阅规划脑图 | 保留当前请求的进度和失败提示 | 按主功能和实际节点高度排布分支，可搜索需求引用，详情保留跨功能关联。长树滚动时保持字号。模型覆盖建议、生成策略和生成范围默认收起，待补充、待澄清和待补齐的数量在有对应项时直接显示。已确认的测试说明不再提示待确认 | [长树导航](../apps/web/e2e/planning-tree.spec.ts) · [规划工作区布局](../apps/web/e2e/planning-responsive.spec.ts) · [覆盖建议](../apps/web/tests/planning-coverage-review.test.ts) |
| 从计划树按范围生成 | 对话草案按原消息序号确认，结构化说明按版本和测试点 ID 确认。原文、引用、复用规则和入库选择保持独立 | 待确认的计划默认勾选可生成项，支持逐点或整组切换，空选禁用生成。聚焦分支（F）、搜索和切换层级仅改变视图。显示视图外已选数量，点「仅选当前结果」才收窄到匹配项。同一浏览器标签内刷新和切回计划保留勾选。支持全屏、空格切换选择、Esc 退出分支。历史计划只读，覆盖缺口继续按报告复核 | [计划范围](../apps/web/e2e/workspace-section-navigation.spec.ts) · [草案选择和切换](../apps/web/e2e/new-conversation-first-use.spec.ts) · [确认接口](../apps/api/tests/test_codex_chat_preview.py) |
| 在测试设计中切换视图与筛选 | 筛选只影响当前显示，不改变勾选和生成范围 | 点击版本标题切换历史版本。列表和脑图共用「筛选」中的模块、平台、风险、来源和覆盖状态。收起时保留条件数和匹配数，可一键清空。正式覆盖率始终按当前版本统计，切换版本清空筛选 | [设计筛选与版本切换](../apps/web/e2e/workspace-tool-routing.spec.ts) |
| 从测试设计追溯用例 | 查询结果和已采纳用例限定在当前集合。确认全部缺口时逐点核对，漏点和重复关联不生成候选 | 默认展开至测试点，可按层级展开、折叠分支或搜索需求引用、功能、测试点和关联用例。搜索仅影响显示。覆盖计划按状态分支展示比对依据。旧对话有明确平台时保留平台分组。若原文小节能逐条唯一匹配全部标题，按场景显示，平台标签仍可搜索。工具栏支持缩放和全局显示。整图可见时也能从空白处或节点上拖动平移，松手不触发展开、跳转或勾选。全局显示恢复居中。「只看模块」显示各分支测试点数量和占比，切回时保留展开状态与勾选。同名一对一候选展开显示步骤和预期。按生成时的规划版本、批次或报告识别测试点，保留同名和多对多关系。分阶段生成即使乱序返回也沿用原始测试点编号。手动关联和解除只接受当前集合及项目的最新可见设计。编辑候选时保留原始归属与引用 | [场景分组](../apps/web/e2e/new-conversation-first-use.spec.ts) · [计划树](../apps/web/tests/workspace-plan-tree.test.ts) · [关联模型](../apps/web/tests/candidate-planning.test.ts) · [设计范围与关联](../apps/api/tests/test_design_lifecycle.py) · [部分采纳](../apps/web/e2e/workspace-case-tags.spec.ts) · [缺口校验](../apps/api/tests/test_codex_workflow.py) |
| 选择测试点并生成 | 进度、完成与失败对应当前请求。规划已打开时仅在工作区提供生成按钮，选中测试点时只显示选中范围的生成操作 | 候选保留测试点归属，可单独审阅。只有用户明确采纳的内容才进入正式集合，刷新可追溯 | [语音通话](../apps/web/e2e/doubao-voice-flow.spec.ts) · [部分采纳](../apps/api/tests/test_partial_generation_commit.py) |
| 对已生成的候选发起 AI 审阅 | 普通工作台确认规划后，生成通过基础校验即返回候选。语义校验和需求依据核对由用户单独发起，不占用对话 | 「用例工作区」的「质量」页签审阅本批，全部候选的列表和脑图保留全部可审阅候选的 AI 审阅操作，省去重复的业务核对提示。仅核对有风险的额外断言，按版本显示问题。刷新、取消、重试均保留候选，审阅期间可编辑或采纳 | [生成与审阅分离](../apps/agent/tests/test_deferred_candidate_review.py) · [审阅任务](../apps/api/tests/test_candidate_review_jobs.py) · [独立按钮](../apps/web/e2e/candidate-ai-review.spec.ts) · [实测](test-reports/candidate-ai-review-2026-12-16.md) |
| 生成 VoiceAI 候选并连续改写 | 说清话轮、触发条件与可观察结果，缺少时延口径时不猜测阈值。Codex 标注疑似重复与未关联候选的测试点 | 局部修改以选中的最新版本为准，只改操作时保留原预期和引用。改写失败不扩大范围，正式写入仍需确认 | [生成规范](test-case-generation-standard.md) · [批量生成](../apps/agent/tests/test_compact_review.py) · [连续改写](../apps/api/tests/test_codex_draft_revision.py) · [真实模型](../apps/api/tests/test_codex_voice_workflow.py) |
| 勾选后连续调整、切换或刷新 | 发起操作时使用已确认的范围和版本 | 保存中禁止带旧目标执行。保存失败后恢复服务端选择。旧版会话有待确认的改写时，只保留用户与服务端共同选中的目标，避免重新勾选已移除的用例。失效或混合选择禁止扩展按子集执行 | [选择恢复](../apps/web/e2e/workbench-selection-recovery.spec.ts) · [示例扩展](../apps/web/e2e/enterprise-example.spec.ts) |
| 引用少量正式用例并改写 | 即使已勾选，仍按本轮的优先级、数量和排除条件判断范围。等待首批时不提示清空筛选。 | 小批量文本修改可并行生成和校验，每批通过校验后展示预览。全部完成才能采纳，预览期间保留所有原版本。 | [范围回归](../apps/api/tests/test_workbench_semantic_scope.py) · [并行校验](../apps/agent/tests/test_rewrite_review.py) · [预览提示](../apps/web/tests/context-review.test.ts) |
| 查询、改写或删除用例 | 查询只读。范围有歧义时先澄清，写入必须有可核对的目标、差异和确认 | 查询保留待确认的修改。用例审阅集中展示修改要求、处理状态和涉及数量。若有未完成项，可填写只针对这些项的重试指令。取消不写入，修改任务完成或失败时立即获取结果，事件丢失时轮询恢复。确认时批量复核范围与版本。可单独采纳未冲突的建议。提交中含版本冲突的写入时，该次提交整体失败。未写入项保持原基线，提案外的依赖和后续自动执行仍须校验。批量改写的条目只接受变更集审批，替换时保留沿用条目并作废其余待审条目。已删除用例无法再采纳单条修订。失败不显示为成功 | [待确认时查询](../apps/web/e2e/qa-dialogue-depth.spec.ts)（真实模型） · [未完成项与重试](../apps/web/e2e/deep-task-boundaries.spec.ts) · [修改验收](../apps/web/e2e/case-modification-acceptance.spec.ts) · [变更集与单条审批](../apps/api/tests/test_workbench_carryover_scope.py) · [分项审阅](../apps/api/tests/test_workbench_approval_hooks.py) |

后台每 0.5 秒检查一次待投递任务，过期的调度消息可丢弃，未投递的业务任务保留在数据库中重试。已投递满 7 天的记录每小时清理一次。见[任务投递与清理](../apps/agent/tests/test_task_outbox.py)。

知识索引按需启用。普通生成路径可先审阅测试说明与规划。工作台快照可用 `X-CasePilot-View: workbench` 省略重复的说明正文和原始证据。保存带证据引用的说明时，服务端核对当前会话、说明 ID 和基线版本，恢复原始证据。默认接口及下载保留完整内容。见[版本与批量审批回归](../apps/api/tests/test_workbench_approval_hooks.py)。启用工作台 Agent 后，按实际运行时验证工具调用、提案及回执，允许直接准备候选。可选的上下文构建流程单独验收。各路径共用正式写入的人工确认要求。执行任务读取冻结的正式修订，执行结果不改变资产状态。保存和改派先锁定任务再锁记录，关闭后拒绝写入。任务列表支持可选分页，列表和详情按批次读取汇总及冻结版本。见[执行任务并发和查询次数](../apps/api/tests/test_execution_run_consistency.py)。

执行进度按已保存的执行记录计算。通过、不通过、跳过和堵塞均计入已执行，已执行数除以用例总数得到进度。多任务汇总时先合并计数，同一用例在不同任务中分别计算。结束任务可以保留未执行用例，任务状态与执行进度分开筛选。列表的参与成员包括改派前后登记的执行人，详情的执行人按当前分配筛选。

## 工作台代码入口

| 改动范围 | 入口与约束 |
| --- | --- |
| 测试说明与分批生成 | API 与 Agent 共用 [说明渲染函数](../apps/agent/src/casepilot_agent/brief_contract.py)。仅当正文与完整渲染结果完全一致时，批次才省略重复的规划树。确认、下载和分批生成时原样保留用户编辑和旧版正文。 |
| 会话与工具动作 | [路由入口](../apps/api/src/casepilot_api/conversations.py) 组合各模块路由。普通消息进入 [inbox.py](../apps/api/src/casepilot_api/conversation/inbox.py)。[澄清回答](../apps/api/src/casepilot_api/conversation/operations.py) 只能恢复当前账号、空间、集合和会话下等待输入的任务。工具经 [dispatch.py](../apps/api/src/casepilot_api/conversation/dispatch.py) 核对原始用户消息后准备动作。用例范围、候选、变更审批分别由同目录的 `scope.py`、`candidates.py` 和 `changes.py` 处理。 |
| 勾选、草稿、候选审阅与面板 | [工作台组件](../apps/web/components/case-workbench.tsx) 组合 [各项交互](../apps/web/features/workbench/)。切换会话或集合时隔离旧请求，提交前等候选中范围保存成功。对话面板可调至 320–720 像素，刷新后恢复已保存宽度，保存失败时显示提示。 |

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
  e2e/workbench-navigation-ownership.spec.ts e2e/workspace-tool-routing.spec.ts e2e/coverage-plan.spec.ts \
  e2e/workbench-selection-recovery.spec.ts e2e/rewrite-selection-confirmation.spec.ts e2e/workbench-use-case-mvp.spec.ts \
  e2e/candidate-point-navigation.spec.ts e2e/candidate-ai-review.spec.ts e2e/test-planning.spec.ts \
  e2e/attachment-composer.spec.ts e2e/attachment-compatibility.spec.ts e2e/image-attachment-capability.spec.ts \
  e2e/excel-case-import.spec.ts e2e/case-description.spec.ts e2e/excel-export.spec.ts e2e/case-automation.spec.ts \
  e2e/case-navigation.spec.ts e2e/case-review-navigation.spec.ts e2e/workspace-case-tags.spec.ts e2e/case-task-workspace.spec.ts \
  e2e/workspace-query-role.spec.ts e2e/long-review-accessibility.spec.ts e2e/execution-compact.spec.ts \
  e2e/case-inline-edit.spec.ts e2e/case-polish.spec.ts e2e/bulk-review-recovery.spec.ts e2e/workspace-user-flow.spec.ts
```

以上浏览器清单覆盖日常主线回归。安装示例后另跑 [示例验收脚本](../examples/enterprise/ci/check.sh)。真实模型场景需单独启用，例如 [待确认改写期间查询](../apps/web/e2e/qa-dialogue-depth.spec.ts) 的 S1，验收时检查原提案和追问目标是否保持不变。

### 工作台真实模型验收

[工作台专项回归](../apps/web/e2e/workbench-modular-live.spec.ts) 会注册临时账号、上传两行合成用例、写入正式集合并消耗模型额度。请先为隔离环境设置 `CASEPILOT_E2E_BASE_URL` 和 `CASEPILOT_E2E_API_URL`，确认 Web 指向同一 API。服务端和 worker 使用真实模型及文件索引服务，启动异步 worker 和 beat。以下开关只选择浏览器测试，切换运行时需同步重启相关服务。

1. 启用 Codex App Server 工作台并指定模型。运行四种需求梳理与测试点确认组合，以及上传 Excel 后直接改写指定行的场景。

   ```sh
   CASEPILOT_MODULAR_LIVE=codex pnpm --dir apps/web exec playwright test \
     e2e/workbench-modular-live.spec.ts --workers=1 --output=test-results/codex \
     -g 'generation|Excel attachment'
   ```

2. 关闭工作台 Agent，使用普通会话，为 API 和改写 worker 配置相同的真实生成模型。验证普通修改的取消与采纳，再预览导入 Excel，修改其中一条正式用例。

   ```sh
   CASEPILOT_MODULAR_LIVE=ordinary pnpm --dir apps/web exec playwright test \
     e2e/workbench-modular-live.spec.ts --workers=1 --output=test-results/ordinary \
     -g 'formal case'
   ```

两组分别应通过 5 项和 2 项。对照各场景的 `receipts.json` 和截图，核对 Codex 报告的用量、改写任务的模型和阶段记录、采纳前后的集合及修订号。通过任务 ID 复核服务端的实际调用和用量。保留本地验收证据，避免提交运行产物。
