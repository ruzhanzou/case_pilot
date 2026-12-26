from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from casepilot_api.agent_router import CaseScopeDecision
from casepilot_api.conversation import actions, runtime
from casepilot_api.conversation import scope as case_scope_module
from casepilot_api.schemas import ConversationMessageCreate


@pytest.fixture
def scope(monkeypatch):
    cases = [
        dict(
            id=str(uuid4()),
            case_key=f"QA-{i}",
            title="验证",
            module="登录",
            steps=[{"action": "发送验证码", "expected": "成功"}],
        )
        for i in range(2)
    ]
    conversation = SimpleNamespace(id=uuid4(), collection_id=uuid4(), context={})
    db = Mock()
    db.scalars.return_value = []
    db.scalar.return_value = None
    monkeypatch.setattr(runtime.settings, "agent_provider", "openai_compatible")
    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: cases)
    monkeypatch.setattr(case_scope_module, "_expand_conversation_targets", lambda db, c, p: p)
    monkeypatch.setattr(
        case_scope_module,
        "resolve_scope",
        Mock(side_effect=AssertionError("rule selection called")),
    )
    selector = Mock(
        return_value=CaseScopeDecision(
            ids=[cases[1]["id"]],
            ambiguous=False,
            clarification="",
            reference="none",
            referenced_case_keys=[],
            requested_count=None,
        )
    )
    monkeypatch.setattr(case_scope_module, "select_case_scope", selector)
    return db, conversation, cases, selector


@pytest.mark.parametrize("intent", ["CASE_QUERY", "CASE_MODIFY", "CASE_DELETE", "CASE_GENERATE"])
def test_model_receives_full_request_catalog_and_selection_context(scope, intent):
    db, conversation, cases, selector = scope
    payload = ConversationMessageCreate(
        content="选择正文包含验证码的用例，排除P0", target_case_ids=[cases[0]["id"]]
    )
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, payload, intent, "登录"
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]
    assert selector.call_args.args[0] == payload.content
    assert selector.call_args.args[1][0]["steps"] == cases[0]["steps"]
    assert selector.call_args.args[2]["selected_ids"] == [cases[0]["id"]]


def test_no_explicit_selection_does_not_expand_to_whole_collection(scope, monkeypatch):
    db, conversation, cases, selector = scope
    expand = Mock(side_effect=AssertionError("implicit collection selection"))
    monkeypatch.setattr(case_scope_module, "_expand_conversation_targets", expand)
    result, error = case_scope_module._resolve_model_scope(
        db,
        conversation,
        ConversationMessageCreate(content="找登录用例参考，只改写QA-1，其他用例不变"),
        "CASE_MODIFY",
    )
    assert error is None
    assert selector.call_args.args[2]["selected_ids"] == []
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]
    expand.assert_not_called()


def test_scope_uses_routing_model_with_shared_retry_budget(scope, monkeypatch):
    db, conversation, cases, selector = scope
    monkeypatch.setattr(runtime.settings, "agent_routing_model", "fast-parser")
    monkeypatch.setattr(runtime.settings, "agent_timeout_seconds", 120)
    monkeypatch.setattr(runtime.settings, "agent_routing_timeout_seconds", 45)
    times = iter([100, 100, 130])
    monkeypatch.setattr(case_scope_module, "monotonic", lambda: next(times))
    selector.side_effect = [TimeoutError(), selector.return_value]
    result, error = case_scope_module._resolve_model_scope(
        db,
        conversation,
        ConversationMessageCreate(content="修改登录步骤", model_id="ark-code-latest"),
        "CASE_MODIFY",
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]
    assert [call.kwargs["timeout_seconds"] for call in selector.call_args_list] == [45, 15]
    assert all(call.kwargs["model_name"] == "fast-parser" for call in selector.call_args_list)


def test_scope_timeout_does_not_start_another_full_wait(scope, monkeypatch):
    db, conversation, _, selector = scope
    monkeypatch.setattr(runtime.settings, "agent_timeout_seconds", 120)
    monkeypatch.setattr(runtime.settings, "agent_routing_timeout_seconds", 45)
    times = iter([100, 100, 146])
    monkeypatch.setattr(case_scope_module, "monotonic", lambda: next(times))
    selector.side_effect = TimeoutError()
    payload = ConversationMessageCreate(content="修改登录步骤")
    with pytest.raises(HTTPException) as error:
        case_scope_module._resolve_model_scope(db, conversation, payload, "CASE_MODIFY")
    assert error.value.status_code == 503
    assert "未执行" in error.value.detail
    assert selector.call_count == 1


