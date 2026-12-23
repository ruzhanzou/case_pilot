"""Product HTTP acceptance; real model is opt-in and uses only synthetic data."""

from __future__ import annotations

import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings
from casepilot_api.main import app

BASE = "/api/v1"
REQUIREMENT = (
    "合成测试需求：生活记录开启时，现场发言说出设定主题「火车换乘」触发一次提醒；"
    "只有外置音箱重放同一句时不提醒。请生成恰好两条候选用例，"
    "分别覆盖现场发言和外部播放。先查询当前集合是否已有覆盖，不要正式入库，"
    "用 stage_case_drafts 保存待审草稿。"
)


class ScriptedCodex:
    """Protocol stand-in for deterministic API tests, not an inference result."""

    def __init__(self, *args, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def start_thread(self, **kwargs):
        assert kwargs["ephemeral"] and kwargs["disable_environment"]
        tools = {tool["name"]: tool["inputSchema"] for tool in kwargs["dynamic_tools"]}
        assert "query_assets" in tools
        assert "test_point" in tools["stage_case_drafts"]["$defs"]["_Case"]["required"]
        return "synthetic-thread"

    def run_turn(self, thread_id, text, *, on_tool, **_):
        if "选中外置音箱那条" in text:
            query = on_tool({"tool": "query_candidates", "callId": "q2", "arguments": {}})
            choice = next(row for row in query["cases"] if "外置音箱" in row["snapshot"]["title"])
            args = {"base_version": 0, "sources": [{
                "ref": choice["ref"], "version": choice["version"],
            }]}
            picked = on_tool({"tool": "select_assets", "callId": "s2", "arguments": args})
            assert picked.get("error_code") is None, picked
            body = ('{"kind":"action","message":"已选中外置音箱那条候选",'
                    '"effect":"prepare","receipt_ids":[]}')
            return SimpleNamespace(text=body)
        assert "火车换乘" in text
        query = on_tool({"tool": "query_assets", "callId": "q1", "arguments": {}})
        assert query.get("error_code") is None
        seed = dict(module="主题提醒", case_type="功能", priority="P1",
                    tags=[], preconditions=["生活记录已开启"])
        # One newly generated objective alongside a legacy case with no objective.
        payload = {"cases": [
            {**seed, "title": "现场对话命中主题触发一次提醒",
             "test_point": " 现场说出已配置的主题时只出现一次提醒 ", "steps": [
                {"action": "现场说出火车换乘", "expected": "出现一次提醒",
                 "evidence_ids": ["REQ-1"]},
            ]},
            {**seed, "title": "只有外置音箱重放时不提醒", "steps": [
                {"action": "外置音箱播放火车换乘", "expected": "不出现提醒",
                 "evidence_ids": ["REQ-1"]},
            ]},
        ], "review_notes": []}
        stage = on_tool({"tool": "stage_case_drafts", "callId": "s1", "arguments": payload})
        assert stage.get("status") == "staged", stage
        duplicate = on_tool({"tool": "stage_case_drafts", "callId": "s1", "arguments": payload})
        assert duplicate == stage
        body = ('{"kind":"action","message":"已准备两条待审草稿",'
                '"effect":"prepare","receipt_ids":[]}')
        return SimpleNamespace(text=body)


async def run_acceptance(monkeypatch, *, real):
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "codex_voice_skill_root",
                        os.environ.get("CASEPILOT_CODEX_VOICE_SKILL_ROOT", ""))
    if not real:
        # Keep the actual API, database and workbench projection. Inject only the transport.
        original = runtime.run_codex_workbench

        def run(**kwargs):
            return original(make_server=ScriptedCodex, **kwargs)

        from casepilot_api import codex_workbench_entry
        monkeypatch.setattr(codex_workbench_entry, "run_codex_workbench", run)

        def unexpected_lookup(*_):
            pytest.fail("the default-off turn must not even register the MCP tool")

        monkeypatch.setattr(codex_workbench_entry, "knowledge_mcp_tool", unexpected_lookup)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def post(path, data):
            response = await client.post(BASE + path, json=data)
            assert response.status_code in (200, 201, 202), response.text
            return response.json()

        auth = await post("/auth/register", {
            "email": f"codex-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Codex acceptance",
        })
        space_id = auth["spaces"][0]["id"]
        collection = await post(f"/spaces/{space_id}/collections", {"name": "合成主题提醒"})
        cid = collection["id"]
        workspace = await post("/conversations", {"collection_id": cid})
        wid = workspace["id"]
        req = {"content": REQUIREMENT, "client_request_id": str(uuid4())}
        turn = await post(f"/conversations/{wid}/messages", req)
        assert turn["action"]["type"] == "test_design", turn["assistant_message"]
        assert turn["action"]["point_count"] == 2
        stats = turn["assistant_message"]["metadata"]["workbench_agent"]["completion"]
        assert stats["codex_input_sizes"]["instruction_utf8_bytes"] > 0
        assert stats["codex_input_sizes"]["tool_results_utf8_bytes"] > 0
        if real:
            print("codex_input_measurement:", stats)
        replay = await post(f"/conversations/{wid}/messages", req)
        assert replay["action"] == turn["action"]
        state = (await client.get(f"{BASE}/conversations/{wid}")).json()
        assert not state["candidates"]
        reviewed = await post(f"/workspaces/{wid}/design", {
            "collection_id": cid, "version": 1, "action": "confirm", "selected": ["TP-01", "TP-02"],
        })
        action = reviewed["messages"][-1]["metadata"]["codex_work"]
        assert action["requires_human_review"] and action["candidate_count"] == 2
        assert action["independent_reviewed"] is False
        snapshot = await client.get(f"{BASE}/conversations/{wid}")
        assert snapshot.status_code == 200, snapshot.text
        drafts = snapshot.json()["candidates"]
        assert set(action["candidate_ids"]) == {draft["id"] for draft in drafts}
        assert all(draft["status"] == "candidate" and draft["version"] == 1 for draft in drafts)
        names = [draft["snapshot"]["title"] for draft in drafts]
        if not real:
            assert drafts[0]["snapshot"]["test_point"] == "现场说出已配置的主题时只出现一次提醒"
            assert drafts[1]["snapshot"]["test_point"] != drafts[1]["snapshot"]["title"]
        assert len(set(names)) == 2 and any("播放" in name or "音箱" in name for name in names)
        official = await client.get(f"{BASE}/collections/{cid}/test-cases")
        assert official.status_code == 200, official.text
        assert official.json() == []
        followup = await post(f"/conversations/{wid}/messages", {
            "content": "选中外置音箱那条，不要修改、不要入库。",
            "client_request_id": str(uuid4()),
        })
        followup_state = followup["assistant_message"]["metadata"]["workbench_agent"]
        assert any(receipt["tool"] == "select_assets" for receipt in followup_state["receipts"])
        refreshed = (await client.get(f"{BASE}/conversations/{wid}")).json()
        selection = refreshed["context"]["workbench_selection"]
        selected = next(draft for draft in drafts if "音箱" in draft["snapshot"]["title"]
                        or "播放" in draft["snapshot"]["title"])
        assert selection["version"] == 1
        assert [item["ref"] for item in selection["items"]] == [f"candidate:{selected['ref']}"]
        assert refreshed["candidates"] == drafts
        commit_path = f"/workspaces/{wid}/candidates/commit"
        first = drafts[0]
        stale = await client.post(BASE + commit_path, json={
            "candidate_ids": [first["id"]], "candidate_versions": {first["id"]: 99},
        })
        assert stale.status_code == 409 and stale.json()["detail"] == "candidate_version_conflict"
        applied = await post(commit_path, {
            "candidate_ids": [first["id"]], "candidate_versions": {first["id"]: 1},
        })
        assert len(applied) == 1 and applied[0]["title"] == first["snapshot"]["title"]
        new_snapshot = (await client.get(f"{BASE}/conversations/{wid}")).json()
        assert [draft["id"] for draft in new_snapshot["candidates"]] == [drafts[1]["id"]]
        if real:
            print("verified_real_case_titles:", names)
            print("verified_real_batch:", turn["action"]["batch_id"])
        return wid


@pytest.mark.asyncio
async def test_codex_preview_created_readback_idempotent_and_no_official_case(monkeypatch):
    await run_acceptance(monkeypatch, real=False)


@pytest.mark.asyncio
@pytest.mark.skipif(os.environ.get("CASEPILOT_RUN_REAL_CODEX") != "1",
                    reason="opt-in real Codex model smoke")
async def test_real_codex_conversation_generates_and_reloads_two_drafts(monkeypatch):
    await run_acceptance(monkeypatch, real=True)
