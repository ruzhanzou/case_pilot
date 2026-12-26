"""Exercise the chat API with a scripted transport and an opt-in live workflow."""

import json
import os
from types import SimpleNamespace
from uuid import UUID

import pytest
from casepilot_agent.contracts import MAX_CASE_STEPS, NEW_CASE_WRITING_INSTRUCTION
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.chat_preview import preview_count, preview_tool, public_preview_metadata
from casepilot_api.codex_workflow import pending_preview_plan, record_step, workflow
from casepilot_api.database import get_session_factory
from casepilot_api.models import Conversation, ConversationMessage
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.schemas import TestCaseCreate as CaseCreate
from casepilot_api.workbench_agent import FinalAnswer

LOGIN_STEPS = [
    {"action": "打开登录页", "expected": ""},
    {"action": "输入账号 2", "expected": ""},
    {"action": "请求验证码", "expected": ""},
    {"action": "", "expected": "显示验证码输入框"},
    {"action": "输入错误验证码", "expected": "显示验证码错误"},
    {"action": "重新获取验证码", "expected": "收到新验证码"},
    {"action": "提交新验证码", "expected": "显示账号 2"},
    {"action": "", "expected": "登录错误提示消失"},
]


@pytest.mark.asyncio
@pytest.mark.skipif(os.getenv("CASEPILOT_RUN_REAL_CODEX") != "1", reason="opt-in real Codex")
@pytest.mark.parametrize("preview", [True, False])
async def test_real_recording_workflow_preserves_transitions(
    sandbox, monkeypatch, preview,  # noqa: F811
):
    client, post, collection, _, wid = sandbox
    monkeypatch.setattr(entry, "run_codex_workbench", runtime.run_codex_workbench)
    if preview:
        sid = (await client.get("/auth/me")).json()["spaces"][0]["id"]
        wid = (await post("/conversations", {"space_id": sid}))["id"]
    path = f"/conversations/{wid}"
    transitions = [
        ("Start", "REC_ACTIVE"), ("Pause", "REC_PAUSED"), ("Resume", "REC_RESUMED"),
        ("Stop", "REC_STOPPED"), ("Save", "REC_SAVED"), ("Reopen", "REC_OPENED"),
    ]
    goal = (
        "为录音工具从开始录制到重新打开同一录音的完整流程生成 1 条测试用例。"
        "初始状态为空闲，已授权麦克风。依次执行以下操作，按钮和状态栏文案均需逐字匹配。"
        + "".join(f"点击“{action}”后状态栏显示“{status}”。" for action, status in transitions)
    )
    turn = await post(path + "/messages", {
        "content": goal, "context_build_enabled": False, "use_space_knowledge": False,
        "generation_strategy": "generate", **({} if preview else {"workbench_action": "generate"}),
    })
    if preview:
        message = turn["assistant_message"]
        assert message["metadata"]["chat_preview"]["case_count"] == 1
        assert all(status in message["content"] for _, status in transitions)
        await post(path + f"/chat-preview/{message['id']}/prepare", {
            "collection_id": collection, "direct_generation": True,
        })
    case, = (await client.get(path)).json()["candidates"]
    steps = case["snapshot"]["steps"]
    print(case["snapshot"]["title"], steps)
    # Operations and assertions can occupy different rows. Both must remain in order.
    for field, index in (("action", 0), ("expected", 1)):
        rows = iter(steps)
        for transition in transitions:
            assert any(transition[index] in row[field] for row in rows), transition
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []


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
            if inputs[-1]["content"] == "查询已有用例":
                result = kwargs["on_tool"]({
                    "tool": "query_assets", "callId": "search", "arguments": {"search": "登录"},
                })
                assert "cases" in result
                final = FinalAnswer(kind="action", effect="read", message="查询完成")
                return SimpleNamespace(text=final.model_dump_json())
            if inputs[-1]["content"] == "生成候选":
                assert "preview_case_drafts" in self.tools
                call = {
                    "tool": "preview_case_drafts", "callId": "preview",
                    "arguments": {
                        "topic": "登录测试", "review_notes": ["登录方式待确认"],
                        "cases": [
                            {"title": f"登录场景 {i}", "platform": "Android / iOS",
                             "feature": "账号校验" if i % 2 else "会话管理",
                             "test_point": f"双端登录后验证账号 {i} 的身份",
                             "priority": "P1", "case_type": "功能", "precondition": "未登录",
                             "action": f"使用测试账号 {i} 登录", "expected": f"显示账号 {i}"}
                            for i in range(1, 16)
                        ],
                    },
                }
                second = call["arguments"]["cases"][1]
                del second["action"], second["expected"]
                second["steps"] = LOGIN_STEPS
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
    assert "test_point" in tool.input_schema["$defs"]["PreviewCase"]["required"]
    case = {"title": "登录", "precondition": "未登录", "action": "提交", "expected": "显示账号",
            "test_point": "登录后核对当前账号",
            "case_type": "功能", "priority": "P1", "platform": "Android"}
    for n in (14, 16):
        reply = tool.handler({"topic": "登录", "review_notes": [], "cases": [case] * n})
        assert reply["error_code"] == "requested_case_count_mismatch"
        assert reply["requested_case_count"] == 15 and reply["received_case_count"] == n
        assert bridge.chat_preview is None
    payload = {"topic": "登录", "review_notes": []}
    tool = preview_tool(bridge)
    for point in [" ", "a" * 401]:
        reply = tool.handler({**payload, "cases": [{**case, "test_point": point}]})
        assert reply["error_code"] == "invalid_chat_preview"
    second = {**case, "title": "退出", "action": "退出并重启", "expected": "需重新登录"}
    reply = tool.handler({**payload, "cases": [case, second]})
    assert reply["error_code"] == "duplicate_chat_preview_point"
    assert bridge.chat_preview is None


