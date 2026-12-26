"""Reviewing saved generation results does not authorize any old plan or follow-up."""

import asyncio
from uuid import UUID, uuid4

import pytest
from casepilot_agent import tasks
from httpx import ASGITransport, AsyncClient
from test_workbench_bridge_integration import setup
from test_workbench_collection_selection import seed

from casepilot_api.conversation import runtime
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import ConversationOperation


@pytest.mark.asyncio
async def test_adoption_ignores_unrelated_chat_pin_but_still_checks_candidate_version(monkeypatch):
    monkeypatch.setattr(runtime.settings, "workbench_agent_enabled", False)
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **k: None)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, collection, thread = await setup(client)
        url = f"/api/v1/conversations/{thread['id']}"
        workspace = f"/api/v1/workspaces/{thread['id']}"
        turn = await client.post(url + "/messages", json={
            "content": "为账号密码登录功能生成测试用例", "intent_override": "CASE_GENERATE",
            "direct_generation": True,
        })
        await asyncio.to_thread(tasks.generate_test_cases.run, turn.json()["action"]["job_id"])
        row = (await client.get(url)).json()["candidates"][0]
        other = await seed(client, collection["id"], "Other")
        selected = await client.patch(workspace + "/selection", json={
            "base_version": 0, "targets": [{"kind": "case", "case_ids": [other["id"]]}],
        })
        assert selected.is_success
        edit = await client.patch(f"/api/v1/test-cases/{other['id']}", json={
            "base_revision_id": other["current_revision_id"], "title": "Edited",
            "steps": other["steps"],
        })
        assert edit.is_success
        body = {"candidate_ids": [row["id"]], "expected_collection_id": collection["id"]}
        for delta, status in [(1, 409), (0, 200)]:
            result = await client.post(workspace + "/candidates/commit", json={
                **body, "candidate_versions": {row["id"]: row["version"] + delta},
            })
            assert result.status_code == status, result.text
        assert [case["title"] for case in result.json()] == [row["snapshot"]["title"]]
        state = (await client.get(url)).json()["context"]["workbench_selection"]
        assert state == selected.json()["context"]["workbench_selection"]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["selected", "cleared", "partial"])
async def test_generated_drafts_survive_changes_to_rewrite_selection(monkeypatch, mode):
    monkeypatch.setattr(runtime.settings, "workbench_agent_enabled", False)
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **k: None)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, collection, thread = await setup(client)
        url = f"/api/v1/conversations/{thread['id']}"
        workspace = f"/api/v1/workspaces/{thread['id']}"
        listing = f"/api/v1/collections/{collection['id']}/test-cases"

        async def state():
            return (await client.get(url)).json()

        async def adopt(rows):
            return await client.post(f"{workspace}/candidates/commit", json={
                "candidate_ids": [row["id"] for row in rows],
                "candidate_versions": {row["id"]: row["version"] for row in rows},
            })

        turn = await client.post(f"{url}/messages", json={
            "content": "为账号密码登录功能生成测试用例", "intent_override": "CASE_GENERATE",
        })
        assert turn.status_code == 202, turn.text
        await asyncio.to_thread(tasks.draft_test_brief.run, turn.json()["action"]["job_id"])
        brief = (await state())["test_briefs"][-1]
        confirm = f"{workspace}/test-briefs/confirm"
        result = await client.post(confirm, json={"version": brief["version"]})
        assert result.status_code == 202, result.text
        await asyncio.to_thread(tasks.generate_test_cases.run, result.json()["action"]["job_id"])
        before = await state()
        first, second = rows = before["candidates"]
        operation = before["operation_history"][-1]
        follower_id = uuid4()
        with get_session_factory()() as db:
            db.add(ConversationOperation(
                id=follower_id, conversation_id=UUID(thread["id"]),
                message_id=UUID(operation["source_message_id"]), sequence=operation["sequence"] + 1,
                intent="CASE_QUERY", status="queued",
            ))
            db.commit()
        selection = f"{workspace}/selection"
        changed = await client.patch(selection, json={
            "base_version": 0, "targets": [{"kind": "case", "candidate_refs": [first["ref"]]}],
        })
        assert changed.status_code == 200, changed.text
        if mode == "cleared":
            cleared = await client.patch(selection, json={"base_version": 1, "action": "clear"})
            assert cleared.status_code == 200, cleared.text
        data = await state()
        review, follower = data["operation_history"]
        assert data["candidates"] == rows
        assert not review["result"].get("scope_stale")
        assert follower["result"]["scope_stale"]
        assert data["operation_plan"] is None
        assert (await client.post(confirm, json={"version": brief["version"]})).status_code == 409
        # A changed selection is never permission to adopt implicitly or on stale versions.
        assert (await client.post(f"{workspace}/candidates/commit", json={})).status_code == 422
        assert (await adopt([{**first, "version": first["version"] + 1}])).status_code == 409
        assert (await client.get(listing)).json() == []
        if mode == "partial":
            partial = await adopt([second])
            assert partial.status_code == 200, partial.text
            step = await state()
            assert [item["id"] for item in step["candidates"]] == [first["id"]]
            pins = step["context"]["workbench_selection"]["items"]
            assert [item["candidate_ref"] for item in pins] == [first["ref"]]
            assert not step["operation_history"][0]["result"].get("scope_stale")
            rows = [first]
        result = await adopt(rows)
        assert result.status_code == 200, result.text
        after = await state()
        assert after["candidates"] == []
        assert not after["context"].get("active_mutation_task_id")
        assert after["context"]["workbench_selection"]["items"] == []
        assert after["operation_history"][1]["status"] == "cancelled"
        assert len((await client.get(listing)).json()) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("bound", [True, False])
async def test_simple_request_goes_directly_to_candidate_review(monkeypatch, bound):
    monkeypatch.setattr(runtime.settings, "workbench_agent_enabled", False)
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **k: None)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        account, collection, thread = await setup(client)
        models = await client.get("/api/v1/generation-models")
        assert models.json()["direct_generation_available"] is True
        if not bound:
            thread = (await client.post("/api/v1/conversations", json={
                "space_id": account["spaces"][0]["id"],
            })).json()
        url = f"/api/v1/conversations/{thread['id']}"
        turn = await client.post(url + "/messages", json={
            "content": "为账号密码登录功能生成测试用例", "intent_override": "CASE_GENERATE",
            "direct_generation": True,
        })
        assert turn.is_success, turn.text
        if not bound:
            op = turn.json()["operation_plan"]["operations"][0]
            assert op["status"] == "awaiting_collection"
            turn = await client.post(
                f"/api/v1/conversation-operations/{op['id']}/confirm-collection",
                json={"collection_id": collection["id"]},
            )
            assert turn.is_success, turn.text
        action = turn.json()["action"]
        assert action["type"] == "generation"
        metadata = turn.json()["assistant_message"]["metadata"]
        assert metadata["direct_generation"] and "brief_operation" not in metadata
        await asyncio.to_thread(tasks.generate_test_cases.run, action["job_id"])
        state = (await client.get(url)).json()
        assert state["candidates"] and state["context"]["phase"] == "candidate_review"
        assert not state["test_briefs"]
        assert not any(m["metadata"].get("confirmation") for m in state["messages"])
        assert (await client.get(f"/api/v1/collections/{collection['id']}/test-cases")).json() == []