@pytest.mark.parametrize(
    "update",
    [
        {"ids": [str(uuid4())]},
        {"referenced_case_keys": ["QA-UNKNOWN"]},
        {"requested_count": 22},
        {"reference": "selection"},
        {"reference": "previous_query"},
        {"reference": "previous_proposal"},
        {"ambiguous": True, "clarification": "请指定目标"},
    ],
)
def test_invalid_model_scope_is_never_applied(scope, update):
    db, conversation, cases, selector = scope
    selector.return_value = selector.return_value.model_copy(update=update)
    _, error = case_scope_module._resolve_action_scope(
        db, conversation, ConversationMessageCreate(content="修改用例"), "CASE_MODIFY"
    )
    assert error


def test_explicit_current_candidate_can_be_rewritten_after_discarded_proposal(scope, monkeypatch):
    from casepilot_api.models import CaseChangeSet, ConversationOperation

    db, conversation, _, selector = scope
    candidate_id = uuid4()
    candidate = SimpleNamespace(
        id=candidate_id,
        ref="TC-PENDING-9",
        version=3,
        snapshot={"title": "待改候选", "module": "登录", "steps": []},
    )
    conversation.context = {"phase": "candidate_review"}
    source_id, change_id = uuid4(), uuid4()
    source = SimpleNamespace(
        id=source_id,
        conversation_id=conversation.id,
        related_change_set_id=change_id,
        payload={},
        result={},
    )
    discarded = SimpleNamespace(id=change_id, status="rejected", items=[])
    db.scalars.return_value = [candidate]
    db.scalar.return_value = None
    db.get.side_effect = lambda model, key: (
        source
        if model is ConversationOperation and key == source_id
        else discarded
        if model is CaseChangeSet and key == change_id
        else None
    )
    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: [])
    selector.return_value = CaseScopeDecision(
        ids=[str(candidate_id)],
        ambiguous=False,
        clarification="",
        reference="none",
        referenced_case_keys=[candidate.ref],
        requested_count=None,
    )

    result, error = case_scope_module._resolve_model_scope(
        db,
        conversation,
        ConversationMessageCreate(
            content=f"刚才那版不要，重新修改候选 {candidate.ref}",
            source_operation_id=source_id,
        ),
        "CASE_MODIFY",
    )

    assert error is None
    assert [item.ref for item in result.target_candidate_snapshots] == [candidate.ref]


def test_relative_scope_receives_selection_in_display_order(scope):
    db, conversation, cases, selector = scope
    ordered_ids = sorted([case["id"] for case in cases], reverse=True)
    case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(content="只改前一条", target_case_ids=ordered_ids),
        "CASE_MODIFY",
    )
    assert selector.call_args.args[2]["selected_ids"] == ordered_ids


def test_model_failure_never_falls_back_to_all_cases(scope):
    db, conversation, _, selector = scope
    selector.side_effect = TimeoutError()
    with pytest.raises(HTTPException) as error:
        case_scope_module._resolve_action_scope(
            db, conversation, ConversationMessageCreate(content="删除全部"), "CASE_DELETE"
        )
    assert error.value.status_code == 503
    assert "未执行" in error.value.detail


@pytest.mark.parametrize(
    "intent,has_error", [("CASE_QUERY", False), ("CASE_DELETE", True), ("CASE_MODIFY", True)]
)
def test_empty_latest_query_is_preserved(scope, intent, has_error):
    db, conversation, _, selector = scope
    db.scalar.return_value = SimpleNamespace(
        conversation_id=conversation.id, id=uuid4(), target={"case_ids": []}
    )
    selector.return_value = selector.return_value.model_copy(
        update={"ids": [], "reference": "previous_query"}
    )
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, ConversationMessageCreate(content="刚才查询到的用例"), intent
    )
    assert bool(error) == has_error
    assert result.target_case_ids == []
    assert selector.call_args.args[2]["latest_query"]["ids"] == []


