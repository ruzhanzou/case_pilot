# CasePilot 用例生成与改写规范

在「新对话」说明被测对象，确认目标集合，按当前对话提示审阅测试点并生成候选。使用 Codex 工作台时可直接选「用例工作流 → 需求生成」。勾选候选的「改写目标」，输入本轮要求，选择「改写所选」。只有明确采纳或确认应用后，正式用例才会变更。

## 用例结构

正文分为标题、前置条件、操作步骤和预期结果。模块、类型、优先级、标签、测试点与证据引用单独保存。下面是一个合成的语音插话例子，假设需求明确规定用户说“停止”后结束播报并回到聆听状态。

```json
{
  "title": "天气播报期间插话停止并回到聆听",
  "preconditions": ["语音助手正在播报天气"],
  "steps": [
    {
      "action": "在天气播报尚未结束时，对麦克风说“停止”",
      "expected": "当前天气播报停止，界面切换为聆听状态"
    }
  ]
}
```

| 正文 | 存储字段 | 审阅要点 |
| --- | --- | --- |
| 标题 | `title` | 指明一个场景和验证目标，避免“功能测试”或仅用编号区分 |
| 前置条件 | `preconditions` | 仅列出已成立且有依据的环境、权限、身份和数据。无已知前提时使用 `[]` |
| 操作步骤 | `steps[].action` | 按顺序写出操作对象、触发条件和输入。要验证的动作不能提前写成已完成的前提 |
| 预期结果 | `steps[].expected` | 写出可观察的状态、输出、数据或副作用。未明确的文案、阈值和规则列为待确认项 |

新候选使用 1 至 4 行步骤，至少有一个操作和一个断言。确认测试点后的批量生成（`case_batch_v2`）要求每个操作同行填写预期。准备动作没有独立结果时与下一步合并，额外检查点可单列。Codex 草稿允许操作和检查点分行，每个非空预期必须关联本次可用的证据 ID。改写历史用例保留原有步骤结构，不套用新候选的四行限制。

## 各入口如何使用 Skill

| 流程 | 指引和质量检查 | 结果 |
| --- | --- | --- |
| 普通生成与 Agents SDK 工作台 | [生成 Skill](../apps/agent/skills/test-case-generation/SKILL.md) 按阶段加载。确认规划后按测试点分批生成，先恢复受保护字段、检查结构，再核对语义。有额外断言风险时核对原始资料 | 服务端关联需求、功能、测试点和候选。默认每批 5 条、最多 4 批并发。失败位置最多定向修复两轮，保留成功项 |
| Codex 直接生成 | Context 关闭时按需求生成，开启后使用已绑定的目标和补充回答。`stage_case_drafts` 检查正文、证据 ID 和重复项 | 候选待审阅。改标题但执行内容重复的用例保留并提示核对。没有单独的模型审阅 |
| Codex 分阶段生成 | 配置可信的[外置 Skill 包](architecture/codex-app-server-workbench.md)并开启分阶段生成后，`generate_case_drafts` 分开设计测试点、建立盲审清单、生成和审阅 | 没有测试点时提前结束。有阻断问题时至多返修一次，仍有阻断则不保存。未关联候选的测试点单独提示 |
| 候选连续改写 | Codex 每轮重新读取选中候选与版本，按 `step_updates` 中从零开始的 `step_index` 修改局部内容。增删、重排或重新生成时提交完整步骤 | 原候选递增版本。只改操作时保留原断言和证据，改预期时提供新依据。过期或混合选择须重新核对 |
| 正式用例改写 | [工作台改写 Skill](../apps/api/src/casepilot_api/workbench_skills/rewrite_cases.md) 按选中修订准备差异，批量改写校验失败时只返修失败目标一次 | 逐字段审阅。未确认的建议不能冒充已应用版本，确认时复核目标和版本 |

## VoiceAI 审阅要点

[内置语音设计指引](../apps/agent/skills/test-case-generation/references/voice-ai.md) 根据需求、测试点或当前可见资料按需加入。它不要求安装外置 Skill 包。仅采用有需求依据的检查项。

- **多轮纠正**　例如先问“明天上海天气”，再说“改成杭州”。分别检查第二轮应变更的城市和需要沿用的日期。
- **插话和恢复**　写清打断时的会话阶段，分别检查原播报、新输入和界面状态。需求未规定恢复方式时，记录缺口。
- **时间指标**　记录起止事件、单位、比较符和统计口径。首包到达、首次可听声音和端到端响应分别判定。
- **连续改写**　先改标题，再只改第 1 步操作。核对最新标题、原有独立断言、证据、未选条目和正式修订。检查点数量不变也可能丢失语义，仍需人工核对。

## 验证

在隔离 PostgreSQL 和 Redis 上完成迁移后，设置 `PYTHONPATH=apps/api/src:apps/agent/src:scripts/qa`。离线测试使用脚本响应验证结构、范围、修复次数和版本更新。

```sh
python scripts/qa/run_offline.py -q --asyncio-mode=auto apps/agent/tests/test_compact_review.py \
  apps/agent/tests/test_codex_voice_generation.py apps/agent/tests/test_codex_generation_phases.py \
  apps/api/tests/test_codex_draft_revision.py apps/api/tests/test_workbench_skills.py
```

真实模型测试使用合成需求，会产生模型调用。配置可用的 Codex App Server 后，在隔离环境执行 `CASEPILOT_RUN_REAL_VOICE_WORKFLOW=1 python -m pytest -qs apps/api/tests/test_codex_voice_workflow.py`。它验证生成、两次改写与正式集合保持为空。性能对比应分别记录阶段输入字节、模型返回的 token、重试次数、首批和整批时间。仅凭请求缩小不能判断速度或费用变化。
