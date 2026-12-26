"""Ordinary messages through Codex with real selection, proposal, and review checks."""

import asyncio
import json
import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import REQUIREMENT, ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.conversation import runtime as conversation_runtime


@pytest.fixture
async def workspace(sandbox, monkeypatch):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    official = f"/collections/{cid}/test-cases"
    asset = await post(
        official,
        {
            "title": "登录成功",
            "case_key": "LOG-1",
            "module": "登录",
            "priority": "P1",
            "steps": [{"action": "提交正确密码", "expected": "显示首页"}],
        },
    )

    async def state():
        return (await client.get(path)).json()

    async def send(content, script, *, kind="action", effect="read"):
        class Server(ScriptedCodex):
            def start_thread(self, **kwargs):
                if content != "重新生成所有用例":
                    return super().start_thread(**kwargs)
                assert kwargs["ephemeral"] and kwargs["disable_environment"]
                assert {t["name"] for t in kwargs["dynamic_tools"]} == {
                    "get_workspace_context", "query_assets", "select_assets", "prepare_rewrite"
                }
                prepare = next(t for t in kwargs["dynamic_tools"] if t["name"] == "prepare_rewrite")
                assert set(prepare["inputSchema"]["properties"]) == {"base_version", "sources"}
                return "regeneration-thread"

            def run_turn(self, thread_id, text, *, on_tool, **_):
                assert content in text

                def call(tool, **args):
                    return on_tool(dict(tool=tool, arguments=args, callId=str(uuid4())))

                script(call)
                return SimpleNamespace(
                    text=json.dumps(
                        dict(
                            kind=kind,
                            effect=effect,
                            message="本轮结果",
                            receipt_ids=["invented"],
                        )
                    )
                )

        monkeypatch.setattr(
            entry,
            "run_codex_workbench",
            lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
        )
        selection = (await state())["context"].get("workbench_selection") or {}
        return await post(
            path + "/messages",
            dict(
                content=content,
                selection_version=selection.get("version", 0),
                targets=[],
            ),
        )

    return SimpleNamespace(
        client=client,
        post=post,
        path=path,
        wid=wid,
        official=official,
        cid=cid,
        asset=asset,
        state=state,
        send=send,
    )


def select(call, row, base_version=0):
    source = {"ref": row["ref"], "version": row["version"]}
    selected = call("select_assets", base_version=base_version, sources=[source])
    assert selected["status"] == "completed", selected
    return source


