"""The optional reviewer owns a job, never the conversation or its generated cases."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from test_compact_generation import request

from casepilot_agent import tasks
from casepilot_agent.compact_generation import PointSemanticChecks, StageContractError
from casepilot_agent.contracts import UsageMetadata


@pytest.fixture
def review(monkeypatch):
    conversation_id, source_id, job_id = map(str, (uuid4(), uuid4(), uuid4()))
    scope = {"account_id": uuid4(), "space_id": uuid4(), "collection_id": uuid4()}
    source = {
        **scope,
        "id": source_id,
        "operation": "generate",
        "status": "completed",
        "input_payload": {
            **request(6).model_dump(mode="json"),
            "persist_cases": False,
            "prompt_origin": "unknown",
            "conversation_id": conversation_id,
            "confirmed_test_brief": {"test_object": "登录"},
            "answers": {"case_allocation_conditions": "仅限移动端"},
        },
    }
    rows = [
        {
            "id": str(uuid4()),
            "version": 2,
            "ref": f"TC-{i}",
            "generation_job_id": source_id,
            "snapshot": {
                "title": f"登录场景{i}",
                "steps": [{"action": "登录", "expected": "会话已建立"}],
                "test_point_ids": [f"P-{i}"],
            },
        }
        for i in range(6)
    ]
    job = {
        **scope,
        "id": job_id,
        "operation": "review_candidates",
        "status": "running",
        "input_payload": {"review_conversation_id": conversation_id, "candidates": rows},
        "output_payload": {"results": []},
    }
    store = MagicMock()
    store.claim_job.return_value = job
    store.get_job.side_effect = lambda _, key: source if str(key) == source_id else job
    store.get_job_for_update.return_value = job
    store.is_cancelled.return_value = False
    provider = SimpleNamespace(name="scripted", complete=MagicMock())
    monkeypatch.setattr(tasks, "create_provider", lambda *_: provider)
    monkeypatch.setattr(tasks, "JobStore", lambda *_: store)
    return job, source, store, provider


def test_only_planned_workspace_jobs_defer_review(review):
    _, source, _, _ = review
    payload = source["input_payload"]
    assert tasks._generation_request(payload).defer_candidate_review
    for override in (
        {"conversation_id": None},
        {"output_contract": "legacy"},
        {"confirmed_plan": {}},
        {"persist_cases": True},
        {"runtime": "codex_app_server"},
        {"integration_generation_id": str(uuid4())},
    ):
        assert not tasks._generation_request({**payload, **override}).defer_candidate_review


def test_review_worker_checkpoints_each_batch_in_candidate_order(review):
    job, _, store, provider = review

    def complete(*, stage, payload, **_):
        assert stage == "test_case.semantics_checked"
        assert payload["original_requirement_sources"] == ["仅限移动端"]
        checks = [
            {"slot": row["slot"], "errors": [row["title"]]}
            for row in reversed(payload["test_cases"])
        ]
        return PointSemanticChecks(checks=checks), UsageMetadata(
            model="scripted", token_usage={"total_tokens": 100}
        )

    provider.complete.side_effect = complete
    result = tasks.review_candidates.run(job["id"])
    assert result["status"] == "completed" and result["reviewed_count"] == 6
    assert provider.complete.call_count == store.record_stage.call_count == 2
    assert all(
        c.kwargs["token_usage"]["total_tokens"] == 100 for c in store.record_stage.call_args_list
    )
    checkpoints = [
        c.kwargs["output_payload"]["results"]
        for c in store.update_job.call_args_list
        if "output_payload" in c.kwargs
    ]
    assert len(checkpoints) == 2
    for row, report in zip(job["input_payload"]["candidates"], checkpoints[-1], strict=True):
        assert row["id"] == report["id"] and row["version"] == report["version"]
        assert report["issues"][0]["message"] == row["snapshot"]["title"]
    store.persist_workspace_candidates.assert_not_called()
    store.complete_job_message.assert_not_called()


def test_review_cancellation_wins_over_a_late_model_response(review):
    job, _, store, provider = review
    job["input_payload"]["candidates"] = job["input_payload"]["candidates"][:1]

    def complete(**_):
        job["status"] = "cancelled"
        return PointSemanticChecks(checks=[{"slot": 1}]), UsageMetadata(model="scripted")

    provider.complete.side_effect = complete
    assert tasks.review_candidates.run(job["id"])["status"] == "cancelled"
    store.record_stage.assert_not_called()
    store.update_job.assert_not_called()


def test_malformed_review_fails_only_the_review_job(review):
    job, _, store, provider = review
    job["input_payload"]["candidates"] = job["input_payload"]["candidates"][:1]
    provider.complete.return_value = PointSemanticChecks(checks=[]), UsageMetadata(model="scripted")
    with pytest.raises(StageContractError):
        tasks.review_candidates.run(job["id"])
    assert store.record_stage.call_args.kwargs["status"] == "failed"
    assert store.update_job.call_args.kwargs["status"] == "failed"
    assert str(store.update_job.call_args.args[1]) == job["id"]
    store.persist_workspace_candidates.assert_not_called()
