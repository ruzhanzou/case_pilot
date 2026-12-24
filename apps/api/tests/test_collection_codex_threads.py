"""Two member accounts, one real collection, synthetic native Codex process."""
import json
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from casepilot_agent.codex_app_server import CodexAppServerError
from httpx import ASGITransport, AsyncClient

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import SpaceMembership


class Probe:
    def __init__(self):
        self.opened = []
        self.deleted = []
        self.requests = []
        self.fail = False
        self.inspect = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def start_thread(self, **params):
        key = str(uuid4())
        self.opened.append(("isolated" if params["ephemeral"] else "start", key))
        return key

    def resume_thread(self, key, **params):
        self.opened.append(("resume", key))
        return key

    def run_turn(self, thread_id, text, *, on_tool, **kw):
        self.requests.append(text)
        if self.inspect:
            self.inspect(on_tool)
        if self.fail:
            raise CodexAppServerError("possible lost answer")
        return SimpleNamespace(
            thread_id=thread_id, turn_id=str(uuid4()),
            text='{"kind":"answer","effect":"none","message":"synthetic","receipt_ids":[]}',
        )


@pytest.fixture
async def pair(monkeypatch):
    cfg = get_settings()
    monkeypatch.setattr(cfg, "workbench_agent_enabled", True)
    monkeypatch.setattr(cfg, "workbench_agent_runtime", "codex_app_server")
    probe = Probe()
    monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw:
        runtime.run_codex_workbench(make_server=lambda *a, **k: probe, **kw))
    monkeypatch.setattr(runtime, "delete_codex_thread", lambda **kw:
        probe.deleted.append(kw["thread_id"]) or True)
    url = "http://test/api/v1"
    async with (
        AsyncClient(transport=ASGITransport(app=app), base_url=url) as a,
        AsyncClient(transport=ASGITransport(app=app), base_url=url) as b,
    ):
        async def register(client):
            return (await client.post("/auth/register", json={
                "email": f"threads-{uuid4().hex}@casepilot.test",
                "password": "CasePilot123!", "display_name": "Thread test",
            })).json()
        alice, bob = await register(a), await register(b)
        sid = alice["spaces"][0]["id"]
        with get_session_factory()() as db:
            db.add(SpaceMembership(
                space_id=UUID(sid), account_id=UUID(bob["id"]), role="member",
            ))
            db.commit()
        coll = (await a.post(f"/spaces/{sid}/collections", json={"name": "Thread test"})).json()
        cid = coll["id"]
        wa = (await a.put(f"/collections/{cid}/workspace")).json()
        wb = (await b.put(f"/collections/{cid}/workspace")).json()
        assert wa["id"] != wb["id"]
        yield probe, cid, (a, wa), (b, wb)


async def send(member, text, version=0, key=None, **kwargs):
    client, view = member
    return await client.post(f"/conversations/{view['id']}/messages", json={
        "content": text, "client_request_id": key or str(uuid4()),
        "codex_thread_version": version, **kwargs,
    })


async def reset(member, cid, version):
    client, view = member
    return await client.post(f"/workspaces/{view['id']}/codex-thread/reset", json={
        "expected_collection_id": cid, "base_version": version,
    })


