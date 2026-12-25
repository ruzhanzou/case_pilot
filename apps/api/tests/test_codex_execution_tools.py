"""Real PostgreSQL + HTTP business acceptance; no model-inference claims."""

from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import func, select

from casepilot_api.codex_execution_tools import (
    CodexExecutionTools,
    confirm_proposal,
    router,
)
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import (
    Account,
    AuditEvent,
    Conversation,
    ExecutionRecord,
    ExecutionRun,
    ExecutionStatus,
    Playlist,
    TaskOutbox,
)
from casepilot_api.models import (
    TestCase as Case,
)
from casepilot_api.models import (
    TestCaseRevision as Revision,
)
from casepilot_api.workbench_selection import authorize

# Root integrates this router in production; leave entry/main ownership separate.
if not any(path.endswith("/codex-execution-proposals/{proposal_id}/confirm")
           for path in app.openapi()["paths"]):
    app.include_router(router)

BASE = "/api/v1"


async def setup(client):
    response = await client.post(BASE + "/auth/register", json={
        "email": f"execute-{uuid4().hex}@casepilot.test", "password": "CasePilot123!",
        "display_name": "Synthetic execution owner",
    })
    assert response.status_code == 201, response.text
    user = response.json()
    space = user["spaces"][0]["id"]
    response = await client.post(BASE + f"/spaces/{space}/collections", json={"name": "Synthetic"})
    assert response.status_code == 201, response.text
    collection = response.json()["id"]
    response = await client.post(BASE + f"/collections/{collection}/test-cases", json={
        "case_key": "EX-1", "title": "Synthetic live speech", "module": "ASR",
        "priority": "P1", "case_type": "功能", "tags": [], "preconditions": [],
        "steps": [{"id": "1", "action": "Speak hello", "expected": "Transcript hello"}],
        "source": "Synthetic acceptance",
    })
    assert response.status_code == 201, response.text
    case_id = response.json()["id"]
    response = await client.post(BASE + "/conversations", json={"collection_id": collection})
    assert response.status_code == 201, response.text
    conversation = response.json()["id"]
    with get_session_factory()() as db:
        case = db.get(Case, UUID(case_id))
        pin = {"case_id": case_id, "revision_id": str(case.current_revision_id)}
    return {"account_id": UUID(user["id"]), "space_id": UUID(space),
            "conversation_id": UUID(conversation), "pin": pin}


def bridge(db, env):
    account = db.get(Account, env["account_id"])
    conversation = db.get(Conversation, env["conversation_id"])
    return SimpleNamespace(db=db, account=account, conversation=conversation,
                           authorize=lambda: authorize(db, account, conversation))


def stage(env, kind="playlist", *, args=None, commit=True):
    with get_session_factory()() as db:
        tools = CodexExecutionTools(bridge(db, env))
        if kind == "playlist":
            result = tools.prepare_playlist(args or {"name": "Voice smoke", "cases": [env["pin"]]})
        else:
            result = tools.prepare_task(args or {"description": "Manual QA", "cases": [env["pin"]]})
        assert result["status"] == "staged"
        persisted = tools.persist()
        assert persisted["status"] == "pending"
        if commit:
            db.commit()
        else:
            db.rollback()
        return persisted


def path(env, proposal, action="confirm"):
    return (BASE + f"/workspaces/{env['conversation_id']}/codex-execution-proposals/"
            f"{proposal['id']}/{action}")


def counts(env):
    with get_session_factory()() as db:
        return tuple(db.scalar(select(func.count(model.id)).where(
                         model.space_id == env["space_id"]))
                     for model in (Playlist, ExecutionRun))


def new_revision(env):
    with get_session_factory()() as db:
        case = db.get(Case, UUID(env["pin"]["case_id"]))
        rev = Revision(test_case_id=case.id, revision_number=2, title="Changed after confirmation",
                       description="", module="ASR", priority="P1", case_type="功能", tags=[],
                       preconditions=[], steps=[{"id": "1", "action": "new", "expected": "new"}],
                       source_refs=[])
        db.add(rev)
        db.flush()
        case.current_revision_id = rev.id
        db.commit()
        return rev.id


