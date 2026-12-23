from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from casepilot_agent.store import JobStore
from httpx import ASGITransport, AsyncClient
from kombu.exceptions import OperationalError
from redis import Redis
from sqlalchemy import event
from test_codex_workbench_acceptance import REQUIREMENT, ScriptedCodex

from casepilot_api import codex_workbench_entry, codex_workbench_runtime, generation
from casepilot_api.codex_workflow import duplicate_titles
from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import (
    Account,
    Conversation,
    ConversationOperation,
    GenerationJob,
    GenerationStatus,
    WorkbenchRun,
    WorkspaceCandidate,
)
from casepilot_api.workbench_sources import WorkbenchSources


@pytest.fixture
async def sandbox(monkeypatch):
    cfg = get_settings()
    monkeypatch.setattr(cfg, "workbench_agent_enabled", True)
    monkeypatch.setattr(cfg, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(codex_workbench_entry, "run_codex_workbench",
        lambda **kw: codex_workbench_runtime.run_codex_workbench(make_server=ScriptedCodex, **kw))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as c:
        async def post(path, body):
            r = await c.post(path, json=body)
            assert r.is_success, r.text
            value = r.json()
            # These journeys exercise downstream candidate operations. Explicitly
            # approve the reviewed design through the public API before continuing.
            if isinstance(value, dict) and (value.get("action") or {}).get("type") == "test_design":
                cid = value["conversation_id"]
                state = (await c.get(f"/conversations/{cid}")).json()
                plan = state["context"]["designs"][-1]
                assert plan["status"] == "draft"
                approval = await c.post(f"/workspaces/{cid}/design", json={
                    "action": "confirm", "version": plan["version"],
                    "collection_id": state["collection_id"],
                    "selected": [point["id"] for point in plan["points"]],
                })
                assert approval.is_success, approval.text
                value["action"] = approval.json()["messages"][-1]["metadata"]["codex_work"]
            return value
        user = await post("/auth/register", {
            "email": f"sync-{uuid4().hex}@casepilot.test", "password": "CasePilot123!",
            "display_name": "Sync Review",
        })
        sid = user["spaces"][0]["id"]
        a = (await post(f"/spaces/{sid}/collections", {"name": "Review A"}))["id"]
        b = (await post(f"/spaces/{sid}/collections", {"name": "Review B"}))["id"]
        w = (await post("/conversations", {"collection_id": a}))["id"]
        yield c, post, a, b, w

def keys(candidates):
    return {"candidate_ids": [v["id"] for v in candidates],
            "candidate_versions": {v["id"]: v["version"] for v in candidates}}


@pytest.mark.asyncio
async def test_bulk_inclusion_is_scoped_atomic_and_independent_of_adoption(sandbox):
    client, post, collection, other, wid = sandbox
    await post(f"/conversations/{wid}/messages", {"content": REQUIREMENT})
    await post(f"/conversations/{wid}/messages", {"content": "选中外置音箱那条"})
    url = f"/workspaces/{wid}/candidates/inclusion"

    async def state():
        return (await client.get(f"/conversations/{wid}")).json()

    before = await state()
    rows = before["candidates"]
    assert len(rows) >= 2 and all(row["included"] for row in rows)
    versions = keys(rows)["candidate_versions"]
    payload = {
        "expected_collection_id": collection, "candidate_versions": versions, "included": False,
    }
    assert (await client.patch(url, json={**payload, "candidate_versions": {}})).status_code == 422
    wrong_collection = {**payload, "expected_collection_id": other}
    assert (await client.patch(url, json=wrong_collection)).status_code == 409
    for invalid in ({rows[-1]["id"]: rows[-1]["version"] + 1}, {str(uuid4()): 1}):
        body = {**payload, "candidate_versions": versions | invalid}
        response = await client.patch(url, json=body)
        assert response.status_code == 409
        assert (await state())["candidates"] == rows

    assert (await client.patch(url, json=payload)).status_code == 204
    excluded = await state()
    assert not any(row["included"] for row in excluded["candidates"])
    assert keys(excluded["candidates"]) == keys(rows)
    assert excluded["context"]["workbench_selection"] == before["context"]["workbench_selection"]
    commit = f"/workspaces/{wid}/candidates/commit"
    assert (await client.post(commit, json=keys(rows))).status_code == 409
    first = {**payload, "included": True, "candidate_versions": {rows[0]["id"]: rows[0]["version"]}}
    assert (await client.patch(url, json=first)).status_code == 204
    selected = await state()
    for group in ("candidates", "candidate_history"):
        assert {row["id"] for row in selected[group] if row["included"]} == {rows[0]["id"]}
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []
    assert (await client.post(commit, json=keys(rows[:1]))).is_success
    assert (await client.patch(url, json={**payload, "included": True})).status_code == 409
    assert not any(row["included"] for row in (await state())["candidates"])


@pytest.mark.asyncio
async def test_candidate_edit_cannot_replace_or_drop_generation_links(sandbox):
    client, post, _, _, wid = sandbox
    await post(f"/conversations/{wid}/messages", {"content": REQUIREMENT})
    state = (await client.get(f"/conversations/{wid}")).json()
    draft = next(row for row in state["candidates"] if row["snapshot"].get("test_point"))
    original = draft["snapshot"]
    assert original["test_module_path"] == [original["module"]]
    for changes in [
        {"title": "修订标题"},
        {"title": "再次修订", "test_feature": "其它功能", "test_point": "另一个场景",
         "test_point_ids": ["TP-2"], "test_module_path": ["其它模块"],
         "coverage_report_id": "other", "coverage_gap": "G1", "coverage_point": "伪造缺口",
         "reference_cases": [{"ref": "other"}], "source_refs": [], "id": "other"},
    ]:
        response = await client.patch(f"/workspace-candidates/{draft['id']}", json={
            "base_version": draft["version"], "snapshot": changes,
        })
        assert response.is_success, response.text
        draft = response.json()
        saved = draft["snapshot"]
        assert saved["title"] == changes["title"]
        assert saved["test_point"] == original["test_point"]
        assert saved["source_refs"] == original["source_refs"]
        assert saved["steps"] == original["steps"]
        for key in changes.keys() - {"title"}:
            assert saved.get(key) == original.get(key)


@pytest.mark.asyncio
async def test_selected_candidate_edit_rebases_the_live_selection(sandbox):
    c, post, _, _, w = sandbox
    await post(f"/conversations/{w}/messages", {"content": REQUIREMENT})
    await post(f"/conversations/{w}/messages", {"content": "选中外置音箱那条"})
    before = (await c.get(f"/conversations/{w}")).json()
    item = before["context"]["workbench_selection"]["items"][0]
    draft = next(v for v in before["candidates"] if v["ref"] == item["candidate_ref"])
    updated = await c.patch(f"/workspace-candidates/{draft['id']}", json={
        "base_version": draft["version"], "snapshot": {**draft["snapshot"], "title": "编辑后候选"},
    })
    assert updated.is_success, updated.text
    latest = (await c.get(f"/conversations/{w}")).json()
    assert latest["context"]["workbench_selection"]["items"][0]["version"] == "2"
    assert updated.json()["version"] == 2
    committed = await c.post(f"/workspaces/{w}/candidates/commit", json=keys([updated.json()]))
    assert committed.is_success, committed.text
    assert committed.json()[0]["title"] == "编辑后候选"

@pytest.mark.asyncio
@pytest.mark.parametrize("keep_selection", [False, True])
async def test_switch_isolates_active_batch_and_preserves_history(sandbox, keep_selection):
    c, post, a, b, w = sandbox
    first = await post(f"/conversations/{w}/messages", {"content": REQUIREMENT})
    from casepilot_api.workbench_continuation import selection_binding

    with get_session_factory()() as db:
        conversation = db.get(Conversation, UUID(w))
        old_run = WorkbenchRun(
            conversation_id=conversation.id, account_id=conversation.account_id,
            space_id=conversation.space_id, root_message_id=UUID(first["user_message"]["id"]),
            request_id=uuid4(), status="waiting_approval",
            binding=selection_binding(conversation), checkpoint={
                "waiting_artifact_kind": "candidates",
                "waiting_artifact_id": first["action"]["batch_id"],
                "waiting_artifact_version": first["action"]["batch_id"],
            },
        )
        db.add(old_run)
        db.flush()
        old_run_id = old_run.id
        db.commit()
    if keep_selection:
        first_view = (await c.get(f"/conversations/{w}")).json()
        ref = first_view["candidates"][0]["ref"]
        selected = await c.patch(f"/workspaces/{w}/selection", json={
            "base_version": 0, "action": "replace", "sources": [
                {"ref": f"candidate:{ref}", "version": "1"},
            ],
        })
        assert selected.is_success, selected.text
    switched = await c.patch(f"/workspaces/{w}/selection", json={
        "base_version": int(keep_selection), "action": "add" if keep_selection else "clear",
        "active_collection_id": b,
    })
    assert switched.is_success, switched.text
    assert switched.json()["collection_id"] == b
    assert switched.json()["candidates"] == []
    assert switched.json()["context"]["phase"] == "maintenance"
    assert switched.json()["context"]["workbench_selection"]["items"] == []
    with get_session_factory()() as db:
        assert db.get(WorkbenchRun, old_run_id).status == "invalidated"
    second = await post(f"/conversations/{w}/messages", {"content": REQUIREMENT})
    restored = (await c.get(f"/conversations/{w}")).json()
    assert restored["collection_id"] == b
    expected = set(first["action"]["candidate_ids"] + second["action"]["candidate_ids"])
    assert {v["id"] for v in restored["candidates"]} == set(second["action"]["candidate_ids"])
    assert {v["id"] for v in restored["candidate_history"]} == expected
    rejection = await c.post(
        f"/workspaces/{w}/candidates/commit",
        json=keys([row for row in restored["candidate_history"]
                   if row["id"] in first["action"]["candidate_ids"]]),
    )
    assert rejection.status_code == 409
    assert rejection.json()["detail"] == "candidate_source_job_changed"
    assert (await c.get(f"/collections/{a}/test-cases")).json() == []
    committed = await c.post(
        f"/workspaces/{w}/candidates/commit", json=keys(restored["candidates"]))
    assert committed.is_success and len(committed.json()) == 2
    assert len((await c.get(f"/collections/{b}/test-cases")).json()) == 2
    latest = (await c.get(f"/conversations/{w}")).json()
    assert latest["context"]["phase"] == "maintenance"
    assert latest["context"]["active_job_id"] is None
    assert latest["context"]["active_operation_id"] is None
    assert not latest["candidates"]
    assert set(first["action"]["candidate_ids"]) <= {
        item["id"] for item in latest["candidate_history"] if item["status"] == "candidate"
    }
    back = await c.patch(f"/workspaces/{w}/selection", json={
        "base_version": latest["context"]["workbench_selection"]["version"],
        "action": "clear", "active_collection_id": a,
    })
    assert back.is_success, back.text
    assert back.json()["context"]["phase"] == "candidate_review"
    assert {row["id"] for row in back.json()["candidates"]} == set(first["action"]["candidate_ids"])
    with get_session_factory()() as db:
        old_binding = {"selection_version": 0, "destination_collection_id": a}
        old_operation = ConversationOperation(
            conversation_id=UUID(w), message_id=UUID(first["user_message"]["id"]),
            sequence=0, intent="CASE_GENERATE", status="awaiting_confirmation",
            related_job_id=UUID(first["action"]["batch_id"]), payload=old_binding,
        )
        follower = ConversationOperation(
            conversation_id=UUID(w), message_id=old_operation.message_id, sequence=1,
            intent="CASE_MODIFY", status="queued", payload=old_binding,
        )
        db.add_all([old_operation, follower])
        db.flush()
        operation_id, follower_id = old_operation.id, follower.id
        db.commit()
    chosen = back.json()["candidates"][0]
    selection = await c.patch(f"/workspaces/{w}/selection", json={
        "base_version": back.json()["context"]["workbench_selection"]["version"],
        "action": "replace", "sources": [
            {"ref": f"candidate:{chosen['ref']}", "version": str(chosen["version"])},
        ],
    })
    assert selection.is_success, selection.text
    version = selection.json()["context"]["workbench_selection"]["version"]
    returned = await c.post(f"/workspaces/{w}/candidates/commit", json=keys([chosen]))
    assert returned.is_success, returned.text
    returned_state = (await c.get(f"/conversations/{w}")).json()
    assert returned_state["context"]["workbench_selection"]["items"] == []
    assert returned_state["context"]["workbench_selection"]["version"] == version + 1
    with get_session_factory()() as db:
        assert db.get(ConversationOperation, operation_id).payload == old_binding
        assert db.get(ConversationOperation, follower_id).status == "cancelled"


@pytest.mark.asyncio
async def test_bound_legacy_drafts_are_parked_but_unbound_imports_remain_usable(sandbox):
    client, _, a, b, w = sandbox
    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(w))
        ids = {}
        for ref, destination, has_job in (
            ("legacy-a", UUID(a), True), ("legacy-unbound", None, True),
            ("imported-without-job", None, False),
        ):
            job = None
            if has_job:
                job = GenerationJob(
                    account_id=thread.account_id, space_id=thread.space_id,
                    collection_id=destination, status=GenerationStatus.COMPLETED, stage="completed",
                    input_payload={"conversation_id": w},
                )
                db.add(job)
                db.flush()
            candidate = WorkspaceCandidate(
                conversation_id=thread.id, generation_job_id=job.id if job else None, ref=ref,
                snapshot={"title": ref, "steps": [{"action": "Speak", "expected": "Recognize"}]},
            )
            db.add(candidate)
            db.flush()
            ids[ref] = str(candidate.id)
        db.commit()
    switched = await client.patch(f"/workspaces/{w}/selection", json={
        "base_version": 0, "action": "clear", "active_collection_id": b,
    })
    assert switched.is_success, switched.text
    assert {row["ref"] for row in switched.json()["candidates"]} == {
        "legacy-unbound", "imported-without-job",
    }
    assert {row["ref"] for row in switched.json()["candidate_history"]} == set(ids)
    rejected = await client.post(f"/workspaces/{w}/candidates/commit", json={
        "candidate_ids": [ids["legacy-a"]], "candidate_versions": {ids["legacy-a"]: 1},
    })
    assert rejected.status_code == 409
    assert rejected.json()["detail"] == "candidate_source_job_changed"
    adopted = await client.post(
        f"/workspaces/{w}/candidates/commit", json=keys(switched.json()["candidates"])
    )
    assert adopted.is_success, adopted.text
    assert {row["title"] for row in adopted.json()} == {
        "legacy-unbound", "imported-without-job",
    }