@pytest.fixture
def projects(monkeypatch):
    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", lambda *_: [
        {"id": "alpha", "name": "Alpha app", "aliases": []},
        {"id": "beta", "name": "Beta app", "aliases": []},
    ])


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["agents_sdk", "codex_app_server"])
async def test_model_history_pairs_repeated_text_with_its_own_scope(
    pair, projects, monkeypatch, provider,
):
    from test_codex_bound_evidence import _source
    from test_design_lifecycle import _switch

    from casepilot_api import workbench_tools
    from casepilot_api.workbench_agent import FinalAnswer, ModelTurn

    probe, cid, alice, _ = pair
    client, view = alice
    monkeypatch.setattr(get_settings(), "workbench_agent_runtime", provider)

    def complete(messages, *_):
        probe.requests.append(json.dumps(messages))
        return ModelTurn(final=FinalAnswer(kind="answer", message="synthetic"))

    monkeypatch.setattr(
        workbench_tools, "make_provider", lambda *_: SimpleNamespace(complete=complete),
    )
    assert (await send(alice, "alpha-rule", None, internal_project_id="alpha")).is_success
    assert (await send(alice, "repeat-rule", None, internal_project_id="beta")).is_success
    assert "Beta app" in probe.requests[-1]
    assert "alpha-rule" not in probe.requests[-1] and "synthetic" not in probe.requests[-1]
    assert (await send(alice, "repeat-rule", None)).is_success
    assert probe.requests[-1].count("repeat-rule") == 2
    assert probe.requests[-1].count("synthetic") == 1

    account = (await client.get("/auth/me")).json()
    sid = account["spaces"][0]["id"]
    other = (await client.post(f"/spaces/{sid}/collections", json={"name": "Other"})).json()
    await _switch(client, view["id"], 0, other["id"])
    assert (await send(alice, "other-rule", None, selection_version=1)).is_success
    assert "repeat-rule" not in probe.requests[-1] and "synthetic" not in probe.requests[-1]
    await _switch(client, view["id"], 1, cid)
    assert (await send(alice, "back", None, selection_version=2)).is_success
    assert probe.requests[-1].count("repeat-rule") == 2
    assert "other-rule" not in probe.requests[-1] and "alpha-rule" not in probe.requests[-1]

    doc, sibling = _source(sid, account["id"])[1]
    attached = await send(alice, "file-rule", None, selection_version=2, document_ids=[doc])
    assert attached.is_success, attached.text
    # A directly supplied attachment can be scoped to one request. Make both
    # the expanded and narrowed document sets explicit for both runtimes.
    follow = await send(alice, "file-followup", None, selection_version=2,
                        document_ids=[doc, sibling], inherit_attachments=False)
    assert follow.is_success and "file-rule" in probe.requests[-1]
    narrowed = await send(alice, "only sibling", None, selection_version=2,
                          document_ids=[sibling], inherit_attachments=False)
    assert narrowed.is_success, narrowed.text
    assert "file-rule" not in probe.requests[-1] and "file-followup" not in probe.requests[-1]
    assert "repeat-rule" in probe.requests[-1]


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["detach", "replace"])
async def test_stale_coverage_material_stays_in_history_but_cannot_seed_chat_or_fill(pair, change):
    from test_codex_bound_evidence import _source

    from casepilot_api.models import KnowledgeDocument

    probe, _, alice, _ = pair
    client, view = alice
    account = (await client.get("/auth/me")).json()
    marker = "file-only-rule-778"
    doc, sibling = _source(account["spaces"][0]["id"], account["id"], marker)[1]

    def analyze(on_tool):
        observed = on_tool({"tool": "read_attachment_evidence", "callId": "e", "arguments": {}})
        assert observed["excerpts"][0]["content"] == marker
        assert on_tool({"tool": "query_assets", "callId": "q", "arguments": {}}).get("_receipt")
        result = on_tool({"tool": "analyze_coverage", "callId": "coverage", "arguments": {
            "points": [{"point": "G", "reason": observed["excerpts"][0]["content"],
                        "status": "missing", "refs": []}],
        }})
        assert result["gaps"] == ["G1"]

    probe.inspect = analyze
    response = await send(alice, "analyze-file", workbench_action="coverage", document_ids=[doc])
    assert response.is_success, response.text
    probe.inspect = None
    report = response.json()["action"]["report"]
    assert (await send(alice, "review", document_ids=[sibling])).is_success
    assert marker in probe.requests[-1] and "analyze-file" in probe.requests[-1]
    assert "material_versions" not in probe.requests[-1]
    assert all(version not in probe.requests[-1] for version in report["material_versions"])

    path = f"/conversations/{view['id']}"
    if change == "detach":
        assert (await client.delete(f"{path}/attachments/{doc}")).is_success
    else:
        with get_session_factory()() as db:
            db.get(KnowledgeDocument, UUID(doc)).version += 1
            db.commit()
    assert (await send(alice, "unrelated question")).is_success
    assert marker not in probe.requests[-1] and "analyze-file" not in probe.requests[-1]
    assert probe.opened[-1][0] == "start"
    response = await send(alice, "fill", version=1, workbench_action="fill_gaps",
                          coverage_report_id=report["id"])
    assert response.status_code == 409 and response.json()["detail"] == "coverage_scope_changed"
    assert len(probe.requests) == 3
    state = (await client.get(path)).json()
    assert not state["context"]["designs"] and not state["candidates"]
    assert any(m["metadata"].get("codex_work", {}).get("report") == report
               for m in state["messages"])


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["generate", "search"])
async def test_shortcuts_keep_only_current_project_dialogue(pair, projects, action):
    probe, _, alice, _ = pair
    assert (await send(alice, "alpha-only-rule", internal_project_id="alpha")).is_success
    assert (await send(alice, "beta-only-rule", internal_project_id="beta",
                       workbench_action=action)).is_success
    assert "Beta app" in probe.requests[-1]
    assert "alpha-only-rule" not in probe.requests[-1] and "synthetic" not in probe.requests[-1]
    assert (await send(alice, "continue", workbench_action=action)).is_success
    assert "beta-only-rule" in probe.requests[-1] and "synthetic" in probe.requests[-1]
    assert "alpha-only-rule" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_shortcut_does_not_replay_detached_material(pair):
    from test_codex_bound_evidence import _source

    from casepilot_api.models import Conversation

    probe, _, alice, _ = pair
    client, view = alice
    with get_session_factory()() as db:
        conv = db.get(Conversation, UUID(view["id"]))
        doc = _source(str(conv.space_id), str(conv.account_id))[1][0]
    assert (await send(alice, "with-file", document_ids=[doc])).is_success
    assert (await client.delete(f"/conversations/{view['id']}/attachments/{doc}")).is_success
    assert (await send(alice, "new requirement", workbench_action="generate")).is_success
    assert "with-file" not in probe.requests[-1] and "synthetic" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_another_member_cannot_advance_my_shortcut_history(pair):
    probe, _, alice, bob = pair
    assert (await send(alice, "ordinary-turn")).is_success

    def search(on_tool):
        assert on_tool({"tool": "query_assets", "callId": "q",
                        "arguments": {"search": "luggage"}}).get("_receipt")

    probe.inspect = search
    assert (await send(alice, "find-luggage", workbench_action="search")).is_success
    probe.inspect = None
    assert (await send(bob, "other-member")).is_success
    assert "find-luggage" not in probe.requests[-1]
    assert (await send(alice, "explain my results")).is_success
    assert probe.requests[-1].count("find-luggage") == 1
    assert "ordinary-turn" not in probe.requests[-1]
    assert (await send(alice, "continue")).is_success
    assert "find-luggage" not in probe.requests[-1]
    assert [kind for kind, _ in probe.opened] == ["start", "isolated", "resume", "resume", "resume"]


