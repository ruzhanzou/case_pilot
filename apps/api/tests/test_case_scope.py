from uuid import UUID, uuid4

import pytest

from casepilot_api.agent_router import deterministic_plan
from casepilot_api.case_scope import (
    common_module_path,
    filter_priority,
    module_contains,
    requested_new_module,
    resolve_scope,
)
from casepilot_api.conversations import classify_intent


@pytest.fixture(autouse=True)
def legacy_mock_scope(monkeypatch):
    # Deterministic demo-provider contracts. Production semantics are exercised
    # by test_model_scope and real-model acceptance.
    from casepilot_api.conversation import runtime

    monkeypatch.setattr(runtime.settings, "agent_provider", "mock")


CASES = [
    {
        "id": str(uuid4()),
        "case_key": "TC-1",
        "title": "支付成功",
        "module": "支付/退款",
        "priority": "P0",
    },
    {
        "id": str(uuid4()),
        "case_key": "TC-10",
        "title": "支付失败",
        "module": "支付/下单",
        "priority": "P1",
    },
    {
        "id": str(uuid4()),
        "case_key": "TC-2",
        "title": "登录成功",
        "module": "账号/登录",
        "priority": "P0",
    },
]


@pytest.mark.parametrize(
    "text,expected",
    [
        ("新增「发票管理」模块，并生成10条用例", "发票管理"),
        ("新增「审计日志」空模块，只创建模块节点，不生成用例", "审计日志"),
        ("新增名为「审计日志」的空模块，只创建模块节点，不生成用例", "审计日志"),
        ("创建“订单/发票”模块", "订单/发票"),
        ("新增退款模块", "退款"),
        ("新增空模块", "空"),
        ("create module Invoice", "Invoice"),
    ],
)
def test_new_module_names_support_quoted_names_and_empty_modules(text, expected):
    assert requested_new_module(text) == expected


@pytest.mark.parametrize(
    ("text", "intent"),
    [
        ("review支付模块的用例", "CASE_REVIEW"),
        ("检查支付模块的冗余", "CASE_DEDUP"),
        ("分析支付模块覆盖缺口", "COVERAGE_ANALYZE"),
        ("删除支付模块用例", "CASE_DELETE"),
        ("编写支付模块用例", "CASE_GENERATE"),
        ("修改支付模块的预期结果", "CASE_MODIFY"),
        ("如何检查冗余", "KNOWLEDGE_QA"),
        ("检查冗余，不要删除用例", "CASE_DEDUP"),
    ],
)
def test_action_intents(text, intent):
    assert classify_intent(text)[0] == intent


def test_explicit_case_does_not_match_key_prefix():
    assert resolve_scope("修改 TC-10", CASES)["ids"] == [CASES[1]["id"]]
    assert resolve_scope("修改 TC-999", CASES)["error"]


def test_parent_module_and_priority():
    scope = resolve_scope("查询支付模块的 P0 用例", CASES)
    assert set(scope["ids"]) == {CASES[0]["id"], CASES[1]["id"]}
    assert filter_priority("P0", CASES) == [CASES[0], CASES[2]]
    assert module_contains("支付", "支付 / 退款")
    assert not module_contains("支付", "支付设置/退款")


def test_numbered_module_label_resolves_natural_name():
    cases = [{**CASES[0], "module": "性能验收/07-支付结算/01-场景组"}]
    assert resolve_scope("review支付结算模块的用例", cases)["ids"] == [CASES[0]["id"]]


def test_generation_target_uses_common_parent_path():
    assert (
        common_module_path(
            [
                "性能验收/07-支付结算/01-场景组",
                "性能验收/07-支付结算/02-场景组",
            ]
        )
        == "性能验收/07-支付结算"
    )
    assert common_module_path(["A/B/C", "A/X/C"]) == "A"


def test_ambiguous_leaf_and_missing_module_do_not_select_everything():
    cases = CASES + [{**CASES[0], "module": "海外/退款"}]
    assert resolve_scope("修改退款模块", cases)["error"]
    assert resolve_scope("修改支付/退款模块", cases)["ids"] == [CASES[0]["id"]]
    assert resolve_scope("删除不存在模块", cases)["error"]


def test_each_operation_resolves_its_own_module():
    plan = deterministic_plan(
        "修改支付模块的预期并删除账号模块用例", classify_intent, has_targets=False
    )
    assert [item.intent for item in plan.operations] == ["CASE_MODIFY", "CASE_DELETE"]
    scopes = [resolve_scope(item.instruction, CASES)["ids"] for item in plan.operations]
    assert set(scopes[0]).isdisjoint(scopes[1])