def test_candidates_are_selected_by_model_and_mapped_to_snapshots(scope):
    db, conversation, cases, selector = scope
    candidate = SimpleNamespace(
        id=uuid4(), ref="candidate-1", version=1, snapshot={"title": "候选验证"}
    )
    db.scalars.return_value = [candidate]
    selector.return_value = selector.return_value.model_copy(
        update={"ids": [str(candidate.id), cases[0]["id"]]}
    )
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, ConversationMessageCreate(content="查询正式和候选"), "CASE_QUERY"
    )
    assert error is None
    assert result.target_candidate_snapshots[0].ref == candidate.ref
    assert list(map(str, result.target_case_ids)) == [cases[0]["id"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("changes_scope", [True, False])
async def test_resume_text_reselects_instead_of_freezing_stale_ui_targets(
    monkeypatch, changes_scope
):
    from httpx import ASGITransport, AsyncClient

    from casepilot_api.main import app

    monkeypatch.setattr(runtime.settings, "agent_provider", "mock")
    dispatched = []
    monkeypatch.setattr(runtime, "enqueue_task", lambda *a, **k: dispatched.append(a))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        registered = await client.post(
            "/api/v1/auth/register",
            json={
                "email": f"model-scope-{uuid4().hex}@casepilot.test",
                "display_name": "Model scope",
                "password": "CasePilot123!",
            },
        )
        assert registered.status_code == 201
        space = registered.json()["spaces"][0]["id"]
        collection = (await client.get(f"/api/v1/spaces/{space}/collections")).json()[0]["id"]
        cases = []
        for title in ["短信登录", "密码登录"]:
            response = await client.post(
                f"/api/v1/collections/{collection}/test-cases",
                json={
                    "title": title,
                    "module": "登录",
                    "steps": [{"action": "登录", "expected": "成功"}],
                },
            )
            assert response.status_code == 201
            cases.append(response.json())
        workspace = (await client.put(f"/api/v1/collections/{collection}/workspace")).json()["id"]
        response = await client.post(
            f"/api/v1/conversations/{workspace}/messages",
            json={
                "content": "把登录模块用例优先级改为P2",
                "intent_override": "CASE_MODIFY",
                "target_case_ids": [case["id"] for case in cases],
            },
        )
        assert response.status_code == 202, response.text
        operation = response.json()["operation_plan"]["operations"][0]["id"]
        expected_ids = [cases[1]["id"]] if changes_scope else [case["id"] for case in cases]
        selector = Mock(
            return_value=CaseScopeDecision(
                ids=expected_ids,
                ambiguous=False,
                clarification="",
                reference="none",
                referenced_case_keys=[],
                requested_count=len(expected_ids),
            )
        )
        monkeypatch.setattr(runtime.settings, "agent_provider", "openai_compatible")
        monkeypatch.setattr(case_scope_module, "select_case_scope", selector)
        from casepilot_api.rewrite_dialogue import RewriteReply

        monkeypatch.setattr(
            runtime,
            "interpret_rewrite_reply",
            lambda *a, **k: RewriteReply(
                action="update",
                scope_action="replace" if changes_scope else "preserve",
                scope_instruction=f"仅用例 {cases[1]['case_key']}" if changes_scope else "",
                requirements="优先级改为P2；步骤更清晰",
            ),
        )
        resume = f"/api/v1/conversation-operations/{operation}/resume"
        corrected = await client.post(
            resume,
            json={
                "content": f"范围缩小为仅用例 {cases[1]['case_key']}，优先级改为P2"
                if changes_scope
                else "步骤更清晰",
                "targets": [{"kind": "case", "case_ids": [case["id"] for case in cases]}],
            },
        )
        assert corrected.status_code == 202, corrected.text
        assert set(corrected.json()["assistant_message"]["target_case_ids"]) == set(expected_ids)
        if changes_scope:
            assert selector.call_args.args[0] == f"仅用例 {cases[1]['case_key']}"
        assert selector.call_count == int(changes_scope)
        assert not dispatched
        confirmed = await client.post(resume, json={"confirm_modification": True})
        assert confirmed.status_code == 202, confirmed.text
        assert confirmed.json()["action"]["job_id"]
        assert selector.call_count == int(changes_scope)
        assert len(dispatched) == 1


def test_scope_transient_failure_retries_without_changing_catalog(scope):
    db, conversation, cases, selector = scope
    valid = selector.return_value
    selector.side_effect = [TimeoutError(), valid]
    payload = ConversationMessageCreate(content="改写登录模块用例，步骤更清晰")
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, payload, "CASE_MODIFY"
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]
    assert selector.call_count == 2
    first, second = selector.call_args_list
    assert first.args == second.args
    assert {k: v for k, v in first.kwargs.items() if k != "timeout_seconds"} == {
        k: v for k, v in second.kwargs.items() if k != "timeout_seconds"
    }
    assert 0 < second.kwargs["timeout_seconds"] <= first.kwargs["timeout_seconds"]


def test_router_scope_question_cannot_bypass_catalog_selector(monkeypatch):
    from casepilot_api import collection_references

    # This unit double isolates legacy routing; real reference authorization has PG tests.
    monkeypatch.setattr(collection_references, "merge_references", lambda db, c, p: p)

    monkeypatch.setattr(runtime.settings, "agent_provider", "openai_compatible")
    monkeypatch.setattr(
        actions, "_collection_gate", lambda *args, resolved_collection=None: None
    )
    monkeypatch.setattr(actions, "_link_rewrite_round", lambda db, c, op, p: p)
    payload = ConversationMessageCreate(content="查询前置条件包含只读审计账号的正式用例")
    operation = SimpleNamespace(
        payload={
            "plan": {
                "clarification_questions": ["请指定要处理的模块名称或用例编号。"],
                "clarification_kind": "scope",
                "reason_codes": ["TARGET_EVIDENCE_NOT_IN_REQUEST"],
                "routing_source": "semantic",
            }
        }
    )
    db = Mock()
    db.get.return_value = operation
    selector = Mock(return_value=(payload, "来自模型选择器的澄清"))
    monkeypatch.setattr(case_scope_module, "_resolve_model_scope", selector)
    result, action, _ = actions._start_action(
        db,
        None,
        SimpleNamespace(id=uuid4(), collection_id=uuid4(), context={}),
        SimpleNamespace(content=payload.content),
        payload,
        "CASE_QUERY",
        1.0,
        uuid4(),
    )
    assert selector.call_count == 1
    assert result.content == "来自模型选择器的澄清"
    assert action["type"] == "clarification"


def test_invalid_field_value_reference_is_reselected_with_grounded_feedback(scope):
    db, conversation, cases, selector = scope
    valid = selector.return_value
    selector.side_effect = [valid.model_copy(update={"referenced_case_keys": ["改P2"]}), valid]
    payload = ConversationMessageCreate(content="刚才说错了，改P2，标题不要动。")
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, payload, "CASE_MODIFY"
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]
    assert selector.call_count == 2
    assert selector.call_args.args[0] == payload.content
    assert selector.call_args.args[2]["validation_feedback"]["unknown_references"] == ["改P2"]


