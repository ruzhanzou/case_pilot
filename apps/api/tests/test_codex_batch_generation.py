"""Whole-batch checks for the local Codex writers, without external model use."""
import json
import re
from threading import Barrier
from types import SimpleNamespace

import pytest
from casepilot_agent.contracts import NEW_CASE_WRITING_INSTRUCTION
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_workbench_acceptance import ScriptedCodex
from test_codex_workflow import draft

from casepilot_api import codex_workbench_entry as entry
from casepilot_api import codex_workbench_runtime as runtime
from casepilot_api.codex_batch_generation import Assignment, assignments
from casepilot_api.config import get_settings


def spec(n):
    return "\n".join(f"T{i:02} 选择第{i}行，显示第{i}行内容。" for i in range(1, n + 1))


@pytest.mark.parametrize("count", range(10, 21))
def test_partitions_are_bounded_and_disjoint(count):
    parts = assignments(spec(count), count)
    assert len(parts) <= 4
    assert all(1 <= part.count <= 5 for part in parts)
    assert [v for part in parts for v in part.labels] == [
        f"T{i:02}" for i in range(1, count + 1)
    ]


@pytest.mark.parametrize("text", [spec(9), spec(11), spec(9)+"\nT01 重复", "数量 2 改 0 后提交"])
def test_unclear_partitions_use_one_writer(text):
    assert assignments(text, 10) == [Assignment(10)]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", [
    "valid", "unpaired", "format", "missing", "resume", "blocked", "duplicate",
])
async def test_direct_batch_atomicity(sandbox, monkeypatch, mode):  # noqa: F811
    client, post, cid, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "codex_voice_skill_root", "")
    monkeypatch.setattr(get_settings(), "codex_batch_reasoning_effort", "low")
    gate = Barrier(2, timeout=10)
    attempts = []

    class Writer(ScriptedCodex):
        def start_thread(self, **kw):
            assert NEW_CASE_WRITING_INSTRUCTION in kw["developer_instructions"]
            assert kw["config"] == {"model_reasoning_effort": "low"}
            assert not kw["dynamic_tools"] and kw["disable_environment"] and kw["ephemeral"]
            self.labels = re.findall(r"T\d\d", kw["developer_instructions"])
            assert len(self.labels) == 5
            self.called = False
            gate.wait()
            return self.labels[0]

        def run_turn(self, thread_id, text, *, on_event, output_schema):
            attempts.append(thread_id)
            repairing = self.called and mode in {"missing", "resume"}
            assert output_schema["properties"]["cases"]["maxItems"] == (1 if repairing else 5)
            assert "gap_ids" not in output_schema["properties"]
            fields = output_schema["$defs"]["_Step"]["properties"]
            assert output_schema["$defs"]["_Case"]["properties"]["steps"]["maxItems"] == 100
            assert fields["action"].get("minLength", 0) == 0
            assert fields["expected"].get("minLength", 0) == 0
            assert fields["evidence_ids"].get("minItems", 0) == 0
            if not self.called:
                assert json.loads(text)["requirement"] == spec(10)
            on_event("thread/tokenUsage/updated", {"tokenUsage": {"total": {"outputTokens": 5}}})
            cases = []
            for label in self.labels:
                row = {**draft(label), "test_point": "点击后显示对应行"}
                if mode == "duplicate":
                    row["steps"][0]["action"] = "选择同一行"
                cases.append(row)
            if mode == "unpaired":
                first = cases[0]
                del first["tags"], first["preconditions"]
                first["priority"] = " p1 "
                first["steps"] = [
                    {"action": "打开列表"},
                    {"action": "定位目标行"},
                    {"action": "核对行号"},
                    {"action": "选择第" + thread_id[1:] + "行"},
                    {"expected": "显示所选行内容", "evidence_ids": ["REQ-1"]},
                ]
                return SimpleNamespace(text=json.dumps({"cases": cases}))
            if thread_id == "T06":
                if mode == "format" and not self.called:
                    self.called = True
                    return SimpleNamespace(text="not json")
                if repairing:
                    assert "T08" in text
                    cases = [cases[2]] if mode == "resume" else []
                elif mode in {"missing", "resume"}:
                    self.called = True
                    cases.pop(2)
                    cases[0]["priority"] = "P0"
                if mode == "blocked":
                    return SimpleNamespace(
                        text=json.dumps({"cases": [], "review_notes": ["缺依据"]})
                    )
            return SimpleNamespace(text=json.dumps({"cases": cases, "review_notes": []}))

    monkeypatch.setattr(entry, "run_codex_workbench",
                        lambda **kw: runtime.run_codex_workbench(make_server=Writer, **kw))
    path = f"/conversations/{wid}"
    turn = await post(path + "/messages", {
        "content": spec(10), "workbench_action": "generate", "requested_case_count": 10,
    })
    state = (await client.get(path)).json()
    msg = turn["assistant_message"]
    assert (await client.get(f"/collections/{cid}/test-cases")).json() == []
    assert attempts.count("T01") == 1
    assert attempts.count("T06") == (2 if mode in {"format", "missing", "resume"} else 1)
    if mode in {"valid", "unpaired", "format", "resume"}:
        assert turn["action"]["candidate_count"] == 10
        assert [r["snapshot"]["title"] for r in state["candidates"]] == [
            f"T{i:02}" for i in range(1, 11)
        ]
        completion = msg["metadata"]["workbench_agent"]["completion"]
        assert [g["count"] for g in completion["codex_batch_groups"]] == [5, 5]
        assert completion["codex_reported_usage"]["outputTokens"] == 10
        if mode == "resume":
            assert state["candidates"][5]["snapshot"]["priority"] == "P0"
            assert completion["codex_batch_groups"][1]["repair_positions"] == [3]
        if mode == "unpaired":
            snapshot = state["candidates"][0]["snapshot"]
            assert snapshot["steps"] == [
                {"action": "打开列表", "expected": ""},
                {"action": "定位目标行", "expected": ""},
                {"action": "核对行号", "expected": ""},
                {"action": "选择第01行", "expected": ""},
                {"action": "", "expected": "显示所选行内容"},
            ]
            assert snapshot["step_evidence_ids"] == [[], [], [], [], ["REQ-1"]]
            assert snapshot["priority"] == "P1" and snapshot["tags"] == []
    else:
        assert not state["candidates"]
        if mode == "missing":
            assert "指定新增 10 条" in msg["content"]
            assert "第 2 组应生成 5 条，实际返回 4 条，整批未保存" in msg["content"]
        if mode == "duplicate":
            assert "第1条与第2条" in msg["content"]
        if mode == "blocked":
            assert "缺依据" in msg["content"]