def test_preview_field_limits_match_the_tool_schema_and_persistable_drafts():
    bridge = SimpleNamespace(
        conversation=SimpleNamespace(collection_id=None), project_name=None, chat_preview=None,
    )
    tool = preview_tool(bridge)
    fields = tool.input_schema["$defs"]["PreviewCase"]["properties"]
    limits = {"title": 300, "test_point": 400, "case_type": 40, "platform": 80, "feature": 60,
              "precondition": 1000}
    case = {"priority": "P1", **{key: "文" * limit for key, limit in limits.items()}}
    case["steps"] = [{"action": "测" * 1000, "expected": "验" * 1000}]
    assert fields["steps"]["maxItems"] == MAX_CASE_STEPS
    step_fields = tool.input_schema["$defs"]["PreviewStep"]["properties"]
    assert step_fields["action"]["maxLength"] == step_fields["expected"]["maxLength"] == 1000
    payload = {"topic": "名" * 120, "review_notes": ["注" * 1000], "cases": [case]}
    assert tool.input_schema["properties"]["topic"]["maxLength"] == 120
    assert tool.input_schema["properties"]["review_notes"]["items"]["maxLength"] == 1000
    for key, limit in limits.items():
        assert fields[key]["maxLength"] == limit
        invalid = {**case, key: case[key] + "字"}
        reply = tool.handler({**payload, "cases": [invalid]})
        assert reply["error_code"] == "invalid_chat_preview" and bridge.chat_preview is None
    for steps in (
        [], [{"action": " ", "expected": ""}],
        [{"action": "测" * 1001, "expected": "显示账号"}],
        [{"action": "登录", "expected": "验" * 1001}],
        [{"action": "登录", "expected": "显示账号"}] * (MAX_CASE_STEPS + 1),
    ):
        reply = tool.handler({**payload, "cases": [{**case, "steps": steps}]})
        assert reply["error_code"] == "invalid_chat_preview" and bridge.chat_preview is None
    assert tool.handler(payload)["status"] == "preview_ready"
    draft = bridge.chat_preview.validated_drafts("pending").cases[0]
    CaseCreate.model_validate(draft.model_dump())


@pytest.mark.parametrize("replacement", ["coverage", "generate"])
def test_search_keeps_only_pending_points_across_history_truncation(replacement):
    plan = {"message_id": "preview", "selection_version": 0, "points": ["登录后显示账号"]}
    legacy = {"preview_plan": plan, "events": [{"kind": "preview_points"}, {"kind": "search"}]}
    assert pending_preview_plan(legacy) == plan
    stale = {**legacy, "events": [*legacy["events"], {"kind": replacement}, {"kind": "search"}]}
    assert pending_preview_plan(stale) is None
    conversation = SimpleNamespace(collection_id="one", context={"codex_flows": {"one": legacy}})
    for _ in range(45):
        record_step(conversation, "search")
    assert all(event["kind"] == "search" for event in workflow(conversation)["events"])
    assert pending_preview_plan(workflow(conversation)) == plan
    record_step(conversation, replacement)
    record_step(conversation, "search")
    assert pending_preview_plan(workflow(conversation)) is None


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
        assert NEW_CASE_WRITING_INSTRUCTION in instructions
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
        assert NEW_CASE_WRITING_INSTRUCTION in instructions
        assert "Prefer 1–4 steps" not in instructions
        assert ("public namesakes" in instructions) == (wid == unbound)
        assert "preview_case_drafts" not in instructions


