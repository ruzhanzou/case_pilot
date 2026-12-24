"""Candidate-only edits keep the live draft, step evidence and selection aligned."""

from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import REQUIREMENT, ScriptedCodex

from casepilot_api import codex_draft_revision as revision
from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.codex_draft_revision import DraftRevision, Edit
from casepilot_api.schemas import ConversationMessageCreate


@pytest.mark.parametrize(("instruction", "allowed"), [
    ("将第一步与第二步合为一步，保留原预期", True),
    ("把前两步合成 1 步", True),
    ("合并前两步，保持预期不变", True),
    ("删除第一步", False),
    ("删除过时标签，不要合并步骤", False),
    ("do not merge steps; delete a label", False),
    ("不要将前两步合为一步", False),
    ("无需合为一步", False),
    ("改写标题", False),
])
def test_explicit_action_merge_preserves_all_checks(instruction, allowed):
    before = [{"action": "输入", "expected": ""}, {"action": "确认", "expected": "已保存"}]
    after = [{"action": "输入并确认", "expected": "已保存"}]
    assert revision._merge_keeps_checks(instruction, before, after) is allowed
    after[0]["expected"] = "其他结果"
    assert not revision._merge_keeps_checks(instruction, before, after)


def fixture_draft():
    payload = ConversationMessageCreate(
        content="仅改第二步预期，播放后不弹出提醒",
        target_candidate_snapshots=[dict(ref="a", version=3, snapshot={})],
    )
    bridge = SimpleNamespace(
        payload=payload,
        current_payload=lambda: payload,
        durable_run=SimpleNamespace(root_message_id=uuid4()),
    )
    tool = DraftRevision(bridge, SimpleNamespace(evidence=SimpleNamespace(refs={})), payload)
    original = dict(
        title="连续播放",
        steps=[dict(action="播放录音", expected="提醒次数不增加") for _ in range(2)],
        step_evidence_ids=[["REQ-1"], ["E-2"]],
        source_refs=[dict(label="原始需求")],
    )
    return tool, original


@pytest.mark.parametrize("evidence_ids", [[], ["REQ-1"]])
def test_merging_setup_with_action_keeps_original_check_evidence(evidence_ids):
    tool, original = fixture_draft()
    tool.bridge.payload.content = "将第一步与第二步合为一步，保留原预期"
    original["steps"][0] = dict(action="选择录音", expected="")
    original["step_evidence_ids"][0] = []
    previous = deepcopy(original)
    merged = dict(action="选择并播放录音", expected="提醒次数不增加")
    edit = Edit(ref="candidate:a", version=3, steps=[{**merged, "evidence_ids": evidence_ids}])
    revised, cited = tool._patch(original, edit)
    assert original == previous and not cited
    assert revised == {**previous, "steps": [merged], "step_evidence_ids": [["E-2"]]}


@pytest.mark.parametrize("repeat", [False, True])
def test_merge_does_not_infer_evidence_for_changed_or_ambiguous_checks(repeat):
    tool, original = fixture_draft()
    tool.bridge.payload.content = "合并前两步，保留原预期"
    original["steps"].insert(0, dict(action="选择录音", expected=""))
    original["step_evidence_ids"].insert(0, [])
    merged = dict(action="选择并播放录音", expected="提醒次数不增加")
    if not repeat:
        original["steps"][-1]["expected"] = "停止提醒"
    last = dict(action="再次播放", expected="提醒次数不增加" if repeat else "没有新提醒")
    edit = Edit(ref="candidate:a", version=3, steps=[merged, last])
    with pytest.raises(HTTPException, match="generation_expected_evidence_mismatch"):
        tool._patch(original, edit)


@pytest.mark.parametrize("sparse", [True, False])
def test_action_only_changes_preserve_each_repeated_assertion_source(sparse):
    tool, original = fixture_draft()
    previous = deepcopy(original)
    action = "用外置音箱播放录音"
    edit = (
        dict(step_updates=[dict(step_index=0, action=action)])
        if sparse
        else dict(steps=[{**original["steps"][0], "action": action}, original["steps"][1]])
    )
    revised, cited = tool._patch(original, Edit(ref="candidate:a", version=3, **edit))
    assert original == previous and not cited
    previous["steps"][0]["action"] = action
    assert revised == previous


