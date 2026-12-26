"""Resolve explicit, semantic and workbench targets in the current collection."""

import logging
import re
from time import monotonic
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from casepilot_api.agent_router import select_case_scope, select_query_case_ids
from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.case_management import case_to_view
from casepilot_api.case_scope import (
    PREVIOUS_QUERY_REFERENCE,
    filter_priority,
    has_content_condition,
    module_contains,
    resolve_literal_content,
    resolve_module_priority_union,
    resolve_scope,
    unsupported_mutation_condition,
)
from casepilot_api.conversation.intents import (
    ANALYSIS_INTENTS,
    ASSET_INTENTS,
    CURRENT_CASE_REFERENCE,
    PENDING_CANDIDATE_SCOPE,
)
from casepilot_api.conversation.mutations import _rewrite_proposal_source
from casepilot_api.conversation.runtime import settings
from casepilot_api.models import (
    CaseChangeSet,
    CollectionCaseMembership,
    Conversation,
    ConversationOperation,
    TestCase,
    TestCaseRevision,
    WorkspaceCandidate,
)
from casepilot_api.schemas import (
    ConversationMessageCreate,
    ConversationTarget,
    ConversationTargetSnapshot,
)


def _load_scope_snapshots(db: Session, conversation: Conversation) -> list[dict]:
    rows = db.execute(
        select(
            TestCase.id,
            TestCase.case_key,
            TestCaseRevision.title,
            TestCaseRevision.module,
            TestCaseRevision.priority,
            TestCaseRevision.description,
            TestCaseRevision.case_type,
            TestCaseRevision.tags,
            TestCaseRevision.preconditions,
            TestCaseRevision.steps,
        )
        .join(TestCaseRevision, TestCaseRevision.id == TestCase.current_revision_id)
        .join(CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id)
        .where(
            CollectionCaseMembership.collection_id == conversation.collection_id,
            TestCase.space_id == conversation.space_id,
            TestCase.deleted_at.is_(None),
        )
        .order_by(CollectionCaseMembership.position, TestCase.id)
    ).mappings()
    return [dict(row) for row in rows]


def _canonical_target_payload(db, conversation, payload):
    from casepilot_api.models import Account
    from casepilot_api.workbench_selection import canonical_scope_payload

    # Entry points already authorize this conversation. Reload its real owner
    # for the canonical resolver rather than inventing a principal or bypassing membership.
    owner = db.get(Account, conversation.account_id)
    if owner is None:
        raise HTTPException(404, "conversation_not_found")
    return canonical_scope_payload(db, owner, conversation, payload)


def _load_canonical_scope(db, conversation, payload):
    """Reload only exact authorized selection identities, independent of destination."""
    scoped = _canonical_target_payload(db, conversation, payload)
    rows = db.execute(
        select(
            TestCase.id,
            TestCase.case_key,
            TestCaseRevision.title,
            TestCaseRevision.module,
            TestCaseRevision.priority,
            TestCaseRevision.description,
            TestCaseRevision.case_type,
            TestCaseRevision.tags,
            TestCaseRevision.preconditions,
            TestCaseRevision.steps,
        )
        .join(TestCaseRevision, TestCaseRevision.id == TestCase.current_revision_id)
        .where(
            TestCase.id.in_(scoped.target_case_ids),
            TestCase.space_id == conversation.space_id,
            TestCase.deleted_at.is_(None),
        )
        .order_by(TestCase.id)
    ).mappings()
    formal = [dict(row) for row in rows]
    if {row["id"] for row in formal} != set(scoped.target_case_ids):
        raise HTTPException(409, "workbench_source_changed")
    versions = {item.ref: item.version for item in scoped.target_candidate_snapshots}
    candidates = list(
        db.scalars(
            select(WorkspaceCandidate)
            .where(
                WorkspaceCandidate.conversation_id == conversation.id,
                WorkspaceCandidate.ref.in_(versions),
                active_candidate_scope(conversation),
                WorkspaceCandidate.status == "candidate",
            )
            .order_by(WorkspaceCandidate.ref)
        )
    )
    if {item.ref for item in candidates} != set(versions) or any(
        item.version != versions[item.ref] for item in candidates
    ):
        raise HTTPException(409, "workbench_source_changed")
    return formal, candidates


def _is_inventory_query(intent: str, content: str) -> bool:
    return (
        intent == "CASE_QUERY"
        and bool(re.search(r"多少|数量|统计|汇总", content))
        and (
            ("正式" in content and "候选" in content)
            or bool(re.search(r"(?:当前)?各模块用例数量", content))
        )
    )


