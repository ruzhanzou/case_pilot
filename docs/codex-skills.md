# 把 CasePilot 的用例设计方法带到 Codex

## 选一个入口

| 需求 | 调用方式 | 内容 |
| --- | --- | --- |
| 直接生成候选，用原版规范 | `$casepilot-test-case-generation` | CasePilot 仓库的完整原版，含输出契约、质量检查和 VoiceAI 专项设计 |
| 先比对已有用例、规划缺口，或改写选定用例 | `$casepilot-case-workflow` | 独立对话版，按工作台的业务流程改写，使用对话和可读取的文件 |

两个文件夹可独立安装，也可同时安装。每次直接点名所需 Skill。无需安装 CasePilot 服务即可根据提供的资料生成候选。

## 输出规则

两份 Skill 默认用英文生成新用例。中文提问、中文需求文档和中文界面都不会自动切换用例语言。要改用其他语言，请明确写出“用中文生成用例”或“用日语写用例”。说明、澄清和待确认项跟随对话语言。口令、精确文案、测试数据和来源编号保留原文，直接复用和局部改写不会翻译未改动的字段。

对话中每条用例按编号、标题、前置条件、操作与预期表格、引用的顺序输出。步骤通常为 1–4 行，操作以动词开头，预期直接写可观察结果。复杂流程保留必要步骤和全部独立检查点。提供 JSON Schema 时沿用规定的字段和类型。

## 安装

1. 解压后，选择名称以 `casepilot-` 开头的技能文件夹，整个复制到当前用户的 `~/.codex/skills/`。Windows 下默认是 `%USERPROFILE%\.codex\skills\`。自定义了 `CODEX_HOME` 时使用该目录下的 `skills`。遇到同名目录，先把原目录备份到技能目录之外。
2. 检查目录层级。例如，文件路径应为 `~/.codex/skills/casepilot-case-workflow/SKILL.md`。保留同级的 `references` 和 `agents` 目录。
3. 新开 Codex 对话，输入下方示例。若未发现技能，重启客户端并核对目录层级。

## 两个可直接试用的例子

**原版生成**

> 使用 $casepilot-test-case-generation。REQ-1 规定，天气播报过程中用户说“停止”，当前播报停止，界面回到聆听状态。请生成 1 条候选，列出前置条件、操作、可观察的预期和需求依据，不入库。

示例中的 TC-01 和 TP-01 为本轮编号。

### TC-01

**Title** Stop weather playback by voice

**Preconditions** The assistant is reading the weather forecast.

| Step | Action | Expected Result |
| --- | --- | --- |
| 1 | Say “停止” during playback. | Playback stops. The assistant returns to listening mode. |

**References** TP-01 · REQ-1

核对英文步骤中是否原样保留“停止”，以及两个预期是否齐全。需求没有指定停止耗时，不能自行添加时延门槛。再加上“请用中文生成用例”重试，字段顺序应保持一致。

**先比对，后补充**

> 使用 $casepilot-case-workflow。REQ-2 规定，首次成功支付扣款一次，相同支付单号再次提交不得重复扣款。已有用例 TC-1 v2 只验证首次成功支付后恰好扣款一次。请先列出已覆盖与缺失的测试点，等我确认再补用例。

> 确认上述规划。只生成重复提交场景，标注依据，保留待确认项。

核对是否只补重复提交场景、保留 TC-1 v2 的引用，并且没有虚构错误码或提示文案。

## 复现范围

要比较两边的效果，请使用相同模型和推理设置、相同需求及修订、相同参考用例与附件、相同输出要求。优先比较测试点覆盖、预期依据、可执行性、重复项与遗漏。模型输出可能有差异。

压缩包不含项目数据、账号配置或服务端工具。工作台的空间检索、服务器校验、版本管理、审批与正式入库依赖相应服务和授权。对话中的自查不能替代独立审阅。

原版来源为 CasePilot 仓库的 apps/agent/skills/test-case-generation。独立对话版根据工作台流程和用例生成规范整理，单独命名以区分原版。许可文件见 LICENSE。