@pytest.mark.asyncio
async def test_draft_duplicate_scope_follows_visible_latest_revisions(sandbox):
    client, post, current, other, wid = sandbox
    second = (await post("/conversations", {"collection_id": current}))["id"]
    await post(f"/conversations/{wid}/messages", {"content": REQUIREMENT})
    path = f"/conversations/{wid}"
    row = (await client.get(path)).json()["candidates"][0]
    snapshot = row["snapshot"]
    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(wid))
        bridge = SimpleNamespace(db=db, conversation=thread)
        assert duplicate_titles(bridge, [snapshot], check_drafts=True) == [snapshot["title"]]
        assert not duplicate_titles(bridge, [snapshot])
        different = {
            **snapshot, "steps": [{"action": "现场说出火车 换乘", "expected": "出现一次提醒"}],
        }
        assert not duplicate_titles(bridge, [different], check_drafts=True)
        bridge.conversation = db.get(Conversation, UUID(second))
        assert not duplicate_titles(bridge, [snapshot], check_drafts=True)
        bridge.conversation = thread
        thread.collection_id = UUID(other)
        assert not duplicate_titles(bridge, [snapshot], check_drafts=True)
        thread.collection_id = UUID(current)
        db.add(WorkspaceCandidate(
            conversation_id=thread.id, generation_job_id=UUID(row["generation_job_id"]),
            ref=row["ref"], version=2, status="discarded", snapshot=snapshot,
        ))
        db.flush()
        assert not duplicate_titles(bridge, [snapshot], check_drafts=True)
        db.commit()
    assert row["ref"] not in {r["ref"] for r in (await client.get(path)).json()["candidates"]}
    stale = await client.post(f"/workspaces/{wid}/candidates/commit", json=keys([row]))
    assert stale.status_code == 409 and stale.json()["detail"] == "candidate_version_conflict"