def _inventory_summary(case_context: list[dict]) -> str:
    lines = []
    for kind, label in (("formal", "正式用例"), ("candidate", "待审阅候选")):
        rows = [item for item in case_context if item["target_type"] == kind]
        modules: dict[str, int] = {}
        for item in rows:
            name = item["snapshot"].get("module") or "未分类"
            modules[name] = modules.get(name, 0) + 1
        lines.append(
            f"{label} {len(rows)} 条："
            + ("、".join(f"{name} {count} 条" for name, count in sorted(modules.items())) or "无")
        )
    return "\n".join(lines)


def _resolve_model_scope(db, conversation, payload, intent, *, canonical_only=False):
    from agents import ModelBehaviorError
    from openai import APIConnectionError, InternalServerError, RateLimitError
    from pydantic import ValidationError

    if canonical_only:
        formal, candidates = _load_canonical_scope(db, conversation, payload)
    else:
        formal = _load_scope_snapshots(db, conversation)
        candidates = list(
            db.scalars(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            )
        )
    formal = [{**case, "kind": "formal"} for case in formal]
    catalog = formal + [
        {**dict(c.snapshot), "id": str(c.id), "case_key": c.ref, "kind": "candidate"}
        for c in candidates
    ]
    # There are no existing assets to select in a new collection.
    if intent == "CASE_GENERATE" and not catalog:
        return payload.model_copy(
            update={"targets": [], "target_case_ids": [], "target_candidate_snapshots": []}
        ), None
    # A model may omit or silently normalize a mistyped reference. Explicitly
    # labelled identifiers must exist verbatim before any semantic selection.
    from casepilot_api.case_scope import explicit_target_keys

    known_target_keys = {str(case.get("case_key", "")).casefold() for case in catalog}
    known_target_keys.update(str(case["id"]).casefold() for case in catalog)
    missing_keys = [
        key
        for key in explicit_target_keys(payload.content)
        if key.casefold() not in known_target_keys
    ]
    if missing_keys:
        return payload, "指定编号不存在，请检查完整编号：" + "、".join(missing_keys)
    allowed = {str(case["id"]) for case in catalog}
    ref_ids = {str(case.get("case_key", "")): str(case["id"]) for case in catalog}
    # The expansion helper defaults to the collection for legacy callers. That
    # default is not a user selection and must not bias semantic scope routing.
    selected = (
        _expand_conversation_targets(db, conversation, payload)
        if payload.targets or payload.target_case_ids or payload.target_candidate_snapshots
        else payload
    )
    selected_order = list(
        dict.fromkeys(
            [str(ref) for ref in selected.target_case_ids]
            + [
                ref_ids[item.ref]
                for item in selected.target_candidate_snapshots
                if item.ref in ref_ids
            ]
        )
    )
    selected_ids = set(selected_order)
    latest = db.scalar(
        select(ConversationOperation)
        .where(
            ConversationOperation.conversation_id == conversation.id,
            ConversationOperation.intent == "CASE_QUERY",
            ConversationOperation.status == "completed",
        )
        .order_by(ConversationOperation.created_at.desc())
        .limit(1)
    )
    latest_query = None
    if latest is not None and latest.conversation_id == conversation.id:
        target = dict(latest.target)
        # Query responses display candidates first, then formal cases, retaining
        # each target list's order. Ordinal references must use that same order,
        # never lexical UUID order or the current catalog's order.
        query_ids = [ref_ids[ref] for ref in target.get("candidate_refs", []) if ref in ref_ids]
        query_ids.extend(str(ref) for ref in target.get("case_ids", []))
        latest_query = {
            "ids": list(dict.fromkeys(ref for ref in query_ids if ref in allowed)),
            "operation_id": str(latest.id),
        }
    source = (
        db.get(ConversationOperation, payload.source_operation_id)
        if payload.source_operation_id
        else None
    )
    if source is not None and source.conversation_id != conversation.id:
        return payload, "引用的结果不属于当前对话，请重新选择。"
    source = _rewrite_proposal_source(db, source)
    previous = (
        db.get(CaseChangeSet, source.related_change_set_id)
        if source and source.related_change_set_id
        else None
    )
    proposal = None
    if previous is not None:
        pending = [
            item for item in previous.items if item.get("status") not in {"applied", "rejected"}
        ]
        proposal = {
            "status": previous.status,
            "pending_ids": [ref_ids.get(str(item["ref"]), str(item["ref"])) for item in pending],
            "items": [
                {"ref": item["ref"], "snapshot": item.get("proposed_snapshot", {})}
                for item in pending
            ],
        }
    context = {
        "phase": dict(conversation.context).get("phase", "maintenance"),
        "selected_ids": [ref for ref in selected_order if ref in allowed],
        "current_case_id": str(dict(conversation.context).get("selected_case_id") or ""),
        "latest_query": latest_query,
        "proposal": proposal,
    }
    # Proposal refs are stored as asset IDs; both IDs and visible case keys are
    # legitimate references. Neither may resolve outside this catalog.
    known_keys = {key.casefold() for key in ref_ids} | {ref.casefold() for ref in allowed}
    deadline = monotonic() + settings.routing_timeout_seconds
    try:
        # A malformed model reference is not evidence that the user's target is
        # missing. Allow one grounded correction, then apply every safety check
        # below unchanged. Never silently remove unknown references or widen IDs.
        for attempt in range(2):
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError("scope_routing_budget_exhausted")
            try:
                from casepilot_api.scope_filter import select_large_scope

                selector = select_large_scope if len(catalog) > 2000 else select_case_scope
                decision = selector(
                    payload.content,
                    catalog,
                    context,
                    intent=intent,
                    model_name=settings.routing_model,
                    base_url=settings.agent_base_url,
                    api_key=settings.agent_api_key,
                    timeout_seconds=remaining,
                    tracing_enabled=settings.agent_tracing_enabled,
                )
            except (
                TimeoutError,
                APIConnectionError,
                InternalServerError,
                RateLimitError,
                ModelBehaviorError,
                ValidationError,
            ):
                if attempt:
                    raise
                continue
            unknown_keys = [
                key for key in decision.referenced_case_keys if key.casefold() not in known_keys
            ]
            if decision.ambiguous or not unknown_keys or attempt:
                break
            context = {
                **context,
                "validation_feedback": {
                    "unknown_references": unknown_keys,
                    "instruction": (
                        "核对这些值是否真是用户指定的用例编号；赋值不应作为编号。"
                        "真实缺失的编号必须澄清。"
                    ),
                },
            }
    except Exception as error:
        logging.getLogger(__name__).warning(
            "scope_interpretation_failed error_type=%s", type(error).__name__
        )
        # A failed interpretation is not evidence of an ambiguous user scope.
        # Let the request roll back instead of persisting a new clarification.
        raise HTTPException(
            status_code=503,
            detail=("用例范围分析暂时未完成，未执行本次操作；请重试，原草稿已保留。"),
        ) from error
    if decision.ambiguous:
        return payload, decision.clarification or "请补充需要选择的用例范围。"
    ids = set(decision.ids)
    if not ids.issubset(allowed):
        return payload, "模型返回的范围包含当前集合之外的用例，请重新描述目标。"
    if any(key.casefold() not in known_keys for key in decision.referenced_case_keys):
        return payload, "指定编号中有用例不在当前集合，请检查完整编号。"
    reference_ids = None
    if decision.reference == "previous_query":
        if latest_query is None:
            return payload, "没有可引用的查询结果，请先查询需要处理的用例。"
        reference_ids = set(latest_query["ids"])
    elif decision.reference == "previous_proposal":
        reference_ids = set(proposal["pending_ids"]) if proposal else set()
    elif decision.reference == "selection":
        reference_ids = selected_ids & allowed
        if not reference_ids and context["current_case_id"] in allowed:
            reference_ids = {context["current_case_id"]}
    if reference_ids is not None and not ids.issubset(reference_ids):
        return payload, "选择结果超出了引用范围，请确认需要处理的用例。"
    if decision.requested_count is not None and decision.requested_count != len(ids):
        return payload, f"当前匹配 {len(ids)} 条用例，与指定数量不一致，请确认范围。"
    if not ids and intent in {"CASE_MODIFY", "CASE_DELETE"}:
        return payload, "当前范围没有匹配用例，请重新描述目标；本次没有修改或删除用例。"
    return payload.model_copy(
        update={
            "targets": [],
            "target_case_ids": [UUID(str(case["id"])) for case in formal if str(case["id"]) in ids],
            "target_candidate_snapshots": [
                ConversationTargetSnapshot(ref=c.ref, version=c.version, snapshot=dict(c.snapshot))
                for c in candidates
                if str(c.id) in ids
            ],
        }
    ), None


