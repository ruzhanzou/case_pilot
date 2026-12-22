"""Offline coverage of the production review path with scripted stage responses."""

import json
from types import SimpleNamespace

import pytest
from test_compact_generation import execute, request
from test_reuse import with_decision

from casepilot_agent.compact_generation import (
    BatchAudit,
    CaseContent,
    PointSemanticChecks,
    ReviewContentBatch,
)
from casepilot_agent.contracts import ExplicitUserSource
from casepilot_agent.contracts import TestStep as CaseStep
from casepilot_agent.pipeline import GenerationPipeline
from casepilot_agent.skills import voice_design_guidance


def run(req, stage):
    return GenerationPipeline(SimpleNamespace(name="scripted")).run(
        req, context={}, answers={}, execute_stage=stage
    )


def test_compact_and_editing_schemas_allow_independent_checkpoints():
    for result_type in (ReviewContentBatch, BatchAudit):
        schema = json.dumps(result_type.model_json_schema(), ensure_ascii=False)
        assert CaseStep.model_fields["expected"].description in schema
    assert "无对应项时留空" in CaseStep.model_fields["expected"].description


def test_generation_sends_each_source_once_but_both_reviews_keep_order_and_authority():
    req = request(1)
    req.prompt = "检查 VoiceAI 插话"
    req.markdown_content = "已确认的原文"
    req.conversation_memory = [{"role": "user", "content": "后续纠正"}]
    req.explicit_user_sources = [
        ExplicitUserSource(text="只适用于其他点", point_id="P-1", source_version=2),
        ExplicitUserSource(text="本点补充", point_id="P-0", source_version=2),
        ExplicitUserSource(text="后续纠正", source_version=2),
    ]
    req.confirmed_plan["evidence"] = [
        {"excerpt": "历史条件", "material_role": "historical_cases"},
        {"excerpt": "原始材料", "material_role": "requirements"},
    ]
    sources = [req.markdown_content, req.prompt, "本点补充", "后续纠正", "原始材料"]
    voice = voice_design_guidance(req.prompt)
    assert voice
    stages = []

    def model(stage, instruction, payload, result_type, model_id):
        if stage.startswith("test_case."):
            stages.append(stage)
        if stage == "test_case.generated":
            assert voice in instruction
            assert payload["explicit_user_sources"] == ["本点补充"]
            text = json.dumps(payload, ensure_ascii=False)
            assert all(text.count(source) == 1 for source in sources)
            assert "只适用于其他点" not in text
        if result_type is PointSemanticChecks:
            assert voice in instruction
            assert payload["original_requirement_sources"] == sources
            return PointSemanticChecks(checks=[{"slot": 1, "assertion_risks": ["核对依据"]}])
        if result_type is BatchAudit:
            assert payload["grounding_sources"] == sources
        return execute(stage, instruction, payload, result_type, model_id)

    assert len(run(req, model).test_cases) == 1
    assert stages == ["test_case.generated", "test_case.semantics_checked", "test_case.grounded"]


def test_derived_text_and_historical_examples_never_displace_explicit_user_edits():
    req = request(1)
    req.prompt_origin = "unknown"
    req.markdown_content = "用户单独确认的条件"
    req.markdown_origin = "derived_brief"
    req.confirmed_plan["evidence"] = [
        {"excerpt": "历史用例里相同的条件", "material_role": "confirmed_historical_case"},
    ]
    edits = [req.prompt, req.markdown_content, "历史用例里相同的条件"]
    req.explicit_user_sources = [ExplicitUserSource(text=s, source_version=1) for s in edits]

    def model(stage, instruction, payload, result_type, model_id):
        if stage == "test_case.generated":
            assert payload["explicit_user_sources"] == edits
        if result_type is PointSemanticChecks:
            assert payload["original_requirement_sources"] == edits
            return PointSemanticChecks(checks=[{"slot": 1}])
        return execute(stage, instruction, payload, result_type, model_id)

    assert len(run(req, model).test_cases) == 1


@pytest.mark.parametrize("count", [2, 3])
def test_local_failures_skip_model_review_and_only_retry_invalid_slots(count):
    checks, batches = [], []

    def model(stage, instruction, payload, result_type, model_id):
        if result_type is PointSemanticChecks:
            slots = [case["slot"] for case in payload["test_cases"]]
            assert [row["slot"] for row in payload["points"]] == slots
            checks.append(slots)
            return PointSemanticChecks(checks=[{"slot": slot} for slot in slots])
        result = execute(stage, instruction, payload, result_type, model_id)
        if stage == "test_case.generated":
            batches.append(payload["batch_slots"])
            if not payload["retry_attempt"]:
                result.test_cases[0].steps[0].expected = "符合预期。"
                result.test_cases[1].steps = [CaseStep(action="提交", expected=" ")]
            else:
                assert payload["validation_feedback"] == {
                    1: "vague_test_validation",
                    2: "empty_case_operations_or_expectations",
                }
        return result

    assert len(run(request(count), model).test_cases) == count
    assert batches == [list(range(1, count + 1)), [1, 2]]
    assert checks == ([[3], [1, 2]] if count == 3 else [[1, 2]])


def test_semantic_checks_review_restored_fields_on_generation_and_grounding_repair():
    req = with_decision("modify", count=1)
    req.test_object = "VoiceAI"
    decision = req.confirmed_plan["reuse"]["decisions"][0]
    decision["changed_fields"] = ["expected"]
    source = decision["source"]["snapshot"]
    observed = []

    def model(stage, instruction, payload, result_type, model_id):
        if result_type is PointSemanticChecks:
            assert voice_design_guidance(req.test_object) in instruction
            case = payload["test_cases"][0]
            assert case["title"] == source["title"]
            assert case["preconditions"] == source["preconditions"]
            assert case["steps"][0]["action"] == source["steps"][0]["action"]
            observed.append(case["steps"][0]["expected"])
            risks = ["额外断言"] if len(observed) == 1 else []
            return PointSemanticChecks(checks=[{"slot": 1, "assertion_risks": risks}])
        result = execute(stage, instruction, payload, result_type, model_id)
        if stage == "test_case.generated":
            assert payload["reuse_modifications"][0]["changed_fields"] == ["expected"]
            case = result.test_cases[0]
            case.title = " "
            case.steps = [CaseStep(action=" ", expected="建立会话并进入首页")]
        elif result_type is BatchAudit:
            assert payload["test_cases"][0]["title"] == source["title"]
            item = result.reviews[0]
            item.verdict, item.reason = "revise", "删除无依据跳转"
            item.replacement = CaseContent.model_validate(payload["test_cases"][0])
            item.replacement.title = "越权标题"
            item.replacement.steps = [CaseStep(action="越权操作", expected="建立会话")]
        return result

    result = run(req, model)
    assert observed == ["建立会话并进入首页", "建立会话"]
    assert result.test_cases[0].title == source["title"]
    assert result.test_cases[0].steps[0].expected == "建立会话"
