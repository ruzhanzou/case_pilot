from unittest.mock import Mock

import pytest

from casepilot_agent.contracts import (
    EnhancementResult,
    FeaturePlan,
    GenerationRequest,
    KnowledgeAnswer,
    RequirementAnalysis,
    RewriteRequest,
)
from casepilot_agent.contracts import (
    TestCaseBatch as CaseBatchResult,
)
from casepilot_agent.pipeline import (
    AwaitingInput,
    GenerationPipeline,
    GenerationQualityError,
    extract_explicit_test_object,
    validate_generation,
)
from casepilot_agent.providers.mock import MockProvider
from casepilot_agent.quantity import OutputQuantity
from casepilot_agent.tasks import KNOWLEDGE_ANSWER_INSTRUCTION


def executor(provider: MockProvider, stages: list[str] | None = None, quantity=None):
    def execute(stage, instruction, payload, result_type, model_id):
        if stages is not None:
            stages.append(stage)
        if stage == "output_quantity.interpreted" and quantity is not None:
            return OutputQuantity(case_count=quantity)
        return provider.complete(
            stage=stage,
            instruction=instruction,
            payload=payload,
            result_type=result_type,
            model_id=model_id,
        )[0]

    return execute


def test_knowledge_answer_instruction_allows_general_concept_answers() -> None:
    assert "即使没有空间资料证据也必须直接基于通用知识回答" in (KNOWLEDGE_ANSWER_INSTRUCTION)
    assert "只有问题涉及当前产品、组织流程或内部规则" in (KNOWLEDGE_ANSWER_INSTRUCTION)


def test_login_generation_has_traceable_objects_and_real_stage_order() -> None:
    provider = MockProvider()
    stages: list[str] = []
    result = GenerationPipeline(provider).run(
        GenerationRequest(prompt="为手机号验证码登录生成测试用例"),
        context={"query": "登录", "evidence": []},
        answers={},
        execute_stage=executor(provider, stages),
    )

    assert result.mode == "mock"
    assert result.test_cases[0].id == "AUTH-001"
    assert result.test_points[0].feature_point_ids == [result.feature_points[0].id]
    assert result.test_cases[0].test_point_ids == [result.test_points[0].id]
    assert result.quality.passed
    assert stages == [
        "output_quantity.interpreted",
        "requirement.analyzed",
        "feature.generated",
        "test_point.generated",
        "test_case.generated",
    ]


def test_doubao_realtime_voice_generation_covers_domain_risks() -> None:
    provider = MockProvider()
    result = GenerationPipeline(provider).run(
        GenerationRequest(
            prompt=(
                "为豆包 App 实时语音通话生成测试用例，覆盖麦克风权限、"
                "双向流式、用户插话、弱网重连、音频路由、来电中断和资源释放"
            )
        ),
        context={"query": "豆包 实时语音通话", "evidence": []},
        answers={},
        execute_stage=executor(provider),
    )

    assert [item.id for item in result.feature_points] == [
        "VOICE-FP-001",
        "VOICE-FP-002",
    ]
    assert len(result.test_cases) == 8
    assert {item.id for item in result.test_cases} == {
        "VOICE-001",
        "VOICE-002",
        "VOICE-003",
        "VOICE-004",
        "VOICE-005",
        "VOICE-006",
        "VOICE-007",
        "VOICE-008",
    }
    assert any("800ms" in step.expected for step in result.test_cases[0].steps)
    assert any("3 秒" in step.expected for step in result.test_cases[3].steps)
    assert all(item.source_refs for item in result.test_cases)
    assert result.quality.passed


def test_pipeline_pauses_for_blocking_question_and_resumes_with_answer() -> None:
    provider = MockProvider()
    pipeline = GenerationPipeline(provider)
    request = GenerationRequest(prompt="请生成测试用例")

    with pytest.raises(AwaitingInput) as caught:
        pipeline.run(
            request,
            context={"query": "支付", "evidence": []},
            answers={},
            execute_stage=executor(provider),
        )
    question = caught.value.requirement.open_questions[0]
    assert question.blocking
    assert question.id == "Q-TEST-OBJECT"
    assert request.confirmed_plan == {}

    result = pipeline.run(
        request,
        context={"query": "", "evidence": []},
        answers={question.id: "手机号验证码登录"},
        execute_stage=executor(provider),
    )
    assert result.quality.passed
    assert result.requirement.test_object == "手机号验证码登录"
    assert result.requirement.open_questions == []


