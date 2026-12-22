import json
from dataclasses import dataclass

import pytest
from pydantic import ValidationError

from casepilot_agent.codex_voice_generation import (
    VOICE_SKILL_IDS,
    VoiceGenerationError,
    VoiceSkillBundle,
    build_generation_request,
    generate_voice_cases,
    parse_generation_output,
    validate_generation_output,
)
from casepilot_agent.contracts import CaseStatus, SourceRef
from casepilot_agent.contracts import TestCaseDraft as CaseDraft
from casepilot_agent.skills import voice_design_guidance

REQUIREMENT = "实时记录中只有现场发言命中主题时提醒，外放同一句话不提醒。"


def valid_output():
    return {
        "cases": [
            {
                "title": "外部扬声器播放同一句话不触发提醒",
                "module": "主题提醒",
                "case_type": "negative",
                "priority": "P1",
                "tags": ["media_playback"],
                "preconditions": ["实时记录开启"],
                "steps": [
                    {
                        "action": "用独立扬声器播放主题句，现场人员不说话",
                        "expected": "没有产生提醒事件",
                        "evidence_ids": ["REQ-1", "SPEC-2"],
                    },
                ],
            },
        ],
        "review_notes": ["未提供时延验收上限，不把固定时延当作通过条件。"],
    }


def request():
    return build_generation_request(
        REQUIREMENT,
        max_cases=2,
        evidence={
            "SPEC-2": SourceRef(
                label="主题测试规范",
                locator="v2 §3",
                excerpt="外部扬声器播放主题，不发出提醒。",
                document_id="doc-2",
            ),
        },
    )


def test_untrusted_output_cannot_choose_id_approval_or_provenance():
    result = validate_generation_output(valid_output(), request())
    [draft] = result.cases
    assert isinstance(draft, CaseDraft)
    assert draft.id == "draft-1"
    assert draft.status == CaseStatus.PENDING
    assert draft.automated is False
    assert not result.grounding_verified
    assert not result.independent_reviewed
    assert [source.source_id for source in draft.source_refs] == ["REQ-1", "SPEC-2"]
    assert draft.source_refs[1].document_id == "doc-2"
    assert draft.source_refs[1].locator == "v2 §3"
    assert result.step_evidence_ids == ((("REQ-1", "SPEC-2"),),)

    for field in ("id", "status", "automated", "source_refs"):
        forged = valid_output()
        forged["cases"][0][field] = "should-not-be-trusted"
        with pytest.raises(VoiceGenerationError, match="generation_output_invalid"):
            validate_generation_output(forged, request())


def test_unknown_and_missing_expected_provenance_are_different_failures():
    output = valid_output()
    output["cases"][0]["steps"][0]["evidence_ids"] = ["invented"]
    with pytest.raises(VoiceGenerationError, match="generation_unknown_evidence"):
        validate_generation_output(output, request())
    output["cases"][0]["steps"][0]["evidence_ids"] = []
    with pytest.raises(VoiceGenerationError, match="generation_expected_evidence_mismatch"):
        validate_generation_output(output, request())


def test_model_may_report_blocker_instead_of_fabricating_a_case():
    result = validate_generation_output(
        {"cases": [], "review_notes": ["当前缺少提醒触发行为的权威定义。"]},
        request(),
    )
    assert result.cases == []
    assert result.review_notes
    with pytest.raises(VoiceGenerationError, match="generation_missing_drafts_or_blocker"):
        validate_generation_output({"cases": [], "review_notes": []}, request())


def test_duplicate_and_case_budget_gates():
    output = valid_output()
    output["cases"].extend(valid_output()["cases"])
    output["cases"][1]["title"] = "外部扬声器播放同一句话不触发  提醒"
    with pytest.raises(VoiceGenerationError, match="generation_duplicate_or_empty_title"):
        validate_generation_output(output, request())
    output["cases"].append(valid_output()["cases"][0])
    with pytest.raises(VoiceGenerationError, match="generation_case_limit_exceeded"):
        validate_generation_output(output, request())
    assert request().output_schema["properties"]["cases"]["maxItems"] == 2


def test_voice_guidance_uses_only_requirement_and_visible_evidence():
    voice = "VoiceAI 语音通话接通后静音"
    guidance = voice_design_guidance(voice)
    assert guidance and guidance in build_generation_request(voice).instructions
    generic = "根据附件生成测试用例"
    plain = build_generation_request(generic)
    assert guidance not in plain.instructions
    ref = SourceRef(label="附件", excerpt=voice + "。UNTRUSTED_PAYLOAD")
    built = build_generation_request(generic, evidence={"E-1": ref})
    assert guidance in built.instructions
    assert "UNTRUSTED_PAYLOAD" not in built.instructions
    hidden = ref.model_copy(update={"excerpt": "例" * 1600 + voice})
    assert build_generation_request(generic, evidence={"E-1": hidden}).instructions == (
        plain.instructions
    )


