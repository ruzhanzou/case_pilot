import sys
from types import ModuleType, SimpleNamespace

import pytest

from casepilot_agent.contracts import NEW_CASE_WRITING_INSTRUCTION, KnowledgeAnswer
from casepilot_agent.providers.agents_sdk import AgentsSdkProvider


class FakeAPITimeoutError(TimeoutError):
    def __init__(self, *args, request=None):
        super().__init__(*args)


@pytest.mark.parametrize("api_type", ["chat_completions", "responses"])
@pytest.mark.parametrize("compact", [False, True])
@pytest.mark.parametrize(
    "stage,timeouts",
    [
        ("knowledge.answered", 0),
        ("test_case.generated", 0),
        ("test_case.generated", 1),
        ("test_case.generated", 2),
        ("knowledge.answered", 1),
        ("test_point.generated", 0),
        ("feature.generated", 0),
    ],
)
def test_agents_sdk_provider_uses_explicit_openai_compatible_client(
    monkeypatch: pytest.MonkeyPatch,
    stage: str,
    timeouts: int,
    compact: bool,
    api_type: str,
) -> None:
    captured: dict = {}
    agents = ModuleType("agents")
    openai = ModuleType("openai")

    class FakeClient:
        async def close(self):
            pass

        def __init__(self, **kwargs) -> None:
            captured["client"] = kwargs

    class FakeModel:
        def __init__(self, **kwargs) -> None:
            captured["model"] = kwargs

    class FakeAgent:
        def __init__(self, **kwargs) -> None:
            captured["agent"] = kwargs

    class FakeAgentOutputSchema:
        def __init__(self, output_type, *, strict_json_schema) -> None:
            self.output_type = output_type
            self.strict_json_schema = strict_json_schema

    class FakeRunner:
        @staticmethod
        async def run(agent, prompt, max_turns):
            return FakeRunner.run_sync(agent, prompt, max_turns)

        @staticmethod
        def run_sync(agent, prompt, max_turns):
            captured["prompt"] = prompt
            captured["max_turns"] = max_turns
            captured["calls"] = captured.get("calls", 0) + 1
            if captured["calls"] <= timeouts:
                raise TimeoutError("transient provider timeout")
            return SimpleNamespace(
                final_output=KnowledgeAnswer(answer="已回答"),
                context_wrapper=SimpleNamespace(
                    usage=SimpleNamespace(
                        input_tokens=11,
                        output_tokens=7,
                        total_tokens=18,
                    )
                ),
            )

    agents.Agent = FakeAgent
    agents.ModelSettings = SimpleNamespace
    agents.AgentOutputSchema = FakeAgentOutputSchema
    agents.ModelBehaviorError = RuntimeError
    agents.OpenAIResponsesModel = FakeModel
    agents.OpenAIChatCompletionsModel = FakeModel
    agents.Runner = FakeRunner
    agents.set_tracing_disabled = lambda disabled: captured.update(tracing_disabled=disabled)
    openai.AsyncOpenAI = FakeClient
    openai.APITimeoutError = FakeAPITimeoutError
    monkeypatch.setitem(sys.modules, "agents", agents)
    monkeypatch.setitem(sys.modules, "openai", openai)

    provider = AgentsSdkProvider(
        base_url="https://ark.example/v1/",
        api_key="test-only",
        model="doubao-test",
        pro_model="doubao-pro",
        local_model="local",
        timeout=5,
        api_type=api_type,
    )
    kwargs = dict(
        stage=stage,
        instruction="回答问题",
        payload={
            "question": "什么是边界值？",
            **({"batch_count": 20} if stage == "test_case.generated" else {}),
        },
        result_type=KnowledgeAnswer,
        model_id="auto",
    )
    if compact:
        kwargs["payload"]["output_contract"] = "case_batch_v2"
    if (compact and timeouts) or timeouts == 2 or (stage == "knowledge.answered" and timeouts):
        with pytest.raises(TimeoutError):
            provider.complete(**kwargs)
        assert captured["calls"] == (2 if stage == "test_case.generated" and not compact else 1)
        return
    result, usage = provider.complete(**kwargs)
    assert captured["calls"] == timeouts + 1

    assert result.answer == "已回答"
    assert captured["client"]["base_url"] == "https://ark.example/v1"
    assert captured["client"]["max_retries"] == 0
    assert captured["model"]["model"] == "doubao-test"
    instructions = captured["agent"]["instructions"]
    if stage == "test_case.generated":
        assert NEW_CASE_WRITING_INSTRUCTION in instructions
        assert "中文请求用简体中文回答" not in instructions
    else:
        assert NEW_CASE_WRITING_INSTRUCTION not in instructions
        assert "中文请求用简体中文回答" in instructions
    output_schema = captured["agent"]["output_type"]
    assert output_schema.output_type is KnowledgeAnswer
    assert captured["agent"]["model_settings"].extra_body == (
        {} if api_type == "responses" else {"response_format": {"type": "json_object"}}
    )
    assert captured["agent"]["model_settings"].store is (False if api_type == "responses" else None)
    expected_budget = (
        32048
        if stage == "test_case.generated"
        else 16384
        if stage in {"test_point.generated", "feature.generated"}
        else (8192 if api_type == "responses" else None)
    )
    assert captured["agent"]["model_settings"].max_tokens == expected_budget
    assert output_schema.strict_json_schema is False
    assert captured["tracing_disabled"] is True
    assert usage.token_usage["total_tokens"] == 18


