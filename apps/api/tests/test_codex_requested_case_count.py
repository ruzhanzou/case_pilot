"""A user-selected batch size limits new candidates, never the current collection."""

from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex
from test_codex_workflow import draft

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.schemas import ConversationMessageCreate


@pytest.mark.parametrize("count", [0, 21, 3.5, True, "5"])
def test_batch_size_requires_an_integer_in_range(count):
    with pytest.raises(ValidationError):
        ConversationMessageCreate(
            content="生成候选", workbench_action="generate", requested_case_count=count,
        )


@pytest.mark.parametrize("action", [None, "rewrite", "regenerate", "search", "build_context"])
def test_batch_size_does_not_apply_to_other_turns(action):
    with pytest.raises(ValidationError, match="requested_case_count_requires_generation"):
        ConversationMessageCreate(
            content="调整", workbench_action=action, requested_case_count=2,
        )


@pytest.mark.parametrize("action", ["generate", "reference_excel", "reference"])
def test_accepts_upper_limit_for_new_cases(action):
    assert ConversationMessageCreate(
        content="新增", workbench_action=action, requested_case_count=20,
    ).requested_case_count == 20


@pytest.mark.asyncio
@pytest.mark.parametrize("received", [1, 2, 3])
async def test_only_exact_batch_is_persisted(sandbox, monkeypatch, received):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            tools = {item["name"]: item["inputSchema"] for item in kwargs["dynamic_tools"]}
            cases = tools["stage_case_drafts"]["properties"]["cases"]
            assert cases["minItems"] == cases["maxItems"] == 2
            assert "exactly 2 NEW cases" in kwargs["developer_instructions"]
            assert 'expected="" and evidence_ids=[]' in kwargs["developer_instructions"]
            return "count"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            cases = [draft(name) for name in ["回放录音", "播放音乐", "接听电话"][:received]]
            cases[0]["steps"] = [
                {"action": action, "expected": "", "evidence_ids": []}
                for action in ("开启提醒", "打开录音列表", "选择录音", "回放录音")
            ] + [{"action": "", "expected": "无提醒", "evidence_ids": ["REQ-1"]}]
            result = on_tool({
                "tool": "stage_case_drafts", "callId": "submitted",
                "arguments": {"cases": cases, "review_notes": []},
            })
            if received == 2:
                assert result["status"] == "staged"
            else:
                assert result["error_code"] == "requested_case_count_mismatch"
                assert result["received_case_count"] == received
                assert not result["_receipt"]
            return SimpleNamespace(text=(
                '{"kind":"action","message":"模型声明成功","effect":"prepare","receipt_ids":[]}'
            ))

    monkeypatch.setattr(
        entry, "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )
    turn = await post(path + "/messages", {
        "content": "触发时不提醒，准备三种触发方式的候选，数量以面板为准。",
        "workbench_action": "generate", "requested_case_count": 2,
    })
    state = (await client.get(path)).json()
    if received == 2:
        assert len(state["candidates"]) == 2
        snapshot = state["candidates"][0]["snapshot"]
        assert len(snapshot["steps"]) == 5 and snapshot["steps"][-1]["expected"] == "无提醒"
        assert snapshot["step_evidence_ids"] == [[], [], [], [], ["REQ-1"]]
        assert turn["action"]["candidate_count"] == turn["action"]["requested_case_count"] == 2
    else:
        assert not state["candidates"]
        assert turn["action"]["type"] != "generation"
        assert f"模型返回 {received} 条，未保存" in turn["assistant_message"]["content"]
    assert (await client.get(f"/collections/{cid}/test-cases")).json() == []
