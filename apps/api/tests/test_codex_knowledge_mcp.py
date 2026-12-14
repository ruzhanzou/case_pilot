"""Opt-in MCP gateway tests; no private service, no default network access."""

import asyncio
import json
import os
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import TypedDict
from uuid import uuid4

import pytest
import uvicorn
from httpx import ASGITransport, AsyncClient
from mcp.server.fastmcp import FastMCP
from pydantic import SecretStr
from redis import Redis
from redis.exceptions import ConnectionError

from casepilot_api import generation
from casepilot_api.codex_knowledge_mcp import KnowledgeEndpoint, _lookup, knowledge_mcp_tool
from casepilot_api.codex_workbench_runtime import CodexTool, run_codex_workbench
from casepilot_api.config import Settings, get_settings


def test_catalog_reports_configured_scope_without_upstream_call(monkeypatch):
    settings = generation.settings
    sid, other = uuid4(), uuid4()
    account = SimpleNamespace(id=uuid4())
    checked = []
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(settings, "codex_knowledge_mcp_url", "")
    monkeypatch.setattr(settings, "codex_knowledge_mcp_space_ids", str(sid))
    monkeypatch.setattr(generation, "require_space_membership",
                        lambda db, account_id, space_id: checked.append((account_id, space_id)))

    def available(space_id=None):
        catalog = generation.list_generation_models(account, None, space_id)
        return catalog["knowledge_search_available"]

    assert available(sid) is False
    monkeypatch.setattr(settings, "codex_knowledge_mcp_url", "https://knowledge.example.test/mcp")
    assert available(sid) is True
    assert available(other) is False
    assert available() is False
    monkeypatch.setattr(settings, "codex_knowledge_mcp_url", "invalid")
    assert available(sid) is False
    assert checked == [(account.id, space_id) for space_id in (sid, sid, other, sid)]


@pytest.mark.parametrize(("code", "terminal"), [
    ("knowledge_mcp_budget_exhausted", "tool_rejected"),
    ("knowledge_mcp_unavailable", "tool_failed"),
    ("knowledge_mcp_budget_unavailable", "tool_failed"),
    ("knowledge_mcp_unverified_response", "tool_failed"),
    (None, "tool_failed"),
])
def test_call_status_has_no_success_receipt_or_raw_details_on_failure(code, terminal):
    class ScriptedServer:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def start_thread(self, **kwargs):
            return "synthetic"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            response = on_tool({
                "tool": "search_internal_knowledge", "callId": "fixture",
                "arguments": {"query": "synthetic-query"},
            })
            assert response.get("_receipt") is None
            return SimpleNamespace(text=json.dumps({
                "kind": "answer", "message": "Call did not succeed",
                "effect": "none", "receipt_ids": [],
            }))

    def handler(_):
        if code is None:
            raise RuntimeError("private diagnostic detail not intended for UI")
        return {"error_code": code}

    result = run_codex_workbench(
        command="synthetic", model="", timeout=2, messages=[], instructions="",
        tools=[CodexTool("search_internal_knowledge", "MCP", {}, handler)],
        tool_limit=1, make_server=ScriptedServer,
    )
    assert [row["type"] for row in result.events if row.get("tool")] == [
        "tool_started", terminal,
    ]
    assert result.status == ("failed" if code is None else "completed")
    assert all(row.get("receipt") is None for row in result.tool_results)
    assert "private diagnostic detail" not in repr(result)