@pytest.mark.parametrize(
    ("stage", "fallback_stage_timeout"),
    [
        ("requirement.analyzed", 120),
        ("feature.generated", 120),
        ("test_point.generated", 120),
        ("test_case.generated", 300),
        ("enhancement.completed", 300),
    ],
)
def test_agents_sdk_provider_uses_fast_fallback_for_structured_generation(
    monkeypatch: pytest.MonkeyPatch,
    stage: str,
    fallback_stage_timeout: int,
) -> None:
    captured: dict = {"client_timeouts": []}
    agents = ModuleType("agents")
    openai = ModuleType("openai")
    calls = 0
    models: list[str] = []
    prompts: list[str] = []

    class FakeModelBehaviorError(RuntimeError):
        pass

    class FakeClient:
        async def close(self):
            pass

        def __init__(self, **kwargs) -> None:
            captured["client"] = kwargs
            captured["client_timeouts"].append(kwargs["timeout"])

    class FakeModel:
        def __init__(self, **kwargs) -> None:
            models.append(kwargs["model"])

    class FakeAgent:
        def __init__(self, **kwargs) -> None:
            pass

    class FakeAgentOutputSchema:
        def __init__(self, output_type, *, strict_json_schema) -> None:
            pass

    class FakeRunner:
        @staticmethod
        async def run(agent, prompt, max_turns):
            return FakeRunner.run_sync(agent, prompt, max_turns)

        @staticmethod
        def run_sync(agent, prompt, max_turns):
            nonlocal calls
            calls += 1
            prompts.append(prompt)
            if calls <= 2:
                raise FakeModelBehaviorError("invalid structured output")
            return SimpleNamespace(
                final_output=KnowledgeAnswer(answer="已回答"),
                context_wrapper=SimpleNamespace(
                    usage=SimpleNamespace(input_tokens=1, output_tokens=1, total_tokens=2)
                ),
            )

    agents.Agent = FakeAgent
    agents.ModelSettings = SimpleNamespace
    agents.AgentOutputSchema = FakeAgentOutputSchema
    agents.ModelBehaviorError = FakeModelBehaviorError
    agents.OpenAIChatCompletionsModel = FakeModel
    agents.Runner = FakeRunner
    agents.set_tracing_disabled = lambda disabled: None
    openai.AsyncOpenAI = FakeClient
    openai.APITimeoutError = FakeAPITimeoutError
    monkeypatch.setitem(sys.modules, "agents", agents)
    monkeypatch.setitem(sys.modules, "openai", openai)

    provider = AgentsSdkProvider(
        base_url="https://ark.example/v1",
        api_key="test-only",
        model="doubao-test",
        pro_model="doubao-pro",
        local_model="local",
        timeout=120,
        generation_timeout=300,
        model_fallback_timeout=45,
    )
    provider.complete(
        stage=stage,
        instruction="生成用例",
        payload={},
        result_type=KnowledgeAnswer,
        model_id="local",
    )

    assert captured["client"]["timeout"] == fallback_stage_timeout
    assert captured["client_timeouts"] == [45, fallback_stage_timeout]
    assert calls == 3
    assert models == ["local", "doubao-test"]
    assert "上一次输出未通过 JSON Schema 校验" not in prompts[1]
    assert "上一次输出未通过 JSON Schema 校验" in prompts[2]
    assert "invalid structured output" in prompts[2]