@pytest.mark.parametrize("labels", [("T01", "T01"), ("T01", "T030"), ("T01", "无编号")])
def test_short_batch_with_uncertain_positions_requires_full_group_retry(labels):
    from casepilot_api.codex_batch_generation import _CountMismatch, _parse

    raw = json.dumps({"cases": [draft(label) for label in labels]})
    with pytest.raises(_CountMismatch):
        _parse(raw, Assignment(3, ("T01", "T02", "T03")), repair_missing=True)


def test_structured_reference_echo_is_not_a_visible_assertion():
    from casepilot_api.codex_batch_generation import _parse

    single = Assignment(1)
    row = {**draft("点击"), "test_point": "账户状态"}
    row["steps"][0]["expected"] = '返回列表。["REQ-1"]'
    raw = json.dumps({"cases": [row], "review_notes": []})
    step = _parse(raw, single)["cases"][0]["steps"][0]
    assert step == {"action": "点击", "expected": "返回列表。", "evidence_ids": ["REQ-1"]}
    literal = _parse(raw, single, '显示 ["REQ-1"]')["cases"][0]["steps"][0]
    assert literal["expected"] == row["steps"][0]["expected"]
    row["steps"][0]["expected"] = '["REQ-1"]'
    with pytest.raises(ValueError, match="缺少预期"):
        _parse(json.dumps({"cases": [row], "review_notes": []}), single)


@pytest.mark.parametrize(("ids", "code"), [
    ([], "generation_expected_evidence_mismatch"),
    (["UNKNOWN"], "generation_unknown_evidence"),
])
def test_independent_checkpoint_requires_a_known_source(ids, code):
    from casepilot_api.codex_batch_generation import _parse

    row = {**draft("回放录音"), "test_point": "播放后无提醒", "steps": [
        {"action": "播放录音"}, {"expected": "无提醒", "evidence_ids": ids},
    ]}
    with pytest.raises(ValueError, match=code):
        _parse(json.dumps({"cases": [row]}), Assignment(1))


