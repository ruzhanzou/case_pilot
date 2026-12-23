import json
from types import SimpleNamespace

import pytest

from casepilot_agent.codex_generation_phases import generate_with_phases
from casepilot_agent.codex_voice_generation import (
    VOICE_SKILL_IDS,
    VoiceGenerationError,
    VoiceSkillBundle,
    build_generation_request,
)

CASE = {"point_ids": ["TP-1"], "title": "现场命中提醒", "module": "提醒", "case_type": "functional",
        "priority": "P1", "tags": [], "preconditions": [],
        "steps": [{"action": "现场说出主题", "expected": "收到一次提醒",
                   "evidence_ids": ["REQ-1"]}]}


class Server:
    def __init__(self, source_id="REQ-1"):
        self.source_id = source_id
        self.threads = 0
        self.calls = []
        self.instructions = []

    def start_thread(self, **kwargs):
        assert kwargs["ephemeral"] and kwargs["disable_environment"]
        assert not kwargs["dynamic_tools"]
        self.instructions.append(kwargs["developer_instructions"])
        self.threads += 1
        return str(self.threads)

    def run_turn(self, thread_id, text, *, output_schema, on_event):
        data = json.loads(text)
        self.calls.append((thread_id, data))
        total = 100 * sum(seen == thread_id for seen, _ in self.calls)
        on_event("thread/tokenUsage/updated", {"tokenUsage": {"total": {"totalTokens": total}}})

        responses = [
            {"facts": [{"fact": "现场命中提醒", "evidence_id": self.source_id}],
             "open_questions": []},
            {"points": [{"objective": "现场命中", "evidence_ids": ["REQ-1"]}]},
            {"checks": ["只允许现场提醒"]},
            {"cases": [CASE], "review_notes": []},
            {"findings": ["缺少外放负例"], "blocking": True},
            {"cases": [CASE], "review_notes": []},
            {"findings": ["仍缺外放负例"], "blocking": True},
        ]
        return SimpleNamespace(text=json.dumps(responses[len(self.calls) - 1]))


def test_project_name_is_data_in_every_independent_design_thread():
    server = Server()
    project = "Fixture App"
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    generate_with_phases(
        server, build_generation_request("主题命中时提醒"), skills, internal_project=project,
    )
    for index, instruction in enumerate(server.instructions, start=1):
        assert "public namesakes" in instruction and project not in instruction
        first = next(data for thread, data in server.calls if thread == str(index))
        assert first["internal_project"] == project


def test_independent_checklist_is_blind_and_usage_measured():
    server = Server()
    request = build_generation_request("现场主题命中时发出提醒")
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(server, request, skills)
    assert server.threads == 4
    ids = [thread for thread, _ in server.calls]
    assert ids == ["1", "2", "3", "4", "3"]
    assert "cases" not in server.calls[2][1]
    assert server.calls[-1][1]["cases"]["cases"][0] == CASE
    assert [row.phase for row in result.usage] == [
        "context", "points", "review_checklist", "cases", "review",
    ]
    assert all(row.elapsed_ms >= 0 and row.input_bytes > 0 and row.output_bytes > 0
               for row in result.usage)
    assert [row.reported_tokens for row in result.usage] == [100] * 5
    assert result.review.blocking and not result.drafts.grounding_verified
    assert len(result.drafts.cases) == 1
    assert result.drafts.cases[0].test_point_ids == ["TP-1"]
    assert "context" not in server.calls[3][1]


def test_unrecognized_context_evidence_stops_the_pipeline():
    server = Server(source_id="FAKE")
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    with pytest.raises(VoiceGenerationError, match="generation_unknown_evidence"):
        generate_with_phases(server, build_generation_request("已确认需求"), skills)
    assert len(server.calls) == 1


def test_review_sees_late_expectations_and_keeps_their_original_evidence(monkeypatch):
    steps = [
        {"action": action, "expected": "", "evidence_ids": []}
        for action in ("打开录音", "选择主题", "开启提醒", "开始记录")
    ] + CASE["steps"]
    monkeypatch.setitem(CASE, "steps", steps)
    server = Server()
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(server, build_generation_request("命中主题时提醒"), skills)
    assert server.calls[-1][1]["cases"]["cases"][0]["steps"] == steps
    assert len(result.drafts.cases[0].steps) == 5
    assert result.drafts.step_evidence_ids == (((), (), (), (), ("REQ-1",)),)
    assert result.review.blocking


