"""Context Build is opt-in, account-scoped, resumable, and bounded."""

import json
from io import BytesIO
from types import SimpleNamespace

import pytest
from casepilot_agent import tasks
from openpyxl import Workbook
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex
from test_codex_workflow import draft

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.config import get_settings


def context_req(content, version=0, mode="requirement", **extra):
    return dict(
        content=content,
        context_mode=mode,
        workbench_action="build_context",
        context_pack_version=version,
        **extra,
    )


def attach_server(monkeypatch, handler):
    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            return "ctx"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            return SimpleNamespace(text=json.dumps(handler(text, on_tool), ensure_ascii=False))

    monkeypatch.setattr(
        entry,
        "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )


def review(question="", query=""):
    return dict(
        scope="会议提醒",
        facts=["开启提醒"],
        assumptions=[],
        test_points=["现场提醒"],
        question=question,
        query=query,
    )


@pytest.mark.asyncio
async def test_context_human_then_excel(sandbox, monkeypatch, tmp_path):  # noqa: F811
    c, post, collection, other, wid = sandbox
    monkeypatch.setattr(get_settings(), "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(get_settings(), "codex_knowledge_mcp_url", "")
    path = f"/conversations/{wid}"
    book = Workbook()
    book.active.append(["标题", "步骤", "预期结果"])
    book.active.append(["现场识别", "现场说出主题", "显示提醒"])
    buf = BytesIO()
    book.save(buf)
    file = await c.post(
        path + "/attachments",
        files=[
            ("files", ("examples.xlsx", buf.getvalue(), "application/octet-stream")),
        ],
    )
    assert file.status_code == 202, file.text
    index = tasks.index_knowledge_source.run(file.json()["source"]["id"])
    assert index["status"] == "ready"
    seen = []

    def respond(text, call):
        seen.append(text)
        if len(seen) < 3:
            assert "现场识别" in text
            return review("重放是否提醒？") if len(seen) == 1 else review()
        assert "context_pack" in text and "重放不提醒" in text
        evidence = call(dict(tool="read_attachment_evidence", arguments={}, callId="r"))
        key = evidence["excerpts"][0]["evidence_id"]
        case = draft("重放隔离")
        case["steps"][0]["evidence_ids"] = ["REQ-1", key]
        result = call(
            dict(
                tool="stage_case_drafts",
                arguments={
                    "cases": [case],
                    "review_notes": [],
                },
                callId="d",
            )
        )
        assert result.get("status") == "staged", result
        return dict(kind="action", message="完成", effect="prepare", receipt_ids=[])

    attach_server(monkeypatch, respond)
    send = path + "/messages"
    first = await post(send, context_req("参考附件生成提醒用例", mode="excel"))
    assert first["action"]["status"] == "waiting", first["action"]
    assert "重放是否提醒" in first["assistant_message"]["content"]
    assert (await c.post(send, json=context_req("旧答复", 0, "excel"))).status_code == 409
    second = await post(send, context_req("重放不提醒", 1, "excel"))
    assert second["action"]["status"] == "ready"
    state = (await c.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["version"] == 2 and pack["rounds"] == 1
    assert pack["sources"][0]["label"] == "examples.xlsx"
    assert not state["candidates"]
    fresh = await post("/conversations", {"collection_id": other})
    assert not fresh["context"]["context_pack"]
    result = await post(
        send,
        dict(
            content="按当前上下文生成", context_pack_version=2, workbench_action="reference_excel"
        ),
    )
    assert result["action"]["candidate_count"] == 1
    (row,) = (await c.get(path)).json()["candidates"]
    assert row["snapshot"]["context_pack_version"] == 2
    assert any(r["label"] == "examples.xlsx" for r in row["snapshot"]["source_refs"])
    assert (await c.get(f"/collections/{collection}/test-cases")).json() == []
    await c.delete(path + "/attachments/" + file.json()["document_ids"][0])
    stale = (await c.get(path)).json()["context"]["context_pack"]
    assert stale["status"] == "stale" and "review" not in stale


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [False, True])
async def test_context_mcp_loop(sandbox, monkeypatch, limit):  # noqa: F811
    c, post, collection, _, wid = sandbox
    calls = []

    def lookup(args):
        calls.append(args["query"])
        return {"hits": [{"title": "指南", "excerpt": "重放不提醒"}]}

    monkeypatch.setattr(
        entry,
        "knowledge_mcp_tool",
        lambda *_: runtime.CodexTool(
            "search_internal_knowledge",
            "search",
            {"type": "object"},
            lookup,
        ),
    )

    def respond(text, _):
        if calls:
            assert "重放不提醒" in text
        return (
            review("提醒条件？", f"提醒规则 {len(calls)}") if limit or len(calls) < 2 else review()
        )

    attach_server(monkeypatch, respond)
    first = await post(f"/conversations/{wid}/messages", context_req("整理产品需求"))
    assert first["action"]["status"] == ("limited" if limit else "ready"), first["action"]
    assert len(calls) == (15 if limit else 2)
    fresh = await post("/conversations", {"collection_id": collection})
    pack = fresh["context"]["context_pack"]
    assert pack["rounds"] == len(calls)
    assert pack["lookups"][-1]["titles"] == ["指南"]
    assert not fresh["candidates"]
    if limit:
        denied = await c.post(f"/conversations/{wid}/messages", json=context_req("继续", 1))
        assert denied.status_code == 409


@pytest.mark.asyncio
async def test_human_questions_stop_after_fifteen(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "codex_knowledge_mcp_url", "")
    attach_server(monkeypatch, lambda *_: review("仍缺少哪些信息？"))
    path = f"/conversations/{wid}"
    for index in range(16):
        msg = await post(path + "/messages", context_req(f"补充 {index}", index))
        assert msg["action"]["status"] == ("waiting" if index < 15 else "limited")
    state = (await c.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["rounds"] == len(pack["answers"]) == 15
    assert not state["candidates"]
    assert "15 轮上限" in msg["assistant_message"]["content"]


@pytest.mark.asyncio
async def test_context_uses_only_selected_asset(sandbox, monkeypatch):  # noqa: F811
    c, post, cid, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "codex_knowledge_mcp_url", "")
    official = f"/collections/{cid}/test-cases"
    for title in ["已选资产", "未选资产"]:
        await post(
            official,
            {
                **draft(title),
                "source": "test",
                "steps": [dict(id="1", action="发言", expected="出现提醒")],
            },
        )
    path = f"/conversations/{wid}"
    send = path + "/messages"

    def respond(text, call):
        if "Context builder" in text:
            assert "已选资产" in text and "未选资产" not in text
            return review()
        response = call(dict(tool="query_assets", arguments={}, callId="examples"))
        if "context_pack" in text:
            assert len(response["cases"]) == 1
            result = call(
                dict(
                    tool="stage_case_drafts",
                    arguments={
                        "cases": [draft("新候选")],
                        "review_notes": [],
                        "reference": True,
                    },
                    callId="draft",
                )
            )
            assert result.get("status") == "staged", result
            return dict(kind="action", message="已生成", effect="prepare", receipt_ids=[])
        return dict(kind="answer", message="查询", effect="read", receipt_ids=[])

    attach_server(monkeypatch, respond)
    await post(send, {"content": "搜索", "workbench_action": "search"})
    results = (await c.get(path)).json()["context"]["codex_flows"][cid]["matches"]
    row = next(row for row in results if row["title"] == "已选资产")
    selection = await c.patch(
        f"/workspaces/{wid}/selection",
        json={
            "base_version": 0,
            "action": "replace",
            "sources": [dict(ref=row["ref"], version=row["version"])],
        },
    )
    assert selection.is_success, selection.text
    version = selection.json()["context"]["workbench_selection"]["version"]
    ready = await post(send, context_req("参考所选用例", mode="assets", selection_version=version))
    assert ready["action"]["status"] == "ready"
    await post(
        send,
        {
            "content": "生成",
            "workbench_action": "reference",
            "selection_version": version,
            "context_pack_version": 1,
        },
    )
    (candidate,) = (await c.get(path)).json()["candidates"]
    assert candidate["snapshot"]["reference_cases"][0]["ref"] == row["ref"]
    assert len((await c.get(official)).json()) == 2


@pytest.mark.asyncio
async def test_context_mcp_http_and_redis(sandbox, monkeypatch):  # noqa: F811
    import os

    from mcp.server.fastmcp import FastMCP
    from test_codex_knowledge_mcp import FixtureResult, local_mcp

    redis_url = os.environ.get("CASEPILOT_TEST_CODEX_BUDGET_REDIS_URL")
    if not redis_url:
        pytest.skip("Requires isolated Redis for MCP budgets")
    c, post, _, _, wid = sandbox
    conversation = (await c.get(f"/conversations/{wid}")).json()
    cfg = get_settings()
    monkeypatch.setattr(cfg, "env", "development")
    monkeypatch.setattr(cfg, "redis_url", redis_url)
    monkeypatch.setattr(cfg, "codex_knowledge_mcp_space_ids", conversation["space_id"])
    monkeypatch.setattr(cfg, "codex_knowledge_mcp_tool", "search_knowledge")
    receiver = FastMCP("context fixture", stateless_http=True, json_response=True)
    lookups = []

    @receiver.tool()
    def search_knowledge(query: str, limit: int) -> FixtureResult:
        lookups.append(query)
        return {
            "hits": [
                {
                    "title": "主题提醒规则",
                    "locator": "L2",
                    "revision": "v1",
                    "excerpt": "仅现场发言触发提醒",
                }
            ]
        }

    def respond(text, _):
        if lookups:
            assert "仅现场发言触发提醒" in text
        if len(lookups) == 2:
            return review()
        return review("是否触发？", "现场规则" if not lookups else "外部录音规则")

    attach_server(monkeypatch, respond)
    async with local_mcp(receiver) as url:
        monkeypatch.setattr(cfg, "codex_knowledge_mcp_url", url)
        result = await post(f"/conversations/{wid}/messages", context_req("会议提醒"))
    assert lookups == ["现场规则", "外部录音规则"]
    assert result["action"]["status"] == "ready"
    assert result["action"]["rounds"] == 2