def test_pipeline_does_not_clarify_details_beyond_the_test_object() -> None:
    provider = MockProvider()
    result = GenerationPipeline(provider).run(
        GenerationRequest(prompt="为手机号验证码登录生成测试用例"),
        context={"query": "登录", "evidence": []},
        answers={},
        execute_stage=executor(provider),
    )

    assert result.requirement.test_object == "手机号验证码登录"
    assert result.requirement.test_object_specified
    assert result.requirement.open_questions == []


def test_explicit_test_object_extraction_handles_confirmation_and_questions() -> None:
    assert extract_explicit_test_object("测试对象为豆包APP") == "豆包APP"
    assert (
        extract_explicit_test_object("测试对象 都包 为手机号验证码登录生成测试用例，覆盖弱网场景")
        == "手机号验证码登录"
    )
    assert extract_explicit_test_object("测试对象不是明确了吗") == ""


def test_validator_detects_empty_steps_and_invalid_reference() -> None:
    result = MockProvider().generate(GenerationRequest(prompt="支付回调需求"))
    result.test_cases[0].steps = []
    result.test_cases[0].test_point_ids = ["missing"]

    report = validate_generation(result)

    assert not report.passed
    assert {issue.code for issue in report.issues} >= {
        "empty_steps",
        "invalid_test_point_reference",
    }


def test_validator_enforces_four_section_case_quality() -> None:
    result = MockProvider().generate(GenerationRequest(prompt="支付回调需求"))
    result.test_cases[0].preconditions = []
    result.test_cases[1].steps[0].expected = "符合预期"

    report = validate_generation(result)

    assert not report.passed
    assert {issue.code for issue in report.issues} >= {
        "empty_test_setup",
        "vague_test_validation",
    }


def test_validator_accepts_localized_coverage_matrix_keys() -> None:
    result = MockProvider().generate(GenerationRequest(prompt="支付回调需求"))
    requirement_ref = result.feature_points[0].requirement_refs[0]
    result.coverage_matrix = [
        {
            "需求编号": requirement_ref,
            "功能点ID": [result.feature_points[0].id],
            "测试点编号": [result.test_points[0].id],
        }
    ]

    report = validate_generation(result)

    assert "requirement_coverage_gap" not in {issue.code for issue in report.issues}


def test_validator_accepts_singular_coverage_matrix_keys() -> None:
    result = MockProvider().generate(GenerationRequest(prompt="支付回调需求"))
    requirement_ref = result.feature_points[0].requirement_refs[0]
    result.coverage_matrix = [
        {
            "requirement_id": requirement_ref,
            "feature_point_id": result.feature_points[0].id,
            "test_point_id": result.test_points[0].id,
        }
    ]

    report = validate_generation(result)

    assert "requirement_coverage_gap" not in {issue.code for issue in report.issues}


def test_rewrite_creates_candidate_without_mutating_source() -> None:
    provider = MockProvider()
    generated = provider.generate(GenerationRequest(prompt="支付回调需求"))
    original = generated.test_cases[0]

    candidate = provider.rewrite(RewriteRequest(test_case=original, instruction="增加校验点"))

    assert len(candidate.proposed.steps) == len(original.steps) + 1
    assert len(original.steps) == 1
    assert candidate.diff


def test_rewrite_combines_custom_instruction_intents() -> None:
    provider = MockProvider()
    original = provider.generate(GenerationRequest(prompt="手机号验证码登录")).test_cases[0]

    candidate = provider.rewrite(
        RewriteRequest(
            test_case=original,
            instruction="补充短信网关不可用时的异常校验点，并让表达更清晰",
        )
    )

    assert candidate.proposed.title.endswith("（明确校验结果）")
    assert len(candidate.proposed.steps) == len(original.steps) + 1
    assert "短信网关不可用" in candidate.proposed.steps[-1].action
    assert {item.field for item in candidate.diff} == {"title", "steps"}