@pytest.mark.asyncio
@pytest.mark.parametrize("real", [False, True], ids=["protocol", "real-codex"])
async def test_regenerate_fifteen_formal_cases_in_one_batch(workspace, monkeypatch, real):
    from casepilot_agent import tasks

    if real and os.environ.get("CASEPILOT_RUN_REAL_CODEX") != "1":
        pytest.skip("opt-in real model on synthetic cases")
    w = workspace
    monkeypatch.setattr(conversation_runtime, "enqueue_task", lambda *a, **k: None)
    for index in range(2, 16):
        await w.post(w.official, {
            "case_key": f"LOG-{index}", "title": f"登录场景 {index}", "priority": "P2",
            "steps": [{"action": f"输入测试账号 {index}", "expected": "进入首页"}],
        })
    before = (await w.client.get(w.official)).json()
    assert len(before) == 15
    reset = await w.client.patch(f"/workspaces/{w.wid}/selection",
                                 json={"base_version": 0, "action": "clear"})
    assert reset.is_success

    def rewrite(call):
        page = call("query_assets", scope="current_collection", limit=100)
        assert len(page["cases"]) == 15
        assert all(set(row) == {"case_key", "title"} for row in page["cases"])
        assert {r["case_key"] for r in page["cases"]} == {r["case_key"] for r in before}
        batch = page["source_batch"]
        selection = call("select_assets", base_version=page["selection_version"], sources=batch)
        assert selection["selection"]["count"] == 15 and "items" not in selection["selection"]
        version = selection["selection"]["version"]
        wrong = call("prepare_rewrite", base_version=version, sources=batch,
                     plan={"steps": ["重新生成"], "plan_actions": ["CASE_GENERATE"]})
        assert wrong["error_code"] == "invalid_tool_arguments" and not wrong["_receipt"]
        result = call("prepare_rewrite", base_version=version, sources=batch)
        assert result["_receipt"], result
        assert "operation_plan" not in result

    message = "重新生成所有用例"
    if real:
        monkeypatch.setattr(entry, "run_codex_workbench", runtime.run_codex_workbench)
        turn = await w.post(w.path + "/messages", {
            "content": message, "selection_version": 1, "target_scope": "selected",
            "targets": [{"kind": "case", "collection_id": w.cid}],
        })
    else:
        turn = await w.send(message, rewrite, effect="prepare")
    agent = turn["assistant_message"]["metadata"]["workbench_agent"]
    calls = [e["tool"] for e in agent["events"] if e["type"] == "tool_started"]
    assert "get_case_asset" not in calls and len(calls) < 16, calls
    assert "prepare_rewrite" in calls and turn["action"].get("change_set_id"), (
        agent["events"], turn["assistant_message"]["content"],
    )
    selected = (await w.state())["context"]["workbench_selection"]["items"]
    assert {(row["case_id"], row["version"]) for row in selected} == {
        (item["id"], item["current_revision_id"]) for item in before
    }
    # The live option tests model tool routing. Keep the downstream rewrite provider offline.
    await asyncio.to_thread(tasks.rewrite_test_cases_batch.run, turn["action"]["job_id"])
    path = f"/case-change-sets/{turn['action']['change_set_id']}"
    preview = (await w.client.get(path)).json()
    assert preview["status"] == "ready"
    assert {item["ref"] for item in preview["items"]} == {item["id"] for item in before}
    assert (await w.client.get(w.official)).json() == before


@pytest.mark.asyncio
async def test_full_regeneration_pins_a_hundred_long_cases_without_reading_bodies(
    workspace, monkeypatch,
):
    w = workspace
    monkeypatch.setattr(conversation_runtime, "enqueue_task", lambda *a, **k: None)
    added = await w.post(w.official + "/batch", {"cases": [
        {
            "case_key": f"AUTH-{i}",
            "title": f"账号登录场景 {i} " + "验证" * 140,
            "steps": [
                {"action": f"输入账号 {i}", "expected": "账号显示正确"},
                {"action": "输入密码", "expected": "密码以圆点显示"},
                {"action": "点击登录", "expected": "进入首页"},
            ],
        }
        for i in range(2, 101)
    ]})
    before = [w.asset, *added]

    def read(call):
        page = call("query_assets", scope="current_collection", limit=100)
        assert page["truncated"] and page["has_more"] and "source_batch" not in page
        assert all(row["snapshot"]["steps"] for row in page["cases"])

    await w.send("查看正式用例", read)

    def rewrite(call):
        partial = call("query_assets", scope="current_collection", limit=99)
        assert partial["has_more"] and "source_batch" not in partial
        page = call("query_assets", scope="current_collection", limit=100)
        assert not page["truncated"] and not page["has_more"]
        assert sorted(page["cases"], key=lambda row: row["case_key"]) == sorted(
            [{"case_key": row["case_key"], "title": row["title"]} for row in before],
            key=lambda row: row["case_key"],
        )
        batch = page["source_batch"]
        selected = call("select_assets", base_version=page["selection_version"], sources=batch)
        assert selected["selection"]["count"] == 100
        prepared = call("prepare_rewrite", base_version=selected["selection"]["version"],
                        sources=batch)
        assert prepared["_receipt"], prepared

    from sqlalchemy import event

    from casepilot_api.database import get_engine

    membership_reads = []

    def record(conn, cursor, statement, *args):
        if "FROM collection_case_memberships" in statement:
            membership_reads.append(statement)

    engine = get_engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        turn = await w.send("重新生成所有用例", rewrite, effect="prepare")
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert len(membership_reads) < 20, len(membership_reads)
    assert turn["action"].get("change_set_id")
    selected = (await w.state())["context"]["workbench_selection"]["items"]
    assert {(row["case_id"], row["version"]) for row in selected} == {
        (row["id"], row["current_revision_id"]) for row in before
    }