@pytest.fixture
async def alpha_coverage(pair, projects):
    probe, _, alice, _ = pair

    def analyze(on_tool):
        assert on_tool({"tool": "query_assets", "callId": "q", "arguments": {}}).get("_receipt")
        result = on_tool({"tool": "analyze_coverage", "callId": "coverage", "arguments": {
            "points": [{"point": "alpha-only-gap", "reason": "missing", "status": "missing",
                        "refs": []}],
        }})
        assert result["gaps"] == ["G1"]

    probe.inspect = analyze
    response = await send(alice, "录音回放无提醒", internal_project_id="alpha",
                          workbench_action="coverage")
    probe.inspect = None
    assert response.is_success, response.text
    return response.json()["action"]["report"]


@pytest.mark.asyncio
async def test_project_change_hides_old_gaps_from_chat_and_workspace(pair, alpha_coverage):
    probe, cid, alice, _ = pair
    client, view = alice
    assert (await send(alice, "new project", internal_project_id="beta")).is_success
    assert "alpha-only-gap" not in probe.requests[-1]
    state = (await client.get(f"/conversations/{view['id']}")).json()
    assert not state["context"]["codex_flows"][cid].get("coverage")
    assert (await send(alice, "back", internal_project_id="alpha")).is_success
    assert "alpha-only-gap" in probe.requests[-1]


