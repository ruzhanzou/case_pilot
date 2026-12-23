import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from casepilot_agent.codex_generation_phases import generate_with_phases
from casepilot_agent.codex_voice_generation import VOICE_SKILL_IDS
from test_codex_workflow import draft

from casepilot_api import codex_workbench_drafts as module


def build(monkeypatch, *, blocking):
    skills = SimpleNamespace(fingerprint="skills")
    monkeypatch.setattr(module.VoiceSkillBundle, "load", lambda _: skills)
    settings = SimpleNamespace(
        codex_voice_skill_root="/configured", codex_voice_phases_enabled=True,
        codex_app_server_command="codex", codex_app_server_model="model",
        codex_app_server_timeout_seconds=180,
    )
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="合成要求"),
        conversation=SimpleNamespace(context={}),
        reference_binding={"binding": 1}, authorize=lambda: None,
        current_payload=lambda: None,
    )

    class Server:
        def __init__(self, _command, **kwargs):
            assert kwargs["timeout"] < 180

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

    monkeypatch.setattr(module, "CodexAppServer", Server)
    drafts = module.CodexCaseDrafts(bridge, settings)
    scope = (uuid4(), 1)
    monkeypatch.setattr(drafts, "_scope", lambda: scope)

    def phased(_server, request, supplied_skills, **kwargs):
        assert request.prompt and supplied_skills is skills
        assert kwargs["goal"] == "生成草稿"
        assert kwargs["knowledge_hints"] is drafts.knowledge_hints
        assert kwargs["workbench_context"] == (drafts.pack["review"] if drafts.pack else {})
        result = module.validate_generation_output(
            {"cases": [draft("现场提醒")], "review_notes": []}, request,
        )
        result.cases[0].test_point_ids = ["TP-1"]
        return SimpleNamespace(
            drafts=result, usage=[],
            points=SimpleNamespace(points=[SimpleNamespace(
                model_dump=lambda **_: {"objective": "现场提醒", "evidence_ids": ["REQ-1"]},
            )]),
            review=SimpleNamespace(blocking=blocking, findings=["检查观察结果"], evidence_gap=None),
        )

    monkeypatch.setattr(module, "generate_with_phases", phased)
    return drafts


@pytest.mark.parametrize("blocking", [True, False])
def test_phase_tool_dispatch_respects_review(monkeypatch, blocking):
    drafts = build(monkeypatch, blocking=blocking)
    if not blocking:
        drafts.pack = {"goal": "提醒", "answers": [], "review": {"scope": "现场提醒"}}
    staged = []
    monkeypatch.setattr(
        drafts, "_stage_result",
        lambda result: staged.append(result) or {"status": "staged"},
    )
    tool = drafts.generation_tool()
    assert tool.name == "generate_case_drafts"
    outcome = tool.handler({"goal": "生成草稿"})
    assert drafts.phase_report["test_points"]["TP-1"]["objective"] == "现场提醒"
    if blocking:
        assert outcome["error_code"] == "codex_generation_review_blocked"
        assert not staged
    else:
        assert outcome["status"] == "staged"
        assert len(staged) == 1
    assert tool.handler({"goal": "生成草稿"})["error_code"] == "one_case_batch_per_turn"


def test_phase_receipt_exposes_only_the_objective_for_each_point(monkeypatch):
    drafts = build(monkeypatch, blocking=False)
    bridge = drafts.bridge
    bridge.account = SimpleNamespace(id=uuid4())
    saved = []
    bridge.db = SimpleNamespace(add=saved.append, flush=lambda: None, scalar=lambda _: None)
    bridge.reference_binding = {}
    bridge.conversation = SimpleNamespace(
        context={}, id=uuid4(), collection_id=drafts._scope()[0], space_id=uuid4(),
        account_id=bridge.account.id,
    )
    bridge.durable_run = SimpleNamespace(root_message_id=uuid4())
    assert drafts.generation_tool().handler({"goal": "生成草稿"})["status"] == "staged"
    assert drafts.snapshots[0]["test_point_ids"] == ["TP-1"]
    assert drafts.persist()["type"] == "test_design"
    receipt = saved[0].design["receipt"]
    assert receipt["phase_review"]["test_points"] == {"TP-1": {"objective": "现场提醒"}}
    assert drafts.phase_report["test_points"]["TP-1"]["evidence_ids"] == ["REQ-1"]


