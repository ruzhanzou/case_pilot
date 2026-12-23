from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from sqlalchemy.dialects import postgresql

from casepilot_api.codex_case_assets import CodexCaseAssets, search_terms
from casepilot_api.codex_context_envelope import model_projection


def service():
    return CodexCaseAssets(Mock(), Mock(), SimpleNamespace(
        space_id=uuid4(), collection_id=uuid4(),
    ))


def test_search_decomposes_query_and_dedupes_literal_terms():
    assert search_terms("帮我查找电视误触发的测试用例", ["电视", "误触发", "电视"]) == (
        "电视", "误触发", "电视误触发",
    )


def test_results_paginate_without_full_case_content():
    assets = service()
    cid, revision = uuid4(), uuid4()
    assets.db.execute.return_value = [
        (cid, "OFF-1", revision, "电视误触发", "Voice AI", "P1", "功能", ["播放"]),
        (uuid4(), "OFF-2", uuid4(), "电视", "Voice AI", "P1", "功能", []),
    ]
    with patch("casepilot_api.codex_case_assets.authorize") as authorize:
        result = assets.search("电视", ["误触发", "literal_%"], limit=1)
    authorize.assert_called_once_with(assets.db, assets.account, assets.conversation)
    assert result["has_more"]
    assert result["next_offset"] == 1
    assert result["cases"][0]["case_key"] == "OFF-1"
    assert result["cases"][0]["source_ref"]["revision_id"] == str(revision)
    assert "steps" not in result["cases"][0]
    query = assets.db.execute.call_args.args[0].compile(dialect=postgresql.dialect())
    assert "test_cases.space_id" in str(query)
    assert "case_collections.deleted_at IS NULL" in str(query)
    assert "test_case_revisions.reuse_search_text" in str(query)
    assert "literal/_/%" in query.params.values()


def test_batch_requires_exact_membership_and_current_revisions():
    assets = service()
    a, b, c = [(uuid4(), uuid4()) for _ in range(3)]
    pairs = [(f"asset:{cid}", str(version)) for cid, version in [a, b]]
    with patch("casepilot_api.codex_case_assets.authorize") as authorize:
        for rows in ([], [a], [a, (b[0], uuid4())], [a, c], [a, b, c]):
            assets.db.execute.return_value = rows
            assert not assets.matches_batch("current_collection", pairs)
        assets.db.execute.return_value = [b, a]
        assert assets.matches_batch("current_collection", pairs)
        assert authorize.call_count == 6


def test_detail_denies_unavailable_or_stale_without_fallback():
    assets = service()
    cid, revision = uuid4(), uuid4()
    assets.db.execute.return_value.one_or_none.return_value = None
    with patch("casepilot_api.codex_case_assets.authorize"):
        result = assets.detail(cid, revision)
    assert result == {"case": None, "status": "not_available_or_revision_changed"}
    query = assets.db.execute.call_args.args[0].compile(dialect=postgresql.dialect())
    assert cid in query.params.values()
    assert revision in query.params.values()
    assert assets.conversation.space_id in query.params.values()


def test_oversized_detail_keeps_case_key_and_revision_without_audit_or_full_steps():
    assets = service()
    cid = uuid4()
    revision = SimpleNamespace(
        id=uuid4(), title="重放", description="", module="Voice AI", priority="P1",
        case_type="功能", tags=[], preconditions=[], steps=[{"action": "播" * 13000}],
        source_refs=[{"excerpt": "audit"}],
    )
    assets.db.execute.return_value.one_or_none.return_value = ("OFF-3", revision)
    with patch("casepilot_api.codex_case_assets.authorize"):
        result = model_projection("get_case_asset", assets.detail(cid, revision.id))
    assert result["status"] == "detail_truncated"
    assert result["case"] == {
        "case_key": "OFF-3", "kind": "asset", "ref": f"asset:{cid}", "version": str(revision.id),
        "snapshot_truncated": True,
        "snapshot": {"title": "重放", "module": "Voice AI", "priority": "P1"},
    }


def test_permission_is_checked_even_for_no_searchable_terms():
    assets = service()
    with (
        patch("casepilot_api.codex_case_assets.authorize", side_effect=PermissionError),
        pytest.raises(PermissionError),
    ):
        assets.search("X")
    assets.db.execute.assert_not_called()


@pytest.mark.asyncio
async def test_codex_search_tools_via_workbench_http(monkeypatch):
    from httpx import ASGITransport, AsyncClient

    from casepilot_api import codex_workbench_entry as entry
    from casepilot_api.config import get_settings
    from casepilot_api.main import app

    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "codex_app_server")
    calls = []

    class Protocol:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def start_thread(self, **kwargs):
            return "synth"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            def tool(name, call, args):
                return on_tool({"tool": name, "callId": call, "arguments": args})

            search = tool("search_case_assets", "1", {
                "query": "找会被电视背景声音打扰的用例",
                "keywords": ["外置音箱", "重放"], "limit": 1,
            })
            hit, = search["cases"]
            assert "steps" not in hit
            ident = {"case_id": hit["source_ref"]["case_id"],
                     "revision_id": hit["source_ref"]["revision_id"]}
            detail = tool("get_case_asset", "2", ident)
            stale = tool("get_case_asset", "3", {**ident, "revision_id": str(uuid4())})
            calls.extend([hit, detail, stale])
            return SimpleNamespace(text='{"kind":"answer","effect":"read","message":"已查询",'
                                        '"receipt_ids":[]}')

    run = entry.run_codex_workbench
    monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw: run(make_server=Protocol, **kw))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def post(path, body):
            response = await client.post("/api/v1" + path, json=body)
            assert response.status_code in {200, 201, 202}, response.text
            return response.json()

        user = await post("/auth/register", {
            "email": f"mcp-search-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Search fixture",
        })
        sid = user["spaces"][0]["id"]
        collection = await post(f"/spaces/{sid}/collections", {"name": "当前集合"})
        another = await post(f"/spaces/{sid}/collections", {"name": "其他集合"})
        for selected, key, label in (
            (collection, "OFF-1", "外置音箱重放"), (another, "OFF-2", "其他集合外置音箱重放"),
        ):
            await post(f"/collections/{selected['id']}/test-cases", {
                "case_key": key, "title": label, "steps": [{"action": "操作", "expected": "预期"}],
            })
        convo = await post("/conversations", {"collection_id": collection["id"]})
        turn = await post(f"/conversations/{convo['id']}/messages", {
            "content": "找会被电视背景声音打扰的用例", "client_request_id": str(uuid4()),
        })
        assert [x["tool"] for x in turn["assistant_message"]["metadata"]["workbench_agent"]
                ["receipts"]] == ["search_case_assets", "get_case_asset"]
        assert calls[0]["title"] == "外置音箱重放"
        assert calls[0]["case_key"] == calls[1]["case"]["case_key"] == "OFF-1"
        step, = calls[1]["case"]["snapshot"]["steps"]
        assert (step["action"], step["expected"]) == ("操作", "预期")
        assert calls[2]["error_code"] == "not_available_or_revision_changed"