def test_reselection_cannot_hide_a_missing_explicit_target(scope):
    db, conversation, _, selector = scope
    selector.return_value = selector.return_value.model_copy(
        update={"referenced_case_keys": ["QA-MISSING"]}
    )
    _, error = case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(content="修改QA-MISSING优先级为P2"),
        "CASE_MODIFY",
    )
    assert "不在当前集合" in error
    assert selector.call_count == 2


def test_scope_transport_compacts_ids_and_restores_exact_membership(monkeypatch):
    import json

    import agents

    from casepilot_api.agent_router import select_case_scope

    ids = [str(uuid4()) for _ in range(1000)]
    observed = {}

    def run(agent, payload, **kwargs):
        observed.update(json.loads(payload))
        return SimpleNamespace(
            final_output=CaseScopeDecision(
                ids=["c0", "c999"],
                ambiguous=False,
                clarification="",
                reference="selection",
                referenced_case_keys=[],
                requested_count=2,
            )
        )

    monkeypatch.setattr(agents.Runner, "run_sync", run)
    decision = select_case_scope(
        "修改勾选的两条用例",
        [{"id": value, "case_key": f"QA-{i}"} for i, value in enumerate(ids)],
        {"selected_ids": [ids[0], ids[-1]], "latest_query": {"ids": [ids[-1]]}},
        intent="CASE_MODIFY",
        model_name="test",
        base_url="http://localhost:9999",
        api_key="test-fixture",
        timeout_seconds=1,
        tracing_enabled=False,
    )
    assert observed["context"]["selected_ids"] == ["c0", "c999"]
    assert observed["context"]["latest_query"]["ids"] == ["c999"]
    assert observed["cases"][-1]["source_id"] == ids[-1]
    assert decision.ids == [ids[0], ids[-1]]


