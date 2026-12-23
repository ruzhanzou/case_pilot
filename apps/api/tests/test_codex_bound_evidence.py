"""HTTP/storage tests; the deterministic App Server is not a model acceptance result."""

import os
import re
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from casepilot_api import codex_workbench_entry as entry
from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import KnowledgeChunk, KnowledgeDocument, KnowledgeSource

REQ = "按当前集合规范补外置音箱重放的用例，只预览。"
EXCEPTION = "仅外置音箱重放时不弹提醒，并必须记录一次 marker-7。"
GLOSSARY = "外置音箱是指独立于录音设备的物理扬声器。"


def _source(sid, account, specification=EXCEPTION):
    with get_session_factory()() as db:
        row = KnowledgeSource(
            space_id=UUID(sid), account_id=UUID(account),
            name="产品资料", status="ready", persistence="space",
        )
        db.add(row)
        db.flush()
        documents = []
        for i, text in enumerate((specification, GLOSSARY)):
            doc = KnowledgeDocument(
                source_id=row.id, space_id=row.space_id, original_name=f"附录{i}.txt",
                mime_type="text/plain", storage_key=uuid4().hex,
                size_bytes=len(text.encode()), checksum=str(i) * 64, status="ready",
            )
            db.add(doc)
            db.flush()
            db.add(KnowledgeChunk(
                source_id=row.id, space_id=row.space_id, document_id=doc.id,
                chunk_type="parent", ordinal=0, locator="播放规则", content=text,
                contextual_content=text, search_text=text, token_count=30,
            ))
            documents.append(str(doc.id))
        source_id = str(row.id)
        db.commit()
    return source_id, documents


def _candidate(evidence_id, expected=EXCEPTION):
    return {"cases": [{
        "title": "只有外置音箱重放", "module": "主题提醒", "case_type": "功能",
        "priority": "P1", "tags": [], "preconditions": ["记录已开启"],
        "steps": [{"action": "通过外置音箱重放", "expected": expected,
                   "evidence_ids": [evidence_id]}],
    }], "review_notes": []}


