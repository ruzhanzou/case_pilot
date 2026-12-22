"""Scripted control models, real authorization, catalog SQL and message persistence."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from test_codex_workbench_acceptance import ScriptedCodex
from test_space_catalog import api, post, seed
from test_workbench_bridge_integration import activate

from casepilot_api import codex_workbench_entry, codex_workbench_runtime
from casepilot_api.config import get_settings
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.space_catalog import CatalogQuery
from casepilot_api.workbench_agent import AgentResult, FinalAnswer
from casepilot_api.workbench_business_outcome import answer_sections, catalog_query_metadata
from casepilot_api.workbench_tools import WorkbenchTools

TOOL = "query_space_catalog"
QUERIES = [
    {"kind": "cases", "search": "订单", "limit": 1},
    {"kind": "cases", "search": "订单", "limit": 1, "offset": 1},
    {"kind": "tasks", "search": "版本验收"},
    {"kind": "playlists", "search": "无匹配"},
]


class CatalogServer(ScriptedCodex):
    def start_thread(self, **kwargs):
        schemas = {tool["name"]: tool["inputSchema"] for tool in kwargs["dynamic_tools"]}
        assert "space_id" not in schemas[TOOL]["properties"]
        assert schemas[TOOL]["additionalProperties"] is False
        return "catalog-test"

    def run_turn(self, thread_id, text, *, on_tool, **_):
        receipts = []
        for index, query in enumerate(QUERIES):
            row = on_tool({"tool": TOOL, "callId": str(index), "arguments": query})
            assert row["kind"] == query["kind"] and row["_receipt"]["effect"] == "read"
            receipts.append(row["_receipt"]["id"])
        answer = FinalAnswer(
            kind="answer", effect="read", message="当前范围的结果见下方。", receipt_ids=receipts
        )
        return SimpleNamespace(text=answer.model_dump_json())


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["agents_sdk", "codex_app_server"])
async def test_tool_only_inventory_projects_real_pages_in_both_runtimes(monkeypatch, runtime):
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", runtime)
    if runtime == "agents_sdk":
        activate(monkeypatch, [(TOOL, query) for query in QUERIES])
    else:
        monkeypatch.setattr(
            codex_workbench_entry,
            "run_codex_workbench",
            lambda **kwargs: codex_workbench_runtime.run_codex_workbench(
                make_server=CatalogServer, **kwargs
            ),
        )
    async with api() as client:
        _, space, _, groups, run = await seed(client)
        chat = await post(client, "conversations", space_id=space)
        path = f"conversations/{chat['id']}"
        turn = await post(
            client,
            path + "/messages",
            content="盘点一下订单和版本验收的现状。",
            client_request_id=str(uuid4()),
        )
        assert turn["action"] == {
            "type": "space_catalog",
            "counts": {"cases": 3, "tasks": 1, "playlists": 0},
        }
        assert turn["intent"] == "CASE_QUERY"
        metadata = turn["assistant_message"]["metadata"]
        cases, tasks, playlists = metadata["space_catalog"]
        assert cases["offset"] == 1 and cases["items"][0]["collection_id"] == groups[1]
        assert tasks["items"][0]["id"] == run["id"] and playlists["items"] == []
        agent = metadata["workbench_agent"]
        assert agent["business_outcome"]["activity"] == "read_completed"
        assert metadata["space_catalog_receipt_ids"] == [r["id"] for r in agent["receipts"][1:]]
        assert "case_query" not in metadata and not agent["answer_sections"]["read_results"]
        saved = (await client.get(path)).json()
        assert saved["messages"][-1]["metadata"]["space_catalog"] == metadata["space_catalog"]
        assert not saved["collection_id"] and not saved["operation_history"]


def test_catalog_is_unavailable_for_scoped_or_shortcut_requests_and_rechecks_on_use(monkeypatch):
    chat = SimpleNamespace(collection_id=None, context={})
    for fields in (
        {"workbench_action": "search"},
        {"target_case_ids": [uuid4()]},
        {"source_collection_ids": [uuid4()]},
        {"target_scope": "selected"},
    ):
        request = ConversationMessageCreate(content="查询", **fields)
        assert TOOL not in {s.name for s in WorkbenchTools(None, None, chat, request).specs()}
    assert TOOL not in codex_workbench_entry._SHORTCUTS["search"]
    bridge = WorkbenchTools(None, None, chat, None)
    monkeypatch.setattr(bridge, "authorize", lambda: None)
    spec = next(s for s in bridge.specs() if s.name == TOOL)
    assert spec.effect == "read" and spec.fulfilled_actions == ()
    chat.context = {"workbench_selection": {"items": [], "version": 1}}
    assert TOOL not in {s.name for s in bridge.specs()}
    with pytest.raises(HTTPException, match="workbench_scope_changed"):
        spec.handler(CatalogQuery(kind="cases"))


@pytest.mark.parametrize("action", ["CASE_QUERY", "COLLECTION_QUERY"])
def test_inventory_is_not_proof_of_a_scoped_query_or_other_action(action):
    bridge = WorkbenchTools(None, None, None, None)
    bridge.durable_run = SimpleNamespace(plan={"steps": [{"action": action}]}, cursor=0)
    receipt = {"id": "current:1", "tool": TOOL, "effect": "read"}
    for kind in ("tasks", "playlists", "cases", "collections"):
        bridge.observe_tool_result({"receipt": receipt, "tool": TOOL, "result": {"kind": kind}})
        assert bridge.current_query_fulfilled() is False
    bridge._advance_observed_queries()
    assert bridge.durable_run.cursor == 0


def test_prior_unverified_or_incidental_inventory_cannot_create_cards():
    receipt = {"id": "current:1", "tool": TOOL, "effect": "read"}
    item = {"tool": TOOL, "receipt": receipt, "result": {"kind": "tasks", "items": []}}
    final = FinalAnswer(kind="action", message="查询完成", effect="read", receipt_ids=["current:1"])

    def project(items, *, status="completed", namespace="current", action=None, collection=None):
        result = AgentResult(status, "", [], items, final=final)
        sections = answer_sections("run", items, status, receipt_namespace=namespace)
        return catalog_query_metadata(result, sections, collection, action)

    assert project([item])
    assert not project([item], namespace="different-segment")
    assert not project([item], action="search")
    assert not project([item], collection=uuid4())
    for status in ("failed", "cancelled", "awaiting_input"):
        assert not project([item], status=status)
    assert not project([{**item, "receipt": None}])
    assert not project([{**item, "receipt": {**receipt, "tool": "query_assets"}}])
    assert not project([item, {"tool": "prepare_generation", "receipt": None}])
