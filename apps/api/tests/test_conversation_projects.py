"""Conversation project binding across HTTP requests, with a synthetic registry and model."""

from uuid import uuid4

import pytest
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, review
from test_landing_context_prepare import confirm_path

from casepilot_api.config import get_settings

PROJECT = {"id": "demo-app", "name": "Example App"}
ENTRY = {**PROJECT, "aliases": ["ExampleApp"]}


@pytest.fixture
async def project_space(sandbox, monkeypatch):  # noqa: F811
    client, _, _, _, _ = sandbox
    user = (await client.get("/auth/me")).json()
    sid = user["spaces"][0]["id"]

    def list_projects(db, account_id, space_id):
        assert str(account_id) == user["id"]
        if str(space_id) == sid:
            return [ENTRY.copy()]
        return [{"id": "elsewhere", "name": "Other App", "aliases": []}]

    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", list_projects)
    monkeypatch.setattr(get_settings(), "codex_app_server_models", "test-model")
    attach_server(monkeypatch, lambda *_: {
        "kind": "answer", "effect": "none", "message": "收到", "receipt_ids": [],
    })
    return sid


async def binding(client, wid):
    response = await client.get(f"/conversations/{wid}")
    assert response.is_success, response.text
    return response.json()["context"].get("internal_project")


@pytest.mark.asyncio
async def test_project_catalog_requires_membership(sandbox, project_space):  # noqa: F811
    client, _, _, _, _ = sandbox
    catalog = await client.get("/generation-models", params={"space_id": project_space})
    assert catalog.is_success, catalog.text
    assert catalog.json()["internal_projects"] == [ENTRY]
    denied = await client.get("/generation-models", params={"space_id": str(uuid4())})
    assert denied.status_code == 403
    assert "elsewhere" not in denied.text


@pytest.mark.asyncio
@pytest.mark.parametrize("bound", [False, True])
async def test_project_auto_binding_survives_refresh_and_autosave(
    sandbox, project_space, bound,  # noqa: F811
):
    client, post, collection, _, wid = sandbox
    if not bound:
        wid = (await post("/conversations", {"space_id": project_space}))["id"]
    send = f"/conversations/{wid}/messages"
    await post(send, {"content": "讨论登录场景"})
    assert await binding(client, wid) is None
    body = {"content": "检查 ExampleApp 登录场景", "client_request_id": str(uuid4())}
    turn = await post(send, body)
    assert turn["user_message"]["content"] == body["content"]
    assert await binding(client, wid) == PROJECT
    saved = await client.patch(f"/workspaces/{wid}", json={
        "draft_text": "继续", "expected_collection_id": collection if bound else None,
    })
    assert saved.is_success, saved.text
    assert saved.json()["context"]["internal_project"] == PROJECT
    await post(send, {"content": "继续分析异常情况"})
    assert await binding(client, wid) == PROJECT
    another = await post("/conversations", {"space_id": project_space})
    assert await binding(client, another["id"]) is None


@pytest.mark.asyncio
async def test_manual_project_and_opt_out_override_matching_and_replay(
    sandbox, project_space,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    send = f"/conversations/{wid}/messages"
    picked = {
        "content": "检查登录", "internal_project_id": "demo-app", "client_request_id": str(uuid4()),
    }
    first = await post(send, picked)
    assert await binding(client, wid) == PROJECT
    await post(send, {"content": "讨论 Example App", "internal_project_id": "off"})
    assert await binding(client, wid) is None
    assert await post(send, picked) == first
    assert await binding(client, wid) is None
    conflict = await client.post(send, json={**picked, "internal_project_id": "off"})
    assert conflict.status_code == 409
    await post(send, {"content": "ExampleApp 登录方式"})
    assert await binding(client, wid) is None
    await post(send, {"content": "继续讨论 Example App", "internal_project_id": "auto"})
    assert await binding(client, wid) == PROJECT


@pytest.mark.asyncio
async def test_unknown_or_out_of_space_id_cannot_replace_binding(
    sandbox, project_space,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    await post(path + "/messages", {"content": "分析 ExampleApp"})
    before = (await client.get(path)).json()
    assert before["context"]["internal_project"] == PROJECT
    for invalid in ("not-registered", "elsewhere"):
        denied = await client.post(path + "/messages", json={
            "content": "分析 ExampleApp", "internal_project_id": invalid,
        })
        assert denied.status_code == 422, denied.text
    after = (await client.get(path)).json()
    assert after["context"]["internal_project"] == PROJECT
    assert after["messages"] == before["messages"]


@pytest.mark.asyncio
async def test_first_turn_project_survives_context_collection_confirmation(
    sandbox, project_space, monkeypatch,  # noqa: F811
):
    client, post, collection, _, _ = sandbox
    wid = (await post("/conversations", {"space_id": project_space}))["id"]
    turn = await post(f"/conversations/{wid}/messages", {
        "content": "梳理 ExampleApp 的提醒功能", "context_build_enabled": True,
    })
    assert await binding(client, wid) == PROJECT
    attach_server(monkeypatch, lambda *_: review())
    response = await post(confirm_path(turn), {"collection_id": collection})
    assert response["action"]["type"] == "context_pack"
    assert response["user_message"]["id"] == turn["user_message"]["id"]
    assert await binding(client, wid) == PROJECT