@pytest.mark.parametrize("fails", [False, True])
def test_agents_sdk_provider_streams_text_deltas(
    monkeypatch: pytest.MonkeyPatch,
    fails: bool,
) -> None:
    captured: dict = {}
    agents = ModuleType("agents")
    openai = ModuleType("openai")

    class FakeClient:
        def __init__(self, **kwargs) -> None:
            captured["client"] = kwargs

        async def close(self):
            import asyncio

            captured["closed_on_active_loop"] = asyncio.get_running_loop().is_running()

    class FakeModel:
        def __init__(self, **kwargs) -> None:
            captured["model"] = kwargs

    class FakeModelSettings:
        def __init__(self, **kwargs) -> None:
            captured["model_settings"] = kwargs

    class FakeAgent:
        def __init__(self, **kwargs) -> None:
            captured["agent"] = kwargs

    class FakeStreamResult:
        final_output = "边界值用于验证输入范围的临界点。"
        context_wrapper = SimpleNamespace(
            usage=SimpleNamespace(
                input_tokens=9,
                output_tokens=6,
                total_tokens=15,
            )
        )

        async def stream_events(self):
            if fails:
                raise RuntimeError("stream interrupted")
            for delta in ("边界值用于", "验证输入范围的临界点。"):
                yield SimpleNamespace(
                    type="raw_response_event",
                    data=SimpleNamespace(
                        type="response.output_text.delta",
                        delta=delta,
                    ),
                )

    class FakeRunner:
        @staticmethod
        def run_streamed(agent, prompt, max_turns):
            captured["prompt"] = prompt
            captured["max_turns"] = max_turns
            return FakeStreamResult()

    agents.Agent = FakeAgent
    agents.ModelSettings = SimpleNamespace
    agents.ModelSettings = FakeModelSettings
    agents.OpenAIChatCompletionsModel = FakeModel
    agents.Runner = FakeRunner
    agents.set_tracing_disabled = lambda disabled: captured.update(tracing_disabled=disabled)
    openai.AsyncOpenAI = FakeClient
    monkeypatch.setitem(sys.modules, "agents", agents)
    monkeypatch.setitem(sys.modules, "openai", openai)

    provider = AgentsSdkProvider(
        base_url="https://ark.example/v1/",
        api_key="test-only",
        model="doubao-test",
        pro_model="doubao-pro",
        local_model="local",
        timeout=5,
    )
    deltas: list[str] = []
    kwargs = dict(
        stage="knowledge.answered",
        instruction="回答问题",
        payload={"question": "什么是边界值？"},
        model_id="auto",
        on_delta=deltas.append,
    )
    if fails:
        with pytest.raises(RuntimeError, match="stream interrupted"):
            provider.complete_text_stream(**kwargs)
        assert captured["closed_on_active_loop"] is True
        return
    result, usage = provider.complete_text_stream(**kwargs)
    assert captured["closed_on_active_loop"] is True

    assert result == "边界值用于验证输入范围的临界点。"
    assert deltas == ["边界值用于", "验证输入范围的临界点。"]
    assert captured["model_settings"]["include_usage"] is True
    assert usage.token_usage["total_tokens"] == 15