@pytest.mark.asyncio
async def test_playlist_and_task_confirm_exact_pins_without_launch():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env)
        assert counts(env) == (0, 0)
        snapshot = (await client.get(BASE + f"/conversations/{env['conversation_id']}")).json()
        assert snapshot["context"]["codex_execution_proposal"]["id"] == proposal["id"]
        response = await client.post(path(env, proposal), json={"version": 1})
        assert response.status_code == 200, response.text
        created = response.json()
        assert created["status"] == "created" and created["execution_started"] is False
        assert counts(env) == (1, 0)
        repeated = await client.post(path(env, proposal), json={"version": 1})
        assert repeated.json() == created and counts(env) == (1, 0)
        new_revision(env)
        view = (await client.get(BASE + f"/playlists/{created['resource_id']}")).json()
        assert view["cases"][0]["test_case"]["title"] == "Synthetic live speech"
        task = stage(env, "task", args={"description": "Prepare, do not launch",
                                       "playlist_id": created["resource_id"]})
        assert counts(env) == (1, 0)
        with get_session_factory()() as db:
            outbox_before = db.scalar(select(func.count(TaskOutbox.id)))
        response = await client.post(path(env, task), json={"version": 1})
        assert response.status_code == 200, response.text
        task_created = response.json()
        assert task_created["execution_started"] is False
        assert task_created["revision_pins"] == [env["pin"]]
        assert task_created["record_status"] == "not_run"
        assert counts(env) == (1, 1)
        readback = await client.get(BASE + f"/execution-runs/{task_created['resource_id']}")
        assert readback.status_code == 200, readback.text
        assert readback.json()["records"][0]["test_case"]["title"] == "Synthetic live speech"
        with get_session_factory()() as db:
            records = list(db.scalars(select(ExecutionRecord).where(
                ExecutionRecord.run_id == UUID(task_created["resource_id"]))))
            assert len(records) == 1 and records[0].status == ExecutionStatus.NOT_RUN
            assert records[0].revision_id == UUID(env["pin"]["revision_id"])
            assert db.scalar(select(func.count(TaskOutbox.id))) == outbox_before
            actions = list(db.scalars(select(AuditEvent.action).where(
                AuditEvent.resource_id == UUID(task_created["resource_id"]))))
            assert actions == ["execution_task.created"]


@pytest.mark.asyncio
async def test_existing_playlist_task_needs_confirmation_in_an_unbound_conversation():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        created = await client.post(path(env, stage(env)), json={"version": 1})
        assert created.is_success, created.text
        new_revision(env)  # The saved Playlist still references its confirmed version.
        fresh = await client.post(BASE + "/conversations", json={"space_id": str(env["space_id"])})
        assert fresh.is_success, fresh.text
        cid = fresh.json()["id"]
        workspace = f"{BASE}/workspaces/{cid}"
        data = {"playlist_id": created.json()["resource_id"], "description": "Run saved Playlist"}
        followup = await client.post(workspace + "/task-proposals", json=data)
        assert followup.status_code == 409 and followup.json()["detail"] == "playlist_changed"

        url = workspace + "/playlist-task-proposals"
        prepared = await client.post(url, json=data)
        assert prepared.is_success, prepared.text
        proposal = prepared.json()
        assert proposal["status"] == "pending" and proposal["requires_confirmation"]
        assert proposal["source"] == "workbench" and not proposal["execution_started"]
        assert proposal["payload"]["cases"] == [env["pin"]]
        assert proposal["preview"][0]["version"] == 1
        snapshot = (await client.get(f"{BASE}/conversations/{cid}")).json()
        assert snapshot["collection_id"] is None
        assert snapshot["context"]["codex_execution_proposal"]["id"] == proposal["id"]
        assert (await client.post(url, json=data)).status_code == 409
        assert counts(env) == (1, 0)

        confirm = path({"conversation_id": cid}, proposal)
        receipt = await client.post(confirm, json={"version": proposal["version"]})
        assert receipt.is_success, receipt.text
        assert receipt.json()["record_status"] == "not_run"
        assert receipt.json()["revision_pins"] == [env["pin"]]
        assert (await client.post(confirm, json={"version": 1})).json() == receipt.json()
        assert counts(env) == (1, 1)


