# 从外部应用或 MCP 使用 CasePilot

可以查询一个空间内的正式用例、用例集、Playlist 和执行任务。需要从需求文本生成用例时，可另行授权生成草稿。两种接入方式使用同一套个人令牌，均不提供正式入库、删除、发起执行或回写执行结果的操作。

## 准备服务和令牌

1. 按 [README](../README.md#运行依赖) 更新并启动服务。已有 Docker Compose 部署可执行 `docker compose up --build -d`，检查 `migrate` 成功退出。本机部署请先核对数据库地址，在仓库根目录执行 `.venv/bin/alembic -c apps/api/alembic.ini upgrade head`，再更新 Web、API、生成 worker 和 beat。令牌表由迁移 `20261222_0045` 创建。
2. 登录并切换到目标空间。点击左下角带 **API** 标记的账号头像，打开「开放接口 / API access」。为每个客户端创建独立令牌。默认有效期 30 天，可设 1–365 天。
3. 默认权限 `assets:read` 可读取该空间全部正式用例和执行结果。勾选「额外允许生成草稿」会增加 `cases:generate`，使用真实模型时可能产生费用。仅将令牌交给可信的客户端。
4. 立即保存只显示一次的令牌。将其作为密钥注入客户端环境变量 `CASEPILOT_OPEN_TOKEN`，避免写入仓库、聊天、URL 或日志。丢失后可在同一入口撤销再创建。账号停用、成员关系移除、令牌过期或撤销后，后续请求无法继续访问。

## 通过 HTTP 查询

以下 Bash 示例假设已设置 `CASEPILOT_OPEN_TOKEN`。把服务地址改成你的 API 地址，远程使用 HTTPS。默认本机 [Swagger 文档](http://127.0.0.1:8000/docs) 中，在 **Authorize → CasePilotToken** 填入令牌即可调试。注意将调试环境与生产环境分开。

```bash
export CASEPILOT_OPEN_API_URL=http://127.0.0.1:8000
api="$CASEPILOT_OPEN_API_URL/api/open/v1"
casepilot_request() {
  curl --fail-with-body -sS -H "Authorization: Bearer ${CASEPILOT_OPEN_TOKEN:?请先设置个人令牌}" "$@"
}

casepilot_request "$api/me"
casepilot_request "$api/catalog?kind=collections"
casepilot_request -G "$api/catalog" --data-urlencode kind=cases --data-urlencode 'search=登录 P0'
casepilot_request "$api/catalog?kind=playlists"
casepilot_request "$api/catalog?kind=tasks&search=my%20active"
```

所有路径以 `/api/open/v1` 开头。空间由令牌决定，详情请求使用目录 `items[].id` 返回的 UUID。

| 请求 | 用法 |
| --- | --- |
| `GET /me` | 查看 `space_id`、`scopes` 和 `expires_at` |
| `GET /catalog?kind=cases` | 查正式用例。支持编号、关键词和优先级，可加 `collection_id` 限定用例集。跨集合的同一用例返回一次 |
| `GET /catalog?kind=collections` | 查用例集及用例数。将选中的 ID 作为 `collection_id` 查询成员或发起生成 |
| `GET /catalog?kind=playlists` | 查 Playlist 及用例数 |
| `GET /catalog?kind=tasks` | 查执行任务和进度。可用 `my`、`active`、`completed`、`aborted` 等搜索词 |
| `GET /cases/{case_id}` | 查当前正式修订、所属集合、前置条件、步骤和预期结果 |
| `GET /playlists/{playlist_id}` | 按清单顺序返回用例摘要，保留清单指定的修订 |
| `GET /tasks/{task_id}` | 查状态统计及逐条执行结果，保留任务创建时的修订、实际结果与缺陷引用 |

目录的 `search` 最长 200 字，空格分隔最多 12 个词，多个词需同时匹配。分页从 `offset=0` 开始。目录 `limit` 默认 5，最大 25。Playlist 和任务详情默认 20，最大 100。根据 `total` 查看总数，若 `has_more` 为真，将 `offset` 增加本页 `items` 长度继续查询。

## 通过 HTTP 生成草稿

使用同时具备两项权限的令牌。下面沿用上面的 Bash 函数，填写一个已有用例集的 UUID。

```bash
collection_id='<用例集 UUID>'
casepilot_request -H 'Content-Type: application/json' "$api/generation-jobs" \
  -d "{\"collection_id\":\"$collection_id\",\"prompt\":\"为账号密码登录生成成功和失败场景的测试用例\"}"
```

创建成功返回 HTTP 202。保存响应中的 `id`，使用**发起任务的同一枚令牌**轮询。更换令牌后无法通过开放接口取回旧任务。

```bash
job_id='<生成任务 UUID>'
casepilot_request "$api/generation-jobs/$job_id"
```

- `queued` 或 `running` 时稍后再查询。创建请求超时后请先核对任务状态，重复提交可能重复生成。
- `awaiting_input` 时读取 `questions`，将实际的 `questions[].id` 填入下例的键，提交后继续查询。一次可提交 1–30 条回答。
- `completed` 时从 `test_cases` 读取草稿。草稿仅随该任务返回，不自动进入工作台候选区或正式集合。
- `failed` 或 `cancelled` 时停止轮询，可查看 `error_code`。持续排队时检查 worker、beat 和 Redis。

```bash
casepilot_request -H 'Content-Type: application/json' "$api/generation-jobs/$job_id/answers" \
  -d '{"answers":{"<问题 ID>":"使用手机号和短信验证码登录，验证码五分钟内有效。"}}'
```

生成采用服务端自动模型选择，仅读取提交的需求文本和补答，不接收附件或启用空间知识库。需求与每条回答均为 1–8000 字。

## 配置 MCP 客户端

MCP 通过客户端本地启动的 **stdio** 进程访问上述 HTTP API。在客户端机器按 [本机安装步骤](../README.md#不使用-docker-启动linuxmacos-或-wsl-2) 安装 Python 包。仅连接远程 API 时，客户端无需运行数据库或 worker。使用能导入 `casepilot_api` 的 Python 解释器，启动命令为 `python -m casepilot_api.asset_mcp`。

在客户端的密钥管理或环境变量转发设置中，向该进程提供 `CASEPILOT_OPEN_TOKEN`。以下示例适用于支持 `mcpServers` 的客户端。将两处 `/path/to/AICaseGen` 改为仓库绝对路径。已安装 `casepilot-api` 包的客户端可以省略 `PYTHONPATH`。服务地址仅包含协议、主机和可选端口，非本机回环地址必须使用 HTTPS。

```json
{
  "mcpServers": {
    "casepilot": {
      "command": "/path/to/AICaseGen/.venv/bin/python",
      "args": ["-m", "casepilot_api.asset_mcp"],
      "env": {
        "PYTHONPATH": "/path/to/AICaseGen/apps/api/src",
        "CASEPILOT_OPEN_API_URL": "http://127.0.0.1:8000"
      }
    }
  }
}
```

默认注册以下四个只读工具，参数和分页与 HTTP API 一致。

| 工具 | 参数 |
| --- | --- |
| `query_space_catalog` | `kind` 必填，支持 `search`、`offset`、`limit`。仅 `cases` 支持 `collection_id` |
| `get_case` | `case_id` |
| `get_playlist` | `playlist_id`，可加 `offset`、`limit` |
| `get_task` | `task_id`，可加 `offset`、`limit` |

若要生成草稿，在客户端为该进程增加环境变量 `CASEPILOT_MCP_ENABLE_GENERATION=true` 后重新启动，并使用已授权生成的令牌。此时增加 `start_case_generation(collection_id, prompt)`、`get_generation_job(job_id)` 和 `answer_generation_questions(job_id, answers)`。仅开启本地开关无法提升令牌权限。

## 排错与令牌管理

| HTTP 状态 | 检查项 |
| --- | --- |
| 401 | 缺少令牌或令牌已失效。检查 Bearer 请求头、有效期、账号和成员关系 |
| 403 | 令牌缺少请求所需的权限 |
| 404 | 对象不存在、已不可见、属于其他空间，或生成任务由其他令牌发起 |
| 409 | 任务当前不等待补答，重新查询状态 |
| 422 | 检查参数名、UUID、文本长度、分页范围和问题 ID |

MCP 会把上游 HTTP 错误显示为 `casepilot_http_状态码`。出现 `casepilot_unavailable` 时检查 API 地址、连接和超时。

管理令牌需站内登录会话。使用 `GET /api/v1/spaces/{space_id}/access-tokens` 列出本人在该空间的有效令牌，向同一路径发送 `POST` 创建令牌，请求示例为 `{"name":"QA assistant","expires_in_days":30,"scopes":["assets:read"]}`。使用 `DELETE /api/v1/spaces/{space_id}/access-tokens/{token_id}` 撤销。开放接口令牌无法代替登录会话，也不能自行签发新令牌。
