# CasePilot 材料索引

> 当前实现版本：CasePilot V1.0
> 产品真相：端到端测试 → 当前实现 → Figma → 文档
> 最近同步：2026-07-30

## 产品材料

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

- [企业扩展与上游同步指南](./enterprise-extensions.md)涵盖工作台按钮、页面、空间 API 和手动合并上游更新。
- [自然语言端到端首轮验收报告（2026-10-09）](./test-reports/natural-language-e2e-2026-10-09.md)：真实模型完整链路、分批与取消、千条界面观察；保留4项问题及首次失败/复测证据。
- [自然语言全量验收及修复复测报告](./test-reports/natural-language-full-acceptance-2026-10-09.md)：80条逐项判定、修复证据、性能样本与未关闭问题。
- [自然语言深度验收评测集合（2026-10-09，80条设计场景）](./evaluations/casepilot-natural-language-eval-2026-10-09.md)：生成、修改、重写、多轮采纳、失败恢复、性能与易用性；含机器可读集合、预留表达及结果模板。
- [自动化用例绑定上传接口](./automation-case-binding-api.md)：字段、批量上传与绑定状态。
- [四段式用例生成与脑图端到端验收（2026-09-15）](./acceptance-four-section-mind-map-2026-09-15.md)
- [产品原则重构与端到端验收 V1](./casepilot-product-principles-acceptance-v1.md)
- [开发基线](./development-baseline-v1.md)
- [开发进度](./development-progress.md)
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
- 当前运行版本已启用 AI 工作台、异步生成任务、知识来源选择和真实模型候选生成；
  质量评分与需求覆盖仍需分层呈现，复杂文件解析与生产凭证治理属于后续服务端里程碑。
- 正常连接状态不常驻顶部；只有异常影响操作时才提示。

## 当前实现与路线图边界

- V1.0 已包含新对话、历史恢复、知识索引、阻塞澄清、结构化测试说明、
  分阶段候选生成、列表/脑图评审、正式集合交接和 QA 执行。
- 已包含 Generation Job API、Celery Agent、Mock/真实 Provider、混合知识检索
  与正式 Revision；外部连接器、自动化脚本与自动发布仍在路线图中。
- V0.x 验收文件仅保留历史证据；当前资产/执行状态边界以
  [V1.0 交互规格](./product-interaction-design.md) 和端到端测试为准。