def test_pipeline_rewrite_applies_explicit_field_assignments_without_model() -> None:
    class ProviderThatMustNotRun(MockProvider):
        def rewrite(self, request):
            raise AssertionError("explicit field assignment should not call the model")

    original = MockProvider().generate(GenerationRequest(prompt="手机号验证码登录")).test_cases[0]
    candidate = GenerationPipeline(ProviderThatMustNotRun()).rewrite(
        RewriteRequest(
            test_case=original,
            instruction=(
                "把这个用例的名称改为「登录令牌与会话唯一性」，"
                "并把预期结果补充为“登录成功、返回有效认证令牌，且只创建一个会话”。"
            ),
        )
    )

    assert candidate.proposed.title == "登录令牌与会话唯一性"
    assert candidate.proposed.steps[-1].expected == ("登录成功、返回有效认证令牌，且只创建一个会话")
    assert {item.field for item in candidate.diff} == {"title", "steps"}
    assert candidate.quality.score == 100


def test_pipeline_rewrite_uses_model_for_semantic_instruction() -> None:
    class TrackingProvider(MockProvider):
        rewrite_called = False

        def rewrite(self, request):
            self.rewrite_called = True
            return super().rewrite(request)

    provider = TrackingProvider()
    original = provider.generate(GenerationRequest(prompt="手机号验证码登录")).test_cases[0]
    GenerationPipeline(provider).rewrite(
        RewriteRequest(test_case=original, instruction="优化执行步骤，让表达更清晰")
    )

    assert provider.rewrite_called


def test_mock_provider_answers_knowledge_question_with_citation() -> None:
    answer, _ = MockProvider().complete(
        stage="knowledge.answered",
        instruction="基于证据回答",
        payload={
            "prompt": "需求中的超时阈值是多少？",
            "context": {
                "evidence": [
                    {
                        "source_id": "source-1",
                        "document_id": "document-1",
                        "chunk_id": "chunk-1",
                        "label": "登录需求.md",
                        "locator": "超时策略",
                        "excerpt": "验证码有效期为 5 分钟。",
                    }
                ]
            },
        },
        result_type=KnowledgeAnswer,
        model_id="auto",
    )

    assert "验证码有效期为 5 分钟" in answer.answer
    assert answer.citations[0].label == "登录需求.md"


def test_mock_provider_updates_existing_brief_and_resolves_background_call() -> None:
    updated, _ = MockProvider().complete(
        stage="requirement.analyzed",
        instruction="合并测试说明",
        payload={
            "prompt": "锁屏和切后台后允许继续保持实时语音通话",
            "current_test_brief": {
                "test_object": "豆包 App 实时语音通话",
                "test_objective": "验证豆包实时通话",
                "roles": ["终端用户"],
                "core_flows": ["发起实时通话"],
                "business_rules": ["用户授权麦克风后才能通话"],
                "constraints": ["支持 iOS 与 Android"],
                "risks": ["后台保活受系统限制"],
                "assumptions": [],
                "open_questions": [
                    {
                        "id": "Q-BACKGROUND",
                        "question": "锁屏和切后台是否允许继续保持实时通话？",
                        "impact": "影响后台场景测试范围",
                        "blocking": True,
                    },
                    {
                        "id": "Q-RETENTION",
                        "question": "通话文本摘要保存多久？",
                        "impact": "影响隐私验证",
                        "blocking": False,
                    },
                ],
            },
        },
        result_type=RequirementAnalysis,
        model_id="auto",
    )

    assert "锁屏和切后台后允许继续保持实时语音通话" in (updated.business_rules)
    assert all("锁屏" not in item.question for item in updated.open_questions)
    assert any("保存多久" in item.question for item in updated.open_questions)


def test_pipeline_stops_enhancement_after_two_rounds() -> None:
    class InvalidProvider(MockProvider):
        enhancement_calls = 0

        def complete(self, **kwargs):
            result, usage = super().complete(**kwargs)
            if kwargs["result_type"] is CaseBatchResult:
                result.test_cases[0].steps = []
            if kwargs["result_type"] is EnhancementResult:
                self.enhancement_calls += 1
                result.test_cases[0].steps = []
            return result, usage

    provider = InvalidProvider()
    with pytest.raises(GenerationQualityError) as caught:
        GenerationPipeline(provider).run(
            GenerationRequest(prompt="支付需求"),
            context={"query": "支付", "evidence": []},
            answers={},
            execute_stage=executor(provider),
        )

    assert caught.value.report.repair_rounds == 2
    assert provider.enhancement_calls == 2