def test_server_explicit_scope_overrides_stale_selection(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import actions
    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda db, conversation: CASES)

    class Db:
        def scalars(self, query):
            return CASES

    monkeypatch.setattr(
        actions,
        "case_to_view",
        lambda db, item: SimpleNamespace(model_dump=lambda **kwargs: item),
    )
    conversation = SimpleNamespace(
        id=uuid4(), collection_id=uuid4(), context={"phase": "maintenance"}
    )
    payload = ConversationMessageCreate(content="修改TC-10", target_case_ids=[CASES[0]["id"]])
    resolved, error = case_scope_module._resolve_action_scope(
        Db(), conversation, payload, "CASE_MODIFY"
    )
    assert error is None
    assert [str(item) for item in resolved.target_case_ids] == [CASES[1]["id"]]
    missing, error = case_scope_module._resolve_action_scope(
        Db(), conversation, payload.model_copy(update={"content": "修改不存在模块"}), "CASE_MODIFY"
    )
    assert error


def test_query_scope_does_not_truncate_at_twenty(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import actions
    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    cases = [{**CASES[0], "id": str(uuid4()), "case_key": f"TC-{index}"} for index in range(1000)]

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda db, conversation: cases)

    class Db:
        def scalars(self, query):
            return cases

    monkeypatch.setattr(
        actions,
        "case_to_view",
        lambda db, item: SimpleNamespace(model_dump=lambda **kwargs: item),
    )
    conversation = SimpleNamespace(
        id=uuid4(), collection_id=uuid4(), context={"phase": "maintenance"}
    )
    payload = ConversationMessageCreate(content="查询支付模块全部 P0 用例")
    resolved, error = case_scope_module._resolve_action_scope(
        Db(), conversation, payload, "CASE_QUERY"
    )
    assert error is None
    assert len(resolved.target_case_ids) == 1000


def test_generate_in_selected_module_stays_generation():
    for text in ["编写支付模块的用例", "给支付模块增加异常用例", "补充支付模块的退款用例"]:
        assert classify_intent(text, has_targets=True)[0] == "CASE_GENERATE"


def test_priority_assignment_is_not_a_target_filter():
    assert filter_priority("将支付模块优先级改为P0", CASES) == CASES
    assert filter_priority("把P1用例优先级调整为P0", CASES) == [CASES[1]]


def test_unknown_second_module_is_not_silently_ignored():
    assert resolve_scope("删除支付模块和不存在模块的用例", CASES)["error"]


def test_mixed_language_module_reference_and_case_key_errors():
    assert len(resolve_scope("review支付模块", CASES)["ids"]) == 2
    assert resolve_scope("修改TC-999", CASES)["error"]
    assert resolve_scope("修改TC-1和TC-999", CASES)["error"]


@pytest.mark.parametrize(
    ("text", "intent"),
    [
        ("Find duplicate test cases", "CASE_DEDUP"),
        ("Review payment cases, do not delete anything", "CASE_REVIEW"),
        ("检查支付模块是否重复", "CASE_DEDUP"),
        ("为支付模块补充覆盖缺口用例", "CASE_GENERATE"),
        ("检查刚生成的用例", "CASE_REVIEW"),
        ("如何生成覆盖缺口的用例", "KNOWLEDGE_QA"),
    ],
)
def test_analysis_and_writing_are_distinguished(text, intent):
    assert classify_intent(text)[0] == intent


def test_query_action_returns_all_matching_cases(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from casepilot_api.conversation import actions
    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    snapshots = [{**CASES[0], "id": str(uuid4()), "case_key": f"TC-{i}"} for i in range(25)]
    rows = [(SimpleNamespace(id=UUID(item["id"])), object()) for item in snapshots]
    by_id = {item["id"]: item for item in snapshots}
    db = MagicMock()
    db.execute.return_value.all.return_value = rows
    monkeypatch.setattr(
        actions, "_collection_gate", lambda *args, resolved_collection=None: None
    )
    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: snapshots)
    monkeypatch.setattr(
        actions,
        "case_to_view",
        lambda db, item, **kwargs: SimpleNamespace(model_dump=lambda **kwargs: by_id[str(item.id)]),
    )
    conversation = SimpleNamespace(id=uuid4(), collection_id=uuid4(), space_id=uuid4(), context={})
    assistant, action, task = actions._start_action(
        db,
        SimpleNamespace(id=uuid4()),
        conversation,
        None,
        ConversationMessageCreate(content="查询支付模块全部 P0 用例"),
        "CASE_QUERY",
        0.96,
    )
    assert action["count"] == 25 and task is None
    assert len(assistant.target_case_ids) == 25
    assert "TC-24" in assistant.content