def test_voice_methods_reach_design_writer_and_blind_reviewer_only():
    server = Server()
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    generate_with_phases(server, build_generation_request("VoiceAI 现场语音提醒"), skills)
    assert ["首个可听声音" in s for s in server.instructions] == [False, True, True, True]
    assert "cases" not in server.calls[2][1]


def test_no_supported_points_returns_blocker_without_writer_or_review_calls():
    class NoPoints(Server):
        def run_turn(self, thread_id, text, **kwargs):
            self.calls.append(json.loads(text))
            return SimpleNamespace(text='{"points":[]}')

    server = NoPoints()
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(
        server, build_generation_request("语音提醒"), skills, workbench_context={},
        allow_rework=True,
    )
    assert len(server.calls) == server.threads == 1
    assert not result.drafts.cases and result.review.blocking
    assert result.review.findings and [u.phase for u in result.usage] == ["points"]


def test_unlinked_point_is_a_visible_gap_even_if_the_reviewer_misses_it():
    class Incomplete(Server):
        def run_turn(self, thread_id, text, **kwargs):
            response = super().run_turn(thread_id, text, **kwargs)
            if len(self.calls) == 2:
                points = json.loads(response.text)["points"]
                points.append({"objective": "外放重播", "evidence_ids": ["REQ-1"]})
                return SimpleNamespace(text=json.dumps({"points": points}))
            if len(self.calls) == 5:
                return SimpleNamespace(text='{"findings":[],"blocking":false}')
            return response

    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(Incomplete(), build_generation_request("现场和外放"), skills)
    assert not result.review.blocking
    assert "TP-2 外放重播" in result.drafts.review_notes[0]


def test_case_cannot_link_unissued_point(monkeypatch):
    monkeypatch.setitem(CASE, "point_ids", ["TP-99"])
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    with pytest.raises(VoiceGenerationError, match="generation_phase_unknown_test_point"):
        generate_with_phases(Server(), build_generation_request("已确认需求"), skills)


@pytest.mark.parametrize(("gaps", "links", "error"), [
    (["G1"], [], "missing_or_invalid_gap_ids"),
    (["G1", "G1"], [], "missing_or_invalid_gap_ids"),
    (["G1", "G3"], [], "missing_or_invalid_gap_ids"),
    (["G1", "G2"], [["TP-1"]], "one_gap_id_per_case_required"),
    (["G1", "G2"], [["TP-1"], ["TP-1"]], "one_gap_id_per_case_required"),
    (["G1", "G2"], [["TP-1", "TP-2"]], "one_gap_id_per_case_required"),
    (["G1", "G2"], [["TP-1", "TP-1"], ["TP-2"]], "one_gap_id_per_case_required"),
])
def test_gap_generation_rejects_missing_duplicate_or_ambiguous_links(gaps, links, error):
    class GapServer(Server):
        def run_turn(self, thread_id, text, **kwargs):
            outputs = [
                {"points": [{"objective": "目标", "gap_id": gap, "evidence_ids": ["REQ-1"]}
                            for gap in gaps]},
                {"checks": ["范围"]},
                {"cases": [{**CASE, "point_ids": ids} for ids in links], "review_notes": []},
            ]
            return SimpleNamespace(text=json.dumps(outputs[int(thread_id) - 1]))

    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    with pytest.raises(VoiceGenerationError, match=error):
        generate_with_phases(
            GapServer(), build_generation_request("补充缺口"), skills, workbench_context={},
            coverage_gaps={"G1": {"point": "现场"}, "G2": {"point": "对照"}},
        )


def test_one_bounded_rework_keeps_the_review_veto():
    server = Server()
    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(
        server, build_generation_request("现场主题和外放负例"), skills, allow_rework=True,
    )
    assert result.review.blocking
    assert result.prior_review_findings == ("缺少外放负例",)
    assert [row.phase for row in result.usage][-2:] == ["cases_rework", "review_rework"]
    assert server.calls[5][0] != server.calls[3][0]
    assert server.calls[6][0] == server.calls[2][0]


