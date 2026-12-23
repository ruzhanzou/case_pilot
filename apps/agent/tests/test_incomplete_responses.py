"""An incomplete Responses document must never be accepted, even as valid JSON."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from agents import OpenAIResponsesModel
from openai.types.responses import ResponseOutputMessage, ResponseOutputText
from test_compact_generation import request
from test_rewrite_review import entry

from casepilot_agent.pipeline import GenerationPipeline
from casepilot_agent.providers.agents_sdk import AgentsSdkProvider
from casepilot_agent.quantity import OutputQuantity


def response(data, status="completed", reason=None):
    text = ResponseOutputText(type="output_text", text=json.dumps(data), annotations=[])
    message = ResponseOutputMessage(
        id="msg", type="message", role="assistant", status="completed", content=[text]
    )
    return SimpleNamespace(
        id="resp",
        status=status,
        output=[message],
        usage=None,
        incomplete_details=SimpleNamespace(reason=reason) if reason else None,
    )


@pytest.fixture
def pipeline():
    return GenerationPipeline(
        AgentsSdkProvider(
            api_key="offline",
            base_url="https://example.invalid",
            api_type="responses",
            model="test",
            pro_model="quality",
            local_model="local",
            timeout=5,
        )
    )


def test_only_complete_generation_reaches_preview(monkeypatch, pipeline):
    case = {
        "slot": 1,
        "title": "登录成功",
        "preconditions": ["账号可用"],
        "steps": [{"action": "提交凭据", "expected": "建立会话"}],
    }
    fetch = AsyncMock(
        side_effect=[
            response(
                {"test_cases": [{**case, "title": "部分输出"}]}, "incomplete", "max_output_tokens"
            ),
            response({"test_cases": [case]}),
        ]
    )
    monkeypatch.setattr(OpenAIResponsesModel, "_fetch_response", fetch)
    req, previews = request(1), []
    req.defer_candidate_review = True

    def execute(stage, instruction, payload, result_type, model_id):
        if stage == "output_quantity.interpreted":
            return OutputQuantity()
        return pipeline.provider.complete(
            stage=stage,
            instruction=instruction,
            payload=payload,
            result_type=result_type,
            model_id=model_id,
        )[0]

    result = pipeline.run(
        req,
        context={},
        answers={},
        execute_stage=execute,
        on_batch=lambda cases, total: previews.extend(case.title for case in cases),
    )
    assert previews == ["登录成功"]
    assert result.quality.repair_rounds == 1
    assert fetch.await_count == 2


@pytest.mark.parametrize("last_status", ["completed", "incomplete"])
def test_incomplete_review_retries_verdict_only_and_retains_original_if_exhausted(
    monkeypatch, pipeline, last_status
):
    change = {"step_updates": [{"step_index": 1, "action": "点击提交"}]}
    review = {"checks": [{"slot": 1, "errors": []}]}
    fetch = AsyncMock(
        side_effect=[
            response({"items": [{"ref": "x", "reason": "细化", "changes": change}]}),
            response(review, "incomplete"),
            response(review, last_status),
        ]
    )
    monkeypatch.setattr(OpenAIResponsesModel, "_fetch_response", fetch)
    req = entry()[1]
    result = pipeline.rewrite_many({"x": req})["x"]
    assert fetch.await_count == 3
    assert result.quality.passed == (last_status == "completed")
    if last_status == "completed":
        assert result.proposed.steps[1].action == "点击提交"
    else:
        assert result.proposed == req.test_case and result.diff == []


@pytest.mark.parametrize(
    "status,details",
    [
        ("failed", None),
        ("incomplete", SimpleNamespace(reason="content_filter")),
        ("incomplete", {"reason": "content_filter"}),
    ],
)
def test_terminal_responses_are_rejected_without_retry(monkeypatch, pipeline, status, details):
    partial = response({}, status)
    partial.incomplete_details = details
    fetch = AsyncMock(return_value=partial)
    monkeypatch.setattr(OpenAIResponsesModel, "_fetch_response", fetch)
    with pytest.raises(ValueError, match="provider_incomplete_response"):
        pipeline.rewrite_many({"x": entry()[1]})
    assert fetch.await_count == 1