def test_reordering_repeated_steps_consumes_each_citation_only_once():
    tool, original = fixture_draft()
    original["steps"].insert(1, dict(action="暂停播放", expected="不再输出音频"))
    original["step_evidence_ids"].insert(1, ["E-3"])
    original["steps"][1]["id"] = "pause"
    play = original["steps"][0]
    pause = dict(action="暂停播放", expected="不再输出音频")
    edit = Edit(ref="candidate:a", version=3, steps=[play, play, pause])
    revised, _ = tool._patch(original, edit)
    assert revised["step_evidence_ids"] == [["REQ-1"], ["E-2"], ["E-3"]]
    assert revised["steps"][2]["id"] == "pause"
    extra = Edit(ref="candidate:a", version=3, steps=[play, play, pause, play])
    with pytest.raises(HTTPException, match="generation_expected_evidence_mismatch"):
        tool._patch(original, extra)


def test_misaligned_evidence_never_moves_to_a_different_check():
    tool, original = fixture_draft()
    original["step_evidence_ids"].pop()
    edit = Edit(ref="candidate:a", version=3, step_updates=[dict(step_index=0, action="播放语音")])
    with pytest.raises(HTTPException, match="draft_step_evidence_misaligned"):
        tool._patch(original, edit)
    assert revision.aligned_step_evidence(original, original["steps"]) == [[], []]


@pytest.mark.asyncio
async def test_manual_step_edits_allow_followup_without_moving_citations(sandbox):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    await post(path + "/messages", {"content": REQUIREMENT})
    draft = (await client.get(path)).json()["candidates"][0]
    original = draft["snapshot"]
    retained = original["steps"][0]
    inserted = dict(action="停止播放", expected="提醒次数不再增加")
    changed = {**retained, "expected": "播放器显示当前音量"}
    tool, _ = fixture_draft()
    for steps, citations in (
        ([inserted, retained], [[], ["REQ-1"]]),
        ([retained, inserted], [["REQ-1"], []]),
        ([changed], [[]]),
    ):
        response = await client.patch(
            f"/workspace-candidates/{draft['id']}",
            json={
                "base_version": draft["version"],
                "snapshot": {
                    **draft["snapshot"],
                    "steps": steps,
                    "step_evidence_ids": [["E-fabricated"]],
                    "source_refs": [{"label": "伪造来源"}],
                },
            },
        )
        assert response.status_code == 200, response.text
        draft = response.json()
        saved = draft["snapshot"]
        assert saved["step_evidence_ids"] == citations
        assert saved["source_refs"] == original["source_refs"]
        followup = Edit(
            ref=f"candidate:{draft['ref']}",
            version=draft["version"],
            step_updates=[dict(step_index=0, action="重复操作")],
        )
        revised, cited = tool._patch(saved, followup)
        assert revised["steps"][0]["action"] == "重复操作"
        assert revised["step_evidence_ids"] == citations and not cited


@pytest.mark.parametrize(
    "updates",
    [
        [dict(step_index=-1, action="说话")],
        [dict(step_index=False, action="说话")],
        [dict(step_index=0, action="说话"), dict(step_index=0, expected="显示提醒")],
        [dict(step_index=0, evidence_ids=["REQ-1"])],
        [dict(step_index=0, title="越界改标题")],
    ],
)
def test_malformed_updates_are_rejected(updates):
    with pytest.raises(ValidationError):
        Edit(ref="candidate:a", version=3, step_updates=updates)


def test_incremental_updates_cannot_replace_whole_steps_at_the_same_time():
    _, original = fixture_draft()
    with pytest.raises(ValidationError, match="choose_steps_or_step_updates"):
        Edit(
            ref="candidate:a",
            version=3,
            steps=original["steps"],
            step_updates=[dict(step_index=0, action="发言")],
        )


@pytest.mark.parametrize(
    ("update", "error"),
    [
        (dict(step_index=2, expected="显示提醒"), "draft_step_index_out_of_range"),
        (dict(step_index=0, expected="显示提醒"), "generation_expected_evidence_mismatch"),
        (
            dict(step_index=0, expected="显示提醒", evidence_ids=["E-9"]),
            "generation_unknown_evidence",
        ),
        (
            dict(step_index=0, expected="符合预期", evidence_ids=["REQ-1"]),
            "generation_vague_test_validation",
        ),
        (dict(step_index=1, expected="", action=""), "generation_blank_step"),
    ],
)
def test_invalid_local_edits_leave_no_changes(update, error):
    tool, original = fixture_draft()
    previous = deepcopy(original)
    with pytest.raises(HTTPException, match=error):
        tool._patch(original, Edit(ref="candidate:a", version=3, step_updates=[update]))
    assert original == previous