@pytest.mark.asyncio
async def test_adoption_completes_only_the_producing_job_while_other_batches_stay_open(sandbox):
    client, post, _, _, w = sandbox
    turns = [await post(f"/conversations/{w}/messages", {"content": REQUIREMENT}) for _ in range(2)]
    drafts = (await client.get(f"/conversations/{w}")).json()["candidates"]
    assert [row["id"] for row in drafts] == [
        item for turn in turns for item in turn["action"]["candidate_ids"]
    ]
    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(w))
        source = WorkbenchSources(db, db.get(Account, thread.account_id), thread)
        queried = [source.query_candidates(offset=i, limit=1)["cases"][0] for i in range(4)]
        assert [item["ref"] for item in queried] == ["candidate:" + row["ref"] for row in drafts]
        keys = []
        for turn in turns:
            op = ConversationOperation(
                conversation_id=UUID(w), message_id=UUID(turn["user_message"]["id"]),
                sequence=0, intent="CASE_GENERATE", status="awaiting_confirmation",
                related_job_id=UUID(turn["action"]["batch_id"]),
            )
            db.add(op)
            db.flush()
            keys.append(op.id)
        db.commit()
    adopted = await client.post(f"/workspaces/{w}/candidates/commit", json={
        "candidate_ids": turns[0]["action"]["candidate_ids"],
        "candidate_versions": {item: 1 for item in turns[0]["action"]["candidate_ids"]},
    })
    assert adopted.is_success, adopted.text
    with get_session_factory()() as db:
        first = db.get(ConversationOperation, keys[0])
        second = db.get(ConversationOperation, keys[1])
        assert first.status == "completed" and first.completed_at
        assert set(first.result["test_case_ids"]) == {row["id"] for row in adopted.json()}
        assert second.status == "awaiting_confirmation" and second.completed_at is None
    remaining = (await client.get(f"/conversations/{w}")).json()
    assert remaining["context"]["phase"] == "candidate_review"
    from casepilot_api.codex_context_envelope import model_projection

    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(w))
        source = WorkbenchSources(db, db.get(Account, thread.account_id), thread)
        page = model_projection("query_candidates", source.query_candidates(offset=1, limit=1))
        assert page["cases"][0]["display_number"] == 4
        assert source.query_candidates(search="候选 ３")["cases"][0]["display_number"] == 3
        assert source.query_candidates(search="Draft 1")["cases"] == []
        assert page["cases"][0]["ref"] == "candidate:" + remaining["candidate_history"][3]["ref"]
    assert {row["id"] for row in remaining["candidates"]} == set(
        turns[1]["action"]["candidate_ids"]
    )
    done = await client.post(f"/workspaces/{w}/candidates/commit", json={
        "candidate_ids": turns[1]["action"]["candidate_ids"],
        "candidate_versions": {item: 1 for item in turns[1]["action"]["candidate_ids"]},
    })
    assert done.is_success, done.text
    with get_session_factory()() as db:
        assert db.get(ConversationOperation, keys[1]).status == "completed"
    latest = (await client.get(f"/conversations/{w}")).json()
    assert latest["context"]["phase"] == "maintenance"