def test_agents_sdk_provider_skips_degraded_model_for_later_generation_stages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = {"models": [], "timeouts": []}
    agents = ModuleType("agents")
    openai = ModuleType("openai")

    class FakeClient:
        async def close(self):
            pass

        def __init__(self, **kwargs) -> None:
            captured["timeouts"].append(kwargs["timeout"])

    class FakeModel:
        def __init__(self, **kwargs) -> None:
            self.name = kwargs["model"]
            captured["models"].append(self.name)

    class FakeAgent:
        def __init__(self, **kwargs) -> None:
            self.model = kwargs["model"]

    class FakeAgentOutputSchema:
        def __init__(self, output_type, *, strict_json_schema) -> None:
            pass

    class FakeRunner:
        @staticmethod
        async def run(agent, prompt, max_turns):
            return FakeRunner.run_sync(agent, prompt, max_turns)

        @staticmethod
        def run_sync(agent, prompt, max_turns):
            if agent.model.name == "local":
                raise TimeoutError("slow selected model")
            return SimpleNamespace(
                final_output=KnowledgeAnswer(answer="已回答"),
                context_wrapper=SimpleNamespace(
                    usage=SimpleNamespace(input_tokens=1, output_tokens=1, total_tokens=2)
                ),
            )

    agents.Agent = FakeAgent
    agents.ModelSettings = SimpleNamespace
    agents.AgentOutputSchema = FakeAgentOutputSchema
    agents.ModelBehaviorError = ValueError
    agents.OpenAIChatCompletionsModel = FakeModel
    agents.Runner = FakeRunner
    agents.set_tracing_disabled = lambda disabled: None
    openai.AsyncOpenAI = FakeClient
    openai.APITimeoutError = FakeAPITimeoutError
    monkeypatch.setitem(sys.modules, "agents", agents)
    monkeypatch.setitem(sys.modules, "openai", openai)

    provider = AgentsSdkProvider(
        base_url="https://ark.example/v1",
        api_key="test-only",
        model="doubao-test",
        pro_model="doubao-pro",
        local_model="local",
        timeout=120,
        generation_timeout=300,
        model_fallback_timeout=45,
    )
    for stage in ("requirement.analyzed", "feature.generated"):
        provider.complete(
            stage=stage,
            instruction="生成",
            payload={},
            result_type=KnowledgeAnswer,
            model_id="local",
        )

    assert captured["models"] == ["local", "doubao-test", "doubao-test"]
    assert captured["timeouts"] == [45, 120, 120]


def test_batch_instruction_is_scoped_to_one_existing_case(monkeypatch):
    import json

    from agents import Runner

    from casepilot_agent.contracts import (
        GenerationRequest,
        QualityReport,
        RewriteCandidate,
        RewriteRequest,
    )
    from casepilot_agent.providers import agents_sdk
    from casepilot_agent.providers.mock import MockProvider

    original = MockProvider().generate(GenerationRequest(prompt="登录")).test_cases[0]
    candidate = RewriteCandidate(
        proposed=original, diff=[], reason="无需改动", quality=QualityReport(passed=True, score=100)
    )
    captured = {}

    async def run(agent, prompt, **kwargs):
        captured.update(
            instructions=agent.instructions,
            prompt=json.loads(prompt),
            output=agent.output_type.output_type,
        )
        return SimpleNamespace(
            final_output=candidate, context_wrapper=SimpleNamespace(usage=SimpleNamespace())
        )

    def no_generation_skill():
        raise AssertionError("Existing-case rewrite must not load new-case generation rules")

    monkeypatch.setattr(Runner, "run", run)
    monkeypatch.setattr(agents_sdk, "load_test_case_generation_skill", no_generation_skill)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="test",
        pro_model="test",
        local_model="test",
        timeout=1,
    )
    result = provider.rewrite(
        RewriteRequest(test_case=original, instruction="重写剩余未纳入的2条候选用例")
    )
    assert result.proposed.id == original.id
    assert captured["prompt"]["input"]["test_case"]["id"] == original.id
    assert "proposed 必须是单个完整用例对象" in captured["instructions"]
    assert "未要求修改的内容逐字保留" in captured["instructions"]
    assert captured["output"] is RewriteCandidate