def test_pipeline_repairs_missing_features_with_compact_delta_payload() -> None:
    class MissingFeatureProvider(MockProvider):
        enhancement_payload: dict | None = None

        def complete(self, **kwargs):
            result, usage = super().complete(**kwargs)
            if kwargs["result_type"] is FeaturePlan:
                result.feature_points = []
            if kwargs["result_type"] is EnhancementResult:
                self.enhancement_payload = kwargs["payload"]
            return result, usage

    provider = MissingFeatureProvider()
    result = GenerationPipeline(provider).run(
        GenerationRequest(prompt="为支付流程生成测试用例"),
        context={"query": "支付", "evidence": []},
        answers={},
        execute_stage=executor(provider),
    )

    assert result.quality.passed
    assert result.feature_points
    assert provider.enhancement_payload is not None
    assert "markdown_content" not in provider.enhancement_payload
    assert "conversation_memory" not in provider.enhancement_payload
    inventory_case = provider.enhancement_payload["current_inventory"]["test_cases"][0]
    assert set(inventory_case) == {"id", "title", "test_point_ids"}


@pytest.mark.parametrize(
    ("prompt", "count"),
    [
        ("一次生成恰好100条测试用例，密码8到20位", 100),
        ("生成2条用例", 2),
        (
            "新增1条密码重置用例：重置链接过期后禁止重置密码，并提示重新申请。"
            "仅生成这个场景的候选用例。",
            1,
        ),
        ("生成2条账号登录测试用例，密码8到20位", 2),
        ("补充3条用户登录候选用例", 3),
        ("新增1条业务规则，然后生成测试用例", None),
        ("新增1条业务规则并生成测试用例", None),
        ("创建5条订单记录用于生成测试用例", None),
        ("密码8到20位，30分钟后锁定", None),
    ],
)
def test_requested_case_count_delegates_budget_to_model(prompt, count):
    from casepilot_agent.pipeline import requested_case_count

    assert (
        requested_case_count(
            GenerationRequest(prompt=prompt), Mock(return_value=OutputQuantity(case_count=count))
        )
        == count
    )


def test_large_generation_batches_preserve_exact_quantity_and_unique_cases():
    provider = MockProvider()
    base = provider.generate(GenerationRequest(prompt="为登录生成测试用例"))
    batches = []

    def execute(stage, instruction, payload, result_type, model_id):
        if stage == "output_quantity.interpreted":
            return OutputQuantity(case_count=100)
        if stage == "test_point.generated":
            assert payload["requested_case_count"] is None
            assert payload["final_case_count"] == 100
            assert payload["max_test_points"] == 3
            assert payload["allowed_feature_ids"] == [
                payload["feature_points"]["feature_points"][0]["id"]
            ]
        if stage == "test_case.generated":
            count = payload["batch_count"]
            start = payload["batch_start_index"]
            batches.append((start, count))
            cases = []
            for index in range(start, start + count):
                case = base.test_cases[(index - 1) % len(base.test_cases)].model_copy(deep=True)
                case.id = f"CASE-{index}"
                case.title = f"独立场景{index}"
                case.preconditions = [f"独立输入数据{index}"]
                cases.append(case)
            return CaseBatchResult(test_cases=cases)
        return executor(provider)(stage, instruction, payload, result_type, model_id)

    result = GenerationPipeline(provider).run(
        GenerationRequest(prompt="为登录生成100条测试用例"),
        context={},
        answers={},
        execute_stage=execute,
    )
    assert len(result.test_cases) == len({case.id for case in result.test_cases}) == 100
    assert batches == [(start, 10) for start in range(1, 101, 10)]
    assert result.quality.passed


def test_requested_quantity_mismatch_does_not_publish_partial_success():
    provider = MockProvider()
    with pytest.raises(ValueError, match="候选数量不符"):
        GenerationPipeline(provider).run(
            GenerationRequest(prompt="为登录生成100条测试用例"),
            context={},
            answers={},
            execute_stage=executor(provider, quantity=100),
        )


