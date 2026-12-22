# 工作台百条用例验收

先从空集合查看测试点规划，确认后生成 Draft，再核验每条草稿的来源。另开独立会话验收分批生成、多轮改写、入库和正式维护。各会话使用隔离账号，页面完成业务操作，只读接口复核持久化内容。

## 测试点生成与 Draft

| 编号 | 从哪里操作 | 通过条件 |
| --- | --- | --- |
| P01 | 从 `/workbench` 发送图书馆预约需求，要求先生成 100 个测试点。新建集合 | 自动显示规划草稿，状态为 brief_review。用例尚未生成，候选和正式用例都为 0 |
| P02 | 展开「待补齐 100 个测试点」，查找「按完整书名查找图书」 | 能看到 100 个不同的测试点。详情展示预期和「候选用例（0）」 |
| P03 | 返回全局并确认规划 | 浏览器提交刚审阅的版本。自动进入「用例工作区 → 用例审阅」，10 个模块共 100 条 v1 草稿。标题唯一，每条只关联一个原测试点，100 个测试点均恰好关联一次。正式库仍为空 |
| P04 | 打开 LIB-001，再点击来源测试点 | 原测试点的候选从 0 变为 1。点击关联候选后回到同一条草稿，步骤和预期与服务端一致。在列表末尾能打开 LIB-100 |
| P05 | 在独立 Codex 对话中输入四条取消订单规则，点击「用例工作流 → 分析覆盖缺口」 | 工作区自动打开「测试计划」，逐条展示测试点和判断依据。空集合有 4 个缺口，0 条草稿 |
| P06 | 在计划中点击「确认并生成草稿」 | 自动进入「用例审阅」。4 条草稿的报告 ID、测试点 ID 和原文逐一匹配。详情可见步骤和预期，刷新后仍有 4 条，正式库为空 |
| P07 | 切换标签、改变范围、切换集合或查看更新后的结果 | 切换标签不触发生成。只计入缺失和部分覆盖，范围变化后禁用确认。旧报告和其他集合的报告不能覆盖当前结果 |

使用 `apps/web/e2e/workbench-points-drafts.spec.ts`，按模式分别启动独立前后端、数据库和 worker。Web 的 API 地址和 API 允许的 Web 来源需要匹配。每次执行会创建临时测试账号。

| CASEPILOT_POINTS_DRAFTS | 模型和入口 |
| --- | --- |
| hundred | 普通规划，关闭 Workbench Agent。按 `scripts/qa/point_library_fixture.py` 顶部说明启动隔离 worker，固定图书馆模型回复。实际执行规划、用户确认、任务和持久化 |
| plan | 普通规划，使用内置 Mock 模型，复验 8 个语音测试点与 8 条草稿 |
| codex | 开启 Workbench Agent，使用已配置的真实 Codex App Server。创建空集合后进入 `/workbench/conversations/<conversation-id>`，执行 P05、P06。产生实际模型调用 |

```sh
export CASEPILOT_E2E_BASE_URL=http://127.0.0.1:3186
export CASEPILOT_E2E_API_URL=http://127.0.0.1:8186
CASEPILOT_POINTS_DRAFTS=hundred pnpm --dir apps/web exec playwright test \
  e2e/workbench-points-drafts.spec.ts --workers=1 --output=../../output/workbench-100/points-rerun
```

保留每次运行的 video.webm、分步截图、stages.json、points.json 与 drafts.json。P07 使用 `apps/web/e2e/coverage-plan.spec.ts` 模拟接口单独检查。固定回复的 100 条与真实 Codex 的 4 条分别统计。真实供应商一次规划 100 条的超时记录仍保留。

## 独立会话中的分批生成与多轮维护

| 编号 | 用户操作 | 观察和判定 |
| --- | --- | --- |
| W01 | 从空集合发送图书馆预约需求，连续生成 5 批 | 每次回车发送原文，不指定意图或动作。自动进入「用例审阅」，每批显示本批 20 条。总数依次为 20、40、60、80、100。历史批次内容与标识不变 |
| W02 | 展开第一批执行记录，逐条审阅 | 技能和写候选工具各一次，顺序与回执一致。查看首条预期，下一条切换详情，Esc 关闭 |
| W03 | 进入「测试用例」并查找尾部用例 | 列表有 100 个独立候选，10 个模块各 10 条。检索 LIB-100 只命中一条，详情预期与服务端一致。清空后恢复全部 |
| W04 | 从列表切到脑图，在脑图搜索 LIB-001 | 保留上次查看位置，导航共 100 条。搜索后仅命中一条并进入视口。脑图开启虚拟渲染，按导航总数和实际定位核验 |
| W05 | 从脑图发消息查询 LIB-001、003、012 | 自动切到查询页，仅出现这三条，可打开对应版本。查询不修改数据 |
| W06 | 把查询的三条改为 P0，下一轮只说「将所选候选的标签改为核心回归」 | 第一次按编号，第二次沿用范围。自动回到列表且详情定位 LIB-001，三条依次升到 v2、v3，筛选 P0 恰好命中三条 |
| W07 | 改选 LIB-003、012、021，再改为 P2 | 只改选时内容不变。下一轮跨批修改三条，LIB-001 留在 v3，LIB-021 升到 v2 |
| W08 | 原位重新生成所选候选，追加刷新检查 | 三条保留原步骤并追加第二步，其他字段不变。每轮核对全部未选记录，候选总数保持 100 |
| W09 | 清空选择并刷新 | 列表恢复，LIB-003 为 v5、P2、核心回归，刷新检查仍在。此时正式库为空 |
| W10 | 从合并列表一次采纳全部，再刷新查询 | 100 个唯一正式编号，候选清零。标题、模块、类型、优先级、标签、前置条件及步骤与采纳前一致。查询正式用例可见新编号 |
| W11 | 要求将所选正式用例 LIB-001 改为 P1，展开差异再确认 | 确认前库内仍为 P0，确认后仅此条优先级变化且升一版。其余 99 条的版本和内容均不变 |
| W12 | 要求删除正式用例 LIB-004，在审阅时取消 | 预览恰好涉及一条。预览和取消都不改变正式数据 |
| W13 | 参考 LIB-002 新增一条中英文混合书名检索候选 | 自动回到审阅页，只有 LIB-101。参考信息绑定正式用例及修订。切换复用、已采纳和全部，并刷新，分别为 1、100、101 |
| W14 | 只删除参考候选，确认后刷新 | 删除前查看 LIB-101 的范围，确认后无候选。包括 LIB-002 在内的 100 条正式记录内容与修订均保持不变 |
| W15 | 补测未选目标、目标歧义、拒绝、澄清并采纳、选择保存失败 | 未确认不写入。首次保存失败恢复空范围，后续保存失败恢复上次已确认范围，下一次查询与恢复范围一致 |