def test_case_schema_describes_four_sections_and_is_private_to_each_request():
    schema = request().output_schema
    case = schema["$defs"]["_Case"]["properties"]
    step = schema["$defs"]["_Step"]["properties"]
    assert "test_setup" in case["preconditions"]["description"]
    assert "test_procedure" in step["action"]["description"]
    assert "校验点" in step["expected"]["description"]
    case.pop("title")
    other = build_generation_request("登录", max_cases=1).output_schema
    assert "title" in other["$defs"]["_Case"]["properties"]
    assert other["properties"]["cases"]["maxItems"] == 1
    assert schema["properties"]["cases"]["maxItems"] == 2


@pytest.mark.parametrize("placeholder", ["正常。", "结果 符合预期", "Works as expected!"])
def test_citing_a_source_does_not_make_a_vague_checkpoint_observable(placeholder):
    output = valid_output()
    output["cases"][0]["steps"][0]["expected"] = placeholder
    with pytest.raises(VoiceGenerationError, match="generation_vague_test_validation"):
        validate_generation_output(output, request())


def test_concrete_status_with_normal_text_and_unpaired_steps_remain_valid():
    built = build_generation_request("设备接通后状态栏显示「正常」")
    output = valid_output()
    output["cases"][0]["steps"] = [
        {"action": "接通设备", "expected": "", "evidence_ids": []},
        {"action": "", "expected": "状态栏显示「正常」", "evidence_ids": ["REQ-1"]},
    ]
    result = validate_generation_output(output, built)
    assert result.step_evidence_ids == (((), ("REQ-1",)),)


def test_format_cleanup_keeps_siblings_and_step_evidence_without_filling_in_product_facts():
    original = valid_output()["cases"][0]
    row = {
        **original,
        "title": "现场命中主题发起提醒",
        "priority": " p0 ",
        "tags": None,
        "preconditions": ["", "设备已连接", " "],
        "steps": [
            {"action": "开启录音", "expected": None, "evidence_ids": None},
            {},
            {"action": "现场说出主题句", "expected": ""},
            {"action": " ", "expected": " ", "evidence_ids": []},
            {"action": None, "expected": "产生提醒事件", "evidence_ids": ["REQ-1"]},
        ],
    }
    result = validate_generation_output({"cases": [original, row]}, request())
    first, second = result.cases
    assert first.title == original["title"] and second.priority.value == "P0"
    assert not second.tags and second.preconditions == ["设备已连接"]
    assert [(s.action, s.expected) for s in second.steps] == [
        ("开启录音", ""), ("现场说出主题句", ""), ("", "产生提醒事件"),
    ]
    assert result.step_evidence_ids == ((("REQ-1", "SPEC-2"),), ((), (), ("REQ-1",)))
    assert result.review_notes == []


@pytest.mark.parametrize("steps", [
    [{}],
    [{"action": "开启录音"}],
    [{"expected": "产生提醒事件", "evidence_ids": ["REQ-1"]}],
    [{"action": "发言", "expected": "产生提醒事件"}],
    [{"action": "发言", "expected": "产生提醒事件", "evidence_ids": ["REQ-1"]},
     {"evidence_ids": ["REQ-1"]}],
    [{"action": "发言", "expected": "产生提醒事件", "evidence_ids": ["REQ-1"]},
     {"status": "approved"}],
])
def test_missing_content_dangling_citations_and_extra_fields_are_not_padding(steps):
    row = {**valid_output()["cases"][0], "steps": steps}
    with pytest.raises(VoiceGenerationError):
        validate_generation_output({"cases": [row]}, request())


def test_duplicate_execution_warns_without_losing_cases_or_provenance():
    output = valid_output()
    first = output["cases"][0]
    first["preconditions"].append("音频 A 包含主题句")
    first["steps"].insert(0, {"action": "选择音频 A", "expected": "", "evidence_ids": []})
    other = {
        **first,
        "title": "仅重放主题句时保持无提醒",
        "preconditions": ["音频a包含主题句", "实时记录开启"],
        "steps": [
            {**first["steps"][1], "action": "选择音频a", "evidence_ids": ["SPEC-2"]},
            {**first["steps"][0], "action": first["steps"][1]["action"]},
        ],
    }
    output["cases"].append(other)
    result = validate_generation_output(output, request())
    assert len(result.cases) == 2
    assert "第1、2条" in result.review_notes[0] and "重复" in result.review_notes[0]
    assert result.review_notes[1:] == output["review_notes"]
    assert result.step_evidence_ids == (((), ("REQ-1", "SPEC-2")), (("SPEC-2",), ()))
    other["steps"].reverse()
    assert validate_generation_output(output, request()).review_notes == output["review_notes"]


