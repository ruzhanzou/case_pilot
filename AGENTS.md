# CasePilot 仓库开发指引

## 先判断功能属于哪里

- 企业内部页面、菜单、工作台按钮、私有接口、业务规则和 Agent 工具，先读 [企业开发指引](enterprise/AGENTS.md) 和 [目录与示例](enterprise/README.md)。即使从仓库根目录开始，也按这两份指引开发。
- 默认将企业功能放进 `enterprise/`。先查看已有注册文件，优先扩展同一业务模块。用户只给出功能名称时，沿用已有命名风格并从需求推导目录名。
- 主线通用能力和扩展接口由 `apps/` 维护，公开样例在 `examples/enterprise/`。修改主线时参考 [上游开发基线](docs/upstream-development.md)，保持未安装企业扩展时可独立运行。
- 企业需求超出现有接口时，先指出缺少的具体能力。把最小通用改动与内部业务实现分开，公开文件、示例和测试中不得包含内部代码、域名、数据或凭据。

## 快速定位

| 要改的内容 | 从哪里开始 |
| --- | --- |
| 企业路由、菜单、工作台按钮 | `enterprise/web/register.tsx` → `enterprise/web/features/<feature-name>/` |
| 企业 API、权限、业务规则和工具 | `enterprise/api/register.py` → `enterprise/api/features/<feature_name>/` |
| 上游扩展契约 | [Web SDK](apps/web/extensions/sdk.ts) · [API 加载器](apps/api/src/casepilot_api/extensions.py) · [工具契约](apps/api/src/casepilot_api/extension_tools.py) |

交付时说明改动路径、实际访问入口与验证结果。列明未验证的部分，不把模拟调用结果当成真实企业集成验收。