def test_scope_transport_rejects_unknown_short_reference(monkeypatch):
    import agents

    from casepilot_api.agent_router import select_case_scope

    monkeypatch.setattr(
        agents.Runner,
        "run_sync",
        lambda *a, **kw: SimpleNamespace(
            final_output=CaseScopeDecision(
                ids=["c1"],
                ambiguous=False,
                clarification="",
                reference="none",
                referenced_case_keys=[],
                requested_count=None,
            )
        ),
    )
    with pytest.raises(ValueError, match="unknown_reference"):
        select_case_scope(
            "改所有用例",
            [{"id": str(uuid4())}],
            {},
            intent="CASE_MODIFY",
            model_name="test",
            base_url="http://localhost:9999",
            api_key="test-fixture",
            timeout_seconds=1,
            tracing_enabled=False,
        )


def test_existing_proposal_asset_id_is_a_valid_reference(scope):
    db, conversation, cases, selector = scope
    selector.return_value = selector.return_value.model_copy(
        update={
            "referenced_case_keys": [cases[1]["id"]],
        }
    )
    result, error = case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(content="这条优先级改P2，保留标题"),
        "CASE_MODIFY",
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [cases[1]["id"]]


@pytest.mark.parametrize(
    "refs,expected",
    [
        (["c0..c1", "c3"], [0, 1, 3]),
        (["c0..c1", "c1"], [0, 1]),
        (["c0..c4"], None),
        (["c2..c0"], None),
    ],
)
def test_scope_ranges_are_bounded_and_preserve_excluded_gaps(monkeypatch, refs, expected):
    import agents

    from casepilot_api.agent_router import select_case_scope

    ids = [str(uuid4()) for _ in range(4)]
    monkeypatch.setattr(
        agents.Runner,
        "run_sync",
        lambda *a, **kw: SimpleNamespace(
            final_output=CaseScopeDecision(
                ids=refs,
                ambiguous=False,
                clarification="",
                reference="none",
                referenced_case_keys=[],
                requested_count=None,
            )
        ),
    )

    def select():
        return select_case_scope(
            "除第三条以外修改其余用例",
            [{"id": ref} for ref in ids],
            {},
            intent="CASE_MODIFY",
            model_name="test",
            base_url="http://localhost:9999",
            api_key="test-fixture",
            timeout_seconds=1,
            tracing_enabled=False,
        )

    if expected is None:
        with pytest.raises(ValueError, match="unknown_reference"):
            select()
    else:
        assert select().ids == [ids[index] for index in expected]


def test_polish_explicit_selection_skips_model(scope):
    db, conversation, cases, selector = scope
    payload = ConversationMessageCreate(
        content="润色标题",
        target_scope="selected",
        targets=[{"kind": "case", "case_ids": [cases[0]["id"]]}],
        target_case_ids=[cases[0]["id"]],
    )
    result, error = case_scope_module._resolve_action_scope(
        db, conversation, payload, "CASE_MODIFY"
    )
    assert error is None
    assert result.target_case_ids == payload.target_case_ids
    selector.assert_not_called()


@pytest.mark.parametrize("targets", [[], [{"kind": "module", "module": "登录"}]])
def test_polish_never_expands_missing_selection(scope, targets):
    db, conversation, _, selector = scope
    _, error = case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(content="润色", target_scope="selected", targets=targets),
        "CASE_MODIFY",
    )
    assert error
    selector.assert_not_called()