def test_delete_redundant_module_does_not_prepare_whole_module_deletion(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate, ConversationTarget

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: CASES)
    conversation = SimpleNamespace(collection_id=uuid4(), context={})
    payload = ConversationMessageCreate(
        content="删除支付模块的重复用例",
        targets=[ConversationTarget(kind="case", case_ids=[CASES[2]["id"]])],
    )
    _, error = case_scope_module._resolve_action_scope(None, conversation, payload, "CASE_DELETE")
    assert error and "具体用例" in error


def test_unclassified_module_target_remains_supported():
    assert module_contains("", "")
    assert not module_contains("", "支付")


@pytest.mark.parametrize(
    "text",
    [
        "请改写「支付」模块下全部用例，不修改账号模块或其他模块。",
        "请改写“支付”模块下全部用例，其他字段保持原样。",
        '改写模块"支付"的前置条件，不影响账号/登录模块。',
        "改写支付模块用例，不修改TC-2。",
    ],
)
def test_quoted_module_and_negative_guards_do_not_expand_scope(text):
    result = resolve_scope(text, CASES)
    assert not result.get("error")
    assert set(result["ids"]) == {CASES[0]["id"], CASES[1]["id"]}


def test_unknown_quoted_module_still_requires_clarification():
    assert resolve_scope("改写「不存在」模块，不修改支付模块", CASES)["error"]


def test_negative_only_and_overlapping_guards_never_fall_back_to_all():
    assert resolve_scope("不要修改支付模块", CASES)["error"]
    assert resolve_scope("修改全部用例，不修改支付模块", CASES)["error"]
    assert resolve_scope("修改支付模块，不修改TC-1", CASES)["error"]


def test_preserving_module_field_does_not_name_an_unknown_module():
    result = resolve_scope(
        "改写「支付」模块的全部用例：将优先级改为 P0。"
        "保留各条用例原有测试目标、所属模块和其他内容，不修改账号模块。",
        CASES,
    )
    assert not result.get("error")
    assert set(result["ids"]) == {CASES[0]["id"], CASES[1]["id"]}


@pytest.mark.parametrize(
    "instruction", ["修改「未支付」模块的优先级为P0", "修改未支付模块的优先级为P0"]
)
def test_unknown_module_suffix_cannot_select_existing_module(instruction):
    cases = [{**CASES[0], "module": "支付"}]
    assert resolve_scope(instruction, cases)["error"]


def test_explicit_case_key_takes_precedence_over_new_title_matching_other_case():
    cases = [
        {**CASES[0], "case_key": "TC-1", "title": "支付成功验证"},
        {**CASES[1], "case_key": "TC-2", "title": "支付失败验证"},
    ]
    assert resolve_scope("修改 TC-1 的标题为「支付失败验证」", cases)["ids"] == [cases[0]["id"]]


def test_semantic_target_without_module_marker_cannot_bypass_explicit_missing_module(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda db, conversation: CASES)
    conversation = SimpleNamespace(collection_id=uuid4(), context={"phase": "maintenance"})
    payload = ConversationMessageCreate(content="修改「未支付」模块，优先级统一改为P0。")
    _, error = case_scope_module._resolve_action_scope(
        None, conversation, payload, "CASE_MODIFY", "未支付"
    )
    assert error and "未找到指定模块" in error


def test_semantic_generation_can_intentionally_create_unknown_module(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda db, conversation: CASES)
    conversation = SimpleNamespace(collection_id=uuid4(), context={"phase": "maintenance"})
    payload = ConversationMessageCreate(
        content="新增「发票」模块，生成10条用例。", target_case_ids=[CASES[0]["id"]]
    )
    resolved, error = case_scope_module._resolve_action_scope(
        None, conversation, payload, "CASE_GENERATE", "发票"
    )
    assert error is None
    assert resolved.target_case_ids == []


