"""Real stdio MCP sessions forwarding only to an ephemeral HTTP fixture."""

import asyncio
import json
import sys
from contextlib import asynccontextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from casepilot_api.asset_mcp import create_server

TOKEN = f"synthetic-{uuid4().hex}"
READS = {"query_space_catalog", "get_case", "get_playlist", "get_task"}
JOBS = {"start_case_generation", "get_generation_job", "answer_generation_questions"}


@pytest.fixture
def backend():
    received = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            url = urlsplit(self.path)
            query = parse_qs(url.query, keep_blank_values=True)
            size = int(self.headers.get("content-length", 0))
            body = json.loads(self.rfile.read(size)) if size else None
            assert self.headers["authorization"] == f"Bearer {TOKEN}"
            received.append((self.command, url.path, query, body))
            mode = query.get("search", [""])[0]
            status = {"denied": 403, "redirect": 307}.get(mode, 200)
            self.send_response(status)
            if mode == "redirect":
                self.send_header("Location", "/unexpected")
            self.end_headers()
            if mode == "malformed":
                self.wfile.write(b"private-upstream-error")
            elif status != 200 or mode == "echo":
                self.wfile.write(json.dumps({"detail": f"private-{TOKEN}"}).encode())
            else:
                self.wfile.write(json.dumps({"total": 3, "items": [{"title": "登录"}]}).encode())

        do_POST = do_GET

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as httpd:
        thread = Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{httpd.server_port}", received
        finally:
            httpd.shutdown()
            thread.join(timeout=5)


@asynccontextmanager
async def session(url, tmp_path, *, generation=False):
    env = {
        "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src"),
        "CASEPILOT_OPEN_API_URL": url,
        "CASEPILOT_OPEN_TOKEN": TOKEN,
    }
    if generation:
        env["CASEPILOT_MCP_ENABLE_GENERATION"] = "true"
    params = StdioServerParameters(
        command=sys.executable, args=["-m", "casepilot_api.asset_mcp"], env=env
    )
    log = tmp_path / "mcp.stderr"
    with log.open("w") as errlog:
        async with (
            asyncio.timeout(30),
            stdio_client(params, errlog=errlog) as (read, write),
            ClientSession(read, write) as client,
        ):
            await client.initialize()
            yield client
    assert TOKEN not in log.read_text()


@pytest.mark.asyncio
async def test_default_read_only_stdio_catalog_and_detail(backend, tmp_path):
    url, received = backend
    key = str(uuid4())
    async with session(url, tmp_path) as client:
        tools = (await client.list_tools()).tools
        assert {t.name for t in tools} == READS
        assert all(t.annotations.readOnlyHint for t in tools)
        assert all(t.inputSchema["additionalProperties"] is False for t in tools)
        assert TOKEN not in str(tools)
        cases = await client.call_tool(
            "query_space_catalog",
            {"kind": "cases", "search": "登录 P0", "offset": 2, "limit": 8, "collection_id": key},
        )
        assert not cases.isError
        assert cases.structuredContent == {"total": 3, "items": [{"title": "登录"}]}
        assert json.loads(cases.content[0].text) == cases.structuredContent
        for name, args in [
            ("get_case", {"case_id": key}),
            ("get_playlist", {"playlist_id": key}),
            ("get_task", {"task_id": key, "offset": 101, "limit": 100}),
        ]:
            assert not (await client.call_tool(name, args)).isError
        assert received == [
            (
                "GET",
                "/api/open/v1/catalog",
                {
                    "kind": ["cases"],
                    "search": ["登录 P0"],
                    "offset": ["2"],
                    "limit": ["8"],
                    "collection_id": [key],
                },
                None,
            ),
            ("GET", f"/api/open/v1/cases/{key}", {}, None),
            ("GET", f"/api/open/v1/playlists/{key}", {"offset": ["0"], "limit": ["20"]}, None),
            ("GET", f"/api/open/v1/tasks/{key}", {"offset": ["101"], "limit": ["100"]}, None),
        ]
        for name, args in [
            ("start_case_generation", {"collection_id": key, "prompt": "Generate login cases"}),
            ("query_space_catalog", {"kind": "cases", "api_token": TOKEN}),
            ("query_space_catalog", {"kind": "tasks", "collection_id": key}),
            ("query_space_catalog", {"kind": "playlists", "space_id": key}),
            ("query_space_catalog", {"kind": "cases", "limit": 26}),
            ("query_space_catalog", {"kind": "cases", "offset": -1}),
            ("query_space_catalog", {"kind": "cases", "search": "foo\x00bar"}),
            ("query_space_catalog", {"kind": "cases", "search": "word " * 13}),
            ("query_space_catalog", {"kind": "unknown"}),
            ("get_case", {"case_id": "../../admin"}),
            ("get_task", {"task_id": key, "limit": 101}),
        ]:
            result = await client.call_tool(name, args)
            assert result.isError and TOKEN not in str(result)
        assert len(received) == 4