def test_polish_does_not_silently_drop_missing_candidate(scope):
    db, conversation, cases, selector = scope
    _, error = case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(
            content="润色",
            target_scope="selected",
            targets=[{"kind": "case", "case_ids": [cases[0]["id"]], "candidate_refs": ["missing"]}],
            target_case_ids=[cases[0]["id"]],
        ),
        "CASE_MODIFY",
    )
    assert error
    selector.assert_not_called()


def test_exact_case_query_in_large_collection_uses_semantic_filter(scope, monkeypatch):
    db, conversation, cases, selector = scope
    catalog = [{**cases[0], "id": str(uuid4()), "case_key": f"BIG-{i}"} for i in range(2001)]
    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: catalog)
    from casepilot_api import scope_filter

    filtered = Mock(
        return_value=CaseScopeDecision(
            ids=[catalog[-1]["id"]],
            ambiguous=False,
            clarification="",
            reference="none",
            referenced_case_keys=["BIG-2000"],
            requested_count=1,
        )
    )
    monkeypatch.setattr(scope_filter, "select_large_scope", filtered)
    result, error = case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content="查询 BIG-2000"), "CASE_QUERY"
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [catalog[-1]["id"]]
    filtered.assert_called_once()
    selector.assert_not_called()


def test_complex_large_scope_uses_filter_selector(scope, monkeypatch):
    from casepilot_api import scope_filter

    db, conversation, cases, selector = scope
    catalog = [{**cases[0], "id": str(uuid4()), "case_key": f"BIG-{i}"} for i in range(2001)]
    monkeypatch.setattr(case_scope_module, "_load_scope_snapshots", lambda *args: catalog)
    filtered = Mock(
        return_value=CaseScopeDecision(
            ids=[catalog[-1]["id"]],
            ambiguous=False,
            clarification="",
            reference="none",
            referenced_case_keys=[],
            requested_count=None,
        )
    )
    monkeypatch.setattr(scope_filter, "select_large_scope", filtered)
    result, error = case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content="删除登录模块但保留P0"), "CASE_DELETE"
    )
    assert error is None
    assert list(map(str, result.target_case_ids)) == [catalog[-1]["id"]]
    filtered.assert_called_once()
    selector.assert_not_called()


def test_previous_query_scope_preserves_display_order(scope):
    db, conversation, cases, selector = scope
    # Reverse lexical UUID order so sorting cannot accidentally satisfy the test.
    ordered = sorted([c["id"] for c in cases], reverse=True)
    db.scalar.return_value = SimpleNamespace(
        id=uuid4(),
        conversation_id=conversation.id,
        target={"case_ids": ordered, "candidate_refs": []},
    )
    case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content="刚才列出的第二条改成P0"), "CASE_MODIFY"
    )
    assert selector.call_args.args[2]["latest_query"]["ids"] == ordered


def test_previous_query_order_places_candidates_before_formal_cases(scope):
    db, conversation, cases, selector = scope
    candidate_id = uuid4()
    db.scalars.return_value = [
        SimpleNamespace(
            id=candidate_id,
            ref="CAND-ORDER",
            snapshot={"title": "候选"},
            version=1,
        )
    ]
    db.scalar.return_value = SimpleNamespace(
        id=uuid4(),
        conversation_id=conversation.id,
        target={"case_ids": [cases[0]["id"]], "candidate_refs": ["CAND-ORDER"]},
    )
    case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content="刚列出的第一条"), "CASE_QUERY"
    )
    assert selector.call_args.args[2]["latest_query"]["ids"] == [str(candidate_id), cases[0]["id"]]


@pytest.mark.parametrize(
    "instruction",
    [
        "17个case太少了，增加到30个",
        "再补充13条登录用例",
        "生成三十条用例，保留已有用例",
    ],
)
def test_fresh_generation_budget_never_enters_asset_scope(scope, instruction):
    db, conversation, _, selector = scope
    selector.side_effect = AssertionError("generation budget interpreted as asset selection")
    result, error = case_scope_module._resolve_action_scope(
        db,
        conversation,
        ConversationMessageCreate(content=instruction, generation_strategy="generate"),
        "CASE_GENERATE",
    )
    assert error is None
    assert result.content == instruction
    assert result.target_case_ids == []
    assert result.target_candidate_snapshots == []
    selector.assert_not_called()