@pytest.mark.parametrize("initial_mixed", [True, False])
def test_mixed_scope_cannot_silently_drop_formal_targets(initial_mixed):
    tool, _ = fixture_draft()
    selected = tool.bridge.payload
    mixed = selected.model_copy(update={"target_case_ids": [uuid4()]})
    if initial_mixed:
        tool = DraftRevision(tool.bridge, tool.drafts, mixed)
    else:
        tool.bridge.current_payload = lambda: mixed
    tool.observed.add(("candidate:a", 3))
    result = tool.stage(
        dict(
            mode="rewrite",
            edits=[
                dict(ref="candidate:a", version=3, title="新标题"),
            ],
        )
    )
    assert result["error_code"] == "query_and_select_exact_candidates"
    assert not tool.pending


def test_scope_is_checked_again_when_persisting_with_the_same_selection_version():
    tool, _ = fixture_draft()
    tool.bridge.db = tool.bridge.conversation = None
    tool.scope = (uuid4(), 1)
    tool.drafts._scope = lambda: tool.scope
    tool.request = revision.Revisions(
        mode="rewrite", edits=[Edit(ref="candidate:a", version=3, title="新标题")]
    )
    tool.pending = [object()]
    tool.bridge.current_payload = lambda: tool.bridge.payload.model_copy(
        update={"target_candidate_snapshots": []}
    )
    with pytest.raises(HTTPException, match="codex_draft_scope_changed"):
        tool.persist()