@pytest.mark.asyncio
async def test_existing_playlist_task_rejects_foreign_access_and_stale_playlist():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        created = await client.post(path(env, stage(env)), json={"version": 1})
        playlist_id = created.json()["resource_id"]
        data = {"playlist_id": playlist_id, "description": "Manual verification"}
        url = f"{BASE}/workspaces/{env['conversation_id']}/playlist-task-proposals"
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
            foreign = await setup(other)
            assert (await other.post(url, json=data)).status_code == 404
            foreign_url = f"{BASE}/workspaces/{foreign['conversation_id']}/playlist-task-proposals"
            denied = await other.post(foreign_url, json=data)
            assert denied.status_code in {403, 404}
            assert counts(foreign) == (0, 0)
        assert (await client.post(url, json={**data, "confirm": True})).status_code == 422
        prepared = await client.post(url, json=data)
        assert prepared.is_success, prepared.text
        with get_session_factory()() as db:
            db.get(Playlist, UUID(playlist_id)).name = "Changed after preparation"
            db.commit()
        stale = await client.post(path(env, prepared.json()), json={"version": 1})
        assert stale.status_code == 409 and stale.json()["detail"] == "playlist_changed"
        assert counts(env) == (1, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["playlist", "task"])
async def test_revision_change_rejects_confirmation_without_side_effects(kind):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env, kind)
        new_revision(env)
        response = await client.post(path(env, proposal), json={"version": 1})
        assert response.status_code == 409 and response.json()["detail"] == "case_revision_changed"
        assert counts(env) == (0, 0)


@pytest.mark.asyncio
async def test_version_scope_cancel_duplicate_and_rollback_guards():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        rolled_back = stage(env, commit=False)
        assert (await client.post(path(env, rolled_back), json={"version": 1})).status_code == 409
        proposal = stage(env)
        with pytest.raises(HTTPException, match="execution_proposal_already_pending"):
            stage(env)
        assert (await client.post(path(env, proposal), json={"version": 2})).status_code == 409
        cancelled = await client.post(path(env, proposal, "cancel"), json={"version": 1})
        assert cancelled.status_code == 200
        assert (await client.post(path(env, proposal), json={"version": 1})).status_code == 409
        changed = stage(env)
        with get_session_factory()() as db:
            conv = db.get(Conversation, env["conversation_id"])
            conv.context = {**conv.context, "workbench_selection": {"version": 99, "items": []}}
            db.commit()
        stale = await client.post(path(env, changed), json={"version": 1})
        assert stale.status_code == 409
        assert stale.json()["detail"] == "execution_proposal_scope_changed"
        assert counts(env) == (0, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("drift", ["scope", "revision"])
@pytest.mark.parametrize("attempt_stale_confirmation", [False, True])
async def test_expired_proposal_projects_on_refresh_and_frees_replacement_slot(
    drift, attempt_stale_confirmation,
):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        old = stage(env)
        cid = env["conversation_id"]
        url = f"/api/v1/conversations/{cid}"
        if drift == "scope":
            selected = await client.patch(f"/api/v1/workspaces/{cid}/selection", json={
                "base_version": 0, "action": "replace", "sources": [{
                    "ref": f"asset:{env['pin']['case_id']}", "version": env["pin"]["revision_id"],
                }],
            })
            assert selected.is_success, selected.text
        else:
            new_revision(env)
            with get_session_factory()() as db:
                case = db.get(Case, UUID(env["pin"]["case_id"]))
                env["pin"]["revision_id"] = str(case.current_revision_id)

        refreshed = await client.get(url)
        assert refreshed.is_success, refreshed.text
        expired = refreshed.json()["context"]["codex_execution_proposal"]
        assert expired["id"] == old["id"] and expired["status"] == "expired"
        assert expired["execution_started"] is False
        if attempt_stale_confirmation:
            rejected = await client.post(path(env, old), json={"version": 1})
            assert rejected.status_code == 409
        with get_session_factory()() as db:
            persisted = db.get(Conversation, cid).context["codex_execution_proposal"]
            assert persisted["status"] == ("expired" if attempt_stale_confirmation else "pending")
        assert counts(env) == (0, 0)
        replacement = stage(env)
        assert replacement["id"] != old["id"]
        assert (await client.post(path(env, old), json={"version": 1})).status_code == 409
        approved = await client.post(path(env, replacement), json={"version": 1})
        assert approved.is_success and approved.json()["execution_started"] is False
        assert counts(env) == (1, 0)


@pytest.mark.asyncio
async def test_foreign_cases_and_foreign_conversation_and_model_approval_rejected():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
            foreign = await setup(other)
            denied = await other.post(path(env, proposal), json={"version": 1})
            assert denied.status_code == 404
            with pytest.raises(HTTPException, match="unavailable_formal_case_revision"):
                stage(foreign, args={"name": "Foreign", "cases": [env["pin"]]})
        with get_session_factory()() as db:
            tools = CodexExecutionTools(bridge(db, env))
            assert {tool.name for tool in tools.tools()} == {
                "query_playlists", "prepare_playlist", "prepare_execute_task"}
            assert all(tool.effect in {"read", "prepare"} for tool in tools.tools())
            for params in [
                {"name": "Injected", "cases": [env["pin"]], "approved": True},
                {"name": "Injected", "cases": [env["pin"]], "launch": True},
            ]:
                with pytest.raises(ValidationError):
                    tools.prepare_playlist(params)
            with pytest.raises(HTTPException, match="distinct_formal_case_revisions_required"):
                tools.prepare_playlist({"name": "Duplicate", "cases": [env["pin"], env["pin"]]})
        assert counts(env) == (0, 0)


@pytest.mark.asyncio
async def test_concurrent_confirmation_creates_exactly_one_task():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env, "task")

        def confirm(_):
            with get_session_factory()() as db:
                account = db.get(Account, env["account_id"])
                result = confirm_proposal(db, account, env["conversation_id"],
                                          UUID(proposal["id"]), 1)
                db.commit()
                return result

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(confirm, range(2)))
        assert results[0] == results[1]
        assert counts(env) == (0, 1)


