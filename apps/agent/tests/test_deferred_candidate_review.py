"""Offline stage contracts for workbench generation and independent AI review."""

from copy import deepcopy
from types import SimpleNamespace

import pytest
from test_compact_generation import execute, request
from test_reserved_generation import reservation
from test_reuse import with_decision

from casepilot_agent.case_allocation import AllocationReview, CaseAllocation
from casepilot_agent.compact_generation import (
    BatchAudit,
    CaseContent,
    PointSemanticChecks,
    StageContractError,
    review_candidate_batch,
    run_compact,
)
from casepilot_agent.contracts import ExplicitUserSource
from casepilot_agent.pipeline import GenerationPipeline
from casepilot_agent.providers.mock import MockProvider

SCRIPTED = SimpleNamespace(name="scripted")


def snapshot(*ids):
    return {
        "title": "改写后的登录条件",
        "steps": [{"action": "登录", "expected": "建立会话，跳转首页"}],
        "test_point_ids": list(ids),
        "source_refs": [{"label": "候选引用", "excerpt": "跳转首页"}],
    }


def test_deferred_hundred_batch_skips_both_reviews_but_still_repairs_bad_slots():
    req = request(100)
    req.defer_candidate_review = True
    generated = []

    def stage(name, instruction, payload, result_type, model_id):
        assert name in {"output_quantity.interpreted", "test_case.generated"}
        result = execute(name, instruction, payload, result_type, model_id)
        if name == "test_case.generated":
            generated.append(payload["batch_slots"])
            if payload["batch_start_index"] == 1 and not payload["retry_attempt"]:
                result.test_cases[0].steps[0].expected = "符合预期"
        return result

    result = GenerationPipeline(SCRIPTED).run(req, context={}, answers={}, execute_stage=stage)
    assert len(generated) == 21 and generated.count([1]) == 1
    assert [case.test_point_ids for case in result.test_cases] == [[f"P-{i}"] for i in range(100)]
    assert result.quality.structural_passed and result.quality.grounding_status == "unverified"
    assert any(
        i.code == "manual_review_required" and "单独发起 AI 审阅" in i.message
        for i in result.quality.issues
    )


def test_deferred_review_preserves_reserved_and_allocated_outputs():
    req = request(2)
    req.defer_candidate_review = True
    req.confirmed_plan["reserved_reuse_outputs"] = [reservation(req)]

    def stage(name, *args):
        if name == "test_case.allocated":
            return CaseAllocation(
                scenarios=[
                    dict(point_ids=["P-1"], title=variant, variant=variant, basis="confirmed_point")
                    for variant in ("首次登录", "再次登录")
                ]
            )
        if name == "test_case.allocation_reviewed":
            return AllocationReview(supported=True, issues=[])
        assert name == "test_case.generated"
        return execute(name, *args)

    result = run_compact(req, SCRIPTED, stage, None, 3)
    assert [case.test_point_ids for case in result.test_cases] == [["P-0"], ["P-1"], ["P-1"]]
    assert result.quality.structural_passed and result.quality.grounding_status == "unverified"