def test_numeric_candidate_identity_requires_an_explicit_reference():
    cases = [
        {"id": "candidate-2", "case_key": "2", "title": "错误密码登录", "module": "账号登录"},
        {"id": "candidate-3", "case_key": "3", "title": "锁定账号登录", "module": "账号登录"},
    ]
    assert resolve_scope("重写剩余未纳入的2条候选用例，最多3步", cases) is None
    assert resolve_scope("修改候选 2 的步骤", cases)["ids"] == ["candidate-2"]
    assert resolve_scope("修改用例编号3的前置条件", cases)["ids"] == ["candidate-3"]


def test_other_modules_unchanged_is_a_guard_not_an_unknown_module():
    cases = [
        {"id": "one", "case_key": "TC-1", "title": "目标用例", "module": "预约变更"},
        {"id": "two", "case_key": "TC-2", "title": "保留用例", "module": "签到与释放"},
    ]
    result = resolve_scope("整体重写“预约变更”模块的全部10条候选，其他模块不要动。", cases)
    assert result["ids"] == ["one"]
    assert resolve_scope("其他模块不要动。", cases).get("error")


def test_preserve_title_and_module_is_not_a_module_name():
    cases = [
        {"id": "one", "case_key": "TC-1", "title": "目标用例", "module": "预约变更"},
        {"id": "two", "case_key": "TC-2", "title": "保留用例", "module": "签到与释放"},
    ]
    content = (
        "还是“预约变更”模块这10条候选，改成页面测试。保留必要的业务边界、原标题和模块，其他模块不要动"
        "。"
    )
    assert resolve_scope(content, cases)["ids"] == ["one"]
    assert resolve_scope("修改“预约变更”模块，保留“预约变更”模块。", cases).get("error")


@pytest.mark.parametrize(
    "text",
    [
        "把登录模块中涉及短信验证码的用例优先级改为P0",
        "仅修改登录模块里包含验证码的用例",
        "修改登录模块中失败场景的用例",
        "Modify login cases that involve SMS verification",
        "修改「登录模块中涉及验证码的用例」，优先级改为P0",
        "修改登录模块中标签为安全的用例",
        "修改登录模块中步骤少于3个的用例",
    ],
)
def test_mutation_conditions_cannot_expand_to_whole_module(text, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock

    from casepilot_api.conversations import _resolve_action_scope
    from casepilot_api.schemas import ConversationMessageCreate

    db = Mock()
    from casepilot_api.conversation import scope as case_scope_module

    monkeypatch.setattr(
        case_scope_module,
        "_load_scope_snapshots",
        lambda *args: [
            {**CASES[0], "module": "登录"},
            {**CASES[1], "module": "登录"},
        ],
    )

    def unavailable(*args, **kwargs):
        raise ValueError("ambiguous")

    monkeypatch.setattr(case_scope_module, "select_query_case_ids", unavailable)
    conversation = SimpleNamespace(collection_id=uuid4(), context={"phase": "maintenance"})
    resolved, error = _resolve_action_scope(
        db, conversation, ConversationMessageCreate(content=text), "CASE_MODIFY", "登录"
    )
    assert error
    assert not resolved.target_case_ids
    db.execute.assert_not_called()


def test_quoted_new_content_is_not_a_scope_condition():
    from casepilot_api.case_scope import unsupported_mutation_condition

    assert not unsupported_mutation_condition("当前用例标题改为「涉及短信验证码的用例」")
    assert not unsupported_mutation_condition("修改登录模块的P1用例，优先级改为P0")


def test_fresh_generation_business_state_is_not_a_mutation_guard(monkeypatch):
    from types import SimpleNamespace

    from casepilot_api.conversation import scope as case_scope_module
    from casepilot_api.schemas import ConversationMessageCreate

    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda db, conversation: [])
    conversation = SimpleNamespace(collection_id=uuid4(), context={"phase": "maintenance"})
    payload = ConversationMessageCreate(content="生成2条登录用例：密码错误时保持未登录")
    resolved, error = case_scope_module._resolve_action_scope(
        None, conversation, payload, "CASE_GENERATE", "账号登录"
    )
    assert error is None
    assert resolved.content == payload.content
    assert resolved.target_case_ids == []