### 改写核对表

| 标题前缀 | 初始 | 改优先级 | 改标签 | 换组后改优先级 | 原位重新生成 |
| --- | --- | --- | --- | --- | --- |
| LIB-001 | v1 P1 | v2 P0 | v3 P0 | v3 P0 | v3 P0 |
| LIB-003、012 | v1 P1 | v2 P0 | v3 P0 | v4 P2 | v5 P2 |
| LIB-021 | v1 P1 | v1 P1 | v1 P1 | v2 P2 | v3 P2 |
| 其余 96 条 | v1 P1 | v1 P1 | v1 P1 | v1 P1 | v1 P1 |

候选版本与正式修订分别计数。LIB 编号是合成场景的标题前缀，正式库另分配编号。

## 复跑与证据

使用新的 PostgreSQL、Redis、API、对应的 worker 和同源配置的 Web 测试环境，禁止指向生产集合。前端构建时的 `NEXT_PUBLIC_CASEPILOT_API_URL` 与测试 API 地址一致。启用 Codex App Server。按 [本地模型回放说明](../scripts/qa/codex_library_fixture.py) 配置仅限隔离环境的临时 `CODEX_HOME` 并启动回放服务。这个版本固定模型回复和测试数据，实际经过 App Server、CasePilot 工具、API、持久化和浏览器。

```sh
export CASEPILOT_E2E_BASE_URL=http://127.0.0.1:3177
export CASEPILOT_E2E_API_URL=http://127.0.0.1:8177
CASEPILOT_HUNDRED_JOURNEY=1 pnpm --dir apps/web exec playwright test \
  e2e/workbench-hundred-journey.spec.ts --workers=1 --output=../../output/workbench-100/main
```

录屏、截图、分段时间、消息与工具名分别保存在 Playwright 输出目录的 `video.webm`、`NN.png`、`checkpoints.json` 和 `turns.json`。可用 `original.json`、`revisions.json`、`revised.json`、`adopted.json`、`formal.json` 和 `reference.json` 对照变更。每次重跑应使用新的输出目录或事先归档。

真实 Codex 验收需单独启动连接已登录模型的隔离栈，去掉回放配置，改用该栈的 Web 和 API 地址。以下命令会发起实际模型请求，使用合成电商需求分批验证生成与跨批连续修改。模型输出可变，应以当次断言、截图和实际读回结果为准。

```sh
CASEPILOT_LIVE_CODEX_HUNDRED=1 pnpm --dir apps/web exec playwright test \
  e2e/workbench-hundred-model.spec.ts --workers=1 --output=../../output/workbench-100/codex
```

如需中断后续验，在首次运行前为临时账号设置 `CASEPILOT_LIVE_EMAIL` 和 `CASEPILOT_LIVE_PASSWORD`，邮箱使用 `@casepilot.test` 后缀。保留同一个隔离库和会话。续验时额外设置 `CASEPILOT_LIVE_RESUME_ID` 为页面 URL 中的会话编号，指定新的输出目录。只接受当前场景中按 20 条成批提交、尚未改写的候选。先验证恢复时的列表条数，再从下一批继续。验收完成后删除测试凭据。

若达到单轮调用上限，应明确显示上限及未提交状态，不得显示生成成功，刷新后以失败前的已保存结果为准。见 [调用上限与事务回滚回归](../apps/api/tests/test_codex_chat.py)。

普通规划模式的一次性百条请求使用 [真实规划验收](../apps/web/e2e/hundred-case-acceptance.spec.ts)，从 `/workbench` 新建对话。需配置实际供应商、模型、独立演示账号和规划 worker，并设置 `CASEPILOT_REAL_ACCEPTANCE=1` 与 `CASEPILOT_HUNDRED_MODEL`。将结果与 Codex 每批最多 20 条的路径分开报告。

补测使用 [正式用例审阅](../apps/web/e2e/case-modification-acceptance.spec.ts) 和 [选择失败恢复](../apps/web/e2e/workbench-selection-recovery.spec.ts)。分别注明模型回放、故障注入和外部服务的验证边界。