@pytest.mark.parametrize("duplicate_field", ["id", "title"])
def test_duplicate_case_identity_or_title_blocks_quality(duplicate_field):
    provider = MockProvider()
    result = provider.generate(GenerationRequest(prompt="为登录生成测试用例"))
    setattr(result.test_cases[1], duplicate_field, getattr(result.test_cases[0], duplicate_field))
    assert not validate_generation(result).passed


def test_total_quantity_wins_over_per_module_brief_quantity():
    from casepilot_agent.pipeline import requested_case_count

    assert (
        requested_case_count(
            GenerationRequest(
                prompt="生成电商测试用例",
                markdown_content="每个模块生成10条测试用例，共100条",
            ),
            Mock(return_value=OutputQuantity(case_count=100)),
        )
        == 100
    )


def test_explicit_candidate_quantity_wins_over_expanded_brief() -> None:
    from casepilot_agent.pipeline import requested_case_count

    assert (
        requested_case_count(
            GenerationRequest(
                prompt="为登录模块生成恰好2条新的候选用例，链接有效期10分钟",
                markdown_content="覆盖正常、异常、边界，共6条用例",
            ),
            Mock(return_value=OutputQuantity(case_count=2)),
        )
        == 2
    )


def test_repeated_rewrite_diff_keeps_prior_draft_changes_until_apply():
    from casepilot_agent.pipeline import rebase_rewrite_candidate

    provider = MockProvider()
    base = provider.generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    pipeline = GenerationPipeline(provider)
    first = pipeline.rewrite(
        RewriteRequest(test_case=base, instruction="仅将标题改为「登录成功并进入首页」")
    )
    second = pipeline.rewrite(
        RewriteRequest(test_case=first.proposed, instruction="仅将优先级改为P2")
    )
    rebased = rebase_rewrite_candidate(base, second)
    assert rebased.proposed.title == "登录成功并进入首页"
    assert rebased.proposed.priority == "P2"
    diffs = {item.field: item for item in rebased.diff}
    assert diffs["title"].before == base.title
    assert diffs["priority"].before == base.priority
    assert base.title != first.proposed.title


def test_reverting_a_prior_draft_field_removes_it_from_cumulative_diff():
    from casepilot_agent.pipeline import rebase_rewrite_candidate

    provider = MockProvider()
    base = provider.generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    pipeline = GenerationPipeline(provider)
    first = pipeline.rewrite(RewriteRequest(test_case=base, instruction="仅将标题改为「新标题」"))
    restored = first.model_copy(update={"proposed": base.model_copy(deep=True)})
    assert rebase_rewrite_candidate(base, restored).diff == []


def test_repeating_an_explicit_value_does_not_invoke_model_or_invent_changes():
    provider = MockProvider()
    base = provider.generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]

    def must_not_call(_request):
        raise AssertionError("An already satisfied assignment must not invoke the model")

    provider.rewrite = must_not_call
    result = GenerationPipeline(provider).rewrite(
        RewriteRequest(
            test_case=base,
            instruction=f"仅将标题改为「{base.title}」，其他字段保持不变。",
        )
    )
    assert result.diff == []
    assert result.proposed == base


def test_explicit_rewrite_does_not_assign_module_from_a_later_title_value():
    from casepilot_agent.pipeline import _explicit_rewrite_candidate

    base = MockProvider().generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    candidate = _explicit_rewrite_candidate(
        RewriteRequest(
            test_case=base,
            instruction=(
                "仅修改「账号登录」模块：标题改为「新版登录验证」，优先级改为P0，其他字段保持不变。"
                "不要修改「订单库存」模块。"
            ),
        )
    )
    assert (
        candidate is None
    )  # Scope/guard prose is handled semantically, never guessed as an assignment.


