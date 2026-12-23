"""Exercise the complete HTTP flow, replacing only the model transport."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.codex_context_envelope import compact_schema, model_projection
from casepilot_api.codex_workbench_drafts import CodexCaseDrafts
from casepilot_api.codex_workflow import batch_duplicate_error


def draft(title):
    return dict(
        title=title,
        module="提醒",
        priority="P1",
        case_type="功能",
        tags=[],
        preconditions=[],
        steps=[dict(action=title, expected="无提醒", evidence_ids=["REQ-1"])],
    )


def test_confirm_report_covers_every_gap_once_but_chat_can_select_a_subset():
    root = uuid4()
    report = dict(id=str(uuid4()), message_id=str(root), points=[
        dict(id="G1", status="missing"), dict(id="G2", status="partial"),
        dict(id="G3", status="covered"),
    ])
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="确认全部", workbench_action="fill_gaps",
                                coverage_report_id=report["id"]),
        conversation=SimpleNamespace(context={}, collection_id=uuid4()),
        durable_run=SimpleNamespace(root_message_id=root),
    )
    drafts = CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
    drafts.coverage.report = report
    drafts.coverage.validate = lambda report: None
    for ids in [["G1"], ["G1", "G1"], ["G1", "G2", "G1"], ["G2", "G3"]]:
        with pytest.raises(HTTPException, match="missing_or_invalid_gap_ids"):
            drafts._generation_args({"gap_ids": ids})
    drafts._generation_args({"gap_ids": ["G2", "G1"]})
    assert drafts.gaps == ["G2", "G1"]
    bridge.payload.workbench_action = None
    drafts._generation_args({"gap_ids": ["G2"]})
    assert drafts.gaps == ["G2"]


@pytest.mark.parametrize("requested", [None, 2])
def test_generate_rejects_renamed_duplicates_before_staging_and_allows_retry(requested):
    bridge = SimpleNamespace(
        payload=SimpleNamespace(
            content="录音回放和播放音乐均不提醒", workbench_action="generate",
            requested_case_count=requested,
        ),
        conversation=SimpleNamespace(context={}, collection_id=uuid4()),
        durable_run=SimpleNamespace(root_message_id=uuid4()),
        authorize=lambda: None, current_payload=lambda: None, reference_binding={},
    )
    drafts = CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
    first = draft("录音回放")
    renamed = {**first, "title": "TC-02 回放时不提醒", "test_point": "另一个测试点"}
    result = drafts.stage({"cases": [first, renamed], "review_notes": []})
    assert result["error_code"] == "existing_coverage_duplicate"
    assert result["matches"] == [renamed["title"]]
    assert result["duplicate_pairs"] == [[1, 2]]
    assert "第1条与第2条" in result["message"]
    assert drafts.result is None and not drafts.snapshots
    assert drafts.persist() is None
    retried = drafts.stage({"cases": [first, draft("播放音乐")], "review_notes": []})
    assert retried["status"] == "staged" and retried["candidate_count"] == 2


def test_batch_ignores_numbering_and_layout_but_identifies_the_original_positions():
    first = {
        **draft("回放"), "preconditions": ["1、已登录", "2、提醒已开启"],
        "steps": [{"action": "用例 01：播放录音", "expected": "预期结果1：无提醒"}],
    }
    numbered = {
        **draft("换编号"), "preconditions": ["(1) 提醒已开启", "(2) 已登录"],
        "steps": [
            {"action": "用例 02：播放录音", "expected": ""},
            {"action": "", "expected": "预期结果2：无提醒"},
        ],
    }
    copy = {**draft("播放录音"), "preconditions": ["已登录", "提醒已开启"]}
    result = batch_duplicate_error([draft("拨打电话"), first, numbered, copy])
    assert result["duplicate_pairs"] == [[2, 3], [2, 4]]
    assert result["matches"] == ["换编号", "播放录音"]


def test_batch_limits_reports_and_retains_indices_when_only_step_numbers_change():
    rows = [draft(f"第{n}步：播放录音") for n in range(1, 21)]
    result = batch_duplicate_error(rows)
    assert result["duplicate_pairs"] == [[1, n] for n in range(2, 7)]
    assert len(result["matches"]) == 5


@pytest.mark.parametrize(("left", "right"), [
    ("将数量改为0", "将数量改为1"),
    ("0.5秒后重试", "1.5秒后重试"),
    ("10:30播放录音", "11:30播放录音"),
    ("从首页打开", "从搜索页打开"),
    ("订单编号001", "订单编号002"),
    ("1.xlsx 导入完成", "2.xlsx 导入完成"),
    ("输入“a b”", "输入“ab”"),
    ("输入“ABC”", "输入“abc”"),
    ("输入“１”", "输入“1”"),
])
def test_batch_preserves_distinct_inputs_in_each_field(left, right):
    first = draft(left)
    assert not batch_duplicate_error([first, draft(right)])
    assert not batch_duplicate_error([
        {**first, "preconditions": [left]}, {**first, "preconditions": [right]},
    ])
    assert not batch_duplicate_error([
        {**first, "steps": [{"action": "查看", "expected": value}]} for value in (left, right)
    ])


def test_batch_preserves_action_order_and_when_a_result_is_observed():
    steps = [
        {"action": "编辑数量", "expected": "数量为3"},
        {"action": "刷新页面", "expected": ""},
    ]
    after_refresh = [
        {"action": "编辑数量", "expected": ""},
        {"action": "刷新页面", "expected": "数量为3"},
    ]
    assert not batch_duplicate_error([
        {"steps": steps}, {"steps": steps[::-1]}, {"steps": after_refresh},
    ])


@pytest.mark.asyncio
async def test_workflow(sandbox, monkeypatch):  # noqa: F811
    c, post, cid, _, wid = sandbox
    url = f"/workspaces/{wid}"
    official = f"/collections/{cid}/test-cases"
    seed = await post(
        official,
        {
            **draft("正常提醒"),
            "case_key": "EX-1",
            "source": "test",
            "steps": [dict(id="1", action="发言", expected="提醒")],
        },
    )
    scenario = ""
    pins = []

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            self.names = {t["name"] for t in kwargs["dynamic_tools"]}
            return "workflow"

        def run_turn(self, thread_id, text, *, on_tool, **_):
            def call(tool, **args):
                assert tool in self.names
                return on_tool(dict(tool=tool, arguments=args, callId=str(uuid4())))

            if scenario in ("search", "coverage", "reference"):
                row = call("query_assets", search="正常")["cases"][0]
                assert row["case_key"] == seed["case_key"] == "EX-1"
                assert row["ref"] == f"asset:{seed['id']}"
                assert "source_refs" not in row["snapshot"]
                if scenario == "coverage":
                    assert "stage_case_drafts" not in self.names
                    result = call(
                        "analyze_coverage",
                        points=[
                            dict(
                                point="发言", status="covered", reason="正常提醒", refs=[row["ref"]]
                            ),
                            dict(point="录音", status="missing", reason="回放应无提醒", refs=[]),
                            dict(point="距离", status="unknown", reason="需要明确阈值", refs=[]),
                        ],
                    )
                    assert result["gaps"] == ["G2"], result
                if scenario == "reference":
                    result = call(
                        "stage_case_drafts",
                        reference=True,
                        cases=[draft("静音发言")],
                        review_notes=[],
                    )
                    assert result.get("status") == "staged", result
            elif scenario == "fill_gaps" and stale:
                result = call(
                    "stage_case_drafts", cases=[draft("旧报告")], gap_ids=["G2"], review_notes=[]
                )
                assert result["error_code"] == "coverage_scope_changed"
            elif scenario == "fill_gaps":
                assert "G2" in text
                for key in ("G1", "G3"):
                    assert (
                        call(
                            "stage_case_drafts",
                            cases=[draft("录音回放")],
                            gap_ids=[key],
                            review_notes=[],
                        )["error_code"]
                        == "missing_or_invalid_gap_ids"
                    )
                proposal = draft("录音回放")
                if repeat:
                    proposal["title"] = "只换了标题的录音回放"
                stage = call(
                    "stage_case_drafts", cases=[proposal], gap_ids=["G2"], review_notes=[]
                )
                if repeat:
                    assert stage["error_code"] == "existing_coverage_duplicate"
                else:
                    assert stage.get("status") == "staged", stage
            elif scenario == "playlist":
                result = call("prepare_playlist", name="回归", cases=pins)
                assert result.get("status") == "staged", result
            else:
                row = call("query_candidates", scope="selection")["cases"][0]
                version = int(row["version"])
                edit = dict(ref=row["ref"], version=version, title=f"更新{version}")
                if scenario == "regenerate":
                    edit["steps"] = draft("重播两次")["steps"]
                assert (
                    call(
                        "revise_case_drafts",
                        mode=scenario,
                        edits=[{**edit, "version": version + 1}],
                    )["error_code"]
                    == "query_and_select_exact_candidates"
                )
                result = call("revise_case_drafts", mode=scenario, edits=[edit])
                assert result.get("status") == "staged", result
            return SimpleNamespace(
                text=json.dumps(
                    dict(
                        kind="action",
                        message="完成",
                        effect="read" if scenario in ("search", "coverage") else "prepare",
                        receipt_ids=[],
                    )
                )
            )

    monkeypatch.setattr(
        entry,
        "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )

    async def state():
        return (await c.get(f"/conversations/{wid}")).json()

    async def send(action, report_id=None):
        nonlocal scenario
        scenario = action
        await post(
            f"/conversations/{wid}/messages",
            dict(
                content="录音回放不提醒 " + action,
                workbench_action=None if action == "playlist" else action,
                coverage_report_id=report_id,
                selection_version=(await state())["context"]
                .get("workbench_selection", {})
                .get("version", 0),
            ),
        )
        return await state()

    async def select(ref, version):
        response = await c.patch(
            url + "/selection",
            json=dict(
                base_version=(await state())["context"]
                .get("workbench_selection", {})
                .get("version", 0),
                action="replace",
                sources=[dict(ref=ref, version=version)],
            ),
        )
        assert response.is_success, response.text

    async def confirm(proposal):
        return await post(
            url + "/codex-execution-proposals/" + proposal["id"] + "/confirm",
            {"version": proposal["version"]},
        )

    view = await send("search")
    assert view["context"]["codex_flows"][cid]["matches"][0]["title"] == seed["title"]
    view = await send("coverage")
    assert len(view["context"]["codex_flows"][cid]["coverage"]["points"]) == 3
    report = view["context"]["codex_flows"][cid]["coverage"]
    stale = True
    rejected = await send("fill_gaps", str(uuid4()))
    assert not rejected["candidates"]
    assert "重新分析" in rejected["messages"][-1]["content"]
    stale = False
    repeat = False
    view = await send("fill_gaps", report["id"])
    row = view["candidates"][0]
    assert row["snapshot"]["coverage_gap"] == "G2"
    assert row["snapshot"]["coverage_point"] == "录音"
    assert report["message_id"] in row["snapshot"]["source_refs"][0]["locator"]
    repeat = True
    duplicate = await send("fill_gaps", report["id"])
    assert duplicate["candidates"] == [row]
    assert "重复" in duplicate["messages"][-1]["content"]
    await select("candidate:" + row["ref"], "1")
    for i, action in enumerate(["rewrite", "rewrite", "regenerate"], 2):
        view = await send(action)
        (updated,) = view["candidates"]
        assert updated["id"] == row["id"] and updated["version"] == i
        assert updated["snapshot"]["title"] == f"更新{i - 1}"
    assert len((await c.get(official)).json()) == 1
    commit = url + "/candidates/commit"
    for body in ({}, keys([row])):
        assert (await c.post(commit, json=body)).status_code >= 400
    (saved,) = await post(commit, keys([updated]))
    assert (await post(commit, keys([updated])))[0]["id"] == saved["id"]
    pins.append({"case_id": saved["id"], "revision_id": saved["current_revision_id"]})
    view = await send("playlist")
    proposal = view["context"]["codex_execution_proposal"]
    assert proposal["preview"][0]["title"] == saved["title"]
    playlist = await confirm(proposal)
    task = await post(
        url + "/task-proposals", dict(playlist_id=playlist["resource_id"], description="回放验证")
    )
    receipt = await confirm(task)
    assert receipt["revision_pins"] == pins and receipt["record_status"] == "not_run"
    assert receipt["execution_started"] is False
    flow = (await state())["context"]["codex_flows"][cid]
    assert flow["playlist"]["resource_id"] == playlist["resource_id"]
    assert flow["execute_task"]["resource_id"] == receipt["resource_id"]
    await select("asset:" + seed["id"], seed["current_revision_id"])
    view = await send("reference")
    assert (
        view["candidates"][0]["snapshot"]["reference_cases"][0]["version"]
        == seed["current_revision_id"]
    )
    assert len((await c.get(official)).json()) == 2


def test_projection_removes_audit_text_without_losing_steps():
    data = {
        "cases": [
            {
                "ref": "candidate:a",
                "version": "3",
                "snapshot": {
                    **draft("静音"),
                    "source_refs": [{"excerpt": "x" * 12000}],
                    "step_evidence_ids": [["REQ-1"]],
                },
            }
        ]
    }
    from casepilot_api.workbench_sources import bounded_rows

    assert bounded_rows(data["cases"])["cases"][0]["snapshot_truncated"]
    projected = model_projection("query_candidates", bounded_rows(data["cases"], compact=True))
    assert projected["cases"][0]["snapshot"]["steps"] == data["cases"][0]["snapshot"]["steps"]
    assert len(json.dumps(projected)) * 10 < len(json.dumps(data))
    assert compact_schema({"title": "Case", "properties": {"title": {"type": "string"}}}) == {
        "properties": {"title": {"type": "string"}}
    }