@pytest.mark.asyncio
async def test_confirm_only_numbered_preview_points_in_original_order(sandbox, turns):  # noqa: F811
    client, post, collection, _, _ = sandbox
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    wid = (await post("/conversations", {"space_id": space}))["id"]
    path = f"/conversations/{wid}"
    answer = (await post(path + "/messages", {"content": "生成候选"}))["assistant_message"]
    assert "**操作 6** 提交新验证码" in answer["content"]
    assert "登录错误提示消失" in answer["content"]
    base = path + f"/chat-preview/{answer['id']}"
    await post(base + "/prepare", {"collection_id": collection})
    confirm = base + "/confirm"
    payload = {"collection_id": collection, "selection_version": 0}
    for invalid in ([], [0], [2, 2], [16], [True], ["1"]):
        response = await client.post(confirm, json={**payload, "point_numbers": invalid})
        assert response.status_code == 422
    assert not (await client.get(path)).json()["candidates"]
    state = await post(confirm, {**payload, "point_numbers": [15, 2]})
    rows = state["candidates"]
    assert len(rows) == 2
    assert rows[0]["snapshot"]["steps"] == LOGIN_STEPS
    assert rows[0]["snapshot"]["step_evidence_ids"] == [
        ["PREVIEW-2"] if step["expected"] else [] for step in LOGIN_STEPS
    ]
    for row, number, feature in zip(rows, [2, 15], ["会话管理", "账号校验"], strict=True):
        snapshot = row["snapshot"]
        assert snapshot["title"] == f"登录场景 {number}"
        assert snapshot["test_feature"] == feature
        assert snapshot["test_point"] == f"双端登录后验证账号 {number} 的身份"
        assert f"{number}. **登录场景 {number}**" in snapshot["source_refs"][0]["excerpt"]
    assert state["messages"][-1]["metadata"]["codex_work"]["candidate_count"] == 2
    repeat = await post(confirm, {**payload, "point_numbers": [2, 15]})
    assert repeat["candidates"] == rows
    assert (await client.post(confirm, json=payload)).status_code == 409
    assert (await client.get(path)).json()["candidates"] == rows
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [True, False])
async def test_preview_requires_point_confirmation_before_review_and_is_replay_safe(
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
    assert not state["candidates"] and not state["candidate_history"]
    assert state["context"]["active_view"] == "plan"
    assert state["context"]["phase"] != "candidate_review"
    flow = state["context"]["codex_flows"][collection]
    assert flow["events"][-1]["kind"] == "preview_points"
    points = [f"双端登录后验证账号 {i} 的身份" for i in range(1, 16)]
    assert flow["preview_plan"] == {
        "message_id": answer["id"], "selection_version": 0, "points": points,
        "topic": "登录测试",
        "point_features": ["账号校验" if i % 2 else "会话管理" for i in range(1, 16)],
    }
    assert not state["messages"][-1]["metadata"]["chat_preview"].get("consumed_at")
    assert (await client.get(path)).json()["context"]["codex_flows"][collection] == flow
    assert (await post(url, choice))["context"]["codex_flows"][collection] == flow
    if not create:
        await post(path + "/messages", {
            "content": "查询已有用例", "workbench_action": "search", "selection_version": 0,
        })
        searched = (await client.get(path)).json()["context"]["codex_flows"][collection]
        assert searched["events"][-1]["kind"] == "search"
        assert pending_preview_plan(searched) == flow["preview_plan"]
    confirm_url = path + f"/chat-preview/{answer['id']}/confirm"
    confirmation = {"collection_id": collection, "selection_version": 0}
    assert (await client.post(confirm_url, json={**confirmation, "cases": []})).status_code == 422
    stale = await client.post(confirm_url, json={**confirmation, "selection_version": 1})
    assert stale.status_code == 409
    assert not (await client.get(path)).json()["candidate_history"]
    state = await post(confirm_url, confirmation)
    assert state["context"]["phase"] == "candidate_review"
    assert state["context"]["active_view"] == "plan"
    rows = state["candidates"]
    assert len(rows) == 15
    assert [row["snapshot"]["test_point"] for row in rows] == points
    features = flow["preview_plan"]["point_features"]
    assert [row["snapshot"]["test_feature"] for row in rows] == features
    assert [row["snapshot"]["module"] for row in rows] == [f"登录测试/{name}" for name in features]
    assert state["context"]["codex_flows"][collection]["events"][-1]["kind"] == "generate"
    assert pending_preview_plan(state["context"]["codex_flows"][collection]) is None
    action = state["messages"][-1]["metadata"]["codex_work"]
    assert action["requires_human_review"] and action["candidate_count"] == 15
    assert all(row["generation_job_id"] == action["batch_id"] for row in rows)
    snapshot = rows[0]["snapshot"]
    assert "待核实" in snapshot["tags"]
    assert snapshot["source_refs"][0]["locator"] == "conversation_message:" + answer["id"]
    assert snapshot["source_refs"][0]["source_id"] is None
    assert (await post(url, choice))["candidates"] == rows
    repeated = await post(confirm_url, confirmation)
    assert repeated["candidates"] == rows and repeated["messages"] == state["messages"]
    assert (await client.post(url, json={"new_collection_name": "其他"})).status_code == 409
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []
    assert len(turns) == (1 if create else 2)
    committed = await post(f"/workspaces/{wid}/candidates/commit", keys(rows[:1]))
    assert [item["title"] for item in committed] == ["登录场景 1"]


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["destination", "selection", "project", "context", "plan"])
async def test_stale_point_confirmation_never_creates_candidates(
    sandbox, turns, change,  # noqa: F811
):
    client, post, existing, other, _ = sandbox
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    wid = (await post("/conversations", {"space_id": space}))["id"]
    path = f"/conversations/{wid}"
    turn = await post(path + "/messages", {"content": "生成候选"})
    base = path + f"/chat-preview/{turn['assistant_message']['id']}"
    body = {"collection_id": existing, "selection_version": 0}
    assert (await client.post(base + "/confirm", json=body)).status_code == 409
    await post(base + "/prepare", {"collection_id": existing})
    if change == "destination":
        body["collection_id"] = other
    elif change == "selection":
        for version, collection in enumerate([other, existing]):
            response = await client.patch(f"/workspaces/{wid}/selection", json={
                "base_version": version, "action": "clear", "active_collection_id": collection,
            })
            assert response.is_success
    else:
        with get_session_factory()() as db:
            conversation = db.get(Conversation, UUID(wid))
            key, value = {
                "project": ("internal_project", {"id": "sample", "name": "ExampleApp"}),
                "context": ("context_build_enabled", True),
                "plan": ("codex_flows", {}),
            }[change]
            conversation.context = {**conversation.context, key: value}
            db.commit()
    assert (await client.post(base + "/confirm", json=body)).status_code == 409
    assert not (await client.get(path)).json()["candidate_history"]


