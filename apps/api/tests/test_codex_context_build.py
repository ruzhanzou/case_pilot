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
        constraints=["已配置主题"],
        exclusions=[],
        assumptions=[],
        details=[
            dict(field="trigger", text="说出主题", source="goal"),
            dict(field="expected", text="提醒", source="goal"),
        ],
        fact_sources=["goal"], constraint_sources=["goal"], options=[],
        gaps=[dict(key=query or question, priority="blocking", description=question,
                   conflict=False)] if question else [],
        verified_scope="" if question else "会议提醒",
        question=question,
        query=query,
    )


def test_legacy_pack_keeps_saved_points_out_of_design_inputs(monkeypatch):
    from casepilot_api import codex_context_build as context

    legacy = {
        "status": "ready", "mode": "requirement", "goal": "测试提醒",
        "origin": "original", "answers": [],
        "review": {"scope": "会议提醒", "facts": ["开启提醒"], "question": "",
                   "assumptions": [], "test_points": ["旧版设计建议"]},
    }
    monkeypatch.setattr(context, "_checked", lambda _: legacy)
    bridge = SimpleNamespace(payload=SimpleNamespace(workbench_action="generate"))
    design = context.generation_context(bridge)
    assert design["review"]["scope"] == "会议提醒"
    assert "test_points" not in design["review"]
    assert legacy["review"]["test_points"] == ["旧版设计建议"]


def test_final_format_retry_cannot_run_tools_or_invent_receipts():
    calls = []

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            return "same-thread"

        def run_turn(self, thread_id, text, *, on_tool, **kwargs):
            assert thread_id == "same-thread"
            call = dict(tool="read", arguments={}, callId="original")
            if not calls:
                self.receipt = on_tool(call)["_receipt"]["id"]
                return SimpleNamespace(text="非结构化的结果")
            assert 0 < self.timeout <= 10
            assert on_tool({**call, "callId": "replay"}) == {"error_code": "tool_not_allowed"}
            return SimpleNamespace(text=json.dumps(dict(
                kind="answer", message="已查询", effect="read",
                receipt_ids=[self.receipt, "invented", self.receipt],
            )))

    result = runtime.run_codex_workbench(
        command="test", model="", timeout=10, messages=[], instructions="", tool_limit=1,
        tools=[runtime.CodexTool("read", "", {}, lambda _: calls.append(1) or {})],
        make_server=Server,
    )
    assert result.status == "completed"
    assert calls == [1]
    assert result.final.receipt_ids == [f"{result.receipt_namespace}:1"]