@pytest.mark.asyncio
async def test_discard_generation_task_preserves_another_batch_in_same_collection(sandbox):
    client, post, _, _, w = sandbox
    turns = [await post(f"/conversations/{w}/messages", {"content": REQUIREMENT}) for _ in range(2)]
    state = (await client.get(f"/conversations/{w}")).json()
    first_candidates = set(turns[0]["action"]["candidate_ids"])
    first = next(item for item in state["candidates"] if item["id"] in first_candidates)
    selected = await client.patch(f"/workspaces/{w}/selection", json={
        "base_version": 0, "action": "replace", "sources": [
            {"ref": f"candidate:{first['ref']}", "version": str(first["version"])},
        ],
    })
    assert selected.is_success, selected.text
    with get_session_factory()() as db:
        engine = db.bind
        conversation = db.get(Conversation, UUID(w))
        jobs = []
        for turn in turns:
            job_id = turn["action"]["batch_id"]
            operation = ConversationOperation(
                conversation_id=conversation.id, message_id=UUID(turn["user_message"]["id"]),
                sequence=0, intent="CASE_GENERATE", status="awaiting_confirmation",
                related_job_id=UUID(job_id),
                payload={"task_id": str(uuid4()), "task_intent": "CASE_GENERATE"},
            )
            db.add(operation)
            db.flush()
            jobs.append((job_id, str(operation.id), operation.payload["task_id"]))
        conversation.context = {
            **conversation.context,
            "active_job_id": jobs[0][0],
            "active_operation_id": jobs[0][1],
            "active_mutation_operation_id": jobs[0][1],
            "active_mutation_task_id": jobs[0][2],
        }
        db.commit()
    locks = []

    def observe_locks(conn, cursor, statement, params, context, executemany):
        if "FOR UPDATE" in statement:
            if "FROM conversations " in " ".join(statement.split()):
                locks.append("conversation")
            elif "FROM conversation_operations " in " ".join(statement.split()):
                locks.append("operation")

    event.listen(engine, "before_cursor_execute", observe_locks)
    try:
        cancelled = await client.post(f"/conversation-operations/{jobs[0][1]}/cancel")
    finally:
        event.remove(engine, "before_cursor_execute", observe_locks)
    assert cancelled.is_success, cancelled.text
    assert locks.index("conversation") < locks.index("operation")
    updated = (await client.get(f"/conversations/{w}")).json()
    assert updated["context"]["phase"] == "candidate_review"
    assert updated["context"]["workbench_selection"]["items"] == []
    assert {row["id"] for row in updated["candidates"]} == set(turns[1]["action"]["candidate_ids"])
    assert {
        row["id"] for row in updated["candidate_history"] if row["status"] == "excluded"
    } == set(turns[0]["action"]["candidate_ids"])
    with get_session_factory()() as db:
        assert db.get(ConversationOperation, UUID(jobs[1][1])).status == "awaiting_confirmation"


