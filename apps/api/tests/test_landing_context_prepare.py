"""Landing-page Context preparation uses the existing user message and collection gate."""

import json
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings
from casepilot_api.main import app


async def landing(c, post):
    space_id = (await c.get("/auth/me")).json()["spaces"][0]["id"]
    conversation = await post("/conversations", {"space_id": space_id})
    return "/conversations/" + conversation["id"]


def confirm_path(turn):
    op = turn["operation_plan"]["operations"][0]
    assert op["status"] == "awaiting_collection" and op["payload"]["action"] == "build_context"
    return f"/conversation-operations/{op['id']}/confirm-collection"


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [False, True])
async def test_prepare_after_confirmation_and_replay(sandbox, monkeypatch, create):  # noqa: F811
    c, post, collection, _, _ = sandbox
    path = await landing(c, post)
    calls = []
    attach_server(monkeypatch, lambda text, _: calls.append(text) or review())
    body = {
        "content": "梳理会议提醒的需求", "client_request_id": str(uuid4()),
        "context_build_enabled": True, "use_space_knowledge": False, "context_depth": "deep",
        "generation_strategy": "generate", "enabled_tool_names": [],
    }
    send = path + "/messages"
    turn = await post(send, body)
    assert turn == await post(send, body)
    mismatch = await c.post(send, json={**body, "context_build_enabled": False})
    assert mismatch.status_code == 409
    before = (await c.get(path)).json()
    assert not calls and not before["collection_id"] and not before["candidates"]
    confirm = confirm_path(turn)
    choice = {"create_collection_name": "提醒场景"} if create else {"collection_id": collection}
    result = await post(confirm, choice)
    assert result["action"]["type"] == "context_pack"
    assert result["action"]["status"] == "ready"
    assert result["user_message"]["id"] == turn["user_message"]["id"]
    assert result["operation_plan"]["status"] == "completed"
    replay = await post(confirm, choice)
    assert result["assistant_message"]["id"] == replay["assistant_message"]["id"]
    assert len(calls) == 1
    assert json.loads(calls[0].split("Input data:\n")[-1])["goal"] == body["content"]
    current = (await c.get(path)).json()
    assert current["collection_id"] and (create or current["collection_id"] == collection)
    context = current["context"]
    assert context["context_build_enabled"] and context["active_view"] == "context"
    assert context["context_pack"]["depth"] == "deep" and context["context_pack"]["rounds"] == 1
    assert context["context_pack"]["origin"] == turn["user_message"]["id"]
    assert len([m for m in current["messages"] if m["role"] == "user"]) == 1
    assert not current["candidates"] and not current["workflow_runs"]
    assert (await c.get(f"/collections/{current['collection_id']}/test-cases")).json() == []


@pytest.mark.asyncio
async def test_prepare_builds_independent_pack_and_can_be_cancelled(sandbox, monkeypatch):  # noqa: F811
    c, post, collection, _, wid = sandbox
    calls = []
    attach_server(monkeypatch, lambda text, _: calls.append(text) or review())
    await post(f"/conversations/{wid}/messages", context_req("已有生成依据"))
    path = await landing(c, post)
    body = {"content": "另一份需求", "context_build_enabled": True}
    cancelled = confirm_path(await post(path + "/messages", body))
    result = await post(cancelled.replace("/confirm-collection", "/cancel"), {})
    assert result["status"] == "cancelled"
    choice = {"collection_id": collection}
    assert (await c.post(cancelled, json=choice)).status_code == 409
    assert not (await c.get(path)).json()["collection_id"]
    confirm = confirm_path(await post(path + "/messages", body))
    turn = await post(confirm, choice)
    assert turn["action"]["type"] == "context_pack" and len(calls) == 2
    context = (await c.get(path)).json()["context"]
    assert context["active_view"] == "context" and context["context_build_enabled"]
    assert context["context_pack"]["goal"] == "另一份需求"
    original = (await c.get(f"/conversations/{wid}")).json()["context"]["context_pack"]
    assert original["goal"] == "已有生成依据"


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [True, False])
async def test_context_respects_knowledge_preference(sandbox, monkeypatch, enabled):  # noqa: F811
    c, post, collection, _, _ = sandbox
    path = await landing(c, post)
    searches = []
    monkeypatch.setattr(entry, "knowledge_mcp_tool", lambda *_: runtime.CodexTool(
        "search_internal_knowledge", "search", {"type": "object"},
        lambda args: searches.append(args["query"]) or {"hits": []},
    ))
    attach_server(monkeypatch, lambda *_: review("补充重放规则？", "重放规则"))
    turn = await post(path + "/messages", {
        "content": "提醒规则", "context_build_enabled": True, "use_space_knowledge": enabled,
    })
    result = await post(confirm_path(turn), {"collection_id": collection})
    assert result["action"]["status"] == "waiting"
    assert searches == (["重放规则"] if enabled else [])
    await post(path + "/messages", context_req("不提醒", 1, use_space_knowledge=False))
    assert searches == (["重放规则"] if enabled else [])


@pytest.mark.asyncio
async def test_context_only_for_supported_unbound_turns(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, wid = sandbox
    path = await landing(c, post)
    send = path + "/messages"
    body = {"content": "提醒规则", "context_build_enabled": True}
    assert (await c.post(f"/conversations/{wid}/messages", json=body)).status_code == 409
    catalog = await post(send, {**body, "content": "查询所有用例资产、用例集、Playlist 和执行任务"})
    assert catalog["action"]["type"] == "space_catalog"
    assert not (await c.get(path)).json()["collection_id"]
    monkeypatch.setattr(get_settings(), "workbench_agent_enabled", False)
    error = await c.post(send, json=body)
    assert error.status_code == 422 and error.json()["detail"] == "context_requires_codex"


@pytest.mark.asyncio
async def test_disabled_context_uses_the_normal_turn(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, _ = sandbox
    path = await landing(c, post)
    attach_server(monkeypatch, lambda *_: {
        "kind": "answer", "effect": "none", "message": "您好", "receipt_ids": [],
    })
    turn = await post(path + "/messages", {
        "content": "你好", "context_build_enabled": False, "enabled_tool_names": [],
    })
    assert turn["action"] == {"type": "workbench_agent", "status": "completed"}
    assert not turn["operation_plan"]
    assert not (await c.get(path)).json()["context"].get("context_build_enabled")


@pytest.mark.asyncio
async def test_context_rechecks_access_and_runtime_at_confirmation(sandbox, monkeypatch):  # noqa: F811
    c, post, collection, _, _ = sandbox
    path = await landing(c, post)
    prompt = await post(path + "/messages", {"content": "提醒规则", "context_build_enabled": True})
    confirm = confirm_path(prompt)
    choice = {"collection_id": collection}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as peer:
        user = await peer.post("/auth/register", json={
            "email": f"peer-{uuid4()}@casepilot.test", "password": "CasePilot123!",
            "display_name": "Peer",
        })
        assert (await peer.post(confirm, json=choice)).status_code == 404
        sid = user.json()["spaces"][0]["id"]
        foreign = (await peer.get(f"/spaces/{sid}/collections")).json()[0]["id"]
        assert (await c.post(confirm, json={"collection_id": foreign})).status_code in {403, 404}
    monkeypatch.setattr(get_settings(), "workbench_agent_enabled", False)
    error = await c.post(confirm, json=choice)
    assert error.status_code == 422 and error.json()["detail"] == "context_requires_codex"
    current = (await c.get(path)).json()
    assert not current["collection_id"]
    assert current["operation_plan"]["operations"][0]["status"] == "awaiting_collection"
