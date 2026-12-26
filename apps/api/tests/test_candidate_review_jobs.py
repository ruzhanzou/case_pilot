"""Optional review uses its own queue and immutable, versioned candidate snapshots."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from casepilot_agent import tasks
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from test_workbench_bridge_integration import setup

from casepilot_api import candidate_review, generation
from casepilot_api.conversation import runtime
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import GenerationJob, TaskOutbox, WorkspaceCandidate
from casepilot_api.task_outbox import enqueue_task

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def workspace(monkeypatch):
    # Exercise the transactional outbox without racing any external worker.
    def enqueue_later(db, *args, **kwargs):
        enqueue_task(db, *args, **kwargs)
        for row in db.new:
            if isinstance(row, TaskOutbox):
                row.available_at = datetime.now(UTC) + timedelta(days=1)

    monkeypatch.setattr(candidate_review, "enqueue_task", enqueue_later)
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **kw: None)
    monkeypatch.setattr(runtime.settings, "workbench_agent_enabled", False)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, _, thread = await setup(client)
        url = f"/api/v1/conversations/{thread['id']}"
        work = f"/api/v1/workspaces/{thread['id']}"
        turn = await client.post(
            f"{url}/messages",
            json={
                "content": "为账号密码登录功能生成测试用例",
                "intent_override": "CASE_GENERATE",
            },
        )
        assert turn.status_code == 202, turn.text
        await asyncio.to_thread(tasks.draft_test_brief.run, turn.json()["action"]["job_id"])
        brief = (await client.get(url)).json()["test_briefs"][-1]
        for point in brief["content"]["planning"]["test_points"][:2]:
            response = await client.post(
                f"{work}/test-briefs/confirm",
                json={
                    "version": brief["version"],
                    "selected_test_point_ids": [point["id"]],
                },
            )
            assert response.status_code == 202, response.text
            await asyncio.to_thread(
                tasks.generate_test_cases.run, response.json()["action"]["job_id"]
            )
        view = (await client.get(url)).json()
        assert len(view["candidates"]) == 2
        targets = [{"id": c["id"], "version": c["version"]} for c in view["candidates"]]
        yield client, url, view, targets


async def test_review_is_independent_of_generation_editing_and_adoption(workspace):
    client, url, before, targets = workspace
    reviews = f"{url}/candidate-reviews"
    assert (await client.get(f"{reviews}/latest")).json() is None
    assert all(
        before["generation_reviews"][row["generation_job_id"]]["ai_review_available"]
        for row in before["candidates"]
    )
    assert not any(
        stage["stage"] in {"test_case.semantics_checked", "test_case.grounded"}
        for run in before["workflow_runs"]
        for stage in run["stages"]
    )
    first, duplicate = await asyncio.gather(
        client.post(reviews, json={"candidates": targets}),
        client.post(reviews, json={"candidates": targets[::-1]}),
    )
    assert first.status_code == duplicate.status_code == 202, first.text
    job = first.json()
    assert duplicate.json() == job == (await client.get(f"{reviews}/latest")).json()
    assert job["status"] == "queued" and job["reviewed_count"] == 0 and job["total_count"] == 2
    assert all(set(item) == {"id", "version", "ref"} for item in job["candidates"])
    assert (await client.get(url)).json() == before
    conflict = await client.post(reviews, json={"candidates": targets[:1]})
    assert conflict.status_code == 409 and conflict.json()["detail"] == "candidate_review_running"
    with get_session_factory()() as db:
        delivery = db.scalars(select(TaskOutbox).where(TaskOutbox.task_id == job["id"])).one()
        assert delivery.task_name == "casepilot.agent.review_candidates"
        assert delivery.task_args == [job["id"]]
        payload = db.get(GenerationJob, UUID(job["id"])).input_payload
        assert "conversation_id" not in payload
        assert payload["candidates"][0]["snapshot"] == before["candidates"][0]["snapshot"]

    edited, accepted = before["candidates"]
    edit = await client.patch(
        f"/api/v1/workspace-candidates/{edited['id']}",
        json={
            "base_version": edited["version"],
            "snapshot": {**edited["snapshot"], "title": "更新的标题"},
        },
    )
    assert edit.status_code == 200, edit.text
    commit = await client.post(
        f"/api/v1/workspaces/{before['id']}/candidates/commit",
        json={
            "candidate_ids": [accepted["id"]],
            "candidate_versions": {accepted["id"]: accepted["version"]},
        },
    )
    assert commit.status_code == 200, commit.text
    saved = (await client.get(url)).json()
    assert saved["candidates"] == [edit.json()]
    await asyncio.to_thread(tasks.review_candidates.run, job["id"])
    latest = (await client.get(f"{reviews}/latest")).json()
    assert latest["status"] == "completed" and latest["reviewed_count"] == 2
    assert [{k: row[k] for k in ("id", "version", "ref")} for row in latest["results"]] == (
        job["candidates"]
    )
    assert all(row["grounding_status"] == "unverified" for row in latest["results"])
    assert (await client.get(url)).json() == saved
    assert (await client.post(reviews, json={"candidates": targets})).status_code == 409


async def test_failed_and_cancelled_review_only_resume_an_identical_snapshot(
    workspace, monkeypatch
):
    client, url, before, targets = workspace
    reviews = f"{url}/candidate-reviews"
    monkeypatch.setattr(generation, "after_commit", lambda *args: None)

    async def start():
        response = await client.post(reviews, json={"candidates": targets})
        assert response.status_code == 202, response.text
        return response.json()

    first = await start()
    partial = {**first["candidates"][0], "grounding_status": "not_needed", "issues": []}
    with get_session_factory()() as db:
        job = db.get(GenerationJob, UUID(first["id"]))
        job.status, job.stage, job.error_code = "failed", "failed", "TimeoutError"
        job.output_payload = {"results": [partial]}
        db.commit()
    latest = (await client.get(f"{reviews}/latest")).json()
    assert latest["error_code"] == "provider_temporarily_unavailable"
    retry = await start()
    assert retry["id"] != first["id"] and retry["results"] == [partial]
    cancel = await client.post(f"/api/v1/generation-jobs/{retry['id']}/cancel")
    assert cancel.status_code == 200, cancel.text
    assert (await client.get(f"{reviews}/latest")).json()["status"] == "cancelled"
    assert (await client.get(url)).json() == before
    resumed = await start()
    assert resumed["results"] == [partial]
    await asyncio.to_thread(tasks.review_candidates.run, resumed["id"])
    results = (await client.get(f"{reviews}/latest")).json()["results"]
    assert results[0] == partial and len(results) == 2
    rerun = await start()
    assert not rerun["results"]  # Explicit re-review after completion starts over.
    with get_session_factory()() as db:
        job = db.get(GenerationJob, UUID(rerun["id"]))
        job.status, job.output_payload = "failed", {"results": [partial]}
        row = db.get(WorkspaceCandidate, UUID(targets[0]["id"]))
        row.snapshot = {**row.snapshot, "title": "变更后的快照"}
        db.commit()
    assert not (await start())["results"]


async def test_review_rejects_foreign_invalid_or_mixed_targets_before_enqueue(workspace):
    client, url, before, targets = workspace
    reviews = f"{url}/candidate-reviews"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        foreign, collection, conversation = await setup(other)
        assert (await other.post(reviews, json={"candidates": targets})).status_code == 404
        assert (await other.get(f"{reviews}/latest")).status_code == 404
        own = f"/api/v1/conversations/{conversation['id']}/candidate-reviews"
        assert (await other.post(own, json={"candidates": targets})).status_code == 409
    for invalid in [targets[:1] * 2, [targets[0], {**targets[1], "version": 999}]]:
        assert (await client.post(reviews, json={"candidates": invalid})).status_code == 409
    for invalid in [[], targets[:1] * 501, [{**targets[0], "snapshot": {}}]]:
        assert (await client.post(reviews, json={"candidates": invalid})).status_code == 422
    source = before["candidates"][1]["generation_job_id"]
    with get_session_factory()() as db:
        job = db.get(GenerationJob, UUID(source))
        original = job.input_payload
        for field, value in [
            ("account_id", UUID(foreign["id"])),
            ("space_id", UUID(conversation["space_id"])),
            ("collection_id", UUID(collection["id"])),
            ("status", "running"),
            ("operation", "rewrite"),
            ("input_payload", {**original, "conversation_id": str(uuid4())}),
            ("input_payload", {**original, "output_contract": "legacy"}),
            ("input_payload", {**original, "runtime": "codex_app_server"}),
            ("input_payload", {**original, "persist_cases": True}),
            ("input_payload", {**original, "integration_generation_id": str(uuid4())}),
            ("input_payload", {**original, "confirmed_plan": {}}),
        ]:
            previous = getattr(job, field)
            setattr(job, field, value)
            db.commit()
            assert (await client.post(reviews, json={"candidates": targets})).status_code == 409
            view = (await client.get(url)).json()
            assert not view["generation_reviews"][source]["ai_review_available"]
            setattr(job, field, previous)
        db.commit()
    assert (await client.get(f"{reviews}/latest")).json() is None


async def test_latest_includes_other_reviewed_batches_only_for_the_saved_version(workspace):
    client, url, before, targets = workspace
    reviews = f"{url}/candidate-reviews"
    for target in targets:
        started = await client.post(reviews, json={"candidates": [target]})
        assert started.status_code == 202, started.text
        await asyncio.to_thread(tasks.review_candidates.run, started.json()["id"])
    latest = (await client.get(f"{reviews}/latest")).json()
    assert latest["reviewed_count"] == latest["total_count"] == 1
    assert [row["id"] for row in latest["results"]] == [targets[-1]["id"]]
    assert [row["id"] for row in latest["prior_results"]] == [targets[0]["id"]]
    assert "snapshot" not in latest["prior_results"][0]
    first = before["candidates"][0]
    updated = await client.patch(f"/api/v1/workspace-candidates/{first['id']}", json={
        "base_version": first["version"], "snapshot": {"title": "更新标题"},
    })
    assert updated.status_code == 200, updated.text
    assert (await client.get(f"{reviews}/latest")).json()["prior_results"] == []