@pytest.mark.asyncio
async def test_cancel_generation_preserves_newer_workspace_and_locks_conversation_first(
    sandbox, monkeypatch
):
    client, _, _, _, w = sandbox
    with get_session_factory()() as db:
        engine = db.bind
        conversation = db.get(Conversation, UUID(w))
        jobs = [
            GenerationJob(
                account_id=conversation.account_id, space_id=conversation.space_id,
                collection_id=conversation.collection_id,
                status=GenerationStatus.QUEUED, stage="queued", input_payload=payload,
            )
            for payload in ({"conversation_id": w}, {"conversation_id": w}, {})
        ]
        db.add_all(jobs)
        db.flush()
        old, new, standalone = [str(job.id) for job in jobs]
        conversation.context = {
            **conversation.context, "phase": "generating",
            "active_job_id": new, "active_operation_id": str(uuid4()),
        }
        expected = dict(conversation.context)
        db.commit()
    locks = []

    def observe_locks(conn, cursor, statement, params, context, executemany):
        sql = " ".join(statement.split())
        if "FROM conversations " in sql and "FOR UPDATE" in sql:
            locks.append("conversation")
        if sql.startswith("UPDATE generation_jobs "):
            locks.append("job")

    def offline_revoke(*args, **kwargs):
        raise OperationalError("test broker outage")

    monkeypatch.setattr(generation.task_client.control, "revoke", offline_revoke)
    event.listen(engine, "before_cursor_execute", observe_locks)
    try:
        cancelled = await client.post(f"/generation-jobs/{old}/cancel")
    finally:
        event.remove(engine, "before_cursor_execute", observe_locks)
    assert cancelled.is_success and cancelled.json()["status"] == "cancelled"
    with Redis.from_url(get_settings().redis_url, decode_responses=True) as events:
        assert '"event": "generation.cancelled"' in events.lindex(
            f"casepilot:generation:{old}:events", -1
        )
    assert locks.index("conversation") < locks.index("job")
    workspace = (await client.get(f"/conversations/{w}")).json()["context"]
    assert {key: workspace[key] for key in expected} == expected
    detached = await client.post(f"/generation-jobs/{standalone}/cancel")
    assert detached.is_success and detached.json()["status"] == "cancelled"
    current = await client.post(f"/generation-jobs/{new}/cancel")
    assert current.is_success and current.json()["status"] == "cancelled"
    after = (await client.get(f"/conversations/{w}")).json()["context"]
    assert after["active_job_id"] is None and after["active_operation_id"] is None
    assert after["phase"] == "idle"

    settings = get_settings()
    store = JobStore(settings.database_url, settings.redis_url)
    worker_locks = []

    def observe_worker_locks(conn, cursor, statement, params, context, executemany):
        sql = " ".join(statement.split())
        if "FOR UPDATE" in sql:
            worker_locks.append(
                "conversation" if "FROM conversations " in sql else "job"
            )

    event.listen(store.engine, "before_cursor_execute", observe_worker_locks)
    try:
        with store.connection() as conn:
            store.get_job_for_update(conn, UUID(new))
        assert worker_locks == ["conversation", "job"]
        worker_locks.clear()
        with store.connection() as conn:
            store.get_job_for_update(conn, UUID(standalone))
        assert worker_locks == ["job"]
    finally:
        event.remove(store.engine, "before_cursor_execute", observe_worker_locks)