@pytest.mark.parametrize("scope", ["所选正式用例", "选中的正式用例"])
def test_selected_formal_case_priority_changes_only_the_assigned_field(scope):
    from casepilot_agent.contracts import Priority
    from casepilot_agent.pipeline import _explicit_rewrite_candidate

    base = MockProvider().generate(GenerationRequest(prompt="图书预约测试用例")).test_cases[0]
    base.priority = Priority.P0
    request = RewriteRequest(test_case=base, instruction=f"将{scope}的优先级改为 P1")
    candidate = _explicit_rewrite_candidate(request)
    assert candidate is not None
    assert candidate.proposed == base.model_copy(update={"priority": Priority.P1})
    assert [field.field for field in candidate.diff] == ["priority"]
    for instruction in (
        "将所有正式用例的优先级改为 P1",
        f"将{scope}中已过期的优先级改为 P1",
        f"将{scope}的优先级改为 P1，同时补充重复预约检查",
        f"不要将{scope}的优先级改为 P1",
    ):
        guarded = request.model_copy(update={"instruction": instruction})
        assert _explicit_rewrite_candidate(guarded) is None


def test_explicit_module_assignment_still_changes_only_the_module():
    from casepilot_agent.pipeline import _explicit_rewrite_candidate

    base = MockProvider().generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    candidate = _explicit_rewrite_candidate(
        RewriteRequest(test_case=base, instruction="所属模块改为「账号/登录」")
    )
    assert candidate is not None
    assert candidate.proposed.module == "账号/登录"
    assert {diff.field for diff in candidate.diff} == {"module"}


def test_negated_assignments_cannot_enter_the_fast_assignment_path():
    from casepilot_agent.pipeline import _explicit_rewrite_candidate

    base = MockProvider().generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    for instruction in ["不要将标题改为「错误标题」", "标题改为「新标题」，优先级不要改为P0"]:
        assert (
            _explicit_rewrite_candidate(RewriteRequest(test_case=base, instruction=instruction))
            is None
        )


@pytest.mark.parametrize(
    "extra",
    [
        "并补充断网后重试的验证",
        "并增加审计日志断言",
        "并重写异常分支",
    ],
)
def test_exact_assignment_does_not_swallow_semantic_changes(extra):
    from unittest.mock import Mock

    provider = Mock()
    from casepilot_agent.contracts import UsageMetadata
    from casepilot_agent.rewrite_review import RewriteChecks

    provider.complete.return_value = (
        RewriteChecks(checks=[{"slot": 1, "errors": []}]),
        UsageMetadata(model="fixture"),
    )
    original = MockProvider().generate(GenerationRequest(prompt="登录")).test_cases[0]
    request = RewriteRequest(
        test_case=original, instruction=f"把当前用例标题改为「弱网登录校验」，{extra}"
    )
    provider.rewrite.return_value = MockProvider().rewrite(request)
    GenerationPipeline(provider).rewrite(request)
    provider.rewrite.assert_called_once_with(request)


@pytest.mark.parametrize("count", [1, 5, 100])
def test_rewrite_preserves_legal_existing_case_shape(count):
    from pydantic import ValidationError

    from casepilot_agent.contracts import RewriteCandidate, RewriteCaseDraft, TestCaseDraft

    base = (
        MockProvider()
        .generate(GenerationRequest(prompt="登录"))
        .test_cases[0]
        .model_dump(mode="json")
    )
    base.update(preconditions=[], steps=[base["steps"][0]] * count)
    original = RewriteCaseDraft.model_validate(base)
    result = GenerationPipeline(MockProvider()).rewrite(
        RewriteRequest(test_case=original, instruction="标题改为「现有用例标题调整」")
    )
    assert result.proposed.preconditions == []
    assert len(result.proposed.steps) == count
    assert result.proposed.steps == original.steps
    assert RewriteCandidate.model_validate(result.model_dump()).proposed.title == "现有用例标题调整"
    generated = TestCaseDraft.model_validate(base)
    assert generated.preconditions == [] and generated.steps == original.steps
    with pytest.raises(ValidationError):
        TestCaseDraft.model_validate({**base, "steps": [base["steps"][0]] * 101})