def test_phase_fill_gaps_links_by_test_point_when_both_model_calls_reorder(monkeypatch):
    drafts = build(monkeypatch, blocking=False)
    drafts.skills = module.VoiceSkillBundle(tuple((key, key) for key in VOICE_SKILL_IDS), "test")
    root = uuid4()
    report = {"id": str(uuid4()), "message_id": str(root), "points": [
        {"id": "G1", "point": "录音", "status": "missing", "reason": "缺少录音回放"},
        {"id": "G2", "point": "音乐", "status": "partial", "reason": "缺少外放"},
        {"id": "G3", "point": "现场", "status": "covered", "reason": "已有"},
        {"id": "G4", "point": "通话", "status": "missing", "reason": "缺少免提"},
    ]}
    drafts.bridge.durable_run = SimpleNamespace(root_message_id=root)
    drafts.bridge.payload.workbench_action = "fill_gaps"
    drafts.bridge.payload.coverage_report_id = report["id"]
    drafts.coverage.report = report
    monkeypatch.setattr(drafts.coverage, "validate", lambda _: None)
    monkeypatch.setattr(module, "duplicate_titles", lambda *args, **kwargs: [])
    monkeypatch.setattr(module, "generate_with_phases", generate_with_phases)
    outputs = [
        {"points": [{"gap_id": gap, "objective": title, "evidence_ids": ["REQ-1"]}
                    for gap, title in [("G4", "免提"), ("G1", "回放"), ("G2", "外放")]]},
        {"checks": ["三种声音来源不触发提醒"]},
        {"cases": [{**draft(title), "point_ids": [point]} for point, title in [
            ("TP-3", "外放"), ("TP-1", "免提"), ("TP-2", "回放"),
        ]], "review_notes": []},
        {"findings": [], "blocking": False, "evidence_gap": None},
    ]
    calls = []

    def turn(self, thread, text, *, output_schema, **kwargs):
        calls.append((thread, json.loads(text)))
        if len(calls) == 1:
            assert "gap_id" in output_schema["$defs"]["_GapPoint"]["required"]
        return SimpleNamespace(text=json.dumps(outputs[len(calls) - 1]))

    monkeypatch.setattr(module.CodexAppServer, "start_thread", lambda *a, **kw: str(uuid4()),
                        raising=False)
    monkeypatch.setattr(module.CodexAppServer, "run_turn", turn, raising=False)
    result = drafts.generation_tool().handler({"goal": "补充缺口", "gap_ids": ["G1", "G2", "G4"]})
    assert result["status"] == "staged"
    scope = calls[0][1]["source"]["coverage_gaps_not_evidence"]
    assert set(scope) == {"G1", "G2", "G4"} and scope["G2"]["reason"] == "缺少外放"
    assert calls[1][1]["source"]["coverage_gaps_not_evidence"] == scope
    assert "cases" not in calls[1][1] and calls[1][0] == calls[3][0] != calls[2][0]
    assert [(row["title"], row["coverage_gap"], row["coverage_point"])
            for row in drafts.snapshots] == [
        ("外放", "G2", "音乐"), ("免提", "G4", "通话"), ("回放", "G1", "录音"),
    ]
    assert all(row["coverage_report_id"] == report["id"] for row in drafts.snapshots)


@pytest.mark.parametrize("invalid", [" ", "测" * 401, None, ["TP-1"]])
def test_direct_tool_rejects_malformed_objectives(invalid):
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="测试发言"),
        conversation=SimpleNamespace(context={}, collection_id=uuid4()),
        authorize=lambda: None,
    )
    drafts = module.CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
    case = {**draft("静音"), "test_point": invalid}
    outcome = drafts.generation_tool().handler({"cases": [case], "review_notes": []})
    assert outcome["error_code"] == "generation_output_invalid"
    assert not drafts.snapshots


def test_schema_hints_exclude_values_and_arbitrary_field_names():
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="测试发言"),
        conversation=SimpleNamespace(context={}, collection_id=uuid4()),
        authorize=lambda: None,
    )
    drafts = module.CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
    case = {**draft("静音"), "priority": "private value", "private field": "extra"}
    outcome = drafts.stage({"cases": [case], "review_notes": []})
    assert outcome["error_code"] == "generation_output_invalid"
    assert "private" not in str(outcome)
    assert {"path": ["cases", 0, "priority"], "type": "enum"} in outcome["issues"]
    assert not drafts.snapshots


def test_long_setup_preserves_late_checks_and_oversize_drafts_get_accurate_limits():
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="测试发言"),
        conversation=SimpleNamespace(context={}, collection_id=uuid4()),
        authorize=lambda: None,
    )
    drafts = module.CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
    case = draft("静音")
    case["steps"] = [{"action": "准备", "expected": ""}] * 4 + case["steps"]
    drafts.record_asset_coverage({
        "tool": "query_assets", "receipt": {"id": "seen"},
        "result": {"cases": [{"ref": "asset:1", "version": 1, "snapshot": case}]},
    })
    assert drafts.observed_asset_coverage["asset:1"]["checks"] == ["无提醒"]
    case["steps"] = [case["steps"][-1]] * 101
    outcome = drafts.stage({"cases": [case]})
    assert outcome["error_code"] == "generation_output_invalid"
    assert "1–100 steps" in outcome["message"] and "50 preconditions" in outcome["message"]
    assert not drafts.snapshots


def test_feature_flag_rejects_missing_skill_root():
    settings = SimpleNamespace(codex_voice_skill_root="", codex_voice_phases_enabled=True)
    with pytest.raises(module.VoiceGenerationError, match="voice_phases_require_configured_skills"):
        module.CodexCaseDrafts(None, settings)