def _resolve_workbench_scope(db, conversation, payload, intent):
    """NL predicates narrow canonical selection; selection is never blanket approval."""
    if settings.agent_provider != "mock":
        return _resolve_model_scope(db, conversation, payload, intent, canonical_only=True)
    formal, candidates = _load_canonical_scope(db, conversation, payload)
    snapshots = formal + [
        {**dict(item.snapshot), "id": str(item.id), "case_key": item.ref} for item in candidates
    ]
    scope = resolve_scope(payload.content, snapshots, selected_for_edit=intent == "CASE_MODIFY")
    if scope and scope.get("error"):
        return payload, scope["error"]
    if unsupported_mutation_condition(payload.content) and not (
        scope and scope.get("exclusion_scope_text")
    ):
        return payload, "请明确当前选择范围内符合条件的具体用例；本次没有修改或删除用例。"
    ids = (
        set(map(str, scope["ids"]))
        if scope is not None
        else {str(item["id"]) for item in snapshots}
    )
    selected = filter_priority(
        (scope or {}).get("exclusion_scope_text", payload.content),
        [item for item in snapshots if str(item["id"]) in ids],
        mutation=True,
    )
    ids = {str(item["id"]) for item in selected}
    if not ids:
        return payload, "当前选择范围没有匹配用例；本次没有修改或删除用例。"
    return payload.model_copy(
        update={
            "targets": [],
            "target_case_ids": [UUID(str(item["id"])) for item in formal if str(item["id"]) in ids],
            "target_candidate_snapshots": [
                ConversationTargetSnapshot(
                    ref=item.ref, version=item.version, snapshot=dict(item.snapshot)
                )
                for item in candidates
                if str(item.id) in ids
            ],
        }
    ), None