@pytest.mark.parametrize("mode", [
    "bound", "chat_only", "changed_binding", "changed_text", "unrelated", "extra_binding",
])
@pytest.mark.asyncio
async def test_codex_document_scope_citations_and_freshness(monkeypatch, mode):
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    observed = {}

    class Probe:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def start_thread(self, **kwargs):
            return "synthetic"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            def tool(name, call_id, arguments):
                return on_tool({"tool": name, "callId": call_id, "arguments": arguments})

            observed["excerpts"] = tool("read_attachment_evidence", "q", {})["excerpts"]
            observed["unsurfaced"] = tool("stage_case_drafts", "bad", _candidate("E-unknown"))
            match = next(
                (x for x in observed["excerpts"] if x["content"] == EXCEPTION), None,
            )
            if match:
                observed["stage"] = tool(
                    "stage_case_drafts", "stage", _candidate(match["evidence_id"]),
                )
            return SimpleNamespace(text=(
                '{"kind":"answer","effect":"none","message":"准备结果","receipt_ids":[]}'
            ))

    run = entry.run_codex_workbench
    monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw: run(make_server=Probe, **kw))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def request(method, path, data=None, status=(200, 201, 202)):
            response = await client.request(method, "/api/v1" + path, json=data)
            assert response.status_code in status, response.text
            return response.json()

        account = await request("POST", "/auth/register", {
            "email": f"evidence-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Evidence acceptance",
        })
        sid = account["spaces"][0]["id"]
        cid = (await request("POST", f"/spaces/{sid}/collections", {"name": "测试集合"}))["id"]
        source_id, docs = _source(sid, account["id"])
        if mode != "chat_only":
            await request("PUT", f"/collections/{cid}/references", {
                "base_version": 0, "source_ids": [source_id],
            })
        wid = (await request("POST", "/conversations", {"collection_id": cid}))["id"]
        await request("POST", f"/conversations/{wid}/messages", {
            "content": REQ, "client_request_id": str(uuid4()),
            # Scope only the glossary, never the sibling specification.
            "document_ids": [docs[1]],
        })
        assert observed["unsurfaced"]["error_code"] == "generation_unknown_evidence"
        by_text = {x["content"]: x for x in observed["excerpts"]}
        assert len(by_text) == len(observed["excerpts"])
        candidates = (await request("GET", f"/conversations/{wid}"))["candidates"]
        if mode == "chat_only":
            assert set(by_text) == {GLOSSARY}
            assert by_text[GLOSSARY]["origins"] == ["conversation"]
            assert candidates == []
            return

        assert by_text[GLOSSARY]["origins"] == ["collection", "conversation"]
        assert by_text[EXCEPTION]["origins"] == ["collection"]
        assert observed["stage"]["status"] == "staged"
        assert not candidates
        approved = await request("POST", f"/workspaces/{wid}/design", {
            "version": 1, "collection_id": cid, "action": "confirm", "selected": ["TP-01"],
        })
        candidates = approved["candidates"]
        assert len(candidates) == 1
        draft = candidates[0]
        ref = draft["snapshot"]["source_refs"][0]
        assert (ref["document_id"], ref["excerpt"]) == (docs[0], EXCEPTION)
        assert draft["snapshot"]["step_evidence_ids"] == [[by_text[EXCEPTION]["evidence_id"]]]
        assert await request("GET", f"/collections/{cid}/test-cases") == []
        if mode == "unrelated":
            from casepilot_api.models import Conversation

            with get_session_factory()() as db:
                conv = db.get(Conversation, UUID(wid))
                conv.context = {**conv.context, "excluded_document_ids": [docs[1]],
                                "excluded_source_ids": [str(uuid4())]}
                db.commit()
        if mode == "extra_binding":
            extra, _ = _source(sid, account["id"], specification="不相关的补充材料")
            await request("PUT", f"/collections/{cid}/references", {
                "base_version": 1, "source_ids": [source_id, extra],
            })
        if mode == "changed_binding":
            other, _ = _source(sid, account["id"], specification="外置音箱产生一次测试提醒。")
            await request("PUT", f"/collections/{cid}/references", {
                "base_version": 1, "source_ids": [other],
            })
        if mode == "changed_text":
            with get_session_factory()() as db:
                chunk = db.get(KnowledgeChunk, UUID(ref["chunk_id"]))
                chunk.content += "重建后的文本。"
                db.commit()
        path = f"/workspaces/{wid}/candidates/commit"
        data = {"candidate_ids": [draft["id"]], "candidate_versions": {draft["id"]: 1}}
        if mode.startswith("changed"):
            assert (await request("POST", path, data, status=(409,))) == {
                "detail": "reference_context_changed",
            }
            scoped = await request("POST", path, {**data, "expected_collection_id": cid},
                                   status=(409,))
            assert scoped["detail"] == {"code": "candidate_evidence_conflict",
                                       "candidate_ids": [draft["id"]]}
            assert await request("GET", f"/collections/{cid}/test-cases") == []
        else:
            assert len(await request("POST", path, {**data, "expected_collection_id": cid})) == 1


@pytest.mark.asyncio
async def test_real_codex_responds_to_bound_spec_revision_without_upload(monkeypatch):
    if os.environ.get("CASEPILOT_RUN_REAL_CODEX") != "1":
        pytest.skip("opt-in real model on synthetic bound specs")
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    cases = []
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def request(method, path, data=None, status=(200, 201, 202)):
            response = await client.request(method, "/api/v1" + path, json=data)
            assert response.status_code in status, response.text
            return response.json()

        account = await request("POST", "/auth/register", {
            "email": f"evidence-real-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Differential acceptance",
        })
        sid = account["spaces"][0]["id"]
        cid = (await request("POST", f"/spaces/{sid}/collections", {"name": "合成播放规范"}))["id"]
        facts = ("仅外置音箱重放时：预期显示 0 次主题提醒，且写入 marker-7 日志。",
                 "仅外置音箱重放时：预期显示 1 次主题提醒，且写入 marker-9 日志。")
        expected_markers = ("marker-7", "marker-9")
        for version, (fact, marker) in enumerate(zip(facts, expected_markers, strict=True)):
            source_id, docs = _source(sid, account["id"], specification=fact)
            await request("PUT", f"/collections/{cid}/references", {
                "base_version": version, "source_ids": [source_id],
            })
            wid = (await request("POST", "/conversations", {"collection_id": cid}))["id"]
            turn = await request("POST", f"/conversations/{wid}/messages", {
                "content": REQ + "只生成恰好一条用例；明确提醒次数及规范要求的日志。",
                "client_request_id": str(uuid4()),
            })
            assert turn["action"]["type"] == "test_design", turn["assistant_message"]["content"]
            state = await request("GET", f"/conversations/{wid}")
            assert not state["candidates"]
            design = state["context"]["designs"][-1]
            approved = await request("POST", f"/workspaces/{wid}/design", {
                "version": design["version"], "collection_id": cid, "action": "confirm",
                "selected": [point["id"] for point in design["points"]],
            })
            draft, = approved["candidates"]
            snapshot = draft["snapshot"]
            assertion = " ".join(s["expected"] for s in snapshot["steps"])
            assert marker in assertion, snapshot
            number = (
                r"(?:0|零)\s*次|不.{0,6}(?:出现|触发|显示|弹出)|无.{0,3}提醒"
                if version == 0 else r"(?:1|一)\s*次"
            )
            assert re.search(number, assertion), assertion
            assert any(ref["document_id"] == docs[0] and ref["excerpt"] == fact
                       for ref in snapshot["source_refs"]), snapshot
            print(f"bound case {version}: {assertion}", flush=True)
            cases.append((wid, draft, assertion))
        assert cases[0][2] != cases[1][2]
        wid, old, _ = cases[0]
        response = await request("POST", f"/workspaces/{wid}/candidates/commit", {
            "candidate_ids": [old["id"]], "candidate_versions": {old["id"]: 1},
        }, status=(409,))
        assert response == {"detail": "reference_context_changed"}
        assert await request("GET", f"/collections/{cid}/test-cases") == []