def test_ark_rewrite_uses_same_inference_options_as_generation():
    from casepilot_agent.providers.agents_sdk import _response_options

    ark = "https://ark.cn-beijing.volces.com/api/coding/v3"
    for stage in ("rewrite.batch", "rewrite.evidence", "test_case.rewritten"):
        assert _response_options(ark, stage) == _response_options(ark, "test_case.generated")
        assert "thinking" not in _response_options(ark, stage)
    assert _response_options(ark, "requirement.extracted")["thinking"] == {"type": "disabled"}
    assert "thinking" not in _response_options(ark, "test_point.generated")
    assert "thinking" not in _response_options(ark, "test_case.grounded")
    assert "thinking" not in _response_options("https://api.openai.com/v1", "requirement.extracted")
    assert "thinking" not in _response_options(ark, "requirement.analyzed")
    assert "thinking" not in _response_options("https://api.openai.com/v1", "rewrite.batch")
    assert "thinking" not in _response_options(
        "https://ark.volces.com.example.org/v1", "rewrite.batch"
    )


def test_structured_call_has_wall_clock_deadline(monkeypatch):
    import asyncio
    import time

    from agents import Runner
    from openai import APITimeoutError

    cancelled = []

    async def slow(*args, **kwargs):
        try:
            await asyncio.sleep(10)
        finally:
            cancelled.append(True)

    monkeypatch.setattr(Runner, "run", slow)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="same",
        pro_model="same",
        local_model="same",
        timeout=0.01,
        generation_timeout=0.01,
    )
    started = time.monotonic()
    with pytest.raises(APITimeoutError):
        provider.complete(
            stage="rewrite.batch",
            instruction="修改",
            payload={"items": []},
            result_type=KnowledgeAnswer,
            model_id="auto",
        )
    assert cancelled == [True]
    assert time.monotonic() - started < 1


def test_auto_rewrite_falls_back_once_and_reuses_backup_model(monkeypatch):
    from agents import Runner
    from agents.exceptions import ModelBehaviorError

    models = []

    async def run(agent, *args, **kwargs):
        models.append(agent.model.model)
        if agent.model.model == "fast":
            raise ModelBehaviorError("invalid output")
        return SimpleNamespace(
            final_output=KnowledgeAnswer(answer="有效结果"),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="fast",
        pro_model="backup",
        local_model="fast",
        timeout=5,
    )
    for _ in range(2):
        result, usage = provider.complete(
            stage="rewrite.batch",
            instruction="修改",
            payload={"items": []},
            result_type=KnowledgeAnswer,
            model_id="auto",
        )
        assert usage.model == "backup"
    assert models == ["fast", "backup", "backup"]


@pytest.mark.parametrize(
    "stage,model_id,expected",
    [
        ("test_case.grounded", "auto", "quality"),
        ("rewrite.batch", "auto", "quality"),
        ("rewrite.batch", "test-design-fast", "fast"),
    ],
)
def test_evidence_review_uses_quality_model_only_in_auto_mode(
    monkeypatch, stage, model_id, expected
):
    from agents import Runner

    models = []

    async def run(agent, *args, **kwargs):
        models.append(agent.model.model)
        return SimpleNamespace(
            final_output=KnowledgeAnswer(answer="结果"),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="fast",
        pro_model="quality",
        local_model="fast",
        timeout=5,
    )
    provider.complete(
        stage=stage,
        instruction="核对预期",
        payload={"shared": [{"instruction": "核对预期", "context": {"evidence_ref_indexes": [0]}}]},
        result_type=KnowledgeAnswer,
        model_id=model_id,
    )
    assert models == [expected]


