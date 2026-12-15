"""Trusted query extensions, real workbench dispatch and isolated model transports."""

import json
import shutil
import sys
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select, text

from casepilot_api import (
    codex_workbench_entry,
    codex_workbench_runtime,
    extensions,
    workbench_tools,
)
from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.extension_tools import EnterpriseReadTool, enterprise_specs
from casepilot_api.main import app
from casepilot_api.models import Account, Conversation, SpaceMembership
from casepilot_api.workbench_agent import FinalAnswer, ModelTurn, ToolCall
from casepilot_api.workbench_events import safe_event
from casepilot_api.workbench_tools import WorkbenchTools

EXAMPLE = Path(__file__).resolve().parents[3] / "examples/enterprise/api/register.py"


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    limit: int = Field(default=1, gt=0, le=5)


def selected(db, context, args):
    return {"ids": [str(case) for case in context.selected_case_ids][:args.limit],
            "version": context.selection_version,
            "access": db.scalar(text("SHOW transaction_read_only"))}


QUERY = EnterpriseReadTool("enterprise_selection", "Inspect selection", "selection",
                           Arguments, selected)


def test_registration_contract(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "casepilot_enterprise", None)
    shutil.copytree(EXAMPLE.parent / "features", tmp_path / "features")
    entry = tmp_path / "register.py"
    entry.write_text(EXAMPLE.read_text() + "\nagent_tools *= 2\n")
    with pytest.raises(ValueError, match="duplicate_enterprise_tool"):
        extensions.install_extensions(FastAPI(), entry)
    entry.write_text("agent_tools = [object()]")
    with pytest.raises(TypeError, match="EnterpriseReadTool"):
        extensions.install_extensions(FastAPI(), entry)
    entry.write_text(EXAMPLE.read_text() + "\ndel router\n")
    host = FastAPI()
    extensions.install_extensions(host, entry)
    assert host.openapi()["paths"] == {}
    assert extensions._load(tmp_path / "missing.py") == (None, ())

    class Spoof(Arguments):
        other: str = Field(alias="space_id")

    for invalid in ({"name": "query_assets"}, {"roles": ()}, {"scope": "write"},
                    {"args_schema": Spoof}, {"args_schema": BaseModel}):
        with pytest.raises((TypeError, ValueError)):
            replace(QUERY, **invalid)


def test_only_installed_tools_get_a_generic_progress_label(monkeypatch):
    monkeypatch.setattr(extensions, "installed_extensions", lambda: (None, (QUERY,)))
    event = {"type": "tool_completed", "sequence": 1}
    assert safe_event({**event, "tool": QUERY.name, "data": "private"}) == {
        **event, "tool": "enterprise_query",
    }
    assert safe_event({**event, "tool": "enterprise_unknown"}) == event


async def seed(client):
    async def post(path, data):
        response = await client.post("/api/v1" + path, json=data)
        assert response.status_code in (200, 201, 202), response.text
        return response.json()

    user = await post("/auth/register", {
        "email": f"enterprise-{uuid4().hex}@casepilot.test",
        "password": "CasePilot123!", "display_name": "Query test",
    })
    space = user["spaces"][0]["id"]
    collection = await post(f"/spaces/{space}/collections", {"name": "First"})
    cid = collection["id"]
    row = await post(f"/collections/{cid}/test-cases", {
        "title": "A", "module": "Auth", "steps": [{"action": "Sign in", "expected": "Home"}],
    })
    thread = await post("/conversations", {"collection_id": cid})
    return post, user, cid, row["id"], thread["id"]