@pytest.mark.asyncio
async def test_playlist_update_keeps_pins_and_changed_playlist_rejects_task():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env)
        result = (await client.post(path(env, proposal), json={"version": 1})).json()
        playlist_id = result["resource_id"]
        new_revision(env)
        with get_session_factory()() as db:
            conv = db.get(Conversation, env["conversation_id"])
            collection_id = str(conv.collection_id)
        updated = await client.patch(BASE + f"/playlists/{playlist_id}", json={
            "name": "Renamed pinned list", "case_ids": [env["pin"]["case_id"]],
            "source_collection_ids": [collection_id],
        })
        assert updated.status_code == 200, updated.text
        assert updated.json()["cases"][0]["test_case"]["title"] == "Synthetic live speech"
        with get_session_factory()() as db:
            catalog = CodexExecutionTools(bridge(db, env)).query_playlists({"query": "Renamed"})
            assert catalog["playlists"] == [{"id": playlist_id, "name": "Renamed pinned list",
                                             "case_count": 1, "pinned_case_count": 1}]
        task = stage(env, "task", args={"description": "Manual", "playlist_id": playlist_id})
        updated = await client.patch(BASE + f"/playlists/{playlist_id}", json={
            "name": "Changed after preparation", "case_ids": [env["pin"]["case_id"]],
            "source_collection_ids": [collection_id],
        })
        assert updated.status_code == 200
        stale = await client.post(path(env, task), json={"version": 1})
        assert stale.status_code == 409 and stale.json()["detail"] == "playlist_changed"
        assert counts(env) == (1, 0)


@pytest.mark.asyncio
async def test_receipt_attests_preparation_only_and_rejection_has_no_receipt():
    import json

    from casepilot_api.codex_workbench_runtime import run_codex_workbench

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        calls = []

        class ScriptedServer:
            def __init__(self, *args, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_):
                pass

            def start_thread(self, **kwargs):
                names = {tool["name"] for tool in kwargs["dynamic_tools"]}
                assert names == {"query_playlists", "prepare_playlist", "prepare_execute_task"}
                return "synthetic"

            def run_turn(self, thread_id, text, *, on_tool, **kwargs):
                rejected = on_tool({"tool": "prepare_playlist", "callId": "bad",
                                    "arguments": {"name": "No cases", "cases": []}})
                assert rejected["_receipt"] is None
                args = {"name": "Manual smoke", "cases": [env["pin"]]}
                staged = on_tool({"tool": "prepare_playlist", "callId": "ok", "arguments": args})
                repeat = on_tool({"tool": "prepare_playlist", "callId": "ok", "arguments": args})
                assert repeat == staged
                assert staged["_receipt"]["effect"] == "prepare"
                assert staged["status"] == "staged" and not staged["execution_started"]
                calls.extend([rejected, staged])
                return SimpleNamespace(text=json.dumps({
                    "kind": "action", "message": "Awaiting confirmation", "effect": "prepare",
                    "receipt_ids": [staged["_receipt"]["id"], "forged-executed"],
                }))

        with get_session_factory()() as db:
            execution = CodexExecutionTools(bridge(db, env))
            result = run_codex_workbench(command="synthetic", model="", timeout=10,
                                        messages=[], instructions="", tools=execution.tools(),
                                        tool_limit=5, make_server=ScriptedServer)
            assert result.status == "completed"
            assert result.final.receipt_ids == [calls[1]["_receipt"]["id"]]
            assert len(result.tool_results) == 2
            execution.persist()
            db.rollback()  # A cancelled/failed outer turn must not publish the proposal.
        assert counts(env) == (0, 0)
        snapshot = (await client.get(BASE + f"/conversations/{env['conversation_id']}")).json()
        assert "codex_execution_proposal" not in snapshot["context"]


