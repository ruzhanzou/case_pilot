# 企业功能开发约定

先阅读 [目录与接入示例](README.md)。下列路径相对仓库根目录。

1. 检查 `enterprise/web/register.tsx` 和 `enterprise/api/register.py`，查找已有页面、按钮、API 与同名工具。仅创建本次需要的入口，保留其他功能的注册。不要用公开示例覆盖内部文件。
2. 新功能按领域命名。以“缺陷中心”为例，前端放 `enterprise/web/features/defect-center/`，后端放 `enterprise/api/features/defect_center/`。项目已有约定时保持兼容。注册文件负责组合，业务逻辑放在功能目录。
3. 前端在 `index.ts` 组合路由和按钮，分别在 `page.tsx`、`action.tsx`、`client.ts` 实现页面、点击行为和请求。通过 `@/extensions/sdk` 接入。仅需按钮时允许只注册 `workbenchActions`，仅需页面时允许只注册 `routes`。不要往主线导航或工作台组件塞企业判断。
4. 后端通过相对导入汇总 `routes.py` 和 `tools.py`，让它们共用 `service.py` 的业务逻辑与权限检查。按服务端空间、角色、目标归属过滤。凭据仅在服务端读取。Agent 只开放只读工具。
5. 依赖勾选的操作必须检查 `busy`、`selectionPending`、`selectionVersion` 和目标列表，服务端重新核验会话、集合、选择及修订。空或失效选择不得默认为全量。正式写入仍需预览并由用户确认。
6. 私有测试留在 `enterprise/`。按实际改动运行 [验证清单](README.md#验证与交付)，至少验证入口可达、授权边界与原有注册仍有效。新增或移除入口后重启相应进程。回复中列出 URL、按钮位置、注册项、测试结果和仍需的环境。

仅开发企业功能时，默认不改 `apps/`、`examples/enterprise/` 或上游同步脚本。Web 依赖放 `enterprise/web/package.json`，同步必要的根锁文件变更。发现缺少扩展点时，写清现有契约的限制和所需的最小通用接口。
