# CasePilot 材料索引

[当前开发基线与回归优先级](./upstream-development.md) 于 2026-12-15 更新，覆盖对话与工作区协同、正式用例写入条件和企业扩展边界。下列版本化材料保留各自发布时的设计与验证结果。

## 使用与接入

- [用例知识库使用指南](./case-knowledge/README.md) 从上传资料、验证检索到生成候选、复用历史用例和维护来源。
- [知识库、MCP 与 Skill 接入](../README.md#知识库mcp-与-skill-接入) 说明本地资料、外部知识服务、资产 MCP 和生成 Skill 的配置与验证。
- [开放 API 与 MCP 客户端](./open-api.md) 包含令牌签发、资产查询和生成草稿示例。

## 产品材料

- [端到端用例生成动线（提案）](./case-generation-journey.md) 覆盖需求生成、参考生成、改写、失败恢复和正式入库验收。
- [产品设计](./product-design-v1.md)：定位、信息架构、界面与核心对象。
- [产品规格](./product-spec-v1.md)：功能需求、数据对象、API、AI 流程与验收标准。
- [用例生成规范](./test-case-generation-standard.md)：四段式用例结构、生成流程、兼容映射与发布门禁。
- [V1.0 端到端交互规格](./product-interaction-design.md)：七个真实产品状态、异常分支与人工门禁。
- [V1.0 发布与验收记录](./release-v1.0.0.md)：版本范围、自动化结果和 Figma 交付。
- [产品逻辑 Review](./product-logic-review-v1.4.md)：本轮统一决策、端到端检查和未完成风险。
- [V2.3 真实模型产品 Review](./product-review-v2.3-real-model.md)：真实任务证据、质量语义修正、用户动线与交互验收。
- [V2.2 豆包实时语音产品 Review](./product-review-v2.2-doubao-voice.md)：功能审查、交互决策、新用户动线与验收标准。
- [豆包实时语音通话测试需求](./requirements/doubao-realtime-voice-call.md)：范围、质量阈值、风险维度与开放问题。
- [轻量测试执行设计](./test-execution-design.md)：任务历史、任务创建、多人执行、结果记录与数据边界。

## 工程与验收

- [单任务生成 100 条候选的验收用例](./evaluations/case-generation-100.md) 含十个模块的逐点预期和可重放的结构化输入。另见[真实模型验收记录](./test-reports/case-generation-100-2026-12-16.md)。
- [内部团队与 Codex 开发入口](../enterprise/README.md) 列出路由、菜单、按钮、业务逻辑和测试的文件位置，并提供第二个模块的注册示例。
- [企业扩展与上游同步指南](./enterprise-extensions.md)涵盖工作台选择状态、页面、空间 API、Agent 查询工具和手动同步。
- [自然语言端到端首轮验收报告（2026-10-09）](./test-reports/natural-language-e2e-2026-10-09.md)：真实模型完整链路、分批与取消、千条界面观察；保留4项问题及首次失败/复测证据。
- [自然语言全量验收及修复复测报告](./test-reports/natural-language-full-acceptance-2026-10-09.md)：80条逐项判定、修复证据、性能样本与未关闭问题。
- [自然语言深度验收评测集合（2026-10-09，80条设计场景）](./evaluations/casepilot-natural-language-eval-2026-10-09.md)：生成、修改、重写、多轮采纳、失败恢复、性能与易用性；含机器可读集合、预留表达及结果模板。
- [自动化用例绑定上传接口](./automation-case-binding-api.md)：字段、批量上传与绑定状态。
- [四段式用例生成与脑图端到端验收（2026-09-15）](./acceptance-four-section-mind-map-2026-09-15.md)
- [产品原则重构与端到端验收 V1](./casepilot-product-principles-acceptance-v1.md)
- [V1.2 开发基线（历史）](./development-baseline-v1.md)
- [V0.6 开发进度（历史）](./development-progress.md)
- [V0.2 用例管理与 QA 执行验收](./acceptance-case-management-execution-v0.2.md)
- [V0.3 用例脑图与集合执行验收](./acceptance-mind-map-collection-execution-v0.3.md)
- [V0.1 登录与简单生成验收（历史）](./acceptance-login-generation-v0.1.md)
- [V0.5 执行任务历史与多人协作验收](./acceptance-execution-collaboration-v0.5.md)
- [V0.6 AI 用例工作台验收](./acceptance-ai-workbench-v0.6.md)
- [V0.7 用户动线、工作台与用例管理验收记录](./user-flow-acceptance-workbench-case-management-v0.7.md)

## 调研与设计

- [开源项目调研](./opensource-research.md)
- [Figma V1.0 端到端交互](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-38)
- [Figma V1.0 组件](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-30)
- [Figma V1.0 新对话](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-43)
- [Figma V1.0 结构化测试说明](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-45)
- [Figma V1.0 候选评审](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-46)
- [Figma V1.0 正式用例管理](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-47)
- [Figma V1.0 QA 执行](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=165-49)

以下为历史 Review 与旧版本证据：

- [Figma V2.3 产品 Review 与用户动线](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=138-275)
- [Figma V2.3 真实模型需求输入](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=138-25)
- [Figma V2.3 真实模型候选评审](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=138-73)
- [Figma V2.3 正式用例管理](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=138-158)
- [Figma V2.2 产品 Review](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=121-26)
- [Figma 豆包实时语音需求输入](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=117-26)
- [Figma 候选用例审阅](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=118-25)
- [Figma 豆包语音用例管理](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=119-25)
- [FigJam V2.2 用户动线](https://www.figma.com/board/cPmyMx4hJedZuyGZ1MNkIX)
- [Figma 脑图全屏 V4](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=110-25)
- [Figma 测试执行任务历史 V4](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=102-2)
- [Figma 多人协作执行详情 V4](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=77-3)
- [Figma 新建任务必填校验 V4](https://www.figma.com/design/fRnEKJHcshgCIa1CmYXbLx?node-id=111-25)

## 统一术语

- 用例集合和用例资产没有 QA 执行状态。
- 未执行、通过、不通过、跳过、堵塞只保存在独立执行任务中。
- 评审是 Review Event，发布状态属于 Revision/Baseline 生命周期。
- Candidate Revision 与 Published Revision 是版本生命周期，不作为用户可见状态列。
- 采纳记录表示用户选择保存候选。业务预期、需求覆盖和执行结果需要分别核验。

## 当前实现与路线图边界

- 常规生成先确认目标集合，按需使用知识库和阻塞澄清。候选评审、正式集合交接及 QA 执行是独立操作。
- 上游提供工作台选择同步及 Agent 只读工具接口，企业系统接入留在内部仓库。现有自动化用例绑定接口和脚本生成是不同能力。
- 迭代顺序、资产写入条件和验证命令见 [上游开发基线](./upstream-development.md)。早期验收文件保留发布时的证据。