@pytest.mark.parametrize("authorized", [True, False])
def test_empty_preconditions_are_valid_but_still_require_semantic_authorization(authorized):
    from casepilot_agent.contracts import (
        QualityReport,
        RewriteCandidate,
        RewriteCaseDraft,
    )
    from casepilot_agent.pipeline import RewriteContentError, validate_rewrite_candidate
    from casepilot_agent.rewrite_review import RewriteChecks

    original = MockProvider().generate(GenerationRequest(prompt="登录")).test_cases[0]
    assert original.preconditions
    proposed = RewriteCaseDraft.model_validate({**original.model_dump(), "preconditions": []})
    candidate = RewriteCandidate(
        proposed=proposed,
        reason="清空前置条件",
        diff=[],
        quality=QualityReport(passed=True, score=100),
    )
    request = RewriteRequest(
        test_case=original,
        instruction="清空前置条件，其他字段不变" if authorized else "只改标题，其他字段不变",
    )
    provider = Mock(name="semantic-provider")
    provider.complete.return_value = (
        RewriteChecks(checks=[{"slot": 1, "errors": [] if authorized else ["未授权清空前置条件"]}]),
        None,
    )
    if authorized:
        assert validate_rewrite_candidate(request, candidate, provider).proposed.preconditions == []
    else:
        with pytest.raises(RewriteContentError, match="未授权清空"):
            validate_rewrite_candidate(request, candidate, provider)
    provider.complete.assert_called_once()
    assert provider.complete.call_args.kwargs["stage"] == "rewrite.constraints_validated"
    item = provider.complete.call_args.kwargs["payload"]["items"][0]
    assert item["changes"]["preconditions"] == []
    assert original.preconditions


def test_single_semantic_rewrite_recomputes_diff_from_actual_candidate():
    from unittest.mock import Mock

    original = MockProvider().generate(GenerationRequest(prompt="登录")).test_cases[0]
    request = RewriteRequest(test_case=original, instruction="补充验证")
    candidate = MockProvider().rewrite(request)
    candidate.diff = []
    provider = Mock()
    from casepilot_agent.contracts import UsageMetadata
    from casepilot_agent.rewrite_review import RewriteChecks

    provider.complete.return_value = (
        RewriteChecks(checks=[{"slot": 1, "errors": []}]),
        UsageMetadata(model="fixture"),
    )
    provider.rewrite.return_value = candidate
    result = GenerationPipeline(provider).rewrite(request)
    assert result.diff
    assert all(diff.before == original.model_dump(mode="json")[diff.field] for diff in result.diff)
    assert result.proposed == candidate.proposed


@pytest.mark.parametrize(
    "field,value", [("id", "foreign-case"), ("automated", True), ("status", "foreign")]
)
def test_single_semantic_rewrite_rejects_changed_system_fields(field, value):
    from unittest.mock import Mock

    original = MockProvider().generate(GenerationRequest(prompt="登录")).test_cases[0]
    request = RewriteRequest(test_case=original, instruction="补充验证")
    candidate = MockProvider().rewrite(request)
    candidate.proposed = candidate.proposed.model_copy(update={field: value})
    provider = Mock()
    from casepilot_agent.contracts import UsageMetadata
    from casepilot_agent.rewrite_review import RewriteChecks

    provider.complete.return_value = (
        RewriteChecks(checks=[{"slot": 1, "errors": []}]),
        UsageMetadata(model="fixture"),
    )
    provider.rewrite.return_value = candidate
    with pytest.raises(ValueError, match="改写不能改变系统字段"):
        GenerationPipeline(provider).rewrite(request)


def test_explicit_object_does_not_include_following_requirements():
    from casepilot_agent.pipeline import extract_explicit_test_object

    for separator in ["。", "\n", "；"]:
        assert (
            extract_explicit_test_object(
                "测试对象：青禾图书借阅" + separator + "生成3个测试点，需求如下：借阅上限5本"
            )
            == "青禾图书借阅"
        )


def test_named_case_with_exact_title_changes_no_other_field():
    from casepilot_agent.pipeline import _explicit_rewrite_candidate

    base = MockProvider().generate(GenerationRequest(prompt="登录测试用例")).test_cases[0]
    request = RewriteRequest(
        test_case=base, instruction="只修改用例 MOD-42-A，标题改为「会话唯一」。"
    )
    candidate = _explicit_rewrite_candidate(request)
    assert candidate is not None
    assert candidate.proposed.title == "会话唯一"
    assert {diff.field for diff in candidate.diff} == {"title"}
    for extra in ("同时完善全部操作步骤。", "不要修改 MOD-42-A。", "同时更新另一条用例。"):
        assert _explicit_rewrite_candidate(request.model_copy(
            update={"instruction": request.instruction + extra}
        )) is None