@pytest.mark.asyncio
async def test_batch_cannot_expand_partial_results_or_cross_turns(workspace):
    w = workspace
    await w.post(w.official, {
        "title": "登录失败", "priority": "P1",
        "steps": [{"action": "输入错误密码", "expected": "提示密码错误"}],
    })
    tokens = []

    def read(call):
        for filters in ({"limit": 1}, {"offset": 1}, {"search": "登录成功"}, {"scope": "space"}):
            assert "source_batch" not in call("query_assets", **filters)
        page = call("query_assets")
        assert all(row["snapshot"]["steps"] and row["version"] for row in page["cases"])
        tokens.append(page["source_batch"])

    await w.send("查看正式用例", read)

    def reject(call):
        assert call("select_assets", base_version=0, sources=tokens[0])[
            "error_code"] == "invalid_source_batch"
        page = call("query_assets")
        batch = page["source_batch"]
        assert call("select_assets", base_version=1, sources=batch)[
            "error_code"] == "selection_version_conflict"
        assert call("select_assets", action="clear", base_version=0, sources=batch)[
            "error_code"] == "invalid_source_batch"
        select(call, page["cases"][0])
        assert "source_batch" not in call("query_assets")
        assert not call("select_assets", base_version=1, sources=batch)["_receipt"]
        assert not call("prepare_rewrite", base_version=1, sources=batch)["_receipt"]

    turn = await w.send("仅选择第一条", reject, effect="prepare")
    assert len((await w.state())["context"]["workbench_selection"]["items"]) == 1
    events = turn["assistant_message"]["metadata"]["workbench_agent"]["events"]
    denied = [e["diagnostic"]["rejection_code"] for e in events if e["type"] == "tool_rejected"]
    assert denied[:2] == ["invalid_source_batch", "selection_version_conflict"]
    assert tokens[0] not in json.dumps(events)


@pytest.mark.asyncio
async def test_repeated_rejections_roll_back_but_distinct_pages_reach_call_64(workspace):
    w = workspace

    def stalled(call):
        select(call, call("query_assets")["cases"][0])
        for _ in range(4):
            result = call("select_assets", base_version=1, sources="private-value")
        assert result == {"error_code": "agent_tool_no_progress"}

    turn = await w.send("准备选择", stalled)
    message = turn["assistant_message"]
    assert message["metadata"]["workbench_agent"]["error_code"] == "agent_tool_no_progress"
    assert "没有变化" in message["content"]
    assert not (await w.state())["context"].get("workbench_selection", {}).get("items")

    def pages(call):
        for index in range(64):
            assert call("query_assets", offset=index)["_receipt"]

    turn = await w.send("按页查看", pages)
    state = turn["assistant_message"]["metadata"]["workbench_agent"]
    assert state["status"] == "completed" and len(state["receipts"]) == 64
    assert state["events"][0]["type"] == "run_started" and len(state["events"]) == 130