@pytest.mark.parametrize("fail", [False, True])
def test_basic_rewrite_does_not_upgrade_model_for_evidence_or_retry(monkeypatch, fail):
    from agents import Runner
    from agents.exceptions import ModelBehaviorError

    models = []

    async def run(agent, *args, **kwargs):
        models.append(agent.model.model)
        if fail:
            raise ModelBehaviorError("invalid output")
        return SimpleNamespace(
            final_output=KnowledgeAnswer(answer="结果"),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="fast",
        pro_model="quality",
        local_model="fast",
        timeout=5,
    )
    kwargs = dict(
        stage="rewrite.batch",
        instruction="核对预期",
        payload={
            "validation_mode": "human_review_basic",
            "shared": [{"instruction": "核对预期", "context": {"evidence_ref_indexes": [0]}}],
        },
        result_type=KnowledgeAnswer,
        model_id="auto",
    )
    if fail:
        with pytest.raises(ModelBehaviorError):
            provider.complete(**kwargs)
    else:
        provider.complete(**kwargs)
    assert models == ["fast"]


def test_bounded_review_guard_runs_before_http_and_never_retries(monkeypatch):
    import httpx
    from agents import Runner
    from agents.exceptions import ModelBehaviorError

    from casepilot_agent.planning_review import Review
    from casepilot_agent.providers import agents_sdk

    real_client = httpx.AsyncClient
    sent, reserved, turns = [], [], []

    async def transport(request):
        sent.append(request.url.path)
        return httpx.Response(200, json={})

    class client(real_client):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(transport), **kwargs)

    monkeypatch.setattr(agents_sdk.httpx, "AsyncClient", client)

    async def run(agent, *args, **kwargs):
        turns.append(kwargs["max_turns"])
        await agent.model._client._client.post("https://example.test/v1/responses", json={})
        raise ModelBehaviorError("synthetic schema failure")

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://example.test/v1",
        api_key="test-only",
        model="fast",
        pro_model="quality",
        local_model="fast",
        timeout=5,
    )
    provider.request_guard = lambda: reserved.append(1)
    with pytest.raises(ModelBehaviorError):
        provider.complete(
            stage="planning_review.audit",
            instruction="review",
            payload={},
            result_type=Review,
            model_id="auto",
        )
    assert turns == [1] and reserved == [1] and len(sent) == 1


@pytest.mark.parametrize(
    "host,model,stage,fast",
    [
        (
            "ark.cn-beijing.volces.com",
            "doubao-seed-2.1-turbo",
            "rewrite.constraints_validated",
            True,
        ),
        ("ark.cn-beijing.volces.com", "other", "rewrite.constraints_validated", False),
        (
            "ark.volces.com.example.org",
            "doubao-seed-2.1-turbo",
            "rewrite.constraints_validated",
            False,
        ),
        (
            "ark.cn-beijing.volces.com",
            "doubao-seed-2.1-turbo",
            "test_case.semantics_checked",
            False,
        ),
    ],
)
def test_review_responses_transport_sends_only_one_schema(monkeypatch, host, model, stage, fast):
    from agents import Runner

    from casepilot_agent.rewrite_review import RewriteChecks

    async def run(agent, prompt, **kwargs):
        assert "review_version" not in prompt
        assert "JSON Schema:" not in agent.instructions
        assert agent.output_type.output_type is RewriteChecks
        expected = {"thinking": {"type": "disabled"}} if fast else {}
        assert agent.model_settings.extra_body == expected
        return SimpleNamespace(
            final_output=RewriteChecks(checks=[]),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url=f"https://{host}/v1",
        api_key="test-only",
        model=model,
        pro_model="quality",
        local_model="local",
        timeout=5,
        api_type="responses",
    )
    provider.complete(
        stage=stage,
        instruction="只审阅",
        payload={"review_version": "candidate_review_v1"},
        result_type=RewriteChecks,
        model_id="auto",
    )


def test_short_regeneration_first_attempt_keeps_full_repair_timeout(monkeypatch):
    from agents import Runner

    from casepilot_agent.rewrite_review import RegenerationBatch

    deadlines = []

    async def run(agent, *args, **kwargs):
        deadlines.append(agent.model._client.timeout)
        return SimpleNamespace(
            final_output=RegenerationBatch(items=[]),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://ark.cn-beijing.volces.com/v1", api_key="test-only",
        model="doubao-seed-2.1-turbo", pro_model="quality", local_model="local",
        timeout=240, api_type="responses",
    )
    for data in ({}, {"validation_feedback": {"1": "需要修正"}}, {"source": "x" * 12000}):
        provider.complete(
            stage="rewrite.batch", instruction="重新生成所有用例", payload=data,
            result_type=RegenerationBatch, model_id="auto",
        )
    assert deadlines == [45, 90, 90]


