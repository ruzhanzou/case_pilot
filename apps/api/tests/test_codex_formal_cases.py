"""Codex transport fixture through real CasePilot HTTP, storage and review."""

import asyncio
import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from casepilot_api import codex_workbench_entry as entry
from casepilot_api.config import get_settings
from casepilot_api.conversation import runtime
from casepilot_api.main import app


@pytest.mark.asyncio
@pytest.mark.parametrize(("operation", "message"), [
    pytest.param("CASE_MODIFY", "把选中用例优先级改为P1。", id="CASE_MODIFY"),
    pytest.param(
        "CASE_MODIFY", "把选中用例优先级改为P1。仅此字段，其余保持原样，先给我审阅。",
        id="CASE_MODIFY-preserve-fields",
    ),
    pytest.param(
        "CASE_DELETE", "请把选中的正式用例准备软删除，先审阅，不要直接执行。", id="CASE_DELETE",
    ),
])
@pytest.mark.parametrize("real", [False, True], ids=["protocol", "real-codex"])
async def test_exact_formal_proposal_requires_human_review(monkeypatch, operation, message, real):
    from casepilot_agent import tasks

    if real and os.environ.get("CASEPILOT_RUN_REAL_CODEX") != "1":
        pytest.skip("opt-in real model on disposable formal fixtures")
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **k: None)
    monkeypatch.setattr(tasks.settings, "provider", "mock")
    observed = {}
    tool = "prepare_rewrite" if operation == "CASE_MODIFY" else "prepare_delete"

    class Probe:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def start_thread(self, **kwargs):
            names = {item["name"] for item in kwargs["dynamic_tools"]}
            assert {"prepare_rewrite", "prepare_delete", "plan_work"} <= names
            return "synthetic"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            assert message in text

            def call(name, identifier, args):
                return on_tool({"tool": name, "callId": identifier, "arguments": args})

            query = call("query_assets", "q", {"scope": "selection"})
            row, = query["cases"]
            args = {
                "plan": {"plan_actions": ["CASE_QUERY", operation],
                         "steps": ["查范围", "准备审阅"]},
                "base_version": 1,
                "sources": [{"ref": row["ref"], "version": row["version"]}],
            }
            observed["stale"] = call(tool, "bad-base", {**args, "base_version": 0})
            observed["expanded"] = call(tool, "bad-scope", {
                **args, "sources": [*args["sources"], observed["other_source"]],
            })
            observed["good"] = call(tool, "good", args)
            receipt = observed["good"].get("_receipt") or {}
            return SimpleNamespace(text=(
                '{"kind":"action","effect":"prepare","message":"已准备审阅",'
                f'"receipt_ids":["{receipt.get("id", "missing")}"]}}'
            ))

    original = entry.run_codex_workbench
    if not real:
        monkeypatch.setattr(
            entry, "run_codex_workbench", lambda **kw: original(make_server=Probe, **kw),
        )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def requests(method, path, data=None, codes=(200, 201, 202)):
            result = await client.request(method, "/api/v1" + path, json=data)
            assert result.status_code in codes, result.text
            return result.json()

        user = await requests("POST", "/auth/register", {
            "email": f"formal-{uuid4()}@casepilot.test", "password": "CasePilot123!",
            "display_name": "Formal acceptance",
        })
        sid = user["spaces"][0]["id"]
        cid = (await requests("POST", f"/spaces/{sid}/collections", {"name": "正式用例"}))["id"]
        wid = (await requests("POST", "/conversations", {"collection_id": cid}))["id"]
        selected, other = [
            await requests("POST", f"/collections/{cid}/test-cases", {
                "title": title, "priority": "P2",
                "steps": [{"action": "操作", "expected": "结果"}],
            }) for title in ("选中", "不选中")
        ]

        def source(case):
            return {"ref": f"asset:{case['id']}", "version": case["current_revision_id"]}

        observed["other_source"] = source(other)
        await requests("PATCH", f"/workspaces/{wid}/selection", {
            "base_version": 0, "sources": [source(selected)],
        })
        req = {"content": message, "client_request_id": str(uuid4())}
        turn = await requests("POST", f"/conversations/{wid}/messages", req)
        if not real:
            assert observed["stale"]["error_code"] == "workbench_selection_version_conflict"
            assert observed["expanded"]["error_code"] == "formal_case_exact_selection_required"
            assert observed["good"]["_receipt"]["effect"] == "prepare", observed
            if operation == "CASE_MODIFY":
                # The model can report the receipt without consuming a second
                # copy of every case. The workspace still needs the full plan.
                assert "operation_plan" not in observed["good"]
                assert observed["good"]["action"] == turn["action"]
                assert turn["operation_plan"]["operations"]
        agent = turn["assistant_message"]["metadata"]["workbench_agent"]
        assert any(row["tool"] == tool and row["effect"] == "prepare"
                   for row in agent["receipts"]), turn["assistant_message"]["content"]
        assert turn == await requests("POST", f"/conversations/{wid}/messages", req)
        change = turn["action"]
        path = f"/case-change-sets/{change['change_set_id']}"
        if operation == "CASE_MODIFY":
            await requests("POST", path + "/apply", {}, codes=(409,))
            await asyncio.to_thread(tasks.rewrite_test_cases_batch.run, change["job_id"])
        preview = await requests("GET", path)
        assert preview["status"] == "ready"
        item, = preview["items"]
        assert item["ref"] == selected["id"]
        if operation == "CASE_MODIFY":
            assert item["field_diff"] == [{"field": "priority", "before": "P2", "after": "P1"}]
        for case in [selected, other]:
            current = await requests("GET", f"/test-cases/{case['id']}")
            assert current["current_revision_id"] == case["current_revision_id"]
        await requests("POST", path + "/apply", {})
        if operation == "CASE_MODIFY":
            revised = await requests("GET", f"/test-cases/{selected['id']}")
            assert revised["priority"] == "P1"
            assert revised["current_revision_id"] != selected["current_revision_id"]
        else:
            await requests("GET", f"/test-cases/{selected['id']}", codes=(404,))
        assert (await requests("GET", f"/test-cases/{other['id']}")) == other