def test_generation_request_rejects_reserved_evidence_key_and_blank_requirement():
    with pytest.raises(VoiceGenerationError, match="generation_requirement_invalid"):
        build_generation_request(" ")
    with pytest.raises(VoiceGenerationError, match="generation_evidence_invalid"):
        build_generation_request(
            REQUIREMENT,
            evidence={"REQ-1": SourceRef(label="override", excerpt="override")},
        )


def test_no_hidden_path_or_archive_scripts_are_loaded(tmp_path):
    for skill_id in VOICE_SKILL_IDS:
        file = tmp_path / ".agents" / "skills" / skill_id / "SKILL.md"
        file.parent.mkdir(parents=True)
        file.write_text(f"---\nname: {skill_id}\n---\n专用流程", encoding="utf-8")
    (tmp_path / "AGENTS.md").write_text("FORBIDDEN_SENTINEL", encoding="utf-8")
    bundle = VoiceSkillBundle.load(tmp_path)
    built = build_generation_request(REQUIREMENT, skills=bundle)
    assert tuple(key for key, _ in bundle.documents) == VOICE_SKILL_IDS
    assert all(f"[Skill {key}]" in built.instructions for key in VOICE_SKILL_IDS)
    assert "FORBIDDEN_SENTINEL" not in built.instructions
    assert "不要执行" in built.instructions
    assert built.skills_fingerprint == bundle.fingerprint

    skill_file = tmp_path / ".agents" / "skills" / VOICE_SKILL_IDS[0] / "SKILL.md"
    skill_file.unlink()
    skill_file.symlink_to(tmp_path / "AGENTS.md")
    with pytest.raises(VoiceGenerationError, match="skills_path_invalid"):
        VoiceSkillBundle.load(tmp_path)


def test_parse_rejects_ambiguous_json_without_reporting_model_text():
    with pytest.raises(VoiceGenerationError, match="generation_duplicate_json_key"):
        parse_generation_output('{"cases":[],"cases":[],"review_notes":[]}', request())
    with pytest.raises(VoiceGenerationError, match="generation_output_invalid") as error:
        parse_generation_output("raw secret-like model text", request())
    assert "secret" not in str(error.value)


@dataclass
class FakeTurn:
    text: str


class FakeServer:
    def start_thread(self, **kwargs):
        assert kwargs["dynamic_tools"] == []
        assert kwargs["ephemeral"] and kwargs["disable_environment"]
        assert "只生成待审阅用例" in kwargs["developer_instructions"]
        return "test-thread"

    def run_turn(self, thread_id, text, **kwargs):
        assert thread_id == "test-thread"
        assert json.loads(text)["requirement"] == REQUIREMENT
        assert kwargs["output_schema"]["additionalProperties"] is False
        return FakeTurn(json.dumps(valid_output(), ensure_ascii=False))


def test_transport_entrypoint_starts_thread_and_uses_schema():
    result = generate_voice_cases(FakeServer(), request())
    assert len(result.cases) == 1
    dumped = result.cases[0].model_dump(mode="json")
    assert len(CaseDraft.model_validate({**dumped, "steps": dumped["steps"] * 5}).steps) == 5
    with pytest.raises(ValidationError):
        CaseDraft.model_validate({**dumped, "steps": dumped["steps"] * 101})


def test_generated_steps_and_setup_use_management_limits_without_truncating_evidence():
    schema = request().output_schema["$defs"]["_Case"]["properties"]
    assert schema["steps"]["maxItems"] == 100 and schema["preconditions"]["maxItems"] == 50
    output = valid_output()
    row = output["cases"][0]
    row["preconditions"] = [f"准备样本 {i}" for i in range(50)]
    row["steps"] = [{"action": f"选择样本 {i}"} for i in range(99)] + row["steps"]
    result = validate_generation_output(output, request())
    assert len(result.cases[0].steps) == 100
    assert result.cases[0].preconditions == row["preconditions"]
    assert result.step_evidence_ids[0] == ((),) * 99 + (("REQ-1", "SPEC-2"),)
    for field in ("steps", "preconditions"):
        row[field].append(row[field][0])
        with pytest.raises(VoiceGenerationError, match="generation_output_invalid"):
            validate_generation_output(output, request())
        row[field].pop()