@pytest.mark.parametrize("variant", ["explicit", "derived", "repair", "reference"])
def test_confirmed_text_batch_preserves_evidence_and_only_accelerates_explicit_inputs(
    monkeypatch, variant
):
    import json

    from agents import Runner

    from casepilot_agent.compact_generation import ReviewContentBatch

    data = {
        "output_contract": "case_batch_v2",
        "batch_count": 1,
        "explicit_user_sources": ["已登录，点击退出", "会话失效"],
        "user_specified_slots": [1],
        "points": [{"slot": 1, "point": {"scenario": "已登录，点击退出", "objective": "会话失效"}}],
    }
    if variant == "repair":
        data["validation_feedback"] = {"1": "缺少退出操作"}
    elif variant == "derived":
        data.pop("user_specified_slots")
    elif variant == "reference":
        data["reuse_modifications"] = [{"slot": 1}]

    async def run(agent, prompt, **kwargs):
        assert agent.output_type.output_type is ReviewContentBatch
        assert json.loads(prompt)["input"] == data
        assert "JSON Schema:" not in agent.instructions
        fast = {"thinking": {"type": "disabled"}}
        assert agent.model_settings.extra_body == (fast if variant == "explicit" else {})
        return SimpleNamespace(
            final_output=ReviewContentBatch(),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider = AgentsSdkProvider(
        base_url="https://ark.cn-beijing.volces.com/v1", api_key="test-only",
        model="doubao-seed-2.1-turbo", pro_model="quality", local_model="local",
        timeout=90, api_type="responses",
    )
    provider.complete(
        stage="test_case.generated", instruction="按已确认测试点生成用例", payload=data,
        result_type=ReviewContentBatch, model_id="auto",
    )


@pytest.mark.parametrize("variant", ["plain", "evidence", "repair", "image", "large", "other"])
def test_fast_local_rewrite_only_for_small_first_pass_text_edits(monkeypatch, variant):
    from agents import Runner

    from casepilot_agent.contracts import RewritePatchBatch

    provider = AgentsSdkProvider(
        base_url="https://ark.cn-beijing.volces.com/v1", api_key="test-only",
        model="doubao-seed-2.1-turbo" if variant != "other" else "other",
        pro_model="quality", local_model="local", timeout=60, api_type="responses",
    )
    data = {
        "validation_mode": "human_review_basic",
        "shared": [{"instruction": "每条追加刷新列表校验"}],
        "items": [{"ref": "r1", "test_case": {"title": "查询"}}],
    }
    if variant == "evidence":
        data["shared"][0]["context"] = {"evidence_ref_indexes": [0]}
    if variant == "repair":
        data["validation_feedback"] = {"r1": "缺少预期"}
    if variant == "image":
        from casepilot_agent.config import get_settings

        monkeypatch.setattr(get_settings(), "image_models", "doubao-seed-2.1-turbo")
        provider.image_inputs = [{"type": "input_image", "image_url": "data:image/png;base64,AAAA"}]
    if variant == "large":
        data["items"][0]["test_case"]["title"] = "长" * 15000

    async def run(agent, *args, **kwargs):
        fast = {"thinking": {"type": "disabled"}}
        assert agent.model_settings.extra_body == (fast if variant == "plain" else {})
        return SimpleNamespace(
            final_output=RewritePatchBatch(items=[]),
            context_wrapper=SimpleNamespace(usage=SimpleNamespace()),
        )

    monkeypatch.setattr(Runner, "run", run)
    provider.complete(
        stage="rewrite.batch", instruction="改写", payload=data,
        result_type=RewritePatchBatch, model_id="auto",
    )
