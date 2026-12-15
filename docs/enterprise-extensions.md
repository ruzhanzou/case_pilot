# 企业扩展与上游同步

外部仓库维护 `master`、扩展接口和公开示例。内部仓库保留完整的 Git 历史，独立维护
`enterprise/` 下的业务代码。两个注册文件均可选。缺少入口时不会显示额外按钮、注册额外页面或挂载额外 API。

| 需求 | 内部仓库新增的文件 | 主线提供的能力 |
| --- | --- | --- |
| 工作台按钮 | `enterprise/web/register.tsx` 的 `workbenchActions` | 新对话顶栏、集合工作区工具栏、会话与选择上下文 |
| 独立页面 | 同一文件的 `routes` | 登录态、空间切换、导航、标题、刷新、浏览器前进与后退 |
| HTTP API | `enterprise/api/register.py` 的 `router` | 固定路径前缀、账号会话和空间成员校验 |

## 用执行任务页验证扩展

在内部仓库或临时副本中执行。下面的命令会保留已经存在的注册文件。

```sh
cp -n examples/enterprise/web/register.tsx enterprise/web/register.tsx
cp -n examples/enterprise/api/register.py enterprise/api/register.py
pnpm install --frozen-lockfile
pnpm typecheck:web
docker compose up --build -d
```

登录后，在新对话顶栏或侧栏点击“执行任务”，进入 `/excutiontask` 查看当前空间最近的 50 个任务。
从集合工作台进入时，路径为 `/excutiontask/<collectionId>`，请求会带上集合筛选条件。
点击任务回到原生 `/executions/tasks/<runId>`。示例按需求保留了 `excutiontask` 的拼写，
改名只需调整[示例入口](../examples/enterprise/web/register.tsx)中的 `slug` 和对应的内部测试。

Web 在构建时加载入口，开发时新增入口后重启 Web。API 在进程启动时加载入口。
Docker 构建分别复制 `enterprise/web` 和 `enterprise/api`。变更后重建相关镜像。
扩展与主程序共享进程和权限，只接入经过审查的代码。凭据留在服务端，浏览器包中的代码和配置对用户可见。

## 注册工作台按钮和页面

入口默认导出符合 [WebExtensions](../apps/web/extensions/sdk.ts) 的对象。内部组件可按功能拆分到同目录，
再由入口汇总。工作台按钮和页面可以单独注册。

- 每个按钮使用唯一的 `id`，按声明顺序展示。按钮组件可以调用 `openPage(slug, ...segments)`，
  也可以直接请求 API。窄屏工具栏会隐藏按钮里的 `span`，建议同时提供图标、`title` 和 `aria-label`。
- 所有组件都能读取 `accountId`、`spaceId`、`spaceRole`、`locale`。按钮额外获得
  `mode`、`busy`、`conversationId`、`collectionId` 和 `selectedCaseIds`。
  新对话可能还没有会话或集合。选中列表只包含当前集合内勾选的正式用例，候选用例不在其中。
- 页面声明顶级 `slug`、中英文 `title` 和 `component`。提供 `icon` 就会增加侧栏入口。
  页面通过 `segments` 读取已解码的后续路径段。更换路径或空间时会重新挂载页面。
  `slug` 以小写字母开头，可含小写字母、数字和连字符。重复注册或占用系统路径会报错。
- 内部 Web 依赖放入 `enterprise/web/package.json` 并提交更新后的锁文件。保持 React 版本与主线一致。

## 注册 API

[示例 API](../examples/enterprise/api/register.py) 导出 FastAPI 的 `APIRouter`。
可以用相对导入和 `router.include_router(...)` 拆分业务模块。入口存在但导入失败或类型错误时，服务会拒绝启动。

主线统一加上 `/api/v1/spaces/{space_id}/extensions` 前缀。使用 `@router.get`、`@router.post`
等 FastAPI 路由装饰器。未登录返回 401，非空间成员返回 403。处理函数按 `space_id` 限制数据范围，
并根据业务检查角色、对象归属和写权限。前端按钮可见性不提供授权。

```ts
import { extensionRequest } from "@/extensions/sdk";

const tasks = await extensionRequest<Task[]>(spaceId, ["execution-tasks"], {
  query: new URLSearchParams({ collection_id: collectionId }),
});
```

传入未编码的路径段数组。适配器会编码路径、附加查询参数，并复用现有 API 地址、会话 Cookie、
错误处理和取消信号。对第三方系统的调用由内部 API 完成。

## 建立单向同步

在有权限访问两个仓库的内部环境操作。首次建立仓库时，从批准的上游克隆到本地，再把
`origin` 指向空的内部仓库。已有共同历史的内部仓库只需添加只读的 `upstream`。

```sh
git clone --branch master --origin upstream "$CASEPILOT_UPSTREAM_URL" casepilot-internal
cd casepilot-internal
git remote set-url --push upstream DISABLED
git remote add origin "$CASEPILOT_INTERNAL_URL"
git push -u origin master
git push origin refs/remotes/upstream/master:refs/heads/upstream/master
```

上游凭据只授予读取权限。内部 `master` 接受产品迭代和内部功能的合并提交，
`origin/upstream/master` 留作外部提交的纯镜像。使用完整引用区分内部镜像分支和
`refs/remotes/upstream/master`。同步 PR 使用 merge commit，保留两条提交历史。

### 手动同步上游更新

在内部仓库的完整克隆中，确保工作区干净后执行 [Git 同步脚本](../examples/enterprise/ci/prepare-sync.sh)。

```sh
sh examples/enterprise/ci/prepare-sync.sh
```

脚本从 `origin/master` 创建 `sync/upstream-<sha>`，在本地合并 `upstream/master`。
更新已合入或内部远端已有同名分支时，脚本会跳过。遇到冲突时，查看 `sync-conflicts.txt`，
解决冲突后继续合并，或执行 `git merge --abort`。

完成主线回归和内部验收后，手动将纯镜像和同步分支推送至内部 `origin`，再向内部 `master` 提交 PR。
脚本不会推送代码或创建 PR。

已安装执行任务示例时，可在完成数据库迁移和 Web 构建后运行
[浏览器验收脚本](../examples/enterprise/ci/check.sh)。将 `CASEPILOT_CI_DATABASE_URL` 和
`CASEPILOT_CI_REDIS_URL` 指向隔离的测试服务，然后执行 `sh examples/enterprise/ci/check.sh`。
脚本会启动本地 API 和 Web，创建测试账号与执行任务，并通过 Playwright 验证页面跳转。
