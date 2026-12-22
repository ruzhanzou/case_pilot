"""Tool discovery and per-message restrictions, without external services."""

from contextlib import nullcontext
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict

from casepilot_api import extension_tools, extensions, generation
from casepilot_api.codex_workbench_runtime import from_workbench_spec, run_codex_workbench
from casepilot_api.extension_tools import EnterpriseReadTool
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.workbench_agent import FinalAnswer, ModelTurn, ToolCall, WorkbenchAgent
from casepilot_api.workbench_scope import capture_authorized_scope, restore_authorized_scope
from casepilot_api.workbench_tools import WorkbenchTools


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid")


SEARCH = EnterpriseReadTool(
    "enterprise_search", "Find records in this space.", "space",
    Arguments, lambda db, context, args: {}, roles=("owner", "member"), label="Example search",
)
RECENT = replace(SEARCH, name="enterprise_recent", scope="collection", label=None)
SELECTED = replace(SEARCH, name="enterprise_selected", scope="selection", roles=("owner",))


@pytest.fixture
def bridge(monkeypatch):
    account = SimpleNamespace(id=uuid4())
    conversation = SimpleNamespace(space_id=uuid4(), collection_id=None, context={})

    def membership(db, account_id, space_id):
        if account_id != account.id or space_id != conversation.space_id:
            raise HTTPException(403, "space_access_denied")
        return SimpleNamespace(role="member")

    monkeypatch.setattr(generation, "require_space_membership", membership)
    monkeypatch.setattr(extension_tools, "require_space_membership", membership)
    tools = (SEARCH, RECENT, SELECTED)
    monkeypatch.setattr(extensions, "installed_extensions", lambda: (None, tools))
    return WorkbenchTools(None, account, conversation, ConversationMessageCreate(content="Search"))


@pytest.mark.parametrize("runtime", ["agents_sdk", "codex_app_server"])
def test_catalog_only_exposes_permitted_display_metadata(bridge, monkeypatch, runtime):
    monkeypatch.setattr(generation.settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(generation.settings, "workbench_agent_runtime", runtime)
    monkeypatch.setattr(generation.settings, "codex_app_server_models", "test-model")

    def catalog(space_id):
        return generation.list_generation_models(bridge.account, None, space_id)["available_tools"]

    scope = bridge.conversation.space_id
    assert catalog(scope) == [
        {"name": SEARCH.name, "label": SEARCH.label, "description": SEARCH.description,
         "scope": "space"},
        {"name": RECENT.name, "label": RECENT.name, "description": RECENT.description,
         "scope": "collection"},
    ]
    assert catalog(None) == []
    with pytest.raises(HTTPException) as exc:
        catalog(uuid4())
    assert exc.value.status_code == 403
    monkeypatch.setattr(generation.settings, "workbench_agent_enabled", False)
    assert catalog(scope) == []
    monkeypatch.setattr(generation.settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(extensions, "installed_extensions", lambda: (None, ()))
    assert catalog(scope) == []


def test_turn_allowlist_survives_restore_without_changing_builtins(bridge):
    def names(**fields):
        request = ConversationMessageCreate(content="Search", **fields)
        run = SimpleNamespace(checkpoint={})
        capture_authorized_scope(run, bridge.conversation, request)
        bridge.payload = restore_authorized_scope(run, bridge.conversation)
        return {spec.name for spec in bridge.specs()}

    builtins = names(enabled_tool_names=[])
    assert "query_assets" in builtins
    assert not any(name.startswith("enterprise_") for name in builtins)
    assert names() == builtins | {SEARCH.name}
    assert names(enabled_tool_names=[RECENT.name]) == builtins
    bridge.conversation.collection_id = uuid4()
    builtins = names(enabled_tool_names=[])
    assert names() == builtins | {SEARCH.name, RECENT.name}
    assert names(enabled_tool_names=[RECENT.name, SELECTED.name]) == builtins | {RECENT.name}
    assert names(enabled_tool_names=["enterprise_missing"]) == builtins
    assert SEARCH.name not in names(workbench_action="search", enabled_tool_names=[SEARCH.name])


def test_both_runtimes_reject_a_disabled_tool_call(bridge):
    bridge.conversation.collection_id = uuid4()
    bridge.payload = ConversationMessageCreate(content="Search", enabled_tool_names=[SEARCH.name])
    specs = extension_tools.enterprise_specs(bridge)

    def complete(messages, tools, instructions):
        assert [t["name"] for t in tools] == [SEARCH.name]
        return ModelTurn(calls=[ToolCall("one", RECENT.name, "{}")])

    agent = WorkbenchAgent(SimpleNamespace(complete=complete), specs)
    assert agent.run([], "Search").error_code == "tool_not_allowed"

    def start_thread(*, dynamic_tools, **kwargs):
        assert [t["name"] for t in dynamic_tools] == [SEARCH.name]
        return "thread"

    def run_turn(thread_id, text, *, on_tool, **kwargs):
        result = on_tool({"tool": RECENT.name, "arguments": {}, "callId": "one"})
        assert result == {"error_code": "tool_not_allowed"}
        reply = FinalAnswer(kind="answer", message="Unavailable")
        return SimpleNamespace(text=reply.model_dump_json())

    server = SimpleNamespace(start_thread=start_thread, run_turn=run_turn)
    turn = run_codex_workbench(
        command="fixture", model="", timeout=2, messages=[], instructions="Search",
        tools=[from_workbench_spec(spec) for spec in specs], tool_limit=1,
        make_server=lambda *a, **kw: nullcontext(server),
    )
    assert turn.status == "completed" and not turn.tool_results