@pytest.mark.asyncio
async def test_multi_round_selected_drafts_retain_latest_edits_and_citations(
    sandbox,  # noqa: F811
    monkeypatch,
):
    c, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    await post(path + "/messages", {"content": REQUIREMENT})
    drafts = (await c.get(path)).json()["candidates"]
    assert len(drafts) == 2
    selection = await c.patch(
        f"/workspaces/{wid}/selection",
        json=dict(
            base_version=0,
            sources=[dict(ref="candidate:" + row["ref"], version="1") for row in drafts],
        ),
    )
    assert selection.is_success, selection.text
    original = {row["ref"]: row for row in drafts}
    checked = []
    verify = revision.assert_codex_evidence_spans

    def count_checks(*args, **kwargs):
        checked.append(1)
        return verify(*args, **kwargs)

    class Server(ScriptedCodex):
        def start_thread(self, **kwargs):
            assert "revise_case_drafts" in {t["name"] for t in kwargs["dynamic_tools"]}
            return "edit"

        def run_turn(self, thread_id, text, *, on_tool, **_):
            def call(tool, **args):
                return on_tool(dict(tool=tool, arguments=args, callId=str(uuid4())))

            rows = call("query_candidates", scope="selection")["cases"]
            assert len(rows) == 2 and all(int(row["version"]) == version for row in rows)
            edits = []
            for row in rows:
                edit = dict(ref=row["ref"], version=version)
                if version == 1:
                    edit.update(
                        priority="P0",
                        steps=[
                            *row["snapshot"]["steps"],
                            dict(
                                action="停止播放或发言", expected="不再提醒", evidence_ids=["REQ-1"]
                            ),
                        ],
                    )
                elif version == 2:
                    edit.update(step_updates=[dict(step_index=1, action="停止声音输入")])
                else:
                    edit.update(
                        step_updates=[
                            dict(step_index=1, expected="提醒次数不再增加", evidence_ids=["REQ-1"])
                        ]
                    )
                edits.append(edit)
            if version == 2:
                truncated = dict(
                    ref=rows[1]["ref"], version=2, steps=rows[1]["snapshot"]["steps"][:1]
                )
                rejected = call("revise_case_drafts", mode="rewrite", edits=[edits[0], truncated])
                assert rejected["error_code"] == "preserve_draft_actions_and_checks"
            result = call("revise_case_drafts", mode="rewrite", edits=edits)
            assert result["status"] == "staged", result
            return SimpleNamespace(
                text=('{"kind":"action","message":"待审阅","effect":"prepare","receipt_ids":[]}')
            )

    monkeypatch.setattr(revision, "assert_codex_evidence_spans", count_checks)
    monkeypatch.setattr(
        entry,
        "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )
    citations = []
    for version, content in enumerate(
        [
            "设为 P0，最后追加停止播放或发言，停止后不再提醒",
            "仅将第二步操作改为停止声音输入，保留预期",
            "仅将第二步预期改成提醒次数不再增加",
        ],
        1,
    ):
        state = (await c.get(path)).json()["context"]["workbench_selection"]
        result = await post(
            path + "/messages",
            dict(content=content, workbench_action="rewrite", selection_version=state["version"]),
        )
        assert result["action"]["requires_human_review"]
        assert len(checked) == version  # One manifest check per shared job, not per case.
        citations.append("message:" + result["user_message"]["id"])
        view = (await c.get(path)).json()
        assert {i["version"] for i in view["context"]["workbench_selection"]["items"]} == {
            str(version + 1)
        }
        for row in view["candidates"]:
            first = original[row["ref"]]
            assert row["id"] == first["id"] and row["version"] == version + 1
            snapshot = row["snapshot"]
            assert snapshot.get("test_point") == first["snapshot"].get("test_point")
            assert snapshot["priority"] == "P0" and snapshot["title"] == first["snapshot"]["title"]
            assert snapshot["steps"][0] == first["snapshot"]["steps"][0]
            assert snapshot["steps"][1] == {
                "action": "停止播放或发言" if version == 1 else "停止声音输入",
                "expected": "不再提醒" if version < 3 else "提醒次数不再增加",
            }
            assert snapshot["step_evidence_ids"] == [
                ["REQ-1"],
                [citations[0] if version < 3 else citations[2]],
            ]
    assert (await c.get(f"/collections/{cid}/test-cases")).json() == []


@pytest.mark.asyncio
async def test_named_draft_rewrite_without_manual_selection_syncs_workspace(
    sandbox,  # noqa: F811
    monkeypatch,
):
    c, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    await post(path + "/messages", {"content": REQUIREMENT})
    drafts = (await c.get(path)).json()["candidates"]
    target = next(row for row in drafts if "外置音箱" in row["snapshot"]["title"])
    other = next(row for row in drafts if row["id"] != target["id"])
    title = "外置音箱重放时不触发提醒"
    instruction = f"只将外置音箱那条候选的标题改为「{title}」，不入库。"

    class Server(ScriptedCodex):
        def run_turn(self, thread_id, text, *, on_tool, **_):
            assert instruction in text

            def call(tool, **args):
                return on_tool(dict(tool=tool, arguments=args, callId=str(uuid4())))

            rows = call("query_candidates")["cases"]
            chosen = next(row for row in rows if "外置音箱" in row["snapshot"]["title"])
            source = dict(ref=chosen["ref"], version=chosen["version"])
            edit = dict(ref=chosen["ref"], version=int(chosen["version"]), title=title)
            rejected = call("revise_case_drafts", mode="rewrite", edits=[edit])
            assert rejected["error_code"] == "query_and_select_exact_candidates"
            selected = call("select_assets", base_version=0, sources=[source])
            assert selected.get("error_code") is None, selected
            staged = call("revise_case_drafts", mode="rewrite", edits=[edit])
            assert staged["status"] == "staged", staged
            return SimpleNamespace(
                text='{"kind":"action","message":"待审阅","effect":"prepare","receipt_ids":[]}'
            )

    monkeypatch.setattr(
        entry,
        "run_codex_workbench",
        lambda **kw: runtime.run_codex_workbench(make_server=Server, **kw),
    )
    result = await post(
        path + "/messages", dict(content=instruction, selection_version=0, targets=[])
    )
    assert result["action"]["candidate_ids"] == [target["id"]]
    assert result["action"]["mode"] == "rewrite" and result["action"]["requires_human_review"]
    after = (await c.get(path)).json()
    rows = {row["id"]: row for row in after["candidates"]}
    assert rows[other["id"]] == other
    assert rows[target["id"]]["version"] == 2
    assert rows[target["id"]]["snapshot"] == {
        **target["snapshot"], "title": title, "last_edit": "rewrite"
    }
    selection = after["context"]["workbench_selection"]
    assert selection["version"] == 2
    assert [(r["ref"], r["version"], r["label"]) for r in selection["items"]] == [
        ("candidate:" + target["ref"], "2", title)
    ]
    assert (await c.get(f"/collections/{cid}/test-cases")).json() == []