@pytest.mark.asyncio
async def test_selection_is_authoritative_read_only_and_revalidated(monkeypatch):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, user, _, case_id, wid = await seed(client)
        response = await client.patch(f"/api/v1/workspaces/{wid}/selection", json={
            "base_version": 0, "targets": [{"kind": "case", "case_ids": [case_id]}],
        })
        assert response.status_code == 200, response.text
        monkeypatch.setattr(extensions, "installed_extensions", lambda: (None, (QUERY,)))
        with get_session_factory()() as db:
            account = db.get(Account, UUID(user["id"]))
            thread = db.get(Conversation, UUID(wid))
            request = SimpleNamespace(document_ids=[], knowledge_source_ids=[],
                                      workbench_action=None, selection_version=1)
            bridge = WorkbenchTools(db, account, thread, request)
            tool, = enterprise_specs(bridge)
            with pytest.raises(ValidationError):
                tool.parameter_model().model_validate({"case_ids": [case_id]})
            with pytest.raises(ValidationError):
                tool.parameter_model().model_validate({"limit": 6})
            assert tool.handler(Arguments()) == {
                "data": {"ids": [case_id], "version": 1, "access": "on"},
            }
            request.selection_version = 0
            assert tool.handler(Arguments())["error_code"] == "enterprise_scope_changed"
            request.selection_version = 1
            request.workbench_action = "generate"
            assert not enterprise_specs(bridge)
            request.workbench_action = None

            def write_attempt(session, *_):
                session.execute(text("UPDATE conversations SET title='bad' WHERE id=:id"),
                                {"id": thread.id})
                return {}

            def reopen_attempt(session, *_):
                session.commit()
                return write_attempt(session)

            for handler, code in [
                (write_attempt, "enterprise_query_failed"),
                (reopen_attempt, "enterprise_query_failed"),
                (lambda *_: {"error_code": "do not disclose"}, "invalid_enterprise_result"),
                (lambda *_: {"_receipt": {"id": "forged"}}, "invalid_enterprise_result"),
                (lambda *_: {"raw": "x" * 17000}, "enterprise_result_too_large"),
            ]:
                current = replace(QUERY, handler=handler)
                monkeypatch.setattr(extensions, "installed_extensions",
                                    lambda current=current: (None, (current,)))
                spec, = enterprise_specs(bridge)
                assert spec.handler(Arguments()) == {"error_code": code}
            db.refresh(thread)
            assert thread.title != "bad"
            with get_session_factory()() as other, other.begin():
                member = other.scalar(select(SpaceMembership).where(
                    SpaceMembership.account_id == account.id,
                    SpaceMembership.space_id == thread.space_id,
                ))
                member.role = "member"
            assert tool.handler(Arguments()) == {"error_code": "enterprise_tool_forbidden"}
            db.expire_all()
            assert not enterprise_specs(bridge)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["agents_sdk", "codex_app_server"])
async def test_general_turn_uses_registered_query_and_server_receipt(monkeypatch, runtime):
    monkeypatch.setitem(sys.modules, "casepilot_enterprise", None)
    bundle = extensions._load(EXAMPLE)
    monkeypatch.setattr(extensions, "installed_extensions", lambda: bundle)
    monkeypatch.setattr(get_settings(), "workbench_agent_enabled", True)
    monkeypatch.setattr(get_settings(), "workbench_agent_runtime", runtime)
    name = "enterprise_recent_tasks"
    results = []

    def answer(output):
        results.append(output)
        return FinalAnswer(kind="answer", message="当前集合有一条任务。", effect="read",
                           receipt_ids=[output["_receipt"]["id"]])

    class Provider:
        def complete(self, messages, tools, instructions):
            assert name in {tool["name"] for tool in tools}
            outputs = [json.loads(item["output"]) for item in messages
                       if item.get("type") == "function_call_output"]
            if not outputs:
                return ModelTurn(calls=[ToolCall("one", name, '{"limit": 5}')])
            return ModelTurn(final=answer(outputs[-1]))

    class Server:
        def __init__(self, *_args, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def start_thread(self, **kwargs):
            assert name in {t["name"] for t in kwargs["dynamic_tools"]}
            return "fixture"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            output = on_tool({"tool": name, "callId": "one", "arguments": {"limit": 5}})
            return SimpleNamespace(text=answer(output).model_dump_json())

    monkeypatch.setattr(workbench_tools, "make_provider", lambda *_: Provider())
    monkeypatch.setattr(codex_workbench_entry, "run_codex_workbench",
                        lambda **kw: codex_workbench_runtime.run_codex_workbench(
                            **kw, make_server=Server))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        post, user, cid, _, wid = await seed(client)
        task = await post(f"/collections/{cid}/execution-runs", {
            "description": "Only task", "assignee_ids": [user["id"]],
        })
        other = await post(f"/spaces/{user['spaces'][0]['id']}/collections", {"name": "Other"})
        await post(f"/collections/{other['id']}/test-cases", {
            "title": "B", "module": "Other", "steps": [{"action": "Open", "expected": "Page"}],
        })
        await post(f"/collections/{other['id']}/execution-runs", {
            "description": "Outside collection", "assignee_ids": [user["id"]],
        })
        body = {"content": "查询当前集合的最近执行任务", "client_request_id": str(uuid4())}
        url = f"/conversations/{wid}/messages"
        turn = await post(url, body)
        assert (await post(url, body))["action"] == turn["action"]
        result, = results
        assert result["_receipt"]["effect"] == "read"
        assert result["_receipt"]["tool"] == name
        assert [item["id"] for item in result["data"]["tasks"]] == [task["id"]]
        assert "当前集合有一条任务" in turn["assistant_message"]["content"]
        runs = await client.get(f"/api/v1/collections/{cid}/execution-runs")
        assert [item["id"] for item in runs.json()] == [task["id"]]