@pytest.mark.asyncio
async def test_project_change_cannot_turn_old_gap_into_a_new_design(pair, alpha_coverage):
    from test_codex_workflow import draft

    probe, _, alice, _ = pair
    client, view = alice

    def fill(on_tool):
        on_tool({"tool": "stage_case_drafts", "callId": "fill", "arguments": {
            "cases": [draft("录音回放")], "gap_ids": ["G1"], "review_notes": [],
        }})

    probe.inspect = fill
    reply = await send(alice, "只为报告中的缺口补充生成用例", internal_project_id="beta",
                       workbench_action="fill_gaps", coverage_report_id=alpha_coverage["id"])
    assert reply.status_code == 409 and reply.json()["detail"] == "coverage_scope_changed"
    assert len(probe.requests) == 1
    state = (await client.get(f"/conversations/{view['id']}")).json()
    assert not state["context"]["designs"] and not state["candidates"]


@pytest.mark.asyncio
async def test_cross_member_resume_reset_stale_tabs_and_replay(pair):
    probe, cid, alice, bob = pair
    assert alice[1]["context"].get("codex_thread") == {
        "version": 0, "shared": True, "active": False,
    }
    key = str(uuid4())
    first = await send(alice, "question-A", key=key)
    assert first.status_code == 202, first.text
    thread = probe.opened[0][1]
    assert (await send(alice, "question-A", key=key)).json() == first.json()
    reply = await send(bob, "question-B")
    assert reply.is_success, reply.text
    assert probe.opened == [("start", thread), ("resume", thread)]
    assert thread not in reply.text
    own = (await bob[0].get(f"/conversations/{bob[1]['id']}")).json()
    assert own["context"]["codex_thread"]["active"]
    assert "question-A" not in str(own["messages"])
    assert (await reset((bob[0], alice[1]), cid, 0)).status_code == 404
    assert (await reset(bob, str(uuid4()), 0)).status_code == 409
    changed = await reset(bob, cid, 0)
    assert changed.is_success, changed.text
    assert changed.json()["context"]["codex_thread"] == {
        "version": 1, "shared": True, "active": False,
    }
    assert changed.json()["messages"] == own["messages"]
    assert probe.deleted == [thread]
    assert (await reset(alice, cid, 0)).status_code == 409
    stale = await send(alice, "stale")
    assert stale.status_code == 409 and stale.json()["detail"] == "codex_thread_version_conflict"
    assert len(probe.requests) == 2
    assert (await send(alice, "new-topic", 1)).is_success
    assert probe.opened[-1][0] == "start" and probe.opened[-1][1] != thread
    assert "question-A" in probe.requests[-1]
    assert "question-B" not in probe.requests[-1]
    assert (await send(alice, "next-topic", 1)).is_success
    assert probe.opened[-1][0] == "resume"
    assert "new-topic" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_failed_turn_cannot_poison_next_request(pair):
    probe, _, alice, _ = pair
    assert (await send(alice, "first")).is_success
    probe.fail = True
    assert (await send(alice, "unconfirmed")).is_success
    probe.fail = False
    assert (await send(alice, "retry-after-failure")).is_success
    assert [kind for kind, _ in probe.opened] == ["start", "resume", "start"]
    assert "unconfirmed" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_legacy_requests_are_isolated_and_project_policy_rotates(pair):
    probe, _, alice, _ = pair
    assert (await send(alice, "legacy", version=None)).is_success
    assert (await send(alice, "message")).is_success
    assert (await send(alice, "preference", prefer_existing_assets=True)).is_success
    assert [kind for kind, _ in probe.opened] == ["isolated", "start", "start"]
    assert "legacy" in probe.requests[1]