def test_mcp_scope_atomic_budget_and_minimized_hints():
    calls, budgets, hints = [], [], []
    sid = uuid4()
    cfg = Settings()
    cfg.codex_knowledge_mcp_url = "https://knowledge.example.test/mcp"
    cfg.codex_knowledge_mcp_space_ids = str(sid)
    run = uuid4()
    bridge = SimpleNamespace(conversation=SimpleNamespace(space_id=sid),
                             durable_run=SimpleNamespace(id=run), authorize=lambda: None)

    class Counter:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def eval(self, _, numkeys, key, limit):
            assert numkeys == 1 and str(run) in key and limit == 11
            budgets.append(key)
            return len(budgets) <= limit

    async def lookup(config, query):
        calls.append(query)
        if query == "first attempt fails":
            raise TimeoutError
        return [{"title": "Synthetic spec", "revision": "2", "locator": "rule", "excerpt": "abc"}]

    def tool():
        return knowledge_mcp_tool(bridge, cfg, hints,
                                  lookup=lookup, redis_factory=lambda *a, **k: Counter())
    assert tool().handler({"query": "first attempt fails"})["error_code"] == (
        "knowledge_mcp_unavailable"
    )
    for _ in range(10):
        assert tool().handler({"query": "specific question"})["allow_as_case_citation"] is False
    assert tool().handler({"query": "too late"})["error_code"] == "knowledge_mcp_budget_exhausted"
    assert len(calls) == 11 and len(hints) == 1
    bridge.conversation.space_id = uuid4()
    assert tool() is None

    def unavailable(*a, **k):
        raise ConnectionError
    bridge.conversation.space_id = sid
    failed = knowledge_mcp_tool(bridge, cfg, hints, lookup=lookup, redis_factory=unavailable)
    assert failed.handler({"query": "fail closed"})["error_code"] == (
        "knowledge_mcp_budget_unavailable"
    )
    assert len(calls) == 11


@pytest.mark.skipif(
    not os.environ.get("CASEPILOT_TEST_CODEX_BUDGET_REDIS_URL"),
    reason="Requires isolated Redis; no default connection",
)
def test_last_gateway_slot_is_atomic_across_independent_tool_instances():
    settings = Settings()
    settings.redis_url = os.environ["CASEPILOT_TEST_CODEX_BUDGET_REDIS_URL"]
    settings.codex_knowledge_mcp_url = "https://knowledge.example.test/mcp"
    space_id, run_id = uuid4(), uuid4()
    settings.codex_knowledge_mcp_space_ids = str(space_id)
    key = f"casepilot:codex:knowledge-budget:{run_id}"
    forwarded = []
    lock = threading.Lock()

    async def lookup(config, query):
        with lock:
            forwarded.append(query)
        if query == "forwarded upstream error":
            raise TimeoutError
        return []

    def search(query):
        bridge = SimpleNamespace(
            conversation=SimpleNamespace(space_id=space_id),
            durable_run=SimpleNamespace(id=run_id),
            authorize=lambda: None,
        )
        tool = knowledge_mcp_tool(bridge, settings, [], lookup=lookup)
        assert tool is not None
        return tool.handler({"query": query})

    with Redis.from_url(settings.redis_url, socket_connect_timeout=1, socket_timeout=1) as redis:
        assert redis.ping()
        try:
            for idx in range(10):
                assert "hits" in search(f"initial {idx}")
            assert redis.get(key) == b"10"

            race = threading.Barrier(6, timeout=5)

            def racer():
                race.wait()
                return search("forwarded upstream error")["error_code"]

            with ThreadPoolExecutor(max_workers=6) as pool:
                futures = [pool.submit(racer) for _ in range(6)]
                errors = [future.result(timeout=10) for future in futures]
            assert errors.count("knowledge_mcp_unavailable") == 1
            assert errors.count("knowledge_mcp_budget_exhausted") == 5
            assert search("retry after upstream error")["error_code"] == (
                "knowledge_mcp_budget_exhausted"
            )
            assert forwarded.count("forwarded upstream error") == 1
            assert len(forwarded) == 11
            assert redis.get(key) == b"11"
        finally:
            redis.delete(key)


