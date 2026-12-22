"""Conversation file delivery, scoped media, and public Codex progress."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from casepilot_agent import tasks
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import REQUIREMENT, ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings
from casepilot_api.workbench_events import safe_event


@pytest.mark.asyncio
@pytest.mark.parametrize("read_after_staging", [True, False])
async def test_last_allowed_tool_can_stage_but_over_budget_read_rolls_back(
    sandbox, monkeypatch, read_after_staging,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    monkeypatch.setattr(get_settings(), "workbench_agent_max_tool_calls", 2)

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            instructions = kwargs["developer_instructions"]
            assert "No coverage analysis is needed" in instructions
            assert "status=staged, finish immediately" in instructions
            return super().start_thread(**kwargs)

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            final = super().run_turn(thread_id, text, on_tool=on_tool, **kwargs)
            if read_after_staging:
                denied = on_tool(dict(tool="query_candidates", callId="reread", arguments={}))
                assert denied["error_code"] == "agent_tool_budget_exhausted"
            return final

    monkeypatch.setattr(
        entry, "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )
    turn = await post(path + "/messages", {"content": REQUIREMENT})
    state = (await client.get(path)).json()
    assistant = turn["assistant_message"]
    if read_after_staging:
        error = assistant["metadata"]["workbench_agent"]["error_code"]
        assert error == "agent_tool_budget_exhausted"
        assert "工具调用已达上限（2 次）" in assistant["content"]
        assert "本次未提交修改" in assistant["content"]
        assert "模型服务暂时不可用" not in assistant["content"]
        assert "codex_work" not in assistant["metadata"]
        assert not state["candidates"]
    else:
        assert turn["action"]["candidate_count"] == len(state["candidates"]) == 2


@pytest.mark.asyncio
async def test_send_files_once_and_restrict_media(sandbox, monkeypatch, tmp_path):  # noqa: F811
    c, post, _, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    url = f"/conversations/{wid}/attachments"
    video = b"\x00\x00\x00\x18ftypmp42" + bytes(128)
    bad = await c.post(url, files=[("files", ("bad.mp4", b"unrelated", "video/mp4"))])
    assert bad.status_code == 415
    uploaded = await c.post(
        url,
        files=[
            ("files", ("notes.txt", b"meeting requirement", "text/plain")),
            ("files", ("screen.mp4", video, "video/mp4")),
        ],
    )
    assert uploaded.status_code == 202, uploaded.text
    ids = uploaded.json()["document_ids"]
    payload = {"document_ids": ids, "preview_only": [ids[1]]}
    assert (await c.post(url + "/send", json=payload)).status_code == 409
    index = tasks.index_knowledge_source.run(uploaded.json()["source"]["id"])
    assert index["status"] == "ready"
    assert (await c.post(url + "/send", json={"document_ids": ids[:1]})).status_code == 409
    state = await post(url + "/send", payload)
    (msg,) = state["messages"]
    assert msg["content"] == "" and msg["role"] == "user"
    assert {a["id"] for a in msg["metadata"]["attachments"]} == set(ids)
    assert state["context"]["pending_attachments"] == []
    assert state["context"]["document_ids"] == ids[:1]
    assert (await c.post(url + "/send", json=payload)).status_code == 409
    media = f"/knowledge-documents/{ids[1]}/media"
    clip = await c.get(media, headers={"Range": "bytes=4-11"})
    assert clip.status_code == 206 and clip.content == video[4:12]
    assert clip.headers["content-type"] == "video/mp4"
    assert (await c.get(f"/knowledge-documents/{ids[0]}/media")).status_code == 415
    text = await c.get(f"/knowledge-documents/{ids[0]}/preview")
    assert "meeting requirement" in text.json()["content"]
    removed = (await c.delete(url + "/" + ids[0])).json()
    assert removed["context"]["document_ids"] == []
    assert len(removed["messages"][0]["metadata"]["attachments"]) == 2
    await post(
        "/auth/register",
        {
            "email": f"other-{uuid4().hex}@casepilot.test",
            "display_name": "Other",
            "password": "CasePilot123!",
        },
    )
    assert (await c.get(media)).status_code in (403, 404)


@pytest.mark.asyncio
async def test_model_and_plan_skill_roundtrip(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, wid = sandbox
    cfg = get_settings()
    monkeypatch.setattr(cfg, "codex_app_server_model", "default-model")
    monkeypatch.setattr(cfg, "codex_app_server_models", "default-model,other-model")
    catalog = (await c.get("/generation-models")).json()["models"]
    assert [row["id"] for row in catalog] == ["auto", "other-model"]
    endpoint = f"/conversations/{wid}/messages"
    denied = await c.post(endpoint, json={"content": "query", "model_id": "unlisted"})
    assert denied.status_code == 422
    seen = []

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            seen.append(kwargs["model"])
            return "plan"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            for tool, args in [
                ("outline_work", {"plan": ["search", "review"]}),
                ("load_workbench_skill", {"skill_id": "inspect_reuse"}),
                ("query_assets", {"scope": "current_collection"}),
            ]:
                result = on_tool(dict(tool=tool, arguments=args, callId=str(uuid4())))
                assert not result.get("error_code"), result
            return SimpleNamespace(
                text=json.dumps(
                    {
                        "kind": "action",
                        "effect": "read",
                        "message": "已查询",
                        "receipt_ids": [],
                    }
                )
            )

    monkeypatch.setattr(
        entry,
        "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )
    ticks = iter((10_000_000_000, 11_234_500_000))
    monkeypatch.setattr("casepilot_api.workbench_tools.monotonic_ns", ticks.__next__)
    turn = await post(endpoint, {"content": "先查再审", "model_id": "other-model"})
    assert turn["assistant_message"]["metadata"]["workbench_agent"]["elapsed_ms"] == 1234
    assert seen == ["other-model"]
    assert cfg.codex_app_server_model == "default-model"
    msg = (await c.get(f"/conversations/{wid}")).json()["messages"][-1]
    assert msg["metadata"]["workbench_agent"]["elapsed_ms"] == 1234
    events = msg["metadata"]["workbench_agent"]["events"]
    public = [safe_event(event) for event in events if event["type"] == "tool_completed"]
    assert public[0]["plan"] == ["search", "review"]
    assert public[1]["skill_id"] == "inspect_reuse"
    assert "instructions" not in str(public)


def test_no_free_text_in_progress():
    for tool in ["outline_work", "load_workbench_skill", "query_assets"]:
        event = {"type": "tool_started", "sequence": 2, "tool": tool}
        assert safe_event({**event, "skill_id": "secret", "plan": ["secret"]}) == event