@pytest.mark.asyncio
async def test_lookup_is_pinned_to_this_messages_receipts_and_queries_do_not_select(workspace):
    w = workspace
    await w.post(w.path + "/messages", {"content": REQUIREMENT})

    def lookup(call):
        (row,) = call("search_case_assets", query="登录")["cases"]
        call("get_case_asset", case_id=row["source_ref"]["case_id"], revision_id=row["version"])
        call("query_candidates", limit=1)

    turn = await w.send("列出登录用例和第一条候选", lookup)
    assert turn["action"] == {"type": "case_query", "count": 2}
    message = turn["assistant_message"]
    assert message["intent"] == turn["intent"] == "CASE_QUERY"
    metadata = message["metadata"]
    assert metadata["result_count"] == 2
    query = metadata["case_query"]
    assert query["partial"] and query["collection_id"] == w.cid
    assert query["receipt_ids"] == [r["id"] for r in metadata["workbench_agent"]["receipts"]]
    case, draft = query["matches"]
    assert case == {
        "ref": "asset:" + w.asset["id"],
        "version": w.asset["current_revision_id"],
        "case_key": "LOG-1",
        "title": "登录成功",
        "module": "登录",
        "priority": "P1",
    }
    state = await w.state()
    assert not state["context"].get("workbench_selection", {}).get("items")
    assert draft["ref"] == "candidate:" + state["candidates"][0]["ref"]
    assert draft["version"] == "1"
    empty = await w.send("只查询支付用例", lambda call: call("query_assets", search="支付"))
    assert empty["action"] == {"type": "case_query", "count": 0}
    assert empty["assistant_message"]["metadata"]["case_query"]["matches"] == []
    for kind in ("answer", "clarify"):
        answer = await w.send("登录步骤有何风险？", lookup, kind=kind)
        assert answer["action"]["type"] == "workbench_agent"
        assert "case_query" not in answer["assistant_message"]["metadata"]

    def rejected_proposal(call):
        call("query_assets")
        assert not call("prepare_delete", base_version=0, sources=[])["_receipt"]

    rejected = await w.send("删除不需要的用例。", rejected_proposal)
    assert "case_query" not in rejected["assistant_message"]["metadata"]
    previous = next(m for m in (await w.state())["messages"] if m["id"] == message["id"])
    assert previous["metadata"]["case_query"] == query


@pytest.mark.asyncio
@pytest.mark.parametrize("candidate", [False, True])
async def test_named_delete_requires_exact_review_and_human_confirmation(workspace, candidate):
    w = workspace
    if candidate:
        await w.post(w.path + "/messages", {"content": REQUIREMENT})
    before = (await w.state())["candidates"]
    title = "只有外置音箱重放时不提醒" if candidate else "登录成功"

    def delete(call):
        tool = "query_candidates" if candidate else "query_assets"
        (row,) = call(tool, search=title)["cases"]
        source = select(call, row)
        plan = dict(steps=["准备删除审阅"], plan_actions=["CASE_DELETE"])
        stale = {**source, "version": "99" if candidate else str(uuid4())}
        denied = call("prepare_delete", base_version=1, sources=[stale], plan=plan)
        assert denied["applied"] is False and not denied["_receipt"]
        prepared = call("prepare_delete", base_version=1, sources=[source], plan=plan)
        assert prepared.get("_receipt"), prepared

    turn = await w.send(f"只删除「{title}」这条用例，先审阅。", delete, effect="prepare")
    assert turn["action"]["type"] == "change_set"
    assert turn["assistant_message"]["metadata"]["operation"] == "delete"
    path = "/case-change-sets/" + turn["action"]["change_set_id"]
    (item,) = (await w.client.get(path)).json()["items"]
    assert item["operation"] == "delete"
    assert (await w.state())["candidates"] == before
    assert (await w.client.get(w.official)).json() == [w.asset]
    if candidate:
        target = next(row for row in before if title in row["snapshot"]["title"])
        assert item["ref"] == target["ref"] and item["base_version"] == target["version"]
    else:
        assert (
            item["ref"] == w.asset["id"]
            and item["base_revision_id"] == w.asset["current_revision_id"]
        )
    await w.post(path + "/apply", {})
    assert (await w.client.get(w.official)).json() == ([w.asset] if candidate else [])
    after = await w.state()
    assert after["candidates"] == [row for row in before if title not in row["snapshot"]["title"]]
    assert not after["context"]["workbench_selection"]["items"]