@pytest.mark.asyncio
async def test_real_phased_codex_generates_bound_draft(monkeypatch, tmp_path):
    if os.environ.get("CASEPILOT_RUN_REAL_CODEX_PHASES") != "1":
        pytest.skip("opt-in real phased generation on a synthetic bound specification")

    from casepilot_agent.codex_voice_generation import VOICE_SKILL_IDS

    configured_skills = os.environ.get("CASEPILOT_TEST_PHASE_SKILL_ROOT")
    if not configured_skills:
        for skill in VOICE_SKILL_IDS:
            path = tmp_path / ".agents" / "skills" / skill / "SKILL.md"
            path.parent.mkdir(parents=True)
            path.write_text(f"---\nname: {skill}\n---\nFollow only the scoped task and schema.")
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(settings, "codex_voice_phases_enabled", True)
    monkeypatch.setattr(settings, "codex_voice_skill_root", configured_skills or str(tmp_path))
    monkeypatch.setattr(settings, "codex_app_server_timeout_seconds", 315)

    specification = (
        "试验数据：录音 R1 包含未分配的 S1、S2，现有声纹 V1、V2。"
        "在 S1 的片段详情选择 V1 并保存。S1 立即显示 V1，刷新页面后仍为 V1；"
        "相邻片段 S2 仍未分配。"
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def req(method, path, data=None):
            response = await client.request(method, "/api/v1" + path, json=data)
            assert response.status_code in (200, 201, 202), response.text
            return response.json()

        account = await req("POST", "/auth/register", {
            "email": f"phase-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Phase test",
        })
        sid = account["spaces"][0]["id"]
        cid = (await req("POST", f"/spaces/{sid}/collections", {"name": "合成声纹测试"}))["id"]
        source, docs = _source(sid, account["id"], specification=specification)
        await req("PUT", f"/collections/{cid}/references", {
            "base_version": 0, "source_ids": [source],
        })
        wid = (await req("POST", "/conversations", {"collection_id": cid}))["id"]
        turn = await req("POST", f"/conversations/{wid}/messages", {
            "client_request_id": str(uuid4()),
            "content": (
                "只生成一条待审用例，验证当前录音中 S1 选择 V1 并保存的场景。"
                "先读取绑定规范，以原文作为所有验收依据，然后用分阶段用例生成工具。"
                "本次不测试删除、跨录音操作或实时性能，勿正式入库。"
            ),
        })
        assert turn["action"]["type"] == "test_design", turn["assistant_message"]["content"]
        state = await req("GET", f"/conversations/{wid}")
        assert not state["candidates"]
        design = state["context"]["designs"][-1]
        approved = await req("POST", f"/workspaces/{wid}/design", {
            "version": design["version"], "collection_id": cid, "action": "confirm",
            "selected": [point["id"] for point in design["points"]],
        })
        phase = approved["messages"][-1]["metadata"]["codex_work"]["phase_review"]
        print("casepilot_phased_usage:", phase["usage"], flush=True)
        assert phase["mode"] == "separate_model_context"
        labels = [row["phase"] for row in phase["usage"]]
        assert labels[:4] == ["points", "review_checklist", "cases", "review"]
        assert labels[4:] in ([], ["cases_rework", "review_rework"])
        [candidate] = (await req("GET", f"/conversations/{wid}"))["candidates"]
        assert any(ref["document_id"] == docs[0] for ref in candidate["snapshot"]["source_refs"])
        assert await req("GET", f"/collections/{cid}/test-cases") == []