@pytest.mark.parametrize("found", [True, False])
@pytest.mark.parametrize("workbench_context", [None, {}, {"scope": "提醒", "constraints": []}])
@pytest.mark.parametrize("fill_gaps", [False, True])
def test_one_evidence_repair_rewrites_only_affected_cases(found, workbench_context, fill_gaps):
    from casepilot_agent.contracts import SourceRef

    repaired = {**CASE, "steps": [{
        "action": "现场说出主题", "expected": "需要记录一次 marker-7", "evidence_ids": ["E-rule"],
    }]}
    stable = {**CASE, "point_ids": ["TP-2"], "title": "正常对照不变"}
    outputs = [
        {"facts": [{"fact": "现场命中提醒", "evidence_id": "REQ-1"}], "open_questions": []},
        {"points": [{"objective": "现场命中", "evidence_ids": ["REQ-1"]},
                    {"objective": "正常对照", "evidence_ids": ["REQ-1"]}]},
        {"checks": ["核对提醒与正常对照"]},
        {"cases": [CASE, stable], "review_notes": []},
        {"findings": ["缺少 marker 规范证据"], "blocking": True,
         "evidence_gap": {"query": "marker-7", "point_id": "TP-1"}},
        {"facts": [{"fact": "需要记录一次 marker-7", "evidence_id": "E-rule"}],
         "open_questions": []},
        {"objective": "现场命中时写入 marker", "evidence_ids": ["E-rule"]},
        {"cases": [repaired], "review_notes": []},
        {"findings": [], "blocking": False, "evidence_gap": None},
    ]
    gaps = None
    if fill_gaps:
        gaps = {"G2": {"point": "正常对照"}, "G7": {"point": "现场提醒"}}
        outputs[1]["points"][0]["gap_id"] = "G7"
        outputs[1]["points"][1]["gap_id"] = "G2"
    calls = []
    if workbench_context is not None:
        del outputs[5]  # No context-builder repair for workbench requests.
        del outputs[0]  # Start directly at the point designer.

    class EvidenceServer(Server):
        def run_turn(self, thread_id, text, **kwargs):
            calls.append((thread_id, json.loads(text)))
            return SimpleNamespace(text=json.dumps(outputs[len(calls) - 1]))

    base = build_generation_request("现场主题及正常对照")
    queries = []

    def refresh(query):
        queries.append(query)
        if not found:
            return base
        return build_generation_request(
            "现场主题及正常对照",
            evidence={"E-rule": SourceRef(label="产品规范", excerpt="需要记录一次 marker-7")},
        )

    skills = VoiceSkillBundle(tuple((name, name) for name in VOICE_SKILL_IDS), "test")
    result = generate_with_phases(
        EvidenceServer(), base, skills, allow_rework=True, refresh_evidence=refresh,
        workbench_context=workbench_context, coverage_gaps=gaps,
    )
    assert queries == ["marker-7"]
    if workbench_context is not None:
        assert result.context is None
        assert all(not use.phase.startswith("context") for use in result.usage)
        point_input = calls[0][1]
        assert point_input["source"]["requirement"] == "现场主题及正常对照"
        assert point_input.get("context_guidance_not_evidence") == (workbench_context or None)
    if not found:
        assert result.review.blocking
        assert len(calls) == (5 if workbench_context is None else 4)
    else:
        assert not result.review.blocking
        assert len(calls) == (9 if workbench_context is None else 7)
        assert list(calls[-2][1]["points"]) == ["TP-1"]
        assert calls[-2][1]["max_cases"] == (1 if fill_gaps else base.max_cases - 1)
        if fill_gaps:
            assert calls[-2][1]["coverage_gaps_not_evidence"] == {"G7": gaps["G7"]}
            assert calls[-1][1]["points"]["TP-1"]["gap_id"] == "G7"
            assert [point.gap_id for point in result.points.points] == ["G7", "G2"]
            # The unchanged case now precedes the repaired case.
            assert [case.test_point_ids for case in result.drafts.cases] == [["TP-2"], ["TP-1"]]
        assert calls[-1][1]["cases"]["cases"][0] == stable
        assert calls[-1][1]["new_authorized_evidence"][0]["id"] == "E-rule"
        assert set(tuple(ids) for case in result.drafts.step_evidence_ids for ids in case) == {
            ("E-rule",), ("REQ-1",),
        }