@pytest.mark.asyncio
async def test_different_conversations_contend_on_collection_lock(pair):
    probe, cid, _, bob = pair
    from casepilot_api.codex_threads import lock_collection

    with get_session_factory()() as db:
        lock_collection(db, UUID(cid))
        response = await reset(bob, cid, 0)
        assert response.status_code == 409 and response.json()["detail"] == "codex_thread_busy"
        response = await send(bob, "racing")
        assert response.status_code == 409 and response.json()["detail"] == "codex_thread_busy"
    assert not probe.opened


@pytest.mark.asyncio
async def test_compact_keeps_cursor_and_rehydrates_state(pair, monkeypatch):
    probe, cid, alice, bob = pair
    calls = []
    monkeypatch.setattr(runtime, "compact_codex_thread", lambda **kw: calls.append(kw))

    async def compact(version=0):
        return await bob[0].post(f"/workspaces/{bob[1]['id']}/codex-thread/compact",
                                 json={"expected_collection_id": cid, "base_version": version})

    assert (await compact()).status_code == 409
    assert (await send(alice, "previous")).is_success
    thread = probe.opened[0][1]
    assert (await compact(2)).status_code == 409
    response = await compact()
    assert response.is_success, response.text
    assert response.json()["context"]["codex_thread"]["active"]
    assert len(calls) == 1 and calls[0]["thread_id"] == thread
    assert thread not in response.text
    assert (await send(bob, "next")).is_success
    assert probe.opened[-1] == ("resume", thread)
    assert "previous" not in probe.requests[-1]
    assert '"formal":' in probe.requests[-1]


@pytest.mark.asyncio
async def test_rebuild_recovers_only_recent_rounds_and_authorized_file_index(pair):
    from test_codex_bound_evidence import _source

    from casepilot_api.models import Conversation, ConversationMessage, KnowledgeDocument

    probe, cid, alice, bob = pair
    with get_session_factory()() as db:
        conv = db.get(Conversation, UUID(alice[1]["id"]))
        for i in range(22):
            for role in ("user", "assistant"):
                db.add(ConversationMessage(conversation_id=conv.id, role=role,
                                           content=f"round-{i:02d}-{role}"))
        ids = []
        for _ in range(3):
            ids.extend(_source(str(conv.space_id), str(conv.account_id))[1])
        for i, doc_id in enumerate(ids):
            db.get(KnowledgeDocument, UUID(doc_id)).original_name = f"upload-{i}.md"
        conv.context = {**conv.context, "document_ids": ids}
        db.commit()
    assert (await reset(alice, cid, 0)).is_success
    assert (await send(alice, "current-turn", 1)).is_success
    request = probe.requests[-1]
    assert request.count("current-turn") == 1
    assert "round-01-" not in request and "upload-0.md" not in request
    for i in range(2, 22):
        assert f"round-{i:02d}-user" in request and f"round-{i:02d}-assistant" in request
    for i in range(1, 6):
        assert f"upload-{i}.md" in request
    assert (await send(alice, "follow-up", 1)).is_success
    assert probe.opened[-1][0] == "resume" and "round-21" not in probe.requests[-1]
    assert (await send(bob, "other", 1)).is_success
    assert probe.opened[-1][0] == "start"
    assert "upload-" not in probe.requests[-1] and "round-21" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_private_tool_output_remains_private_after_manual_rebuild(pair):
    probe, cid, alice, bob = pair
    def inspect(on_tool):
        result = on_tool({"tool": "get_workspace_context", "arguments": {}, "callId": "a"})
        assert result.get("_receipt")

    probe.inspect = inspect
    assert (await send(alice, "sensitive-answer")).is_success
    probe.inspect = None
    assert (await reset(alice, cid, 0)).is_success
    assert (await send(alice, "rebuild", 1)).is_success
    assert "sensitive-answer" in probe.requests[-1]
    assert (await send(bob, "other", 1)).is_success
    assert probe.opened[-1][0] == "start" and "sensitive-answer" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_adding_files_extends_scope_detaching_rotates_and_excludes_old_answers(pair):
    from test_codex_bound_evidence import _source

    from casepilot_api.models import Conversation

    probe, cid, alice, _ = pair
    with get_session_factory()() as db:
        conv = db.get(Conversation, UUID(alice[1]["id"]))
        first, second = _source(str(conv.space_id), str(conv.account_id))[1]
    assert (await send(alice, "start-empty")).is_success
    assert (await send(alice, "sensitive-text", document_ids=[first])).is_success
    assert first in probe.requests[-1] and second not in probe.requests[-1]
    assert (await send(alice, "add-more", document_ids=[second])).is_success
    assert second in probe.requests[-1]
    assert [kind for kind, _ in probe.opened] == ["start", "resume", "resume"]
    client, view = alice
    assert (await client.delete(f"/conversations/{view['id']}/attachments/{first}")).is_success
    assert (await send(alice, "after-detach")).is_success
    assert probe.opened[-1][0] == "start"
    assert first not in probe.requests[-1] and "sensitive-text" not in probe.requests[-1]
    assert "add-more" not in probe.requests[-1] and second in probe.requests[-1]


