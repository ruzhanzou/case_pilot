"""Exercise the real chat API with a scripted App Server transport."""

import json
from types import SimpleNamespace

import pytest
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.chat_preview import preview_count, preview_tool
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.workbench_agent import FinalAnswer


@pytest.fixture
def turns(monkeypatch):
    calls = []

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            self.instructions = kwargs["developer_instructions"]
            self.tools = [s["name"] for s in kwargs["dynamic_tools"]]
            return "preview"

        def run_turn(self, thread_id, text, **kwargs):
            inputs = json.loads(text.split("\n", 1)[1])
            calls.append((self.instructions, inputs))
            if inputs[-1]["content"] == "生成候选":
                assert "preview_case_drafts" in self.tools
                call = {
                    "tool": "preview_case_drafts", "callId": "preview",
                    "arguments": {
                        "topic": "登录测试", "review_notes": ["登录方式待确认"],
                        "cases": [
                            {"title": f"登录场景 {i}", "platform": "Android / iOS",
                             "priority": "P1", "case_type": "功能", "precondition": "未登录",
                             "action": f"使用测试账号 {i} 登录", "expected": f"显示账号 {i}"}
                            for i in range(1, 16)
                        ],
                    },
                }
                first = call["arguments"]["cases"][0]
                rejected = kwargs["on_tool"]({
                    **call, "callId": "duplicate", "arguments": {
                        **call["arguments"], "cases": [first, {**first, "title": "换标题"}],
                    },
                })
                assert rejected["error_code"] == "existing_coverage_duplicate"
                reply = kwargs["on_tool"](call)
                assert reply["status"] == "preview_ready"
                final = FinalAnswer(kind="answer", message="请确认目标集合")
                return SimpleNamespace(text=final.model_dump_json())
            final = (
                FinalAnswer(kind="answer", message="通用草案，未入库\n1. 登录后核对账号")
                if inputs[-1]["content"] == "继续"
                else FinalAnswer(kind="clarify", message="请上传需求文档")
            )
            return SimpleNamespace(text=final.model_dump_json())

    monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw: runtime.run_codex_workbench(
        make_server=Server, **kw,
    ))
    return calls


def test_explicit_count_comes_from_user_and_rejects_wrong_size_before_review():
    goal = "生成登录测试用例 15条，覆盖 Android iOS"
    history = [
        {"role": "user", "content": goal},
        {"role": "assistant", "content": "请提供 3 条测试用例"},
        {"role": "user", "content": "继续"},
    ]
    assert preview_count(goal, []) == preview_count("继续", history) == 15
    assert preview_count("生成 2 条用例", history) == 2
    assert preview_count("设计 15 条测试用例", []) == 15
    assert preview_count("登录失败 5 次后锁定 10 分钟", history) is None
    assert preview_count("两个平台各 8 条测试用例", history) is None
    assert preview_count("生成 3 到 5 条用例", history) is None
    bridge = SimpleNamespace(
        conversation=SimpleNamespace(collection_id=None), project_name=None, chat_preview=None,
    )
    tool = preview_tool(bridge, 15)
    schema = tool.input_schema["properties"]["cases"]
    assert schema["minItems"] == schema["maxItems"] == 15
    case = {"title": "登录", "precondition": "未登录", "action": "提交", "expected": "显示账号",
            "case_type": "功能", "priority": "P1", "platform": "Android"}
    for n in (14, 16):
        reply = tool.handler({"topic": "登录", "review_notes": [], "cases": [case] * n})
        assert reply["error_code"] == "requested_case_count_mismatch"
        assert reply["requested_case_count"] == 15 and reply["received_case_count"] == n
        assert bridge.chat_preview is None


def test_soft_preference_does_not_override_explicit_scope_or_continuations():
    bridge = SimpleNamespace(
        conversation=SimpleNamespace(context={}, collection_id=None), project_name=None,
    )
    request = ConversationMessageCreate(content="设计登录用例", prefer_existing_assets=True)
    assert entry._allow_chat_preview(bridge, request, None)
    assert not entry._allow_chat_preview(bridge, request, "resume a previous action")
    for scope in [
        {"generation_strategy": "select"}, {"generation_strategy": "select_and_generate"},
        {"target_scope": "selected"}, {"context_build_enabled": True},
    ]:
        assert not entry._allow_chat_preview(bridge, request.model_copy(update=scope), None)


