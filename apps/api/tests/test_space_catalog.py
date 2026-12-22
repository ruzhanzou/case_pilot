"""New-conversation inventory uses the caller's space without claiming a destination."""

from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import Account, Conversation
from casepilot_api.space_catalog import CatalogQuery, catalog_request
from casepilot_api.workbench_tools import WorkbenchTools


@pytest.mark.parametrize(
    ("content", "kinds", "search"),
    [
        ("查询所有用例资产与playlist task等", ["cases", "playlists", "tasks"], ""),
        ("当前空间里有哪些用例集？", ["collections"], ""),
        ("查一下当前空间中的所有用例", ["cases"], ""),
        ("查询登录相关的P0用例", ["cases"], "登录 P0"),
        ("查看我的执行任务", ["tasks"], "我的"),
        ("查看我的进行中任务", ["tasks"], "我的 进行中"),
        ("列出分配给我的任务", ["tasks"], "我的"),
        ("查询已终止的任务", ["tasks"], "已终止"),
        (
            "查询所有用例资产、用例集、Playlist 和执行任务",
            ["cases", "collections", "playlists", "tasks"],
            "",
        ),
        (
            "List all test cases, collections, playlists and execution tasks",
            ["cases", "collections", "playlists", "tasks"],
            "",
        ),
        ("Find all P0 test cases.", ["cases"], "P0"),
        ("Show my tasks", ["tasks"], "my"),
        ("CP-1832ABCD", ["cases"], "CP-1832ABCD"),
        ("查询 CASE-2839F2", ["cases"], "CASE-2839F2"),
        ("帮我查询一下所有的用例资产以及playlist和task等", ["cases", "playlists", "tasks"], ""),
        ("查询优先级为P0的用例", ["cases"], "P0"),
        ("list all workspace assets", ["cases", "collections", "playlists", "tasks"], ""),
        ("查询用例 CASE-2839F2", ["cases"], "CASE-2839F2"),
        ("查询到所有用例资产与playlist task等", ["cases", "playlists", "tasks"], ""),
    ],
)
def test_inventory_paging_intent(content, kinds, search):
    queries = catalog_request(content)
    assert [q.kind for q in queries] == kinds
    assert all(q.search == search for q in queries)


@pytest.mark.parametrize(
    "content",
    [
        "请帮我生成所有支付测试用例",
        "创建 playlist 并发起任务",
        "重写全部用例",
        "评审选中的所有用例",
        "查询支付集合中的用例",
        "查询用例后导出",
        "如何查询用例资产？",
        "查询候选用例",
        "查询「登录」集合里有哪些用例",
        "查看执行任务的失败用例",
        "查询任务 123 的用例",
        "执行所有用例",
        "给所有用例打标签 smoke",
        "把所有用例的优先级调整为 P0",
        "run all cases",
        "Delete all playlists",
        "List all cases then edit them",
    ],
)
def test_inventory_does_not_replace_scoped_or_action_intent(content):
    assert not catalog_request(content)


async def post(client, path, **data):
    response = await client.post(path, json=data)
    assert response.is_success, response.text
    return response.json()


async def register(client):
    return await post(
        client,
        "auth/register",
        email=f"{uuid4()}@casepilot.test",
        password="CasePilot123!",
        display_name="Catalog QA",
    )


async def seed(client):
    user = await register(client)
    space_id = user["spaces"][0]["id"]
    case_ids, collection_ids = [], []
    for name in ("账号", "订单"):
        group = await post(client, f"spaces/{space_id}/collections", name=name)
        collection_ids.append(group["id"])
        rows = await post(
            client,
            f"collections/{group['id']}/test-cases/batch",
            cases=[
                {
                    "title": f"{name}校验 {number}",
                    "module": name,
                    "case_type": "功能",
                    "priority": "P0" if number == 1 else "P2",
                    "tags": ["冒烟"],
                    "preconditions": [],
                    "steps": [{"action": "输入", "expected": "成功"}],
                }
                for number in range(3)
            ],
        )
        case_ids += [row["id"] for row in rows]
    playlist = await post(
        client,
        f"spaces/{space_id}/playlists",
        name="综合回归",
        case_ids=case_ids,
        source_collection_ids=collection_ids,
    )
    run = await post(
        client,
        f"spaces/{space_id}/execution-runs",
        playlist_id=playlist["id"],
        description="版本验收",
        assignee_ids=[user["id"]],
    )
    return user, space_id, case_ids, collection_ids, run