@asynccontextmanager
async def local_mcp(server):
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    receiver = uvicorn.Server(uvicorn.Config(server.streamable_http_app(), log_level="error"))
    thread = threading.Thread(target=receiver.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    try:
        until = time.monotonic() + 5
        while not receiver.started and time.monotonic() < until:
            await asyncio.sleep(.03)
        assert receiver.started
        yield f"http://127.0.0.1:{port}/mcp"
    finally:
        receiver.should_exit = True
        thread.join(timeout=5)
        sock.close()


class FixtureResult(TypedDict):
    hits: list[dict[str, str]]


@pytest.mark.asyncio
async def test_real_mcp_protocol_to_synthetic_streamable_http_server():
    server = FastMCP("fixture", stateless_http=True, json_response=True)
    inputs = []

    @server.tool()
    def search_knowledge(query: str, limit: int) -> FixtureResult:
        inputs.append((query, limit))
        return {"hits": [{"title": "Fixture", "locator": "L2", "revision": "r2",
                          "excerpt": "语" * 800, "not_for_model": "must be dropped"}]}

    async with local_mcp(server) as url:
        cfg = KnowledgeEndpoint(url, "search_knowledge", "", frozenset(), 3)
        hits = await _lookup(cfg, "播放例外")
        assert inputs == [("播放例外", 4)]
        assert hits == [{"title": "Fixture", "locator": "L2", "revision": "r2",
                         "excerpt": "语" * 480}]


@pytest.mark.asyncio
@pytest.mark.skipif(os.environ.get("CASEPILOT_RUN_CODEX_MCP_ACCEPTANCE") != "1",
                    reason="Requires real Codex, isolated Postgres and Redis")
async def test_real_codex_mcp_call_is_saved_without_payload(monkeypatch):
    from casepilot_api.main import app

    settings = get_settings()
    monkeypatch.setattr(settings, "env", "development")
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    monkeypatch.setattr(settings, "codex_knowledge_mcp_tool", "search_knowledge")
    monkeypatch.setattr(settings, "codex_knowledge_mcp_token", SecretStr(""))
    marker = f"synthetic-result-{uuid4().hex}"
    query = "CASEPILOT-SYNTHETIC-READ"
    forwarded = []
    server = FastMCP("gateway acceptance", stateless_http=True, json_response=True)

    @server.tool()
    def search_knowledge(query: str, limit: int) -> FixtureResult:
        forwarded.append((query, limit))
        return {"hits": [{"title": "Synthetic advice", "locator": "example",
                          "revision": "fixture-v1", "excerpt": marker}]}

    async with (
        local_mcp(server) as url,
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        monkeypatch.setattr(settings, "codex_knowledge_mcp_url", url)

        async def post(path, data):
            response = await client.post(f"/api/v1{path}", json=data)
            assert response.status_code in (200, 201, 202), response.text
            return response.json()

        account = await post("/auth/register", {
            "email": f"mcp-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "MCP acceptance fixture",
        })
        sid = account["spaces"][0]["id"]
        monkeypatch.setattr(settings, "codex_knowledge_mcp_space_ids", sid)
        collection = await post(f"/spaces/{sid}/collections", {"name": "Synthetic MCP checks"})
        conversation = await post("/conversations", {"collection_id": collection["id"]})
        path = f"/conversations/{conversation['id']}"
        turn = await post(f"{path}/messages", {
            "client_request_id": str(uuid4()),
            "use_space_knowledge": True,
            "content": (
                f"Run a read-only synthetic acceptance check. Use search_internal_knowledge "
                f"exactly once with query {query}. Tell me only if it returned a hit. "
                "Do not repeat any snippets, and do not generate or save cases."
            ),
        })
        assert forwarded == [(query, 4)]
        agent = turn["assistant_message"]["metadata"]["workbench_agent"]
        assert any(row["tool"] == "search_internal_knowledge" for row in agent["receipts"])
        assert marker not in json.dumps(agent)
        readback = await client.get(f"/api/v1{path}")
        assert readback.is_success, readback.text
        assert "search_internal_knowledge" in readback.text
        assert marker not in readback.text
        assert readback.json()["candidates"] == []
