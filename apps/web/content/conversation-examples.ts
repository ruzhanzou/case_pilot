export const conversationExamples = [
  {
    title: "生成登录用例",
    description: "覆盖正常流程、频控、过期和弱网场景",
    prompt:
      "为手机号验证码登录生成测试用例，覆盖正常流程、频控、验证码过期和弱网场景。",
  },
  {
    title: "梳理测试范围",
    description: "先问答，不创建用例集合",
    prompt: "一个完整的支付退款功能通常需要覆盖哪些测试维度？",
  },
  {
    title: "查空间资产",
    description: "查询用例、集合、Playlist 和执行任务",
    prompt: "查询所有用例资产、用例集、Playlist 和执行任务",
  },
] as const;
