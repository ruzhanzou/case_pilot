"""Offline constraint-response fixture, not a production semantic interpreter.

Legacy rule checks supply deterministic verdicts for execution/retry tests.
Live acceptance separately measures actual model interpretation.
"""

from copy import deepcopy

from casepilot_agent.contracts import RewriteCaseDraft, RewriteRequest
from casepilot_agent.rewrite_guards import preservation_error, reference_rewrite_error
from casepilot_agent.rewrite_review import RewriteChecks


def constraint_report(payload):
    checks = []
    for item in payload["items"]:
        before = {"id": "fixture", "test_point_ids": [], **item["original"]}
        after = {**deepcopy(before), **deepcopy(item["changes"])}
        for update in after.pop("step_updates", []):
            after["steps"][update.pop("step_index")].update(update)
        after["steps"].extend(after.pop("append_steps", []))
        for data in (before, after):
            data["source_refs"] = [
                payload["sources"][i] for i in data.pop("source_ref_indexes", [])
            ]
        context = dict(payload.get("context", {}))
        context["evidence"] = [
            payload["sources"][i] for i in context.pop("evidence_ref_indexes", [])
        ]
        request = RewriteRequest(
            test_case=before,
            instruction=payload["instruction"],
            context=context,
        )
        proposed = RewriteCaseDraft.model_validate(after)
        error = preservation_error(request, proposed) or reference_rewrite_error(request, proposed)
        checks.append({"slot": item["slot"], "errors": [error] if error else []})
    return RewriteChecks(checks=checks)


def point_semantic_checks(payload):
    """Deterministic model response for legacy execution/repair scenarios."""
    from casepilot_agent.compact_generation import (
        CaseContent,
        PointSemanticChecks,
        StageContractError,
        extra_assertion_risks,
        validate_point_literals,
    )
    from casepilot_agent.contracts import TestPoint

    points = {item["slot"]: TestPoint.model_validate(item["point"]) for item in payload["points"]}
    checks = []
    for raw in payload["test_cases"]:
        case = CaseContent.model_validate(raw)
        errors = []
        try:
            validate_point_literals(case, points[case.slot])
        except StageContractError as error:
            errors.append(str(error))
        if any(
            step.expected.strip() in {"正常", "结果正常", "符合预期", "结果符合预期"}
            for step in case.steps
        ):
            errors.append("vague_test_validation")
        checks.append(
            {
                "slot": case.slot,
                "errors": errors,
                "assertion_risks": extra_assertion_risks(case, points[case.slot]),
            }
        )
    return PointSemanticChecks(checks=checks)


def with_point_semantics(executor):
    def execute(stage, instruction, payload, result_type, model_id):
        if stage == "test_case.semantics_checked":
            return point_semantic_checks(payload)
        return executor(stage, instruction, payload, result_type, model_id)

    return execute