def _resolve_action_scope(
    db: Session,
    conversation: Conversation,
    payload: ConversationMessageCreate,
    intent: str,
    scope_text: str | None = None,
    *,
    mutation_scope: bool = False,
) -> tuple[ConversationMessageCreate, str | None]:
    if conversation.collection_id is None:
        return payload, None
    # Fresh generation has an output budget, not an existing-asset scope.
    # Reuse and rewrite paths still resolve and validate their source assets.
    if intent == "CASE_GENERATE" and payload.generation_strategy == "generate":
        return payload.model_copy(
            update={"targets": [], "target_case_ids": [], "target_candidate_snapshots": []}
        ), None
    # The polish dialog binds its instruction to an explicit selection. Resolve
    # IDs from storage, but do not ask a model to reinterpret that selection.
    # The normal modification preview/confirmation gate still applies.
    if payload.target_scope == "selected" and intent == "CASE_MODIFY":
        if not payload.targets or any(target.kind != "case" for target in payload.targets):
            return payload, "请选择要润色的具体用例。"
        expanded = _expand_conversation_targets(db, conversation, payload)
        requested_refs = {ref for target in payload.targets for ref in target.candidate_refs}
        resolved_refs = {item.ref for item in expanded.target_candidate_snapshots}
        if (
            not expanded.target_case_ids
            and not expanded.target_candidate_snapshots
            or not requested_refs.issubset(resolved_refs)
        ):
            return payload, "选中的用例已不可用，请重新选择。"
        return expanded, None
    if settings.agent_provider != "mock":
        if intent in ASSET_INTENTS:
            return _resolve_model_scope(db, conversation, payload, intent)
        # Informational turns have no mutation scope. In particular, a negative
        # preservation clause in a question must never enter the mock parser.
        return payload, None
    # The deterministic implementation remains only for offline mock fixtures.
    if intent in {"CASE_MODIFY", "CASE_DELETE"} and any(
        unsupported_mutation_condition(text) for text in (payload.content, scope_text or "")
    ):
        if intent == "CASE_MODIFY":
            # Resolve the complete condition read-only; the modification gate
            # still previews and binds these exact assets before dispatch.
            return _resolve_action_scope(
                db, conversation, payload, "CASE_QUERY", scope_text, mutation_scope=True
            )
        exact_exclusion = (
            resolve_scope(payload.content, _load_scope_snapshots(db, conversation))
            if re.search(r"排除|除了|\b(?:except|excluding)\b", payload.content, re.I)
            else None
        )
        if not (
            exact_exclusion
            and "exclusion_scope_text" in exact_exclusion
            and not has_content_condition(exact_exclusion["exclusion_scope_text"])
        ):
            return payload, (
                "无法准确确定这个条件对应的用例，请先查询并选择具体用例，再确认修改范围。"
            )
    if (
        intent in {"CASE_DELETE", "CASE_MODIFY"}
        and PREVIOUS_QUERY_REFERENCE.search(payload.content)
        and not payload.target_case_ids
        and not payload.target_candidate_snapshots
        and not payload.targets
    ):
        source = db.scalar(
            select(ConversationOperation)
            .where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent == "CASE_QUERY",
                ConversationOperation.status == "completed",
            )
            .order_by(ConversationOperation.created_at.desc())
            .limit(1)
        )
        if source is None or source.conversation_id != conversation.id:
            return payload, "没有可引用的查询结果，请先查询需要处理的用例。"
        linked = payload.model_copy(
            update={
                "source_operation_id": source.id,
                "targets": [
                    ConversationTarget(kind="previous_result", source_operation_id=source.id)
                ],
            }
        )
        expanded = _expand_conversation_targets(db, conversation, linked)
        count = len(expanded.target_case_ids) + len(expanded.target_candidate_snapshots)
        reference_text = PREVIOUS_QUERY_REFERENCE.search(payload.content).group()
        requested = re.search(r"([0-9]+|[一二两三四五六七八九十]+)\s*条", reference_text)
        number = None
        if requested:
            value = requested.group(1)
            digits = {
                "一": 1,
                "二": 2,
                "两": 2,
                "三": 3,
                "四": 4,
                "五": 5,
                "六": 6,
                "七": 7,
                "八": 8,
                "九": 9,
            }
            if value.isdigit():
                number = int(value)
            elif value in digits:
                number = digits[value]
            else:
                tens = re.fullmatch(r"([一二两三四五六七八九])?十([一二三四五六七八九])?", value)
                if tens is None:
                    return payload, "无法确定指定的用例数量，请使用阿拉伯数字确认范围。"
                number = digits.get(tens[1], 1) * 10 + digits.get(tens[2], 0)
        if count == 0 or (number is not None and number != count):
            return payload, f"上次查询可处理的用例有 {count} 条，请确认范围后继续。"
        return expanded, None
    if _is_inventory_query(intent, payload.content):
        formal = _load_scope_snapshots(db, conversation)
        pending = list(
            db.scalars(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            )
        )
        snapshots = formal + [
            {**dict(c.snapshot), "id": str(c.id), "case_key": c.ref} for c in pending
        ]
        scope_text = re.sub(
            r"(?:当前)?各模块用例数量|(?:分别)?按模块(?:列出来|列出|统计|汇总|分组)",
            "",
            payload.content,
        )
        scope_text = re.sub(
            r"(?:不要|无需|禁止|勿|不)(?:修改|改写|调整|删除|影响)[^，,。；;\n]*", "", scope_text
        )
        scope = resolve_scope(scope_text, snapshots)
        if scope and scope.get("error"):
            return payload, scope["error"]
        selected = filter_priority(payload.content, snapshots)
        ids = {str(item["id"]) for item in selected if not scope or str(item["id"]) in scope["ids"]}
        return payload.model_copy(
            update={
                "targets": [],
                "target_case_ids": [
                    UUID(str(item["id"])) for item in formal if str(item["id"]) in ids
                ],
                "target_candidate_snapshots": [
                    ConversationTargetSnapshot(
                        ref=c.ref, version=c.version, snapshot=dict(c.snapshot)
                    )
                    for c in pending
                    if str(c.id) in ids
                ],
            }
        ), None
    candidates = (
        list(
            db.scalars(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            )
        )
        if dict(conversation.context).get("phase") == "candidate_review"
        and not (
            intent == "CASE_QUERY"
            and re.search(r"正式(?:用例|集合)|\bformal\b", payload.content, re.I)
        )
        else []
    )
    pending_review_refs = None
    review_scope_text = re.sub(r"(?:保留|保持)[^，,。；;\n]*", "", payload.content)
    if intent == "CASE_MODIFY" and re.search(
        r"未采纳(?:建议)?|未审阅|待审阅建议", review_scope_text
    ):
        source = (
            db.get(ConversationOperation, payload.source_operation_id)
            if payload.source_operation_id
            else None
        )
        source = _rewrite_proposal_source(db, source)
        previous = (
            db.get(CaseChangeSet, source.related_change_set_id)
            if source and source.related_change_set_id
            else None
        )
        if previous is None or previous.status != "ready":
            return payload, "当前没有可继续修改的待审阅建议，请明确用例范围。"
        pending_review_refs = {
            item["ref"]
            for item in previous.items
            if item.get("status") not in {"applied", "rejected"}
        }
        candidates = [item for item in candidates if item.ref in pending_review_refs]
    pending_scope = PENDING_CANDIDATE_SCOPE.search(payload.content) if candidates else None
    if pending_scope and pending_scope.group(1) and int(pending_scope.group(1)) != len(candidates):
        return (
            payload,
            f"当前剩余 {len(candidates)} 条未纳入候选，与您指定的 "
            f"{pending_scope.group(1)} 条不一致，请确认范围。",
        )
    if candidates:
        snapshots = [
            {**dict(item.snapshot), "id": str(item.id), "case_key": item.ref} for item in candidates
        ]
    else:
        snapshots = _load_scope_snapshots(db, conversation)
    if pending_review_refs is not None:
        snapshots = [
            item
            for item in snapshots
            if str(item["id"]) in pending_review_refs or item.get("case_key") in pending_review_refs
        ]
    # A fresh collection has no existing assets to protect or resolve.
    # Business requirements such as “保持未登录” are generation context.
    if intent == "CASE_GENERATE" and not snapshots:
        return payload.model_copy(
            update={"targets": [], "target_case_ids": [], "target_candidate_snapshots": []}
        ), None
    selected_for_query = (
        intent == "CASE_QUERY"
        and not mutation_scope
        and bool(payload.targets or payload.target_case_ids or payload.target_candidate_snapshots)
    )
    explicit_scope = None
    if intent == "CASE_QUERY" and has_content_condition(payload.content):
        # Model summaries can drop a branch or turn a search keyword into a
        # module. Derive the candidate scope from the complete user predicate.
        scope_text = None
    if scope_text:
        # A shortened semantic target must not bypass explicit names/guards in
        # the operation instruction (e.g. a missing module ending in a known name).
        explicit_scope = resolve_scope(
            payload.content, snapshots, selected_for_query=selected_for_query
        )
        # Preserve explicit exclusions even when the model extracts a shorter target phrase.
        guards = re.findall(
            r"(?:不要|无需|禁止|勿|不)(?:修改|改写|调整|删除|影响)[^，,。；;\n]*", payload.content
        )
        scope_text = "，".join([scope_text, *guards])
    scope = (
        explicit_scope
        if explicit_scope
        and (
            explicit_scope.get("error")
            or re.search(r"排除|除外|除了|\b(?:except|excluding)\b", payload.content, re.I)
        )
        else resolve_scope(
            scope_text if scope_text is not None else payload.content,
            snapshots,
            selected_for_query=selected_for_query,
        )
    )
    if scope is None and explicit_scope and explicit_scope.get("ids"):
        scope = explicit_scope
    if intent == "CASE_DELETE" and re.search(
        r"冗余|重复|相似|无效|过时|\b(?:duplicate|redundant|obsolete|invalid)",
        payload.content,
        re.I,
    ):
        explicit_cases = (
            scope
            and scope.get("ids")
            and not scope.get("modules")
            and not re.search(r"全部|所有|\ball\b", payload.content, re.I)
        )
        selected_cases = scope is None and re.search(
            r"选中|当前用例|selected|current case", payload.content, re.I
        )
        if not explicit_cases and not selected_cases:
            return payload, "请先检查并选择需要删除的具体用例；不会把整个模块当作重复用例删除。"
    if scope and scope.get("error"):
        if intent == "CASE_GENERATE" and "未找到指定模块" in scope["error"]:
            # A generation request may intentionally create a new module.
            return payload.model_copy(
                update={"targets": [], "target_case_ids": [], "target_candidate_snapshots": []}
            ), None
        return payload, scope["error"]
    if scope is None and pending_scope:
        scope = {"ids": [str(candidate.id) for candidate in candidates]}
    if scope is None:
        expanded = _expand_conversation_targets(db, conversation, payload)
        if expanded.targets or expanded.target_case_ids or expanded.target_candidate_snapshots:
            if intent in ANALYSIS_INTENTS | {"CASE_QUERY"} and not (
                intent == "CASE_QUERY" and has_content_condition(payload.content)
            ):
                allowed_ids = {
                    str(item["id"]) for item in filter_priority(payload.content, snapshots)
                }
                expanded = expanded.model_copy(
                    update={
                        "target_case_ids": [
                            item for item in expanded.target_case_ids if str(item) in allowed_ids
                        ],
                        "target_candidate_snapshots": [
                            item
                            for item in expanded.target_candidate_snapshots
                            if filter_priority(payload.content, [item.snapshot])
                        ],
                    }
                )
            if intent != "CASE_QUERY" or not has_content_condition(payload.content):
                return expanded, None
            # Explicit UI/previous-result selections still need content filtering.
            refs = {str(item) for item in expanded.target_case_ids}
            refs.update(item.ref for item in expanded.target_candidate_snapshots)
            scope = {
                "ids": [
                    str(item["id"])
                    for item in snapshots
                    if str(item["id"]) in refs or item.get("case_key") in refs
                ]
            }
        if intent not in ANALYSIS_INTENTS | {"CASE_QUERY"}:
            return expanded, None
        if scope is None:
            scope = {"ids": [str(item["id"]) for item in snapshots]}
    scope_ids = set(scope["ids"])
    selected = [item for item in snapshots if str(item["id"]) in scope_ids]
    # Exact exclusions have already been resolved against collection identities.
    # Reasking a model about removed IDs makes an unambiguous scope look missing.
    condition_text = scope.get("exclusion_scope_text", payload.content)
    if intent != "CASE_GENERATE" and not (
        intent == "CASE_QUERY" and has_content_condition(condition_text)
    ):
        selected = filter_priority(
            condition_text,
            selected,
            mutation=mutation_scope or intent in {"CASE_MODIFY", "CASE_DELETE"},
        )
    topic_condition = intent == "CASE_QUERY" and has_content_condition(condition_text)
    priority_union = (
        resolve_module_priority_union(condition_text, selected) if topic_condition else None
    )
    literal = resolve_literal_content(condition_text, selected) if topic_condition else None
    if priority_union is not None:
        selected = priority_union
    elif literal is not None:
        selected = filter_priority(literal[1], literal[0], mutation=mutation_scope)
    elif topic_condition and selected:
        try:
            matched_ids = set(
                select_query_case_ids(
                    condition_text,
                    selected,
                    model_name=settings.resolve_agent_model(payload.model_id),
                    base_url=settings.agent_base_url,
                    api_key=settings.agent_api_key,
                    timeout_seconds=settings.agent_timeout_seconds,
                    tracing_enabled=settings.agent_tracing_enabled,
                )
            )
        except Exception:
            return payload, "暂时无法准确匹配这些场景，请补充用例标题或编号后再查询。"
        allowed_ids = {str(item["id"]) for item in selected}
        if not matched_ids.issubset(allowed_ids):
            return payload, "查询范围未能确认，请补充用例标题或编号。"
        selected = [item for item in selected if str(item["id"]) in matched_ids]
    ids = {str(item["id"]) for item in selected}
    remaining_count = (
        re.search(r"(\d+)\s*条未采纳", payload.content) if pending_review_refs is not None else None
    )
    if remaining_count and int(remaining_count.group(1)) != len(selected):
        return payload, f"当前范围有 {len(selected)} 条待审阅建议，与指定数量不一致，请确认范围。"
    return payload.model_copy(
        update={
            "targets": [],
            "target_case_ids": [] if candidates else [UUID(str(item["id"])) for item in selected],
            "target_candidate_snapshots": [
                ConversationTargetSnapshot(
                    ref=item.ref, version=item.version, snapshot=dict(item.snapshot)
                )
                for item in candidates
                if str(item.id) in ids
            ],
        }
    ), None