def test_manual_review_checks_edited_and_reused_cases_without_rewriting_or_crossing_sources():
    req = with_decision("modify", count=4)
    req.prompt = "有效凭据登录后建立会话"
    req.markdown_content, req.markdown_origin = "跳转首页", "derived_brief"
    req.explicit_user_sources = [
        ExplicitUserSource(text="设备首次登录", point_id="P-1", source_version=1),
        ExplicitUserSource(text="无关测试点", point_id="P-3", source_version=1),
    ]
    req.confirmed_plan["evidence"] = [{"excerpt": "跳转首页", "material_role": "historical_cases"}]
    rows = [snapshot("P-0", "P-1"), snapshot("P-2"), snapshot("P-0")]
    rows[0]["steps"] *= 6  # Existing assets can exceed four steps.
    original = deepcopy(rows)
    stages = []

    def stage(name, instruction, payload, result_type, model_id):
        stages.append(name)
        sources = [req.prompt, "设备首次登录"]
        assert "source_refs" not in payload["test_cases"][0]
        if result_type is PointSemanticChecks:
            assert payload["original_requirement_sources"] == sources
            assert payload["points"][0]["additional_points"][0]["id"] == "P-1"
            assert payload["test_cases"][0]["title"] == rows[0]["title"]
            return PointSemanticChecks(
                checks=[
                    {"slot": 3, "errors": ["未执行登录"]},
                    {"slot": 2, "assertion_risks": ["跳转"]},
                    {"slot": 1, "assertion_risks": ["会话"], "planning_warnings": ["环境待确认"]},
                ]
            )
        assert result_type is BatchAudit
        assert payload["grounding_sources"] == sources
        assert [case["slot"] for case in payload["test_cases"]] == [1, 2]
        audit = execute(name, instruction, payload, result_type, model_id)
        audit.reviews[1].verdict = "revise"
        audit.reviews[1].reason = "删除无依据的跳转断言"
        audit.reviews[1].assertions = []
        audit.reviews.reverse()
        return audit

    reports = review_candidate_batch(req, SCRIPTED, stage, rows)
    assert rows == original
    assert stages == ["test_case.semantics_checked", "test_case.grounded"]
    assert [r["grounding_status"] for r in reports] == [
        "model_reviewed",
        "model_reviewed",
        "not_needed",
    ]
    assert [r["issues"][0]["message"] for r in reports] == [
        "环境待确认",
        "删除无依据的跳转断言",
        "未执行登录",
    ]


def test_stale_point_bindings_skip_only_affected_rows_and_never_broaden_scope():
    req = request(2)
    missing = snapshot()
    missing.pop("test_point_ids")
    rows = [missing, snapshot("P-0"), snapshot("P-1", "outside")]

    def stage(name, instruction, payload, *args):
        assert name == "test_case.semantics_checked"
        assert [row["slot"] for row in payload["test_cases"]] == [2]
        assert [row["point"]["id"] for row in payload["points"]] == ["P-0"]
        return PointSemanticChecks(checks=[{"slot": 2}])

    reports = review_candidate_batch(req, SCRIPTED, stage, rows)
    assert reports[1] == {"grounding_status": "not_needed", "issues": []}
    skipped = review_candidate_batch(req, SCRIPTED, pytest.fail, [missing, rows[2]])
    assert skipped == [reports[0], reports[2]]
    assert all(r["issues"][0]["code"] == "missing_review_points" for r in skipped)


def test_no_independent_authority_or_mock_mode_cannot_claim_verified_assertions():
    req = request(1)
    req.prompt_origin = "unknown"

    def stage(name, *args):
        assert name == "test_case.semantics_checked"
        return PointSemanticChecks(checks=[{"slot": 1, "assertion_risks": ["首页"]}])

    (report,) = review_candidate_batch(req, SCRIPTED, stage, [snapshot("P-0")])
    assert report["grounding_status"] == "unverified"
    assert [note["code"] for note in report["issues"]] == ["grounding_unverified", "assertion_risk"]
    (report,) = review_candidate_batch(req, MockProvider(), pytest.fail, [snapshot("P-0")])
    assert report["grounding_status"] == "unverified"
    assert any("模拟模式" in issue["message"] for issue in report["issues"])


@pytest.mark.parametrize(
    "failure",
    [
        "stage_slot_mismatch",
        "audit_quote_not_in_original_source",
        "read_only_review_has_replacement",
    ],
)
def test_invalid_manual_model_output_is_retryable_without_mutation(failure):
    req = request(1)
    rows = [snapshot("P-0")]

    def stage(name, instruction, payload, result_type, model_id):
        if result_type is PointSemanticChecks:
            slot = 2 if failure == "stage_slot_mismatch" else 1
            return PointSemanticChecks(checks=[{"slot": slot, "assertion_risks": ["首页"]}])
        audit = execute(name, instruction, payload, result_type, model_id)
        if failure == "audit_quote_not_in_original_source":
            audit.reviews[0].assertions[0].quote = "跳转首页"
        else:
            audit.reviews[0].replacement = CaseContent.model_validate(payload["test_cases"][0])
        return audit

    with pytest.raises(StageContractError, match=failure):
        review_candidate_batch(req, SCRIPTED, stage, rows)
    assert rows == [snapshot("P-0")]