@pytest.mark.parametrize("changes", [
    {"use_space_knowledge": True}, {"source_operation_id": "active"},
    {"targets": ["selection"]}, {"document_ids": ["attachment"]},
    {"target_scope": "selected"}, {"workbench_action": "reference_excel"},
    {"workbench_action": "reference"}, {"requested_case_count": 9},
])
def test_richer_scopes_keep_the_tool_loop(changes):
    from casepilot_api.codex_batch_generation import direct_batch
    from casepilot_api.schemas import ConversationMessageCreate

    payload = ConversationMessageCreate(
        content=spec(10), workbench_action="generate", requested_case_count=10,
    ).model_copy(update=changes)
    drafts = SimpleNamespace(phased=False, skills=None, pack=None)
    assert direct_batch(None, payload, drafts, [], None) is None


def test_cancelled_batch_never_calls_the_staging_tool():
    from casepilot_api.codex_batch_generation import generate_batch
    from casepilot_api.workbench_agent import AgentProviderError

    class Writer(ScriptedCodex):
        def start_thread(self, **kwargs):
            return "thread"

        def run_turn(self, *args, **kwargs):
            case = {**draft("操作"), "test_point": "验证结果"}
            return SimpleNamespace(text=json.dumps({"cases": [case], "review_notes": []}))

    def cancel():
        raise AgentProviderError("agent_cancelled")

    with pytest.raises(AgentProviderError) as error:
        generate_batch(
            parts=[Assignment(1)], text="测试", schema={
                "properties": {"cases": {}},
                "$defs": {"_Step": {"properties": {"action": {}, "expected": {},
                                                  "evidence_ids": {}}}},
            },
            instructions="", make_server=Writer, command="fake", model="test", directory=None,
            env={}, timeout=5, invoke=lambda _: pytest.fail("cancelled batch staged"),
            event=lambda *a, **k: None, check_cancelled=cancel, usage={}, stats=[], effort="",
        )
    assert error.value.code == "agent_cancelled"


@pytest.mark.asyncio
@pytest.mark.parametrize("repair_valid", [True, False])
async def test_batch_repairs_invalid_rows(sandbox, monkeypatch, repair_valid):  # noqa: F811
    client, post, cid, _, wid = sandbox
    monkeypatch.setattr(get_settings(), "codex_voice_skill_root", "")
    names = ("起床 早餐 通勤 打卡 晨会 喝水 服药 散步 午餐 午休 "
             "阅读 取件 缴费 复诊 锻炼 晚餐 遛狗 洗衣 备份 就寝")
    titles = [f"关闭{name}提醒" for name in names.split()]
    requirement = "逐项关闭以下提醒，每次确认无提醒。" + "、".join(titles)
    threads, limits = [], []

    class Writer(ScriptedCodex):
        def start_thread(self, **kwargs):
            threads.append("writer")
            return "writer"

        def run_turn(self, thread_id, text, *, on_event, output_schema):
            assert thread_id == "writer"
            limits.append(output_schema["properties"]["cases"]["maxItems"])
            first = len(limits) == 1
            requested = titles if first else (titles[2], titles[16])
            cases = [{**draft(t), "test_point": t + "后无提醒"} for t in requested]
            if first:
                assert json.loads(text)["requirement"] == requirement
                cases[2]["priority"] = "P9"
                del cases[16]["module"]
            else:
                cases[0]["priority"] = "P0" if repair_valid else "P9"
                cases[1]["module"] = "定时提醒"
            return SimpleNamespace(text=json.dumps({"cases": cases, "review_notes": []}))

    monkeypatch.setattr(entry, "run_codex_workbench",
                        lambda **kw: runtime.run_codex_workbench(make_server=Writer, **kw))
    path = f"/conversations/{wid}"
    turn = await post(path + "/messages", {
        "content": requirement, "workbench_action": "generate", "requested_case_count": 20,
    })
    assert threads == ["writer"]
    assert limits == [20, 2]
    agent = turn["assistant_message"]["metadata"]["workbench_agent"]
    stages = [e for e in agent["events"] if e["type"] == "tool_started"
              and e["tool"] == "stage_case_drafts"]
    assert len(stages) == (1 if repair_valid else 0)
    rows = (await client.get(path)).json()["candidates"]
    assert (await client.get(f"/collections/{cid}/test-cases")).json() == []
    if not repair_valid:
        assert not rows
        return
    assert turn["action"]["candidate_count"] == 20
    snapshots = [row["snapshot"] for row in rows]
    assert [s["title"] for s in snapshots] == titles
    assert snapshots[2]["priority"] == "P0"
    assert snapshots[16]["module"] == "定时提醒"