def _expand_conversation_targets(
    db: Session, conversation: Conversation, payload: ConversationMessageCreate
) -> ConversationMessageCreate:
    if dict(conversation.context).get("workbench_selection"):
        # Only persisted, exact-version canonical identities may cross collection
        # boundaries. Legacy selectors still use the original membership checks.
        return _canonical_target_payload(db, conversation, payload)
    case_ids = list(payload.target_case_ids)
    candidate_snapshots = list(payload.target_candidate_snapshots)
    candidate_refs = {item.ref for item in candidate_snapshots}
    if (
        not case_ids
        and not candidate_snapshots
        and not payload.targets
        and CURRENT_CASE_REFERENCE.search(payload.content)
    ):
        selected_id = dict(conversation.context).get("selected_case_id")
        try:
            selected_uuid = UUID(str(selected_id)) if selected_id else None
        except ValueError:
            selected_uuid = None
        if selected_uuid is not None:
            candidate = db.scalar(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.id == selected_uuid,
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            )
            if candidate is not None:
                candidate_snapshots.append(
                    ConversationTargetSnapshot(
                        ref=candidate.ref,
                        version=candidate.version,
                        snapshot=dict(candidate.snapshot),
                    )
                )
                candidate_refs.add(candidate.ref)
            elif conversation.collection_id is not None:
                member_id = db.scalar(
                    select(CollectionCaseMembership.test_case_id).where(
                        CollectionCaseMembership.collection_id == conversation.collection_id,
                        CollectionCaseMembership.test_case_id == selected_uuid,
                    )
                )
                if member_id is not None:
                    case_ids.append(selected_uuid)
    for target in payload.targets:
        if target.collection_id and target.collection_id != conversation.collection_id:
            raise HTTPException(status_code=422, detail="target_collection_mismatch")
        if target.kind == "case":
            case_ids.extend(target.case_ids)
            for candidate_ref in target.candidate_refs:
                candidate = db.scalar(
                    select(WorkspaceCandidate).where(
                        WorkspaceCandidate.conversation_id == conversation.id,
                        WorkspaceCandidate.ref == candidate_ref,
                        active_candidate_scope(conversation),
                        WorkspaceCandidate.status == "candidate",
                    )
                )
                if candidate is not None and candidate.ref not in candidate_refs:
                    candidate_snapshots.append(
                        ConversationTargetSnapshot(
                            ref=candidate.ref,
                            version=candidate.version,
                            snapshot=dict(candidate.snapshot),
                        )
                    )
                    candidate_refs.add(candidate.ref)
            continue
        if target.kind == "previous_result":
            source = (
                db.get(ConversationOperation, target.source_operation_id)
                if target.source_operation_id
                else None
            )
            if source is None or source.conversation_id != conversation.id:
                raise HTTPException(status_code=422, detail="previous_result_not_found")
            # Once candidates are incorporated, dependent operations must target
            # the current formal revisions, not detached candidate snapshots.
            if (
                dict(conversation.context).get("phase") == "candidate_review"
                and dict(source.payload).get("task_intent", source.intent) == "CASE_GENERATE"
            ):
                pending = list(
                    db.scalars(
                        select(WorkspaceCandidate).where(
                            WorkspaceCandidate.conversation_id == conversation.id,
                            active_candidate_scope(conversation),
                            WorkspaceCandidate.status == "candidate",
                        )
                    )
                )
                if pending:
                    for candidate in pending:
                        if candidate.ref not in candidate_refs:
                            candidate_snapshots.append(
                                ConversationTargetSnapshot(
                                    ref=candidate.ref,
                                    version=candidate.version,
                                    snapshot=dict(candidate.snapshot),
                                )
                            )
                            candidate_refs.add(candidate.ref)
                    continue
            committed_ids = dict(source.result).get("test_case_ids", [])
            if committed_ids:
                case_ids.extend(UUID(str(item)) for item in committed_ids)
                continue
            if source.intent in ANALYSIS_INTENTS | {"CASE_QUERY", "CASE_MODIFY"}:
                case_ids.extend(UUID(str(item)) for item in dict(source.target).get("case_ids", []))
            if source.intent in ANALYSIS_INTENTS | {"CASE_QUERY", "CASE_MODIFY"}:
                for ref in dict(source.target).get("candidate_refs", []):
                    candidate = db.scalar(
                        select(WorkspaceCandidate).where(
                            WorkspaceCandidate.conversation_id == conversation.id,
                            WorkspaceCandidate.ref == ref,
                            active_candidate_scope(conversation),
                            WorkspaceCandidate.status == "candidate",
                        )
                    )
                    if candidate is not None and candidate.ref not in candidate_refs:
                        candidate_snapshots.append(
                            ConversationTargetSnapshot(
                                ref=candidate.ref,
                                version=candidate.version,
                                snapshot=dict(candidate.snapshot),
                            )
                        )
                        candidate_refs.add(candidate.ref)
            result_ids = [UUID(str(item)) for item in dict(source.result).get("candidate_ids", [])]
            for candidate in db.scalars(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.id.in_(result_ids),
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            ):
                if candidate.ref in candidate_refs:
                    continue
                candidate_snapshots.append(
                    ConversationTargetSnapshot(
                        ref=candidate.ref,
                        version=candidate.version,
                        snapshot=dict(candidate.snapshot),
                    )
                )
                candidate_refs.add(candidate.ref)
            continue
        if target.kind not in {"module", "condition"}:
            continue
        if str(dict(conversation.context).get("phase")) == "candidate_review":
            for candidate in db.scalars(
                select(WorkspaceCandidate).where(
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
            ):
                snapshot = dict(candidate.snapshot)
                matches_module = target.kind == "module" and module_contains(
                    target.module, str(snapshot.get("module", ""))
                )
                matches_condition = (
                    target.kind == "condition"
                    and target.condition in snapshot.get("preconditions", [])
                    and (
                        not target.module
                        or module_contains(target.module, str(snapshot.get("module", "")))
                    )
                )
                if (matches_module or matches_condition) and candidate.ref not in candidate_refs:
                    candidate_snapshots.append(
                        ConversationTargetSnapshot(
                            ref=candidate.ref, version=candidate.version, snapshot=snapshot
                        )
                    )
                    candidate_refs.add(candidate.ref)
            continue
        if conversation.collection_id is None:
            raise HTTPException(status_code=409, detail="conversation_collection_required")
        cases = list(
            db.scalars(
                select(TestCase)
                .join(
                    CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id
                )
                .where(
                    CollectionCaseMembership.collection_id == conversation.collection_id,
                    TestCase.deleted_at.is_(None),
                )
            )
        )
        for test_case in cases:
            view = case_to_view(db, test_case)
            if target.kind == "module" and module_contains(target.module, view.module):
                case_ids.append(test_case.id)
            if (
                target.kind == "condition"
                and target.condition in view.preconditions
                and (not target.module or module_contains(target.module, view.module))
            ):
                case_ids.append(test_case.id)
    unique_ids = list(dict.fromkeys(case_ids))
    if unique_ids:
        if conversation.collection_id is None:
            raise HTTPException(status_code=409, detail="conversation_collection_required")
        member_ids = set(
            db.scalars(
                select(CollectionCaseMembership.test_case_id).where(
                    CollectionCaseMembership.collection_id == conversation.collection_id,
                    CollectionCaseMembership.test_case_id.in_(unique_ids),
                )
            )
        )
        if member_ids != set(unique_ids):
            raise HTTPException(status_code=422, detail="target_collection_mismatch")
    return payload.model_copy(
        update={"target_case_ids": unique_ids, "target_candidate_snapshots": candidate_snapshots}
    )