@pytest.mark.parametrize("intent", ["CASE_MODIFY", "CASE_DELETE", "CASE_QUERY"])
def test_explicit_missing_key_cannot_be_silently_corrected(scope, intent):
    db, conversation, cases, selector = scope
    result, error = case_scope_module._resolve_model_scope(
        db,
        conversation,
        ConversationMessageCreate(content="删除用例 QA-1-123456，其他不变"),
        intent,
    )
    assert "QA-1-123456" in error
    selector.assert_not_called()
    assert not result.target_case_ids


@pytest.mark.parametrize(
    "content",
    [
        "修改用例 QA-0，标题改为「用例 QA-MISSING」",
        "修改用例 QA-0，标题改为用例 QA-MISSING",
        "不是用例 QA-MISSING，而是用例 QA-0，步骤更清晰",
    ],
)
def test_target_validation_excludes_values_and_retracted_keys(scope, content):
    db, conversation, cases, selector = scope
    _, error = case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content=content), "CASE_MODIFY"
    )
    assert error is None
    selector.assert_called_once()


def test_mixed_identifier_list_cannot_drop_missing_member(scope):
    db, conversation, _, selector = scope
    _, error = case_scope_module._resolve_model_scope(
        db,
        conversation,
        ConversationMessageCreate(content="修改用例 QA-0、QA-NOTFOUND 和 QA-1，步骤清晰"),
        "CASE_MODIFY",
    )
    assert "QA-NOTFOUND" in error
    selector.assert_not_called()


@pytest.mark.parametrize(
    "content",
    [
        "查询标题包含「用例 QA-MISSING」的用例",
        "删除用例 QA-MISSING\n补充说明：不是用例 QA-MISSING，而是用例 QA-0",
        "修改用例 QA-0，标题改为「用例 QA-MISSING，候选 QA-OTHER」",
    ],
)
def test_scope_integrity_respects_content_predicates_and_correction_history(scope, content):
    db, conversation, _, selector = scope
    _, error = case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content=content), "CASE_MODIFY"
    )
    assert error is None
    selector.assert_called_once()


@pytest.mark.parametrize("content", ["删除用例编号： QA-1-INVALID", "delete case id: QA-1-INVALID"])
def test_explicit_reference_labels_allow_spaces_after_colon(scope, content):
    db, conversation, _, selector = scope
    _, error = case_scope_module._resolve_model_scope(
        db, conversation, ConversationMessageCreate(content=content), "CASE_DELETE"
    )
    assert "QA-1-INVALID" in error
    selector.assert_not_called()


@pytest.mark.parametrize("variant", ["selection", "delete", "other", "unselected", "retry"])
def test_fast_scope_still_resolves_predicates_within_selected_cases(monkeypatch, variant):
    import agents

    from casepilot_api.agent_router import select_case_scope
    from casepilot_api.config import get_settings

    monkeypatch.setattr(get_settings(), "agent_api_type", "responses")
    ids = [str(uuid4()), str(uuid4())]
    context = {"selected_ids": ids if variant != "unselected" else []}
    if variant == "retry":
        context["validation_feedback"] = {"unknown_references": ["ABC"]}

    def run(agent, prompt, **kwargs):
        assert "P1" in prompt and "P0" in prompt
        assert agent.model_settings.store is False
        assert (agent.model_settings.extra_body or {}) == (
            {"thinking": {"type": "disabled"}} if variant == "selection" else {}
        )
        return SimpleNamespace(final_output=CaseScopeDecision(
            ids=["c1"], ambiguous=False, clarification="", reference="selection",
            referenced_case_keys=[], requested_count=1,
        ))

    monkeypatch.setattr(agents.Runner, "run_sync", run)
    decision = select_case_scope(
        "仅修改选中的 P1 用例",
        [{"id": cid, "priority": f"P{i}"} for i, cid in enumerate(ids)],
        context, intent="CASE_DELETE" if variant == "delete" else "CASE_MODIFY",
        model_name="other" if variant == "other" else "doubao-seed-2.1-turbo",
        base_url="https://ark.cn-beijing.volces.com/api/v3",
        api_key="test-only", timeout_seconds=5, tracing_enabled=False,
    )
    assert decision.ids == [ids[1]]