@pytest.mark.asyncio
async def test_draft_discard_cannot_reuse_a_search_from_an_earlier_turn(workspace):
    w = workspace
    await w.post(w.path + "/messages", {"content": REQUIREMENT})
    before = (await w.state())["candidates"]
    selected = {}

    def choose(call):
        (row,) = call("query_candidates", search="外置音箱")["cases"]
        selected.update(select(call, row))

    await w.send("选中外置音箱那条候选", choose, effect="prepare")

    def discard(call):
        rejected = call(
            "prepare_delete",
            base_version=1,
            sources=[selected],
            plan=dict(steps=["准备丢弃"], plan_actions=["CASE_DELETE"]),
        )
        assert rejected["error_code"] == "query_and_select_exact_candidates"
        assert not rejected["_receipt"]

    turn = await w.send("丢弃所选候选。", discard, effect="prepare")
    assert turn["action"]["type"] == "workbench_agent"
    assert (await w.state())["candidates"] == before


@pytest.mark.asyncio
async def test_delete_cannot_take_a_subset_of_a_mixed_selection(workspace):
    w = workspace
    await w.post(w.path + "/messages", {"content": REQUIREMENT})
    before = (await w.state())["candidates"]

    def mixed(call):
        sources = []
        for tool in ("query_assets", "query_candidates"):
            (row,) = call(tool, limit=1)["cases"]
            sources.append({"ref": row["ref"], "version": row["version"]})
        assert call("select_assets", base_version=0, sources=sources)["status"] == "completed"
        for subset in (sources, sources[:1], sources[1:]):
            denied = call(
                "prepare_delete",
                base_version=1,
                sources=subset,
                plan=dict(steps=["准备删除"], plan_actions=["CASE_DELETE"]),
            )
            assert denied["applied"] is False and not denied["_receipt"]

    turn = await w.send("准备删除登录用例并丢弃第一条候选。", mixed, effect="prepare")
    assert turn["action"]["type"] == "workbench_agent"
    assert (await w.state())["candidates"] == before
    assert (await w.client.get(w.official)).json() == [w.asset]


@pytest.mark.asyncio
async def test_named_regeneration_revises_only_the_observed_version_in_place(workspace):
    w = workspace
    await w.post(w.path + "/messages", {"content": REQUIREMENT})
    before = (await w.state())["candidates"]
    target = next(row for row in before if "外置音箱" in row["snapshot"]["title"])

    def regenerate(call):
        (row,) = call("query_candidates", search="外置音箱")["cases"]
        select(call, row)
        edit = dict(
            ref=row["ref"],
            version=int(row["version"]),
            steps=[dict(action="连续播放两次", expected="不出现提醒", evidence_ids=["REQ-1"])],
        )
        result = call("revise_case_drafts", mode="regenerate", edits=[edit])
        assert result["status"] == "staged"

    turn = await w.send(
        "原位重新生成外置音箱那条候选，连续播放两次，不出现提醒。", regenerate, effect="prepare"
    )
    assert turn["action"]["mode"] == "regenerate"
    assert turn["action"]["candidate_ids"] == [target["id"]]
    after = await w.state()
    rows = {row["id"]: row for row in after["candidates"]}
    assert set(rows) == {row["id"] for row in before}
    for original in before:
        current = rows[original["id"]]
        if original == target:
            assert current["version"] == 2
            assert current["snapshot"]["steps"][0]["action"] == "连续播放两次"
        else:
            assert current == original
    assert after["context"]["workbench_selection"]["items"][0]["version"] == "2"