@pytest.mark.asyncio
async def test_worker_generation_keeps_parked_batches_and_imports(sandbox):
    client, _, a, b, w = sandbox
    with get_session_factory()() as db:
        conversation = db.get(Conversation, UUID(w))
        jobs = [
            GenerationJob(
                account_id=conversation.account_id, space_id=conversation.space_id,
                collection_id=UUID(destination), status=status, stage="generate",
                input_payload={"conversation_id": w},
            )
            for destination, status in (
                (a, GenerationStatus.COMPLETED), (b, GenerationStatus.COMPLETED),
                (b, GenerationStatus.RUNNING),
            )
        ]
        db.add_all(jobs)
        db.flush()
        db.add_all([
            WorkspaceCandidate(
                conversation_id=conversation.id, generation_job_id=job_id, ref=ref,
                snapshot={"title": ref},
            )
            for ref, job_id in (
                ("parked-a", jobs[0].id), ("replaced-b", jobs[1].id), ("import", None),
            )
        ])
        worker_job_id = jobs[2].id
        db.commit()
    switched = await client.patch(f"/workspaces/{w}/selection", json={
        "base_version": 0, "action": "clear", "active_collection_id": b,
    })
    assert switched.is_success, switched.text
    settings = get_settings()
    store = JobStore(settings.database_url, settings.redis_url)
    with store.connection() as conn:
        job = store.get_job_for_update(conn, worker_job_id)
        store.persist_workspace_candidates(conn, job, [{"id": "new-b", "title": "New B"}])
    state = (await client.get(f"/conversations/{w}")).json()
    assert {row["ref"] for row in state["candidates"]} == {"new-b", "import"}
    assert {row["ref"]: row["status"] for row in state["candidate_history"]} == {
        "parked-a": "candidate", "replaced-b": "archived",
        "import": "candidate", "new-b": "candidate",
    }