@pytest.mark.asyncio
async def test_rollback_after_native_completion_never_resumes_or_seeds_orphan(pair, monkeypatch):
    from casepilot_api import workbench_tools

    probe, cid, alice, _ = pair
    assert (await send(alice, "first")).is_success
    with monkeypatch.context() as patch:
        def fail(*_):
            raise RuntimeError("synthetic business rollback")
        patch.setattr(workbench_tools, "checkpoint_segment", fail)
        assert (await send(alice, "orphan")).status_code == 500
    assert (await send(alice, "after-rollback")).is_success
    assert [kind for kind, _ in probe.opened] == ["start", "resume", "start"]
    assert "orphan" not in probe.requests[-1]
    assert "first" in probe.requests[-1]


@pytest.mark.asyncio
async def test_rebuild_uses_live_collection_and_discards_unrelated_assistant(pair):
    from casepilot_api.models import CaseCollection, ConversationMessage

    probe, cid, alice, _ = pair
    assert (await send(alice, "my-turn")).is_success
    with get_session_factory()() as db:
        coll = db.get(CaseCollection, UUID(cid))
        coll.name = "最新集合名称"
        coll.description = "本次需求是管理工作台"
        db.add(ConversationMessage(
            conversation_id=UUID(alice[1]["id"]), role="assistant", content="unrelated-private-job",
        ))
        db.commit()
    assert (await reset(alice, cid, 0)).is_success
    assert (await send(alice, "rebuild", 1)).is_success
    assert "unrelated-private-job" not in probe.requests[-1]
    assert "synthetic" in probe.requests[-1]
    assert "最新集合名称" in probe.requests[-1] and "本次需求是管理工作台" in probe.requests[-1]


@pytest.mark.asyncio
async def test_isolated_shortcut_does_not_occupy_or_wait_for_shared_thread(pair):
    from casepilot_api.codex_threads import lock_collection

    probe, cid, alice, _ = pair
    with get_session_factory()() as db:
        lock_collection(db, UUID(cid))
        reply = await send(alice, "search", workbench_action="search")
        assert reply.is_success, reply.text
        assert probe.opened[-1][0] == "isolated"
    assert (await send(alice, "chat")).is_success
    assert probe.opened[-1][0] == "start"