@pytest.mark.asyncio
async def test_named_reference_creates_a_separate_review_draft(workspace):
    w = workspace

    def generate(call):
        (row,) = call("query_assets", search="登录成功")["cases"]
        draft = dict(
            title="错误密码不能登录",
            module="登录",
            case_type="功能",
            priority="P1",
            tags=[],
            preconditions=[],
            steps=[
                dict(action="提交错误密码", expected="显示密码错误", evidence_ids=["REQ-1"]),
            ],
        )
        args = dict(reference=True, cases=[draft], review_notes=[])
        denied = call("stage_case_drafts", **args)
        assert denied["error_code"] == "read_selected_references_first"
        select(call, row)
        assert call("stage_case_drafts", **args)["status"] == "staged"

    turn = await w.send(
        "参考登录成功，生成提交错误密码时显示密码错误的用例。", generate, effect="prepare"
    )
    assert turn["action"]["type"] == "generation"
    assert turn["action"]["mode"] == "reference" and turn["action"]["requires_human_review"]
    (draft,) = (await w.state())["candidates"]
    (reference,) = draft["snapshot"]["reference_cases"]
    assert reference["ref"] == "asset:" + w.asset["id"]
    assert reference["version"] == w.asset["current_revision_id"]
    assert (await w.client.get(w.official)).json() == [w.asset]


def test_compact_regeneration_requires_standalone_full_scope():
    from casepilot_api.codex_formal_cases import full_regeneration_requested
    from casepilot_api.schemas import ConversationMessageCreate

    lifecycle = {"formal_count": 3, "pending_count": 0, "ai_selected": 0}
    cid = uuid4()
    payload = ConversationMessageCreate(content="重新生成所有用例")
    assert full_regeneration_requested(payload, lifecycle, cid)
    for change in [{"pending_count": 1}, {"ai_selected": 2}, {"formal_count": 101}]:
        assert not full_regeneration_requested(payload, {**lifecycle, **change}, cid)
    for change in [
        {"targets": [{"kind": "module", "module": "示例"}]},
        {"targets": [{"kind": "case", "case_ids": [uuid4()]}]},
        {"target_case_ids": [uuid4()]},
        {"document_ids": [uuid4()]},
        {"content": "不要重新生成所有用例"},
        {"content": "重新生成用例"},
    ]:
        scoped = ConversationMessageCreate.model_validate({**payload.model_dump(), **change})
        assert not full_regeneration_requested(scoped, lifecycle, cid)


@pytest.mark.asyncio
async def test_subset_rewrite_retries_with_pinned_batch_and_narrows_scope(workspace, monkeypatch):
    w = workspace
    monkeypatch.setattr(conversation_runtime, "enqueue_task", lambda *a, **k: None)
    other = await w.post(w.official, {
        "case_key": "LOG-2", "title": "保护用例", "priority": "P0",
        "steps": [{"action": "输入账号", "expected": "进入首页"}],
    })
    sources = [
        {"ref": f"asset:{r['id']}", "version": r["current_revision_id"]}
        for r in [w.asset, other]
    ]
    resp = await w.client.patch(
        f"/workspaces/{w.wid}/selection", json={"base_version": 0, "sources": sources}
    )
    assert resp.is_success
    seen = {}

    def rewrite(call):
        page = call("query_assets", scope="selection", limit=100)
        plan = {"steps": ["修改所选 P1"], "plan_actions": ["CASE_MODIFY"]}
        args = {"base_version": page["selection_version"], "plan": plan}
        wrong = call("prepare_rewrite", sources=[{**sources[0], "version": str(uuid4())}], **args)
        assert not wrong.get("source_batch") and not wrong["_receipt"]
        rejected = call("prepare_rewrite", sources=sources[:1], **args)
        seen.update(rejected)
        assert not rejected["_receipt"] and not rejected["applied"]
        assert rejected["source_batch"] == page["source_batch"]
        hint = page["if_rewrite_requested"]
        assert hint["arguments"]["sources"] == rejected["source_batch"]
        retry = call(hint["tool"], **hint["arguments"], plan=plan)
        assert retry["_receipt"]

    turn = await w.send("仅修改选中用例中的P1用例，把标题改为已更新", rewrite, effect="prepare")
    assert seen["error_code"] == "formal_case_exact_selection_required"
    assert turn["action"]["change_set_id"]
    operation, = turn["operation_plan"]["operations"]
    assert operation["target"]["case_ids"] == [w.asset["id"]]
    assert len((await w.state())["context"]["workbench_selection"]["items"]) == 2