@pytest.mark.asyncio
async def test_generation_is_opt_in_and_has_no_adoption_tool(backend, tmp_path):
    url, received = backend
    key = str(uuid4())
    async with session(url, tmp_path, generation=True) as client:
        tools = (await client.list_tools()).tools
        assert {t.name for t in tools} == READS | JOBS
        assert {t.name for t in tools if not t.annotations.readOnlyHint} == JOBS - {
            "get_generation_job"
        }
        start = {"collection_id": key, "prompt": "登录场景"}
        answers = {"q1": "短信验证码"}
        for name, args in [
            ("start_case_generation", start),
            ("get_generation_job", {"job_id": key}),
            ("answer_generation_questions", {"job_id": key, "answers": answers}),
        ]:
            assert not (await client.call_tool(name, args)).isError
        for name, args in [
            ("start_case_generation", {**start, "persist_cases": True}),
            ("start_case_generation", {**start, "prompt": "  "}),
            ("start_case_generation", {**start, "prompt": "test\x00prompt"}),
            ("answer_generation_questions", {"job_id": key, "answers": {}}),
            ("answer_generation_questions", {"job_id": key, "answers": {"q1": " "}}),
        ]:
            assert (await client.call_tool(name, args)).isError
        assert received == [
            ("POST", "/api/open/v1/generation-jobs", {}, start),
            ("GET", f"/api/open/v1/generation-jobs/{key}", {}, None),
            ("POST", f"/api/open/v1/generation-jobs/{key}/answers", {}, {"answers": answers}),
        ]


@pytest.mark.asyncio
async def test_no_upstream_error_echo_or_redirect(backend, tmp_path):
    url, received = backend
    async with session(url, tmp_path) as client:
        for mode, code in [
            ("denied", "http_403"),
            ("redirect", "http_307"),
            ("echo", "invalid_response"),
            ("malformed", "invalid_response"),
        ]:
            result = await client.call_tool(
                "query_space_catalog", {"kind": "cases", "search": mode}
            )
            assert result.isError and result.content[0].text == f"casepilot_{code}"
            assert TOKEN not in str(result) and "private-" not in str(result)
    assert len(received) == 4


@pytest.mark.parametrize(
    "url",
    [
        "http://example.test",
        "https://user:pass@example.test",
        "https://example.test:65536",
        "https://example.test/prefix",
        "https://example.test?token=value",
        "https://example.test#x",
    ],
)
def test_unsafe_origin_rejected_without_echo(monkeypatch, url):
    monkeypatch.setenv("CASEPILOT_OPEN_API_URL", url)
    monkeypatch.setenv("CASEPILOT_OPEN_TOKEN", TOKEN)
    with pytest.raises(ValueError, match="CASEPILOT_OPEN_API_URL") as exc:
        create_server()
    assert url not in str(exc.value)


@pytest.mark.parametrize("token", ["", "test token", "test\nheader"])
def test_invalid_token_refuses_startup(monkeypatch, token):
    monkeypatch.delenv("CASEPILOT_OPEN_API_URL", raising=False)
    monkeypatch.setenv("CASEPILOT_OPEN_TOKEN", token)
    with pytest.raises(ValueError, match="CASEPILOT_OPEN_TOKEN"):
        create_server()


@pytest.mark.asyncio
async def test_transport_errors_are_not_exposed_or_retried(monkeypatch):
    calls = []

    async def timeout(self, method, url, **kwargs):
        calls.append((method, url))
        raise httpx.ReadTimeout(f"private {TOKEN}")

    monkeypatch.setattr(httpx.AsyncClient, "request", timeout)
    monkeypatch.setenv("CASEPILOT_OPEN_API_URL", "https://example.test/")
    monkeypatch.setenv("CASEPILOT_OPEN_TOKEN", TOKEN)
    monkeypatch.setenv("CASEPILOT_MCP_ENABLE_GENERATION", "true")
    result = await create_server().call_tool(
        "start_case_generation", {"collection_id": str(uuid4()), "prompt": "登录"}
    )
    assert result.isError and result.content[0].text == "casepilot_unavailable"
    assert TOKEN not in str(result)
    assert calls == [("POST", "https://example.test/api/open/v1/generation-jobs")]