@pytest.mark.asyncio
async def test_failed_compaction_reloads_state_without_replaying(pair, monkeypatch):
    from casepilot_api.workbench_agent import AgentProviderError

    probe, cid, alice, _ = pair
    assert (await send(alice, "hello")).is_success
    thread = probe.opened[0][1]
    calls = []

    def uncertain(**kw):
        calls.append(kw["thread_id"])
        raise AgentProviderError("codex_thread_compact_timeout")

    monkeypatch.setattr(runtime, "compact_codex_thread", uncertain)
    response = await alice[0].post(f"/workspaces/{alice[1]['id']}/codex-thread/compact",
                                   json={"expected_collection_id": cid, "base_version": 0})
    assert response.status_code == 502 and thread not in response.text
    assert calls == [thread]
    assert (await send(alice, "follow-up")).is_success
    assert '"formal":' in probe.requests[-1] and probe.opened[-1] == ("resume", thread)
    assert "hello" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_scoped_work_between_chats_is_backfilled_only_once(pair):
    probe, _, alice, _ = pair
    assert (await send(alice, "ordinary-turn")).is_success
    assert (await send(alice, "isolated-search", workbench_action="search")).is_success
    assert (await send(alice, "explain-result")).is_success
    assert "isolated-search" in probe.requests[-1] and "ordinary-turn" not in probe.requests[-1]
    assert (await send(alice, "next-message")).is_success
    assert "isolated-search" not in probe.requests[-1]
    assert [kind for kind, _ in probe.opened] == ["start", "isolated", "resume", "resume"]


@pytest.mark.asyncio
async def test_native_design_revision_and_unread_material_notice(pair):
    from test_codex_bound_evidence import _source
    from test_codex_workflow import draft

    from casepilot_api.models import Conversation

    probe, _, alice, _ = pair
    with get_session_factory()() as db:
        conv = db.get(Conversation, UUID(alice[1]["id"]))
        doc = _source(str(conv.space_id), str(conv.account_id))[1][0]

    def stage(on_tool):
        staged = on_tool({"tool": "stage_case_drafts", "callId": "draft",
                          "arguments": {"cases": [draft("主题回放")], "review_notes": []}})
        assert staged["status"] == "staged"

    def edit(on_tool):
        data = on_tool({"tool": "read_test_points", "callId": "points", "arguments": {}})
        assert data["version"] == 1
        staged = on_tool({"tool": "update_test_points", "callId": "revise", "arguments": {
            "base_version": 1, "edits": [{"id": data["points"][0]["id"], "risk": "P0"}],
        }})
        assert staged["status"] == "staged"

    probe.inspect = stage
    first = (await send(alice, "生成用例，主题回放无提醒", document_ids=[doc])).json()
    assert first["action"]["version"] == 1
    assert "附件" in first["assistant_message"]["content"]
    probe.inspect = edit
    second = (await send(alice, "第一个测试点升为 P0")).json()
    assert second["action"]["version"] == 2
    assert [k for k, _ in probe.opened] == ["start", "resume"]
    assert '"design_version":1' in probe.requests[-1]
    assert "主题回放" not in probe.requests[-1]


@pytest.mark.asyncio
async def test_automatic_switch_has_a_visible_boundary_and_rejects_old_controls(pair):
    probe, cid, alice, bob = pair
    first = await send(alice, "first")
    assert "codex_thread_switch" not in first.json()["user_message"]["metadata"]
    second = await send(alice, "switch-policy", prefer_existing_assets=True)
    assert second.is_success
    expected = {"number": 2, "reason": "scope"}
    assert second.json()["user_message"]["metadata"].get("codex_thread_switch") == expected
    assert (await reset(bob, cid, 0)).status_code == 409
    assert (await send(bob, "stale-tab")).status_code == 409
    assert len(probe.opened) == 2
    same = await send(alice, "same", 1, prefer_existing_assets=True)
    assert same.is_success
    assert "codex_thread_switch" not in same.json()["user_message"]["metadata"]
    assert (await reset(alice, cid, 1)).is_success
    after = await send(alice, "restored", 2)
    assert after.json()["user_message"]["metadata"]["codex_thread_switch"] == {
        "number": 3, "reason": "manual",
    }
    fresh = (await alice[0].get(f"/conversations/{alice[1]['id']}")).json()
    assert fresh["context"]["codex_thread"]["version"] == 2
    assert [m["metadata"]["codex_thread_switch"]["number"] for m in fresh["messages"]
            if "codex_thread_switch" in m["metadata"]] == [2, 3]
    assert all(native_id not in str(fresh) for _, native_id in probe.opened)
