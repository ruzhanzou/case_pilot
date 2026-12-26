"""Opt-in synthetic model check of generation and two selected edits. No adoption."""

import os
import re
from time import monotonic

import pytest
from test_codex_candidate_sync import sandbox  # noqa: F401

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings


@pytest.mark.asyncio
@pytest.mark.skipif(
    os.getenv("CASEPILOT_RUN_REAL_VOICE_WORKFLOW") != "1", reason="opt-in real Codex workflow",
)
@pytest.mark.parametrize("explicit_chinese", [False, True])
async def test_real_voice_generation_then_two_edits(
    sandbox, monkeypatch, explicit_chinese,  # noqa: F811
):
    client, post, collection, _, conversation = sandbox
    monkeypatch.setattr(entry, "run_codex_workbench", runtime.run_codex_workbench)
    monkeypatch.setattr(get_settings(), "codex_voice_phases_enabled", False)
    monkeypatch.setattr(get_settings(), "codex_voice_skill_root", "")
    path = f"/conversations/{conversation}"

    async def turn(action, instruction):
        before = (await client.get(path)).json()
        selection = before["context"].get("workbench_selection") or {}
        started = monotonic()
        result = await post(path + "/messages", {
            "workbench_action": action, "content": instruction,
            "selection_version": selection.get("version", 0),
        })
        print(action, round(monotonic() - started, 2), result["assistant_message"]["content"])
        assert result["action"].get("requires_human_review") is True
        assert (await client.get(f"/collections/{collection}/test-cases")).json() == []
        row, = (await client.get(path)).json()["candidates"]
        return row

    draft = await turn(
        "generate",
        "为 VoiceAI 语音助手设计恰好一条候选用例。正在播报天气时，用户插话说“停止”，"
        "当前播报停止，界面切换为聆听。请保留两个可观察结果，不增加时延阈值。"
        + ("请用中文生成用例。" if explicit_chinese else ""),
    )
    body = draft["snapshot"]
    print(body["title"], body["steps"])
    assert draft["version"] == 1
    assert all(s["action"] or s["expected"] for s in body["steps"])
    actions = " ".join(s["action"] for s in body["steps"])
    assert "停止" in actions
    checks = " ".join(s["expected"] for s in body["steps"]).lower()
    if explicit_chinese:
        assert re.search("[一-鿿]", body["title"])
        assert "聆听" in checks and any(w in checks for w in ("停止", "中断", "终止"))
    else:
        for text in (body["title"], *body["preconditions"], actions.replace("停止", ""), checks):
            assert re.search("[a-zA-Z]", text)
        assert "listen" in checks and any(w in checks for w in ("stop", "end", "cease", "halt"))
    for step, ids in zip(body["steps"], body["step_evidence_ids"], strict=True):
        assert ids == (["REQ-1"] if step["expected"] else [])

    response = await client.patch(f"/workspaces/{conversation}/selection", json={
        "base_version": 0, "sources": [{"ref": "candidate:" + draft["ref"], "version": "1"}],
    })
    assert response.is_success
    title = "语音插话后停止天气播报并回到聆听"
    edited = await turn("rewrite", f"只将选中候选的标题改为「{title}」，其他内容不变。")
    assert edited["id"] == draft["id"] and edited["version"] == 2
    assert edited["snapshot"]["title"] == title and edited["snapshot"]["steps"] == body["steps"]

    action = "天气播报尚未结束时，用户对麦克风说“停止”"
    last = await turn("rewrite", f"只将第1步的操作改为「{action}」，保留上一版标题及全部预期。")
    assert last["id"] == draft["id"] and last["version"] == 3
    latest = last["snapshot"]
    assert latest["title"] == title
    assert latest["steps"] == [{**body["steps"][0], "action": action}, *body["steps"][1:]]
    assert latest["step_evidence_ids"] == body["step_evidence_ids"]