def test_explicit_case_exclusion_preserves_positive_module_scope():
    cases = [
        {"id": "1", "case_key": "QA-1", "module": "登录", "title": "验证码登录"},
        {"id": "2", "case_key": "QA-2", "module": "登录", "title": "密码登录"},
        {"id": "3", "case_key": "QA-3", "module": "订单", "title": "库存不足"},
    ]
    assert resolve_scope(
        "将登录模块的用例优先级改为P2，但排除用例 QA-1，其他字段和订单模块不变",
        cases,
    )["ids"] == ["2"]
    assert resolve_scope(
        "删除登录模块的用例，但排除用例 QA-1，订单模块保持不变",
        cases,
    )["ids"] == ["2"]
    assert resolve_scope("修改登录模块的用例，订单模块保持不变", cases)["ids"] == ["1", "2"]
    assert resolve_scope("查询全部用例，排除QA-1、QA-2", cases)["ids"] == ["3"]
    assert resolve_scope("查询登录模块，排除QA-1、QA-2", cases)["ids"] == []
    for content in [
        "修改登录模块，排除QA-404",
        "修改登录模块，排除失败用例",
        "排除QA-1",
        "修改登录模块，排除QA-1, QA-2",
    ]:
        assert resolve_scope(content, cases).get("error"), content


@pytest.mark.parametrize("value", ["支付成功", "TC-10", "支付/退款"])
def test_assignment_values_do_not_become_case_or_module_targets(value):
    assert resolve_scope(f"把刚才查到的用例标题改为「{value}」", CASES) is None
    assert resolve_scope(f"把用例 TC-2 标题改为「{value}」", CASES)["ids"] == [CASES[2]["id"]]


@pytest.mark.parametrize("missing", ["QA-NOT-EXIST-999", "EXT-999", "TC-999"])
def test_mixed_imported_case_keys_reject_unknown_references(missing):
    cases = [{**CASES[0], "case_key": "QA-VALID-1"}]
    assert resolve_scope(f"将用例 QA-VALID-1 和 {missing} 的优先级改为P2", cases)["error"]
    assert resolve_scope(
        "将用例 QA-VALID-1 的标题改为「QA-NOT-EXIST-999」",
        cases,
    )["ids"] == [cases[0]["id"]]


@pytest.mark.parametrize(
    "suffix", ["仅此字段，其余保持原样，先给我审阅。", "其他字段保持不变。", "其余保持原样。"]
)
def test_field_preservation_uses_only_bound_edit_selection(suffix):
    text = "把选中用例优先级改为P1。" + suffix
    assert resolve_scope(text, CASES[:1], selected_for_edit=True) is None
    assert resolve_scope(text, CASES[:1])["error"]


@pytest.mark.parametrize("text", [
    "把选中用例优先级改为P1。其他字段保持不变。不要修改 TC-1。",
    "把选中用例优先级改为P1。保持 TC-1 不变。",
    "把选中用例优先级改为P1。其余支付模块保持原样。",
    "修改 TC-999 的标题。其他字段保持不变。",
    "修改 TC-1 的优先级。不要修改 TC-1。",
    "其余保持原样。",
])
def test_field_preservation_does_not_erase_scope_guards(text):
    assert resolve_scope(text, CASES[:1], selected_for_edit=True)["error"]


@pytest.mark.parametrize("suffix", ["不要修改。", "请勿删除", "无需改写！"])
def test_selected_read_only_query_keeps_implicit_selection(suffix):
    text = "只查询选中用例的标题，" + suffix
    assert resolve_scope(text, CASES, selected_for_query=True) is None
    assert resolve_scope(text, CASES)["error"]
    assert resolve_scope(text, CASES, selected_for_edit=True)["error"]


@pytest.mark.parametrize("suffix", ["不要修改 TC-1", "不要删除支付模块", "其余用例保持不变"])
def test_selected_query_does_not_ignore_qualified_exclusions(suffix):
    assert resolve_scope("查询选中用例，" + suffix, CASES, selected_for_query=True)["error"]


def test_direct_brief_answer_is_not_a_standalone_query():
    reply = "测试对象是支付文档中的订单支付成功流程。"
    assert classify_intent(reply, phase="brief_review")[0] == "CASE_GENERATE"
    assert classify_intent("成功标准为订单可查询", phase="brief_review")[0] == "CASE_GENERATE"
    assert classify_intent("测试对象是什么？", phase="brief_review")[0] == "KNOWLEDGE_QA"
    assert classify_intent("测试对象是支付吗？", phase="brief_review")[0] == "KNOWLEDGE_QA"
    assert classify_intent(reply)[0] == "KNOWLEDGE_QA"