@pytest.mark.asyncio
async def test_legacy_playlist_snapshots_current_revision_then_rejects_drift():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        with get_session_factory()() as db:
            collection_id = str(db.get(Conversation, env["conversation_id"]).collection_id)
        created = await client.post(BASE + f"/spaces/{env['space_id']}/playlists", json={
            "name": "Legacy live playlist", "case_ids": [env["pin"]["case_id"]],
            "source_collection_ids": [collection_id],
        })
        assert created.status_code == 201, created.text
        proposal = stage(env, "task", args={"description": "Snapshot legacy list",
                                           "playlist_id": created.json()["id"]})
        new_revision(env)
        stale = await client.post(path(env, proposal), json={"version": 1})
        assert stale.status_code == 409 and stale.json()["detail"] == "playlist_changed"
        assert counts(env) == (1, 0)


@pytest.mark.asyncio
async def test_deleted_case_blocks_pending_creation():
    from datetime import UTC, datetime

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        proposal = stage(env, "task")
        with get_session_factory()() as db:
            db.get(Case, UUID(env["pin"]["case_id"])).deleted_at = datetime.now(UTC)
            db.commit()
        rejected = await client.post(path(env, proposal), json={"version": 1})
        assert rejected.status_code == 422
        assert rejected.json()["detail"] == "unavailable_formal_case_revision"
        assert counts(env) == (0, 0)


@pytest.mark.asyncio
async def test_exact_selection_cannot_be_broadened_even_by_prior_model_navigation():
    from casepilot_api.workbench_selection import SelectionUpdate, update_selection

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        with get_session_factory()() as db:
            b = bridge(db, env)
            case = db.get(Case, UUID(env["pin"]["case_id"]))
            other = Case(space_id=env["space_id"], case_key="EX-OTHER")
            db.add(other)
            db.flush()
            revision = Revision(test_case_id=other.id, revision_number=1, title="Other case",
                                steps=[], tags=[], preconditions=[], source_refs=[])
            db.add(revision)
            db.flush()
            other.current_revision_id = revision.id
            from casepilot_api.models import CollectionCaseMembership
            db.add(CollectionCaseMembership(collection_id=b.conversation.collection_id,
                                            test_case_id=other.id, position=1))
            db.flush()
            sources = [{"ref": f"asset:{case.id}", "version": str(case.current_revision_id)}]
            update_selection(db, b.account, b.conversation,
                             SelectionUpdate(base_version=0, sources=sources))
            db.flush()
            tools = CodexExecutionTools(b)
            other_pin = {"case_id": str(other.id), "revision_id": str(revision.id)}
            for call in [tools.prepare_playlist, tools.prepare_task]:
                args = ({"name": "Should reject"} if call == tools.prepare_playlist
                        else {"description": "Should reject"})
                with pytest.raises(HTTPException, match="execution_selection_scope_conflict"):
                    call({**args, "cases": [env["pin"], other_pin]})
            # Model navigation attempts to enlarge selection after trusted capture.
            update_selection(db, b.account, b.conversation, SelectionUpdate(
                base_version=1, sources=[*sources, {"ref": f"asset:{other.id}",
                                                   "version": str(revision.id)}]),
                changed_by="agent")
            with pytest.raises(HTTPException, match="execution_selection_scope_conflict"):
                tools.prepare_playlist({"name": "Still rejected", "cases": [other_pin]})
            valid = tools.prepare_playlist({"name": "Exact subset", "cases": [env["pin"]]})
            assert valid["status"] == "staged"
            tools.persist()
            db.commit()
        accepted = await client.post(path(env, valid), json={"version": 1})
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["revision_pins"] == [env["pin"]]