def api():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1/")


@pytest.mark.asyncio
async def test_unbound_inventory_is_scoped_paged_idempotent_and_read_only():
    async with api() as client, api() as other:
        user, space_id, cases, groups, run = await seed(client)
        await seed(other)
        thread = await post(client, "conversations", space_id=space_id)
        path = f"conversations/{thread['id']}"
        question = dict(
            content="查询所有用例资产、用例集、Playlist 和执行任务", client_request_id=str(uuid4())
        )
        turn = await post(client, path + "/messages", **question)
        replay = await post(client, path + "/messages", **question)
        assert replay["assistant_message"]["id"] == turn["assistant_message"]["id"]
        assert turn["action"]["type"] == "space_catalog"
        pages = {p["kind"]: p for p in turn["assistant_message"]["metadata"]["space_catalog"]}
        assert pages["cases"]["total"] == 6
        assert pages["cases"]["has_more"] and len(pages["cases"]["items"]) == 5
        assert {row["id"] for row in pages["collections"]["items"] if row["case_count"]} == set(
            groups
        )
        assert pages["playlists"]["items"][0]["case_count"] == 6
        assert pages["playlists"]["total"] == pages["tasks"]["total"] == 1
        assert pages["tasks"]["items"][0]["counts"] == {"not_run": 6}
        assert pages["tasks"]["items"][0]["id"] == run["id"]
        assert pages["tasks"]["items"][0]["source_name"] == "综合回归"

        async def read(kind, **params):
            result = await client.get(path + "/catalog", params={"kind": kind, **params})
            assert result.is_success, result.text
            return result.json()

        more = await read("cases", offset=5)
        assert not more["has_more"]
        assert {row["id"] for row in pages["cases"]["items"] + more["items"]} == set(cases)
        assert (await read("cases", search="P0 订单 冒烟"))["total"] == 1
        assert (await read("cases", search="%"))["total"] == 0
        assert (await read("tasks", search="我的 进行中 回归"))["total"] == 1
        assert (await read("playlists", search="其他"))["total"] == 0
        assert (await read("collections", search="账号"))["total"] == 1
        assert (await other.get(path + "/catalog?kind=tasks")).status_code == 404
        assert (await other.post("conversations", json={"space_id": space_id})).status_code in {
            403,
            404,
        }
        for invalid in (
            "kind=other",
            "kind=cases&limit=26",
            "kind=tasks&offset=-1",
            f"kind=cases&space_id={space_id}",
        ):
            assert (await client.get(path + "/catalog?" + invalid)).status_code == 422
        current = (await client.get(path)).json()
        assert not current["collection_id"] and len(current["messages"]) == 2
        assert not current["candidates"] and not current["operation_history"]
        bound = await post(client, "conversations", collection_id=groups[0])
        result = await client.get(f"conversations/{bound['id']}/catalog?kind=cases")
        assert result.status_code == 409
        with get_session_factory()() as db:
            tools = WorkbenchTools(
                db,
                db.get(Account, UUID(user["id"])),
                db.get(Conversation, UUID(thread["id"])),
                None,
                initial=True,
            )
            assert tools.catalog(CatalogQuery(kind="tasks"))["total"] == 1
        result = await client.patch(f"execution-runs/{run['id']}", json={"status": "aborted"})
        assert result.is_success, result.text
        assert (await read("tasks", search="已终止"))["total"] == 1
        # Cases whose only parent is deleted cannot be opened in the workspace.
        assert (await client.delete(f"collections/{groups[0]}")).status_code == 204
        assert (await read("cases"))["total"] == 3
        assert (await read("collections", search="账号"))["total"] == 0
        assert (await client.delete(f"test-cases/{cases[-1]}")).status_code == 204
        assert (await read("cases"))["total"] == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["agents_sdk", "codex_app_server"])
async def test_inventory_precedes_agent_dispatch_and_reuse_inference(monkeypatch, runtime):
    monkeypatch.setattr(get_settings(), "workbench_agent_enabled", True)
    monkeypatch.setattr(get_settings(), "workbench_agent_runtime", runtime)
    async with api() as client:
        user = await register(client)
        thread = await post(client, "conversations", space_id=user["spaces"][0]["id"])
        turn = await post(client, f"conversations/{thread['id']}/messages", content="搜索登录用例")
        assert turn["action"] == {"type": "space_catalog", "counts": {"cases": 0}}
