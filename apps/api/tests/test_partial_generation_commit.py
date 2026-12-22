"""Partial regeneration must preserve the remaining candidates and their authority."""

import asyncio
from uuid import UUID, uuid4

import pytest
from casepilot_agent import tasks
from httpx import ASGITransport, AsyncClient
from test_workbench_bridge_integration import setup

from casepilot_api import conversations
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import GenerationJob


@pytest.mark.parametrize("order", ["together", "older_first", "newer_first"])
@pytest.mark.asyncio
async def test_confirmed_branches_keep_their_original_job_and_share_one_review(monkeypatch, order):
    monkeypatch.setattr(conversations.settings, "workbench_agent_enabled", False)
    monkeypatch.setattr(conversations.settings, "agent_provider", "mock")
    monkeypatch.setattr(conversations, "enqueue_task", lambda *a, **k: None)
    monkeypatch.setattr(tasks.settings, "provider", "mock")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, collection, thread = await setup(client)
        cid = thread["id"]
        url = f"/api/v1/conversations/{cid}"
        workspace = f"/api/v1/workspaces/{cid}"
        listing = f"/api/v1/collections/{collection['id']}/test-cases"

        async def state():
            return (await client.get(url)).json()

        async def commit(rows):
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
        points = brief["content"]["planning"]["test_points"]
        jobs = []
        for point in points[:2]:
            result = await client.post(f"{workspace}/test-briefs/confirm", json={
                "version": brief["version"], "selected_test_point_ids": [point["id"]],
            })
            assert result.status_code == 202, result.text
            jobs.append(result.json()["action"]["job_id"])
            await asyncio.to_thread(tasks.generate_test_cases.run, jobs[-1])

        data = await state()
        assert len(data["candidates"]) == 2
        by_job = {row["generation_job_id"]: row for row in data["candidates"]}
        older, newer = [by_job[job] for job in jobs]
        if order == "together":
            # A foreign thread, a different confirmation or a superseded version
            # must reject the entire batch, even when the other candidate is valid.
            with get_session_factory()() as db:
                job = db.get(GenerationJob, UUID(jobs[0]))
                original = dict(job.input_payload)
                for change in (
                    {"conversation_id": str(uuid4())},
                    {"assistant_message_id": str(uuid4())},
                    {"confirmed_test_brief_version": brief["version"] + 1},
                ):
                    job.input_payload = {**original, **change}
                    db.commit()
                    blocked = await commit([older, newer])
                    assert blocked.status_code == 409
                    assert blocked.json()["detail"] == "candidate_source_operation_changed"
                    assert (await client.get(listing)).json() == []
                job.input_payload = original
                db.commit()
            stale = await commit([{**older, "version": older["version"] + 1}, newer])
            assert stale.status_code == 409
            assert stale.json()["detail"] == "candidate_version_conflict"
            batches = [[older, newer]]
        else:
            first, last = (older, newer) if order == "older_first" else (newer, older)
            batches = [[first], [last]]

        created = []
        for index, batch in enumerate(batches, start=1):
            result = await commit(batch)
            assert result.status_code == 200, result.text
            created.extend(item["id"] for item in result.json())
            data = await state()
            receipts = [
                message["metadata"] for message in data["messages"]
                if message["metadata"].get("action") == "candidates_committed"
            ]
            assert len(receipts) == index
            receipt = receipts[-1]
            assert receipt["collection_id"] == collection["id"]
            candidates = {row["id"]: row for row in batch}
            assert {item["candidate_id"] for item in receipt["adopted"]} == set(candidates)
            for item, case in zip(receipt["adopted"], result.json(), strict=True):
                candidate = candidates[item["candidate_id"]]
                assert item["version"] == candidate["version"]
                assert item["case_id"] == case["id"]
                assert item["revision_id"] == case["current_revision_id"]
                assert item["title"] == candidate["snapshot"]["title"] == case["title"]
            operation = data["operation_history"][-1]
            assert operation["status"] == (
                "awaiting_confirmation" if len(created) == 1 else "completed"
            )
            assert set(operation["result"]["test_case_ids"]) == set(created)
            assert len(data["candidates"]) == 2 - len(created)
        assert len(set(created)) == 2
        assert {row["id"] for row in (await client.get(listing)).json()} == set(created)
        assert not data["context"].get("active_mutation_task_id")


def test_query_identifies_a_named_collection_but_not_an_ordinary_case_property():
    matches = conversations._explicit_collection_mention
    assert matches("查询支付回归用例-123中的用例", "支付回归用例-123")
    assert not matches("查询支付回归用例-123中的用例", "支付")
    assert not matches("查询标题包含支付的用例", "支付")
    assert not matches("查询支付模块中的用例", "支付")