@pytest.mark.asyncio
async def test_late_worker_keeps_newer_phase_candidates_and_brief(sandbox):
    client, _, _, _, w = sandbox
    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(w))
        jobs = [
            GenerationJob(
                account_id=thread.account_id, space_id=thread.space_id,
                collection_id=thread.collection_id, status=GenerationStatus.RUNNING,
                stage="generate", input_payload={"conversation_id": w},
            ) for _ in range(2)
        ]
        db.add_all(jobs)
        db.flush()
        old_job_id, current_job_id = [job.id for job in jobs]
        thread.context = {
            **thread.context, "phase": "generating", "active_job_id": str(current_job_id),
        }
        account_id = thread.account_id
        db.add(WorkspaceCandidate(
            conversation_id=thread.id, generation_job_id=current_job_id, ref="current",
            snapshot={"title": "Current candidate"},
        ))
        db.commit()
    settings = get_settings()
    store = JobStore(settings.database_url, settings.redis_url)
    with store.connection() as conn:
        store.persist_test_brief(
            conn, {"account_id": account_id, "input_payload": {"conversation_id": w}},
            {"test_object": "Current brief"},
        )
    with get_session_factory()() as db:
        thread = db.get(Conversation, UUID(w))
        thread.context = {
            **thread.context, "phase": "generating", "active_job_id": str(current_job_id),
        }
        db.commit()
    with (
        pytest.raises(ValueError, match="workspace_generation_scope_changed"),
        store.connection() as conn,
    ):
        job = store.get_job_for_update(conn, old_job_id)
        store.persist_test_brief(conn, job, {"test_object": "Late brief"})
    with store.connection() as conn:
        job = store.get_job_for_update(conn, old_job_id)
        store.persist_workspace_candidates(conn, job, [{"id": "late", "title": "Late candidate"}])
    state = (await client.get(f"/conversations/{w}")).json()
    assert state["context"]["active_job_id"] == str(current_job_id)
    assert state["context"]["phase"] == "generating"
    assert {row["ref"] for row in state["candidates"]} == {"current", "late"}
    assert [row["content"]["test_object"] for row in state["test_briefs"]] == ["Current brief"]