@pytest.mark.asyncio
async def test_cleared_explicit_selection_cannot_fall_back_to_collection():
    from casepilot_api.workbench_selection import SelectionUpdate, update_selection

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        with get_session_factory()() as db:
            b = bridge(db, env)
            update_selection(db, b.account, b.conversation,
                             SelectionUpdate(base_version=0, action="clear"))
            tools = CodexExecutionTools(b)
            with pytest.raises(HTTPException, match="execution_selection_scope_conflict"):
                tools.prepare_playlist({"name": "No widening", "cases": [env["pin"]]})
            db.rollback()
        assert counts(env) == (0, 0)


@pytest.mark.asyncio
async def test_manual_workbench_playlist_orders_verified_selection_and_never_executes():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        cid = env["conversation_id"]
        snapshot = (await client.get(BASE + f"/conversations/{cid}")).json()
        collection = snapshot["collection_id"]
        other = await client.post(
            BASE + f"/collections/{collection}/test-cases",
            json={
                "case_key": "EX-2",
                "title": "External playback control",
                "module": "ASR",
                "priority": "P0",
                "case_type": "功能",
                "tags": [],
                "preconditions": [],
                "steps": [
                    {
                        "id": "1",
                        "action": "Play reference clip",
                        "expected": "No live source assigned",
                    }
                ],
                "source": "Synthetic acceptance",
            },
        )
        assert other.is_success, other.text
        other_pin = {
            "case_id": other.json()["id"],
            "revision_id": other.json()["current_revision_id"],
        }
        pins = [other_pin, env["pin"]]
        selection_path = BASE + f"/workspaces/{cid}/selection"
        proposal_path = BASE + f"/workspaces/{cid}/playlist-proposals"
        data = {
            "collection_id": collection,
            "selection_version": 1,
            "request_id": "once-workbench-order-01",
            "name": "Ordered regression",
            "cases": pins,
        }
        missing = await client.post(proposal_path, json={**data, "selection_version": 0})
        assert missing.status_code == 409, missing.text
        chosen = await client.patch(
            selection_path,
            json={
                "base_version": 0,
                "sources": [
                    {"ref": f"asset:{p['case_id']}", "version": p["revision_id"]}
                    for p in reversed(pins)
                ],
            },
        )
        assert chosen.is_success, chosen.text
        incomplete = await client.post(proposal_path, json={**data, "cases": pins[:1]})
        assert incomplete.status_code == 409, incomplete.text
        staged = await client.post(proposal_path, json=data)
        assert staged.is_success, staged.text
        proposal = staged.json()
        assert proposal["source"] == "workbench" and proposal["payload"]["cases"] == pins
        assert (await client.post(proposal_path, json=data)).json() == proposal
        assert (
            await client.post(proposal_path, json={**data, "name": "Different"})
        ).status_code == 409
        assert counts(env) == (0, 0)
        created = await client.post(path(env, proposal), json={"version": 1})
        assert created.is_success, created.text
        assert created.json()["revision_pins"] == pins and not created.json()["execution_started"]
        listed = await client.get(BASE + f"/playlists/{created.json()['resource_id']}")
        assert [row["test_case"]["id"] for row in listed.json()["cases"]] == [
            p["case_id"] for p in pins
        ]
        assert (
            await client.post(path(env, proposal), json={"version": 1})
        ).json() == created.json()
        assert counts(env) == (1, 0)


@pytest.mark.asyncio
async def test_manual_workbench_playlist_expires_when_selection_changes():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        env = await setup(client)
        cid = env["conversation_id"]
        collection = (await client.get(BASE + f"/conversations/{cid}")).json()["collection_id"]
        selection_path = BASE + f"/workspaces/{cid}/selection"
        choice = await client.patch(
            selection_path,
            json={
                "base_version": 0,
                "sources": [
                    {"ref": f"asset:{env['pin']['case_id']}", "version": env["pin"]["revision_id"]},
                ],
            },
        )
        assert choice.is_success, choice.text
        data = {
            "collection_id": collection,
            "selection_version": 1,
            "request_id": "once-workbench-expire-01",
            "name": "Must expire",
            "cases": [env["pin"]],
        }
        staged = await client.post(BASE + f"/workspaces/{cid}/playlist-proposals", json=data)
        assert staged.is_success, staged.text
        assert (
            await client.patch(selection_path, json={"base_version": 1, "action": "clear"})
        ).is_success
        stale = await client.post(path(env, staged.json()), json={"version": 1})
        assert stale.status_code == 409, stale.text
        snapshot = await client.get(BASE + f"/conversations/{cid}")
        assert snapshot.json()["context"]["codex_execution_proposal"]["status"] == "expired"
        assert counts(env) == (0, 0)