@pytest.mark.asyncio
async def test_invalid_model_response_identifies_format_error(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, wid = sandbox
    attach_server(monkeypatch, lambda text, call: {})
    path = f"/conversations/{wid}"
    turn = await post(path + "/messages", {
        "content": "生成会议提醒用例", "workbench_action": "generate",
    })
    message = turn["assistant_message"]
    assert message["metadata"]["workbench_agent"]["error_code"] == "agent_output_validation_failed"
    assert "内容格式不符合要求" in message["content"]
    assert "未提交修改" in message["content"]
    assert not (await c.get(path)).json()["candidates"]


@pytest.mark.asyncio
async def test_context_distinguishes_dense_screenshot_from_unread_files(
    sandbox, monkeypatch, tmp_path,  # noqa: F811
):
    from PIL import Image

    from casepilot_api import codex_image_evidence as vision

    c, post, _, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(get_settings(), "codex_image_enabled", True)
    path = f"/conversations/{wid}"
    files = []
    for index in range(3):
        buf = BytesIO()
        Image.new("RGB", (32, 32), (index, 0, 0)).save(buf, "PNG")
        files.append(("files", (f"screen-{index}.png", buf.getvalue(), "image/png")))
    upload = await c.post(path + "/attachments", files=files)
    assert upload.status_code == 202, upload.text
    assert tasks.index_knowledge_source.run(upload.json()["source"]["id"])["status"] == "ready"

    observations = iter(["Navigation " * 45 + "任务 A", ""])

    def observe(*_, before_model):
        before_model()
        return vision._Observation(visible=next(observations), uncertainty="")

    monkeypatch.setattr(vision, "_observe", observe)

    def respond(text, call):
        data = json.loads(text.split("Input data:\n")[-1])
        assert data["screenshots"][0]["visible"].endswith("任务 A")
        assert len(data["unread_screenshots"]) == 2
        return review()

    attach_server(monkeypatch, respond)
    await post(path + "/messages", context_req("核对截图中的任务名"))
    pack = (await c.get(path)).json()["context"]["context_pack"]
    assert pack["rounds"] == 3
    assert len(pack["sources"]) == 1 and pack["sources"][0]["locator"] == "screenshot"
    assert sorted([pack["sources"][0]["label"], *pack["unread_images"]]) == [
        "screen-0.png", "screen-1.png", "screen-2.png"
    ]


@pytest.mark.asyncio
async def test_context_shows_remaining_attachment_scope_without_extra_model_rounds(
    sandbox, monkeypatch, tmp_path,  # noqa: F811
):
    from casepilot_api import codex_evidence

    client, post, _, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(codex_evidence, "_MAX_PER_TURN", 7)
    path = f"/conversations/{wid}"
    book = Workbook()
    book.active.append(["会议主题"])
    for i in range(6):
        book.create_sheet().append([f"示例 {i}"])
    book.create_sheet().append(["静音规则：不提醒"])
    buf = BytesIO()
    book.save(buf)
    upload = await client.post(
        path + "/attachments",
        files=[("files", ("rules.xlsx", buf.getvalue(), "application/octet-stream"))],
    )
    assert upload.status_code == 202
    assert tasks.index_knowledge_source.run(upload.json()["source"]["id"])["status"] == "ready"
    calls = []

    def respond(text, _):
        calls.append(json.loads(text.split("\n")[-1]))
        return review("静音时提醒吗？", "静音规则") if len(calls) == 1 else review()

    attach_server(monkeypatch, respond)
    result = await post(path + "/messages", context_req("梳理会议提醒"))
    first, second = calls
    assert result["action"]["rounds"] == 2
    assert len(first["documents"]) == 6 and len(second["documents"]) == 1
    assert "静音规则" in second["documents"][0]["content"]
    for i, payload in enumerate(calls):
        coverage = payload["attachment_coverage"]
        assert coverage["incomplete"]
        assert coverage["documents"][0]["document"] == "rules.xlsx"
        assert coverage["documents"][0]["status"] == "partial"
        assert coverage["remaining_excerpts"] == 1 - i
        assert coverage["budget_exhausted"] is bool(i)
        assert "next_cursor" not in coverage
    assert "未读" in result["assistant_message"]["content"]


@pytest.mark.asyncio
@pytest.mark.parametrize("template_only", [True, False])
async def test_context_human_then_excel(sandbox, monkeypatch, tmp_path, template_only):  # noqa: F811
    c, post, collection, other, wid = sandbox
    monkeypatch.setattr(get_settings(), "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    monkeypatch.setattr(get_settings(), "codex_knowledge_mcp_url", "")
    path = f"/conversations/{wid}"
    book = Workbook()
    book.active.append(["标题", "步骤", "预期结果"])
    book.active.append(["现场识别", "现场说出主题", "显示提醒"])
    # More example chunks than fit in one read must leave room for the new rules.
    for i in range(6):
        book.create_sheet().append([f"其他示例 {i}"])
    buf = BytesIO()
    book.save(buf)
    file = await c.post(
        path + "/attachments",
        files=[
            ("files", ("examples.xlsx", buf.getvalue(), "application/octet-stream")),
            ("files", ("rules.txt", "麦克风静音时不提醒".encode(), "text/plain")),
        ],
    )
    assert file.status_code == 202, file.text
    index = tasks.index_knowledge_source.run(file.json()["source"]["id"])
    assert index["status"] == "ready"
    seen = []

    def respond(text, call):
        seen.append(text)
        if len(seen) < 3:
            assert "现场识别" in text and "麦克风静音时不提醒" in text
            return review("重放是否提醒？") if len(seen) == 1 else review()
        assert "context_pack" in text and "重放不提醒" in text
        evidence = call(dict(tool="read_attachment_evidence", arguments={}, callId="r"))
        assert evidence["truncated"] and len(evidence["excerpts"]) == 6
        example, spec = evidence["excerpts"][:2]
        assert example["document"] == "examples.xlsx"
        assert spec["document"] == "rules.txt"
        match = call(dict(tool="read_attachment_evidence", arguments={"query": "静音"}, callId="q"))
        assert match["excerpts"] == [spec]
        case = draft("重放隔离")
        case["preconditions"] = [
            f"已配置主题（{spec['evidence_id']}）。",
            f"设备（E-{'f' * 32}）({example['evidence_id']})",
        ]
        case["steps"][0]["evidence_ids"] = ["REQ-1", spec["evidence_id"]]
        missing_example = call(dict(
            tool="stage_case_drafts", arguments={"cases": [case], "review_notes": []}, callId="bad"
        ))
        assert missing_example.get("error_code") == "cite_excel_reference_per_case"
        if template_only:
            case["excel_reference_id"] = spec["evidence_id"]
            wrong_type = call(dict(
                tool="stage_case_drafts", arguments={"cases": [case], "review_notes": []},
                callId="not_a_workbook",
            ))
            assert wrong_type.get("error_code") == "invalid_excel_reference_id"
            case["excel_reference_id"] = example["evidence_id"]
        else:
            case["steps"][0]["evidence_ids"].append(example["evidence_id"])
        result = call(
            dict(
                tool="stage_case_drafts",
                arguments={
                    "cases": [case],
                    "review_notes": [f"参考 examples.xlsx（{example['evidence_id']}）。"],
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
    assert "测试点" not in second["assistant_message"]["content"]
    state = (await c.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["version"] == 2 and pack["rounds"] == 2
    assert pack["review"]["constraints"] == ["已配置主题"]
    assert "test_points" not in pack["review"]
    assert {ref["label"] for ref in pack["sources"]} == {"examples.xlsx", "rules.txt"}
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
    assert result["action"]["review_notes"] == ["参考 examples.xlsx。"]
    (row,) = (await c.get(path)).json()["candidates"]
    assert row["snapshot"]["context_pack_version"] == 2
    assert row["snapshot"]["preconditions"] == ["已配置主题。", f"设备（E-{'f' * 32}）"]
    step_ids = row["snapshot"]["step_evidence_ids"][0]
    if template_only:
        assert len(step_ids) == 2
        assert row["snapshot"]["excel_reference_id"] not in step_ids
    else:
        assert len(step_ids) == 3
        assert "excel_reference_id" not in row["snapshot"]
    assert {"examples.xlsx", "rules.txt"} <= {r["label"] for r in row["snapshot"]["source_refs"]}
    assert (await c.get(f"/collections/{collection}/test-cases")).json() == []
    await c.delete(path + "/attachments/" + file.json()["document_ids"][0])
    stale = (await c.get(path)).json()["context"]["context_pack"]
    assert stale["status"] == "stale" and "review" not in stale


@pytest.mark.asyncio
async def test_workspace_context_switch_controls_new_batches(sandbox, monkeypatch):  # noqa: F811
    c, post, collection, _, wid = sandbox
    path = f"/conversations/{wid}"
    send = path + "/messages"
    calls = []

    async def switch(enabled):
        response = await c.patch(f"/workspaces/{wid}", json={
            "context_build_enabled": enabled, "expected_collection_id": collection,
        })
        assert response.is_success

    def respond(text, call):
        if "Context builder" in text:
            calls.append("build")
            return review()
        assert '"context_pack":' not in text
        staged = call(dict(
            tool="stage_case_drafts", callId="draft",
            arguments={"cases": [draft("新用例")], "review_notes": []},
        ))
        calls.append(staged.get("error_code") or staged["status"])
        return dict(kind="action", message="完成", effect="prepare", receipt_ids=[])

    attach_server(monkeypatch, respond)
    await switch(True)
    result = await post(send, context_req("检验主题提醒"))
    assert result["action"]["status"] == "ready" and calls == ["build"]
    for action in ("generate", "reference", "reference_excel"):
        blocked = await c.post(send, json={"content": "新建", "workbench_action": action})
        assert blocked.status_code == 409 and blocked.json()["detail"] == "context_pack_not_ready"
    direct = await post(send, {"content": "生成新的用例"})
    assert "关闭 Context" in direct["assistant_message"]["content"]
    assert not (await c.get(path)).json()["candidates"]
    await switch(False)
    stale = await c.post(send, json={
        "content": "生成", "workbench_action": "generate", "context_pack_version": 1,
    })
    assert stale.status_code == 409
    assert (await c.post(send, json=context_req("重新梳理", 1))).status_code == 409
    generated = await post(send, {"content": "直接生成", "workbench_action": "generate"})
    assert generated["action"]["candidate_count"] == 1
    assert calls == ["build", "context_pack_not_ready", "staged"]
    (row,) = (await c.get(path)).json()["candidates"]
    assert "context_pack_version" not in row["snapshot"]
    assert not (await c.get(f"/collections/{collection}/test-cases")).json()


@pytest.mark.asyncio
@pytest.mark.parametrize("result", [
    {"hits": []},
    {"error_code": "knowledge_mcp_unavailable"},
    {"hits": [{"title": "指南", "excerpt": "未说明重放规则"}]},
])
async def test_unresolved_mcp_gap_asks_once(sandbox, monkeypatch, result):  # noqa: F811
    c, post, _, _, wid = sandbox
    calls = []

    def lookup(args):
        calls.append(args["query"])
        return result

    monkeypatch.setattr(entry, "knowledge_mcp_tool", lambda *_: runtime.CodexTool(
        "search_internal_knowledge", "search", {"type": "object"}, lookup,
    ))
    attach_server(monkeypatch, lambda *_: review("重放是否提醒？", "重放提醒"))
    path = f"/conversations/{wid}"
    msg = await post(path + "/messages", context_req("测试会议提醒", use_space_knowledge=True))
    assert msg["action"]["status"] == "waiting"
    assert "重放是否提醒" in msg["assistant_message"]["content"]
    assert calls == ["重放提醒"]
    state = (await c.get(path)).json()
    assert not state["candidates"]
    assert len(state["context"]["context_pack"]["lookups"]) == 1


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
    first = await post(
        f"/conversations/{wid}/messages", context_req("整理产品需求", use_space_knowledge=True),
    )
    assert first["action"]["status"] == ("limited" if limit else "ready"), first["action"]
    assert len(calls) == (14 if limit else 2)
    fresh = await post("/conversations", {"collection_id": collection})
    assert fresh["context"]["context_pack"] is None
    pack = (await c.get(f"/conversations/{wid}")).json()["context"]["context_pack"]
    assert pack["rounds"] == len(calls) + 1
    assert pack["lookups"][-1]["titles"] == ["指南"]
    assert not fresh["candidates"]
    if limit:
        denied = await c.post(f"/conversations/{wid}/messages", json=context_req("继续", 1))
        assert denied.status_code == 409


@pytest.mark.asyncio
async def test_human_questions_stop_after_fifteen(sandbox, monkeypatch):  # noqa: F811
    c, post, _, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "codex_knowledge_mcp_url", "")
    questions = iter(f"第 {i} 项的预期行为是什么？" for i in range(15))
    attach_server(monkeypatch, lambda *_: review(next(questions)))
    path = f"/conversations/{wid}"
    for index in range(15):
        msg = await post(path + "/messages", context_req(f"补充 {index}", index))
        assert msg["action"]["status"] == ("waiting" if index < 14 else "limited")
    state = (await c.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["rounds"] == 15 and len(pack["answers"]) == 14
    assert pack["review"]["question"] == ""
    assert not state["candidates"]
    assert "15 轮上限" in msg["assistant_message"]["content"]
    denied = await c.post(path + "/messages", json=context_req("继续", 15))
    assert denied.status_code == 409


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
        result = await post(
            f"/conversations/{wid}/messages", context_req("会议提醒", use_space_knowledge=True),
        )
    assert lookups == ["现场规则", "外部录音规则"]
    assert result["action"]["status"] == "ready"
    assert result["action"]["rounds"] == 3
    pack = (await c.get(f"/conversations/{wid}")).json()["context"]["context_pack"]
    assert pack["lookups"][0]["references"] == [
        {"title": "主题提醒规则", "locator": "L2", "revision": "v1"},
    ]
    assert "仅现场发言触发提醒" not in json.dumps(pack, ensure_ascii=False)