@pytest.mark.asyncio
async def test_unbound_followup_keeps_goal_and_returns_chat_only(sandbox, turns):  # noqa: F811
    client, post, *_ = sandbox
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    chat = await post("/conversations", {"space_id": space})
    path = f"/conversations/{chat['id']}"
    goal = "为示例应用的登录模块设计 15 条用例，覆盖 Android 和 iOS"
    for message in [goal, "继续"]:
        response = await post(path + "/messages", {
            "content": message, "internal_project_id": "auto", "generation_strategy": "generate",
            "context_build_enabled": False, "use_space_knowledge": False, "enabled_tool_names": [],
        })
        instructions, history = turns[-1]
        assert entry._CHAT_PREVIEW in instructions
        assert entry._GENERATE not in instructions
        assert entry._EVIDENCE in instructions
        assert history[-1] == {"role": "user", "content": message}
    assert history[:2] == [
        {"role": "user", "content": goal}, {"role": "assistant", "content": "请上传需求文档"},
    ]
    state = (await client.get(path)).json()
    assert not state["collection_id"] and not state["candidates"]
    assert state["messages"][-1]["content"] == response["assistant_message"]["content"]
    assert "未入库" in state["messages"][-1]["content"]
    agent = response["assistant_message"]["metadata"]["workbench_agent"]
    assert agent["final"]["effect"] == "none" and not agent["receipts"]


@pytest.mark.asyncio
async def test_internal_or_bound_chat_keeps_evidence_rules(
    sandbox, monkeypatch, turns,  # noqa: F811
):
    client, post, _, _, bound = sandbox
    project = {"id": "sample", "name": "ExampleApp", "aliases": []}
    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", lambda *_: [project])
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    unbound = (await post("/conversations", {"space_id": space}))["id"]
    for wid, goal in [(bound, "设计登录用例"), (unbound, "为 ExampleApp 设计登录用例")]:
        await post(f"/conversations/{wid}/messages", {"content": goal})
        instructions, _ = turns[-1]
        assert entry._CHAT_PREVIEW not in instructions
        assert entry._GENERATE in instructions
        assert ("public namesakes" in instructions) == (wid == unbound)
        assert "preview_case_drafts" not in instructions


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [True, False])
async def test_preview_to_review_is_atomic_and_replay_safe(
    sandbox, turns, create, monkeypatch,  # noqa: F811
):
    client, post, existing, _, _ = sandbox
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    wid = (await post("/conversations", {"space_id": space}))["id"]
    path = f"/conversations/{wid}"
    turn = await post(path + "/messages", {"content": "生成候选"})
    answer = turn["assistant_message"]
    assert answer["metadata"]["chat_preview"]["case_count"] == 15
    assert "chat_preview_data" not in answer["metadata"]
    assert "登录场景 15" in answer["content"] and "未入库" in answer["content"]
    assert "与已有用例" not in answer["content"]
    assert not (await client.get(path)).json()["candidates"]
    url = path + f"/chat-preview/{answer['id']}/prepare"
    choice = ({"new_collection_name": "新集合", "custom_fields": {"version": "v1"}}
              if create else {"collection_id": existing})
    bad = await client.post(url, json={**choice, "cases": []})
    assert bad.status_code == 422
    project = {"id": "sample", "name": "ExampleApp", "aliases": []}
    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", lambda *_: [project])
    denied = await client.post(url, json={"new_collection_name": "ExampleApp"})
    assert denied.status_code == 409
    assert not (await client.get(path)).json()["collection_id"]
    collections = (await client.get(f"/spaces/{space}/collections")).json()
    assert not any(c["name"] == "ExampleApp" for c in collections)
    state = await post(url, choice)
    collection = state["collection_id"]
    assert (collection != existing) == create
    assert state["context"]["phase"] == "candidate_review"
    assert state["context"]["active_view"] == "plan"
    rows = state["candidates"]
    assert len(rows) == 15
    action = state["messages"][-1]["metadata"]["codex_work"]
    assert action["requires_human_review"] and action["candidate_count"] == 15
    assert all(row["generation_job_id"] == action["batch_id"] for row in rows)
    snapshot = rows[0]["snapshot"]
    assert "待核实" in snapshot["tags"]
    assert snapshot["source_refs"][0]["locator"] == "conversation_message:" + answer["id"]
    assert snapshot["source_refs"][0]["source_id"] is None
    assert (await post(url, choice))["candidates"] == rows
    assert (await client.post(url, json={"new_collection_name": "其他"})).status_code == 409
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []
    assert len(turns) == 1
    committed = await post(f"/workspaces/{wid}/candidates/commit", keys(rows[:1]))
    assert [item["title"] for item in committed] == ["登录场景 1"]
