"""Per-turn model guidance with the actual workbench and simulated model transports."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import REQUIREMENT, ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api import workbench_tools
from casepilot_api.config import get_settings
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.workbench_agent import FinalAnswer, ModelTurn
from casepilot_api.workbench_scope import capture_authorized_scope, restore_authorized_scope
from casepilot_api.workbench_tools import WorkbenchTools


@pytest.mark.asyncio
@pytest.mark.parametrize("engine", ["agents_sdk", "codex_app_server"])
@pytest.mark.parametrize("bound", [True, False])
async def test_asset_preference_is_turn_local_and_leaves_user_text_and_tools_untouched(
    sandbox, monkeypatch, engine, bound,  # noqa: F811
):
    client, post, _, source, wid = sandbox
    if not bound:
        space_id = (await client.get("/auth/me")).json()["spaces"][0]["id"]
        wid = (await post("/conversations", {"space_id": space_id}))["id"]
    monkeypatch.setattr(get_settings(), "workbench_agent_runtime", engine)
    observed = []
    answer = FinalAnswer(kind="answer", message="Understood.")

    def complete(messages, tools, instructions):
        observed.append((messages, {tool["name"] for tool in tools}, instructions))
        return ModelTurn(final=answer)

    class Server(ScriptedCodex):
        def start_thread(self, **kw):
            self.instructions = kw["developer_instructions"]
            self.tools = kw["dynamic_tools"]
            return "thread"

        def run_turn(self, thread_id, text, **kw):
            complete(json.loads(text.split("\n", 1)[1]), self.tools, self.instructions)
            return SimpleNamespace(text=answer.model_dump_json())

    monkeypatch.setattr(workbench_tools, "make_provider", lambda *_: SimpleNamespace(
        complete=complete,
    ))
    monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw: runtime.run_codex_workbench(
        make_server=Server, **kw,
    ))
    url = f"/conversations/{wid}/messages"
    for body in (
        {"content": "你好"},
        {"content": "登录测试", "prefer_existing_assets": True, "source_collection_ids": [source]},
        {"content": "这次请全新生成", "prefer_existing_assets": True},
        {"content": "继续讨论登录", "prefer_existing_assets": False},
    ):
        turn = await post(url, body)
        assert turn["user_message"]["content"] == body["content"]
        assert not turn["operation_plan"]
        messages, names, instructions = observed[-1]
        # The existing space catalog is only offered when no sources were specified.
        excluded = {"query_space_catalog"} if body.get("source_collection_ids") else set()
        assert names == observed[0][1] - excluded
        assert instructions.count("User preference for test design") == int(
            body.get("prefer_existing_assets", False)
        )
        assert "User preference for test design" not in str(messages)
        assert messages[-1]["content"] == body["content"]
        observation = next(m["content"] for m in messages if m.get("role") == "developer")
        data = json.loads(observation.split("\n")[-1])
        assert data.get("preferred_collection_ids") == body.get("source_collection_ids")
    assert observed[-1][2] == observed[0][2]
    assert observed[1][2] == observed[2][2]
    assert "current request takes priority" in observed[1][2]
    assert source not in observed[1][2]
    denied = await client.post(url, json={
        "content": "登录测试", "prefer_existing_assets": True,
        "source_collection_ids": [str(uuid4())],
    })
    assert denied.status_code == 404
    assert len(observed) == 4


@pytest.mark.asyncio
async def test_preference_allows_new_drafts_and_keeps_human_review(sandbox):  # noqa: F811
    client, post, collection, _, wid = sandbox
    turn = await post(f"/conversations/{wid}/messages", {
        "content": REQUIREMENT, "prefer_existing_assets": True,
    })
    assert turn["action"]["candidate_count"] == 2
    assert turn["action"]["requires_human_review"]
    assert (await client.get(f"/collections/{collection}/test-cases")).json() == []


def test_restored_preference_preserves_strategy_and_skips_shortcuts_and_context():
    conversation = SimpleNamespace(context={})
    request = ConversationMessageCreate(content="登录测试", prefer_existing_assets=True)
    run = SimpleNamespace(checkpoint={})
    capture_authorized_scope(run, conversation, request)
    restored = restore_authorized_scope(run, conversation)
    assert restored == request and restored.generation_strategy is None
    bridge = WorkbenchTools(None, None, conversation, restored)
    assert bridge.asset_preference
    for options in ({"workbench_action": "search"}, {"workbench_action": "generate"},
                    {"workbench_action": "build_context"}, {"context_build_enabled": True}):
        bridge.payload = restored.model_copy(update=options)
        assert not bridge.asset_preference
