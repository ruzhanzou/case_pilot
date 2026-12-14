"""Exercise the complete HTTP flow, replacing only the model transport."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.codex_context_envelope import compact_schema, model_projection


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
                stage = call(
                    "stage_case_drafts", cases=[draft("录音回放")], gap_ids=["G2"], review_notes=[]
                )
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
    view = await send("fill_gaps", report["id"])
    row = view["candidates"][0]
    assert row["snapshot"]["coverage_gap"] == "G2"
    assert row["snapshot"]["coverage_point"] == "录音"
    assert report["message_id"] in row["snapshot"]["source_refs"][0]["locator"]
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