@pytest.mark.asyncio
async def test_legacy_preview_retains_original_scenarios_without_editing_stored_data(
    sandbox, turns,  # noqa: F811
):
    client, post, collection, _, _ = sandbox
    space = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    wid = (await post("/conversations", {"space_id": space}))["id"]
    path = f"/conversations/{wid}"
    answer = (await post(path + "/messages", {"content": "生成候选"}))["assistant_message"]
    with get_session_factory()() as db:
        message = db.get(ConversationMessage, UUID(answer["id"]))
        metadata = json.loads(json.dumps(message.message_metadata))
        for case in metadata["chat_preview_data"]["cases"]:
            del case["test_point"]
            del case["feature"]
            if len(case["steps"]) == 1:
                case.update(case.pop("steps")[0])
        metadata["chat_preview"].update(collection_id=collection, consumed_at="previous")
        message.message_metadata = metadata
        db.commit()
    view = (await client.get(path)).json()["messages"][-1]["metadata"]
    assert "chat_preview_data" not in view
    assert view["chat_preview"]["points"] == [
        f"Android / iOS · 登录场景 {i}" for i in range(1, 16)
    ]
    with get_session_factory()() as db:
        assert db.get(ConversationMessage, UUID(answer["id"])).message_metadata == metadata
    assert "points" not in public_preview_metadata({
        **metadata, "chat_preview_data": {"cases": []},
    })["chat_preview"]


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [True, False])
async def test_direct_preview_stages_exactly_once_with_explicit_destination(
    sandbox, turns, create,  # noqa: F811
):
    client, post, cid, _, _ = sandbox
    sid = (await client.get("/auth/me")).json()["spaces"][0]["id"]
    wid = (await post("/conversations", {"space_id": sid}))["id"]
    path = f"/conversations/{wid}"
    answer = (await post(path + "/messages", {"content": "生成候选"}))["assistant_message"]
    url = path + f"/chat-preview/{answer['id']}/prepare"
    target = {"new_collection_name": "登录草案"} if create else {"collection_id": cid}
    assert (await client.post(url, json={**target, "direct_generation": "true"})).status_code == 422
    direct = {**target, "direct_generation": True}
    result = await post(url, direct)
    rows = result["candidates"]
    assert len(rows) == 15 and rows[0]["snapshot"]["title"] == "登录场景 1"
    assert rows[1]["snapshot"]["steps"] == LOGIN_STEPS
    assert result["messages"][-1]["metadata"]["preview_message_id"] == answer["id"]
    assert not (await client.get(f"/collections/{result['collection_id']}/test-cases")).json()
    assert (await post(url, direct))["candidates"] == rows
    assert (await client.post(url, json=target)).status_code == 409
