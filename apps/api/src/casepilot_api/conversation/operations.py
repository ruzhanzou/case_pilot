"""Operation confirmation, resumption, refinement, retries and answers."""

import copy
import json
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from redis import Redis
from sqlalchemy import select

from casepilot_api.agent_router import plan_intents
from casepilot_api.auth import CurrentAccount
from casepilot_api.case_management import ensure_collection, write_audit
from casepilot_api.conversation import runtime
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.actions import _start_action
from casepilot_api.conversation.attachments import _resolve_turn_attachments
from casepilot_api.conversation.intents import ANALYSIS_INTENTS, classify_intent
from casepilot_api.conversation.mutations import (
    _assert_workbench_selection,
    _capture_workbench_approval,
    _operation_prepared_request,
)
from casepilot_api.conversation.rewrite import _resume_rewrite_draft
from casepilot_api.conversation.runtime import DbSession, settings
from casepilot_api.conversation.scope import _expand_conversation_targets
from casepilot_api.conversation.views import (
    _conversation_view,
    _message_view,
    _operation_plan_view,
    _operation_runtime_status,
    _operation_view,
)
from casepilot_api.models import (
    CaseCollection,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
)
from casepilot_api.schemas import (
    ConversationMessageCreate,
    ConversationOperationCollectionConfirmRequest,
    ConversationOperationContinueRequest,
    ConversationOperationResumeRequest,
    ConversationOperationView,
    ConversationTarget,
    ConversationTurnView,
    ConversationView,
    GenerationAnswersRequest,
    IntentConfirmationRequest,
    TaskReviewDecisionUpdate,
)
from casepilot_api.submissions import after_commit

router = APIRouter()


@router.post(
    "/conversation-messages/{message_id}/confirm-intent",
    response_model=ConversationTurnView,
    status_code=202,
)
def confirm_message_intent(
    message_id: UUID, payload: IntentConfirmationRequest, account: CurrentAccount, db: DbSession
) -> ConversationTurnView:
    user_message = db.get(ConversationMessage, message_id)
    if user_message is None or user_message.role != "user":
        raise HTTPException(status_code=404, detail="conversation_message_not_found")
    conversation = _ensure_conversation(db, account.id, user_message.conversation_id)
    _require_idle_conversation(db, conversation)
    if user_message.status != "awaiting_intent":
        raise HTTPException(status_code=409, detail="message_not_awaiting_intent")
    user_message.intent = payload.intent
    user_message.intent_confidence = 1.0
    user_message.status = "completed"
    operation = db.scalar(
        select(ConversationOperation)
        .where(
            ConversationOperation.message_id == user_message.id,
            ConversationOperation.status == "awaiting_intent",
        )
        .order_by(ConversationOperation.sequence)
    )
    request_payload = _operation_prepared_request(operation, user_message)
    request_payload["intent_override"] = payload.intent
    message_input = ConversationMessageCreate.model_validate(request_payload)
    if operation is not None:
        operation.intent = payload.intent
        operation.confidence = 1.0
        operation.status = "running"
    assistant, action, task_name = _start_action(
        db,
        account,
        conversation,
        user_message,
        message_input,
        payload.intent,
        1.0,
        operation.id if operation else None,
    )
    if operation is not None:
        _operation_runtime_status(operation, assistant, action)
    if task_name and assistant.related_job_id:
        runtime.enqueue_task(
            db, task_name, [str(assistant.related_job_id)], task_id=assistant.related_job_id
        )
    db.commit()
    db.refresh(user_message)
    db.refresh(assistant)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user_message),
        assistant_message=_message_view(assistant),
        intent=payload.intent,
        intent_confidence=1.0,
        action=action,
        operation_plan=_operation_plan_view(
            list(
                db.scalars(
                    select(ConversationOperation)
                    .where(ConversationOperation.message_id == user_message.id)
                    .order_by(ConversationOperation.sequence)
                )
            )
        ),
    )


def _prepare_confirmed_context(db, account, conversation, operation, user):
    """Build an independent first version after confirming the collection."""
    from casepilot_api.conversation_projects import bind_project
    from casepilot_api.workbench_tools import run_workbench_turn

    request = ConversationMessageCreate.model_validate(_operation_prepared_request(operation, user))
    if not settings.is_conversation_model_allowed(request.model_id):
        raise HTTPException(422, "generation_model_not_configured")
    project_id = (conversation.context.get("internal_project") or {}).get("id")
    if (
        "context_project_id" in operation.payload
        and operation.payload["context_project_id"] != project_id
    ):
        raise HTTPException(409, "context_pack_changed")
    # The confirmed collection name may now identify an otherwise unbound project.
    bind_project(db, account.id, conversation, request)
    conversation.context = {
        **conversation.context,
        "context_build_enabled": True,
        "active_view": "context",
    }
    conversation.updated_at = datetime.now(UTC)
    db.flush()
    # The gate already resolved the original message's attachments. Later
    # uploads must not silently widen the material sent to the builder.
    payload = request.model_copy(
        update={
            "workbench_action": "build_context",
            "context_pack_version": 0,
            "client_request_id": operation.id,
            "inherit_attachments": False,
        }
    )
    result = run_workbench_turn(
        db,
        account,
        conversation,
        payload,
        settings,
        attachment_request=payload,
        confirmed_context_message=user,
    )
    assistant = db.get(ConversationMessage, result.assistant_message.id)
    action = result.action
    _operation_runtime_status(operation, assistant, action)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user),
        assistant_message=_message_view(assistant),
        intent=operation.intent,
        intent_confidence=operation.confidence,
        action=action,
        operation_plan=_operation_plan_view([operation]),
    )


@router.post(
    "/conversation-operations/{operation_id}/confirm-collection",
    response_model=ConversationTurnView,
    status_code=202,
)
def confirm_conversation_operation_collection(
    operation_id: UUID,
    payload: ConversationOperationCollectionConfirmRequest,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationTurnView:
    operation = db.scalar(
        select(ConversationOperation)
        .where(ConversationOperation.id == operation_id)
        .with_for_update()
    )
    if operation is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    conversation = _ensure_conversation(db, account.id, operation.conversation_id)
    db.refresh(conversation, with_for_update=True)
    choice = payload.model_dump(mode="json")
    # Receipts created before collection fields shipped have no key for empty fields.
    if not payload.create_collection_fields:
        choice.pop("create_collection_fields")
    receipt = dict(operation.payload).get("collection_confirmation_receipt")
    if receipt:
        if dict(operation.payload).get("collection_confirmation_request") != choice:
            raise HTTPException(409, "collection_confirmation_choice_mismatch")
        user_message = db.get(ConversationMessage, operation.message_id)
        assistant = db.get(ConversationMessage, UUID(receipt["assistant_message_id"]))
        if user_message is None or assistant is None:
            raise HTTPException(409, "collection_confirmation_result_unavailable")
        operations = list(
            db.scalars(
                select(ConversationOperation)
                .where(ConversationOperation.message_id == operation.message_id)
                .order_by(ConversationOperation.sequence)
            )
        )
        return ConversationTurnView(
            conversation_id=conversation.id,
            user_message=_message_view(user_message),
            assistant_message=_message_view(assistant),
            intent=operation.intent,
            intent_confidence=operation.confidence,
            action=receipt["action"],
            operation_plan=_operation_plan_view(operations),
        )
    if operation.status != "awaiting_collection":
        raise HTTPException(
            status_code=409, detail="conversation_operation_not_awaiting_collection"
        )
    predecessors = list(
        db.scalars(
            select(ConversationOperation).where(
                ConversationOperation.message_id == operation.message_id,
                ConversationOperation.sequence < operation.sequence,
            )
        )
    )
    if any(item.status not in {"completed", "skipped"} for item in predecessors):
        raise HTTPException(status_code=409, detail="conversation_operation_predecessor_pending")
    original_message = db.get(ConversationMessage, operation.message_id)
    request = _operation_prepared_request(operation, original_message)
    prepare_context = operation.payload.get("action") == "build_context"
    if prepare_context:
        if not (
            settings.workbench_agent_enabled
            and settings.workbench_agent_runtime == "codex_app_server"
        ):
            raise HTTPException(422, "context_requires_codex")
        _require_idle_conversation(db, conversation)
        _assert_workbench_selection(db, conversation, operation, account=account)
        if conversation.collection_id or not request.get("context_build_enabled"):
            raise HTTPException(409, "workbench_destination_changed")
    typed_destination = request.get("reuse_destination") is not None
    if typed_destination:
        from casepilot_api.reuse_destination import validate_choice

        validate_choice(db, account, conversation, operation, request, payload)
    if (
        not typed_destination
        and payload.collection_id is not None
        and request.get("generation_strategy") in {"select", "select_and_generate"}
    ):
        raise HTTPException(422, "generation_new_collection_required")
    # Context preparation starts its own run only after this confirmation.
    approval_binding = (
        None
        if prepare_context
        else _capture_workbench_approval(
            db, conversation, "operation_collection", operation.id, str(operation.id)
        )
    )
    if payload.collection_id is not None:
        collection = ensure_collection(db, account, payload.collection_id)
        if collection.space_id != conversation.space_id:
            raise HTTPException(status_code=422, detail="collection_space_mismatch")
    else:
        if operation.intent != "CASE_GENERATE":
            raise HTTPException(
                status_code=422, detail="collection_create_only_allowed_for_generation"
            )
        collection = CaseCollection(
            space_id=conversation.space_id,
            name=str(payload.create_collection_name).strip(),
            description="由 CasePilot 对话创建",
            custom_fields=payload.create_collection_fields,
        )
        db.add(collection)
        db.flush()
        write_audit(
            db,
            space_id=conversation.space_id,
            actor_id=account.id,
            action="collection.created",
            resource_type="case_collection",
            resource_id=collection.id,
        )
    if (
        not typed_destination
        and conversation.collection_id is not None
        and conversation.collection_id != collection.id
    ):
        raise HTTPException(status_code=409, detail="conversation_collection_locked")
    if typed_destination:
        from casepilot_api.reuse_destination import apply_destination

        apply_destination(db, account, conversation, operation, collection, request)
    elif conversation.collection_id is None and conversation.context.get("workbench_selection"):
        # A cleared selection still has a version. Only this confirmed operation
        # can follow an empty workspace to its first destination.
        from casepilot_api.workbench_selection import _write, stamp_operation_binding

        _assert_workbench_selection(db, conversation, operation, account=account)
        state = conversation.context["workbench_selection"]
        if state.get("active_collection_id") is not None or state.get("items") != []:
            raise HTTPException(409, "workbench_destination_changed")
        version = state["version"] + 1
        conversation.collection_id = collection.id
        _write(conversation, [], version, str(collection.id), "user")
        operation.payload = {
            **operation.payload,
            "prepared_request": {**request, "selection_version": version},
        }
        stamp_operation_binding(conversation, operation)
    else:
        conversation.collection_id = collection.id
    conversation.context = {
        **dict(conversation.context),
        "phase": "maintenance",
        "bound_collection_confirmed": True,
        "generation_output_collection_created": payload.collection_id is None,
    }
    operation.payload = {**dict(operation.payload), "collection_confirmation_request": choice}
    operation.status = "queued"
    operation.result = {**dict(operation.result), "confirmed_collection_id": str(collection.id)}
    db.flush()
    from casepilot_api.submissions import SubmissionTransaction
    from casepilot_api.workbench_continuation import record_approval

    owns_transaction = not isinstance(db, SubmissionTransaction)
    transaction = SubmissionTransaction(db) if owns_transaction else db
    if prepare_context:
        turn = _prepare_confirmed_context(
            transaction, account, conversation, operation, original_message
        )
    else:
        turn = resume_conversation_operation(
            operation.id, ConversationOperationResumeRequest(), account, transaction
        )
    intermediate = not turn.action.get("job_id") and turn.action.get("type") in {
        "clarification",
        "collection_confirmation",
    }
    event = record_approval(
        db,
        conversation,
        "operation_collection",
        operation.id,
        str(operation.id),
        next_job_id=turn.action.get("job_id"),
        complete=not intermediate,
        preapproval_binding=approval_binding,
        approved_destination_id=str(collection.id),
    )
    if event is not None and intermediate:
        from casepilot_api.models import WorkbenchRun
        from casepilot_api.workbench_artifact_version import operation_review_version

        run = db.get(WorkbenchRun, event.run_id)
        kind = (
            "operation_collection"
            if turn.action.get("type") == "collection_confirmation"
            else "operation_confirmation"
        )
        run.checkpoint = {
            **run.checkpoint,
            "waiting_artifact_kind": kind,
            "waiting_artifact_id": str(operation.id),
            "waiting_artifact_version": (
                str(operation.id)
                if kind == "operation_collection"
                else operation_review_version(operation)
            ),
        }
    db.commit()
    if owns_transaction:
        transaction.publish_committed_effects()
    return turn


@router.post(
    "/conversation-operations/{operation_id}/continue-in-new-conversation",
    response_model=ConversationView,
    status_code=201,
)
def continue_operation_in_new_conversation(
    operation_id: UUID,
    payload: ConversationOperationContinueRequest,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationView:
    operation = db.scalar(
        select(ConversationOperation)
        .where(ConversationOperation.id == operation_id)
        .with_for_update()
    )
    if operation is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    source = _ensure_conversation(db, account.id, operation.conversation_id)
    if operation.status != "awaiting_confirmation":
        raise HTTPException(
            status_code=409, detail="conversation_operation_not_awaiting_cross_collection"
        )
    requested_collection_id = dict(operation.result).get("requested_collection_id")
    if requested_collection_id and str(payload.collection_id) != str(requested_collection_id):
        raise HTTPException(status_code=422, detail="requested_collection_mismatch")
    collection = ensure_collection(db, account, payload.collection_id)
    if collection.space_id != source.space_id:
        raise HTTPException(status_code=422, detail="collection_space_mismatch")
    if source.collection_id == collection.id:
        raise HTTPException(status_code=409, detail="collection_already_bound")
    source_message = db.get(ConversationMessage, operation.message_id)
    instruction = str(
        source_message.content
        if source_message is not None
        else operation.payload.get("instruction") or ""
    ).strip()
    conversation = Conversation(
        space_id=source.space_id,
        collection_id=collection.id,
        account_id=account.id,
        title=(instruction[:80] or f"{collection.name} · 新对话"),
        status="active",
        context={
            "knowledge_source_ids": [],
            "document_ids": [],
            "use_space_knowledge": True,
            "phase": "maintenance",
            "draft_text": instruction,
            "active_view": "plan",
            "search_query": "",
            "filters": {},
            "chat_width": 360,
            "inspector_width": 360,
            "selected_brief_version": None,
            "title_initialized": bool(instruction),
            "bound_collection_confirmed": True,
        },
    )
    db.add(conversation)
    db.flush()
    operation.status = "skipped"
    operation.completed_at = datetime.now(UTC)
    operation.result = {
        **dict(operation.result),
        "requested_collection_id": str(collection.id),
        "continued_in_conversation_id": str(conversation.id),
    }
    source.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(conversation)
    return _conversation_view(db, conversation)


@router.patch(
    "/conversation-operations/{operation_id}/review", response_model=ConversationOperationView
)
def update_task_review(
    operation_id: UUID, payload: TaskReviewDecisionUpdate, account: CurrentAccount, db: DbSession
) -> ConversationOperationView:
    operation = db.scalar(
        select(ConversationOperation)
        .where(ConversationOperation.id == operation_id)
        .with_for_update()
    )
    if operation is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    _ensure_conversation(db, account.id, operation.conversation_id)
    if operation.status != "completed" or operation.intent not in ANALYSIS_INTENTS:
        raise HTTPException(status_code=409, detail="source_task_not_ready")
    findings = dict(operation.result).get("analysis_report", {}).get("findings", [])
    indexes = {*payload.selected, *payload.ignored, *payload.keep_by_finding}
    if any(index < 0 or index >= len(findings) for index in indexes):
        raise HTTPException(status_code=422, detail="invalid_finding_selection")
    for index, ref in payload.keep_by_finding.items():
        if ref not in findings[index].get("case_refs", []):
            raise HTTPException(status_code=422, detail="invalid_finding_selection")
    operation.result = {
        **dict(operation.result),
        "review_decisions": payload.model_dump(mode="json"),
    }
    db.commit()
    return _operation_view(operation)


@router.post(
    "/conversation-operations/{operation_id}/resume",
    response_model=ConversationTurnView,
    status_code=202,
)
def resume_conversation_operation(
    operation_id: UUID,
    supplement: ConversationOperationResumeRequest,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationTurnView:
    operation = db.scalar(
        select(ConversationOperation)
        .where(ConversationOperation.id == operation_id)
        .with_for_update()
    )
    if operation is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    conversation = _ensure_conversation(db, account.id, operation.conversation_id)
    _assert_workbench_selection(db, conversation, operation, account=account)
    _require_idle_conversation(db, conversation)
    if operation.status not in {"queued", "awaiting_intent", "awaiting_target", "failed"}:
        raise HTTPException(status_code=409, detail="conversation_operation_not_resumable")
    if operation.status == "awaiting_intent" and supplement.intent is None:
        raise HTTPException(status_code=422, detail="conversation_operation_intent_required")
    predecessors = list(
        db.scalars(
            select(ConversationOperation).where(
                ConversationOperation.message_id == operation.message_id,
                ConversationOperation.sequence < operation.sequence,
            )
        )
    )
    if any(item.status not in {"completed", "skipped"} for item in predecessors):
        raise HTTPException(status_code=409, detail="conversation_operation_predecessor_pending")
    user_message = db.get(ConversationMessage, operation.message_id)
    if user_message is None:
        raise HTTPException(status_code=404, detail="conversation_message_not_found")
    if supplement.document_ids or supplement.knowledge_source_ids:
        previous = {
            **_operation_prepared_request(operation, user_message),
            **dict(operation.payload).get("attachment_context", {}),
        }
        for field in ("document_ids", "knowledge_source_ids"):
            previous[field] = list(
                dict.fromkeys([*previous.get(field, []), *map(str, getattr(supplement, field))])
            )
        previous.setdefault("content", user_message.content)
        attachments = _resolve_turn_attachments(
            db, conversation, ConversationMessageCreate.model_validate(previous), resuming=True
        )
        attachment_context = {
            "document_ids": list(map(str, attachments.document_ids)),
            "knowledge_source_ids": list(map(str, attachments.knowledge_source_ids)),
        }
        changed = any(
            set(previous_ids) != set(attachment_context[field])
            for field, previous_ids in (
                (
                    "document_ids",
                    dict(operation.payload)
                    .get("attachment_context", {})
                    .get(
                        "document_ids",
                        _operation_prepared_request(operation, user_message).get(
                            "document_ids", []
                        ),
                    ),
                ),
                (
                    "knowledge_source_ids",
                    dict(operation.payload)
                    .get("attachment_context", {})
                    .get(
                        "knowledge_source_ids",
                        _operation_prepared_request(operation, user_message).get(
                            "knowledge_source_ids", []
                        ),
                    ),
                ),
            )
        )
        operation.payload = {
            **dict(operation.payload),
            "attachment_context": attachment_context,
            **(
                {
                    "modification_confirmation": None,
                    "last_confirmed_modification": None,
                    "prepared_modification": None,
                }
                if changed
                else {}
            ),
        }
    if (
        operation.status == "failed"
        and operation.intent == "CASE_MODIFY"
        and not any(
            (
                supplement.intent,
                supplement.content,
                supplement.confirm_modification,
                supplement.targets,
                supplement.target_case_ids,
                supplement.target_candidate_snapshots,
            )
        )
    ):
        approved = (
            dict(operation.payload).get("last_confirmed_modification")
            if dict(operation.payload).get("preparation_mode") != "canonical_draft_compute"
            else None
        )
        if approved:
            operation.payload = {
                **dict(operation.payload),
                "modification_confirmation": copy.deepcopy(approved),
            }
            supplement = supplement.model_copy(update={"confirm_modification": True})
    if (
        operation.intent == "CASE_MODIFY"
        and supplement.intent is None
        and (
            supplement.content
            or supplement.confirm_modification
            or dict(operation.payload).get("rewrite_draft")
            or supplement.targets
            or supplement.target_case_ids
            or supplement.target_candidate_snapshots
        )
    ):
        return _resume_rewrite_draft(db, account, conversation, operation, user_message, supplement)
    if supplement.confirm_modification and (
        operation.intent != "CASE_MODIFY"
        or not dict(operation.payload).get("modification_confirmation")
        or supplement.content
        or supplement.intent
        or supplement.targets
        or supplement.target_case_ids
        or supplement.target_candidate_snapshots
    ):
        raise HTTPException(status_code=422, detail="modification_confirmation_invalid")
    resume_targets = list(supplement.targets)
    if (
        not resume_targets
        and not supplement.target_case_ids
        and not supplement.target_candidate_snapshots
    ):
        resume_targets = [
            ConversationTarget.model_validate(item)
            for item in dict(operation.target).get("selectors", [])
        ]
    if not resume_targets and dict(operation.target).get("resolved"):
        case_ids = list(dict(operation.target).get("case_ids", []))
        refs = list(dict(operation.target).get("candidate_refs", []))
        for offset in range(0, max(len(case_ids), len(refs)), 100):
            resume_targets.append(
                ConversationTarget(
                    kind="case",
                    case_ids=case_ids[offset : offset + 100],
                    candidate_refs=refs[offset : offset + 100],
                )
            )
    if (
        not resume_targets
        and str(dict(operation.target).get("kind")) == "previous_result"
        and predecessors
    ):
        ordered_predecessors = sorted(predecessors, key=lambda item: item.sequence, reverse=True)
        dependency = dict(operation.payload).get("depends_on")
        source = next(
            (item for item in ordered_predecessors if item.sequence == dependency),
            ordered_predecessors[0],
        )
        resume_targets = [ConversationTarget(kind="previous_result", source_operation_id=source.id)]
    predecessor_context = ""
    if predecessors:
        preferred = [
            item
            for item in predecessors
            if item.intent
            == ("COVERAGE_ANALYZE" if operation.intent == "CASE_GENERATE" else "CASE_REVIEW")
        ]
        previous = max(preferred or predecessors, key=lambda item: item.sequence)
        report = dict(previous.result).get("analysis_report")
        if report and operation.intent in {"CASE_GENERATE", "CASE_MODIFY"}:
            predecessor_context = (
                "\n依据前置检查结果处理以下建议（保持需求依据，不编造业务规则）：\n"
                + json.dumps(report, ensure_ascii=False)
            )
            operation.payload = {**dict(operation.payload), "source_operation_id": str(previous.id)}
            if not resume_targets:
                resume_targets = [
                    ConversationTarget(kind="previous_result", source_operation_id=previous.id)
                ]
    request_data = {
        **_operation_prepared_request(operation, user_message),
        **dict(operation.payload).get("attachment_context", {}),
    }
    request_data.update(
        {
            "content": str(operation.payload.get("instruction") or user_message.content)
            + ("\n补充说明：" + supplement.content if supplement.content else "")
            + predecessor_context[:5000],
            "intent_override": operation.intent,
            "target_scope": "inferred",
            "targets": [item.model_dump(mode="json") for item in resume_targets],
            "target_case_ids": [str(item) for item in supplement.target_case_ids]
            or (dict(operation.target).get("case_ids", []) if not resume_targets else []),
            "target_candidate_snapshots": [
                item.model_dump(mode="json") for item in supplement.target_candidate_snapshots
            ],
        }
    )
    request_data["content"] = request_data["content"][:8000]
    if supplement.content:
        db.add(
            ConversationMessage(
                conversation_id=conversation.id,
                role="user",
                content=supplement.content,
                intent=operation.intent,
                intent_confidence=1.0,
                status="completed",
                target_case_ids=[],
                citations=[],
                message_metadata={"operation_id": str(operation.id), "clarification": True},
            )
        )
        operation.payload = {
            **dict(operation.payload),
            "instruction": request_data["content"],
            "modification_confirmation": None,
        }
    message_input = _resolve_turn_attachments(
        db, conversation, ConversationMessageCreate.model_validate(request_data), resuming=True
    )
    semantic_plan = dict(operation.payload).get("plan", {}).get("routing_source") == "semantic"
    if supplement.content and semantic_plan:
        # A complete correction replaces the old scope. Short answers still need
        # the original request to explain what is being changed.
        planning_content = request_data["content"]
        if (
            settings.agent_provider == "mock"
            and classify_intent(supplement.content, bool(resume_targets))[0] == operation.intent
        ):
            planning_content = supplement.content
        phase = str(dict(conversation.context).get("phase", "idle"))
        replanned = plan_intents(
            planning_content,
            lambda clause: classify_intent(clause, bool(resume_targets), phase),
            has_targets=bool(
                resume_targets
                or supplement.target_case_ids
                or supplement.target_candidate_snapshots
            ),
            phase=str(dict(conversation.context).get("phase", "idle")),
            target_context=[item.model_dump(mode="json") for item in resume_targets],
            attachment_context={
                "document_ids": list(map(str, message_input.document_ids)),
                "knowledge_source_ids": list(map(str, message_input.knowledge_source_ids)),
            },
            provider=settings.agent_provider,
            model_name=settings.resolve_agent_model(request_data.get("model_id", "auto")),
            base_url=settings.agent_base_url,
            api_key=settings.agent_api_key,
            timeout_seconds=settings.agent_timeout_seconds,
            tracing_enabled=settings.agent_tracing_enabled,
        )
        if len(replanned.operations) == 1 and replanned.operations[0].intent == operation.intent:
            draft = replanned.operations[0].model_dump(mode="json")
            draft["instruction"] = request_data["content"]
            operation.payload = {
                **dict(operation.payload),
                "instruction": draft["instruction"],
                "plan": {"version": 2, **draft},
            }
            operation.target = {**dict(operation.target), "kind": draft["target_kind"]}
        else:
            existing_plan = dict(operation.payload).get("plan", {})
            operation.payload = {
                **dict(operation.payload),
                "plan": {
                    **existing_plan,
                    "clarification_questions": [
                        "请补充当前任务的目标和修改要求；新的任务请另行发送。"
                    ],
                },
            }
    message_input = _expand_conversation_targets(db, conversation, message_input)
    if supplement.intent is not None:
        operation.intent = supplement.intent
        operation.confidence = 1.0
        user_message.status = "completed"
    operation.status = "running"
    assistant, action, task_name = _start_action(
        db,
        account,
        conversation,
        user_message,
        message_input,
        operation.intent,
        operation.confidence,
        operation.id,
        confirm_modification=supplement.confirm_modification,
        # Live textual corrections must be reselected, even when the UI sends
        # its previous selection. Keep deterministic offline fixtures unchanged.
        confirmed_targets=bool(
            (not supplement.content or settings.agent_provider == "mock")
            and (
                supplement.targets
                or supplement.target_case_ids
                or supplement.target_candidate_snapshots
            )
            or (not supplement.content and resume_targets)
        ),
    )
    _operation_runtime_status(operation, assistant, action)
    conversation.context = {**dict(conversation.context), "active_operation_id": str(operation.id)}
    conversation.updated_at = datetime.now(UTC)
    if task_name and assistant.related_job_id:
        runtime.enqueue_task(
            db, task_name, [str(assistant.related_job_id)], task_id=assistant.related_job_id
        )
    db.commit()
    db.refresh(assistant)
    operations = list(
        db.scalars(
            select(ConversationOperation)
            .where(ConversationOperation.message_id == operation.message_id)
            .order_by(ConversationOperation.sequence)
        )
    )
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user_message),
        assistant_message=_message_view(assistant),
        intent=operation.intent,
        intent_confidence=operation.confidence,
        action=action,
        operation_plan=_operation_plan_view(operations),
    )


@router.post(
    "/conversation-messages/{message_id}/retry",
    response_model=ConversationTurnView,
    status_code=202,
)
def retry_conversation_message(
    message_id: UUID, account: CurrentAccount, db: DbSession
) -> ConversationTurnView:
    failed_message = db.get(ConversationMessage, message_id)
    if (
        failed_message is None
        or failed_message.role != "assistant"
        or failed_message.status != "failed"
        or failed_message.related_job_id is None
    ):
        raise HTTPException(status_code=409, detail="message_not_retryable")
    conversation = _ensure_conversation(db, account.id, failed_message.conversation_id)
    _require_idle_conversation(db, conversation)
    failed_job = db.get(GenerationJob, failed_message.related_job_id)
    if failed_job is None:
        raise HTTPException(status_code=404, detail="generation_job_not_found")
    operation_id = failed_job.input_payload.get("conversation_operation_id")
    operation = db.get(ConversationOperation, UUID(str(operation_id))) if operation_id else None
    if operation is not None:
        if (
            operation.conversation_id != conversation.id
            or operation.related_job_id != failed_job.id
            or operation.status != "failed"
        ):
            raise HTTPException(status_code=409, detail="retry_context_mismatch")
        if failed_job.operation not in {"generate", "draft_brief"}:
            return resume_conversation_operation(
                operation.id, ConversationOperationResumeRequest(), account, db
            )
    if failed_job.status != "failed":
        raise HTTPException(status_code=409, detail="message_not_retryable")
    user_message_id = failed_job.input_payload.get("user_message_id")
    user_message = (
        db.get(ConversationMessage, UUID(str(user_message_id))) if user_message_id else None
    )
    if user_message is None or not user_message.intent:
        raise HTTPException(status_code=409, detail="retry_context_missing")
    if failed_job.operation in {"generate", "draft_brief"}:
        from casepilot_api.generation import retry_generation

        retry_generation(failed_job.id, account, db)
        db.refresh(failed_message)
        return ConversationTurnView(
            conversation_id=conversation.id,
            user_message=_message_view(user_message),
            assistant_message=_message_view(failed_message),
            intent="CASE_GENERATE",
            intent_confidence=1.0,
            action={"type": "generation", "job_id": str(failed_job.id)},
        )
    request_payload = _operation_prepared_request(operation, user_message)
    request_payload["intent_override"] = user_message.intent
    message_input = _resolve_turn_attachments(
        db, conversation, ConversationMessageCreate.model_validate(request_payload), resuming=True
    )
    operation_id = failed_job.input_payload.get("conversation_operation_id")
    operation = db.get(ConversationOperation, UUID(str(operation_id))) if operation_id else None
    if operation is not None and operation.conversation_id != conversation.id:
        raise HTTPException(status_code=409, detail="retry_context_mismatch")
    assistant, action, task_name = _start_action(
        db,
        account,
        conversation,
        user_message,
        message_input,
        user_message.intent,
        1.0,
        operation.id if operation else None,
    )
    if operation is not None:
        operation.status = "running"
        operation.error_code = None
        operation.completed_at = None
        _operation_runtime_status(operation, assistant, action)
    if task_name and assistant.related_job_id:
        runtime.enqueue_task(
            db, task_name, [str(assistant.related_job_id)], task_id=assistant.related_job_id
        )
    db.commit()
    db.refresh(user_message)
    db.refresh(assistant)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user_message),
        assistant_message=_message_view(assistant),
        intent=user_message.intent,
        intent_confidence=1.0,
        action=action,
    )


@router.post(
    "/conversations/{conversation_id}/generation-jobs/{job_id}/answers",
    response_model=ConversationView,
    status_code=202,
)
def answer_conversation_generation(
    conversation_id: UUID,
    job_id: UUID,
    payload: GenerationAnswersRequest,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    job = db.scalar(
        select(GenerationJob)
        .where(
            GenerationJob.id == job_id,
            GenerationJob.account_id == account.id,
            GenerationJob.space_id == conversation.space_id,
            GenerationJob.collection_id == conversation.collection_id,
            GenerationJob.input_payload["conversation_id"].astext == str(conversation.id),
        )
        .with_for_update()
    )
    if job is None:
        raise HTTPException(status_code=404, detail="generation_job_not_found")
    status = job.status.value if hasattr(job.status, "value") else str(job.status)
    if status != "awaiting_input":
        raise HTTPException(status_code=409, detail="generation_not_awaiting_input")
    reviewed_revision = str(job.input_payload.get("task_revision", 1))
    approval_binding = _capture_workbench_approval(
        db, conversation, "generation_job", job.id, reviewed_revision
    )
    input_payload = dict(job.input_payload)
    answers = dict(input_payload.get("answers", {}))
    answers.update({item.question_id: item.answer.strip() for item in payload.answers})
    input_payload["answers"] = answers
    input_payload["task_revision"] = int(reviewed_revision) + 1
    job.input_payload = input_payload
    job.status = "queued"
    job.stage = "requirement.analyzed"
    job.error_code = None
    db.add(
        ConversationMessage(
            conversation_id=conversation.id,
            role="user",
            content="；".join(item.answer.strip() for item in payload.answers),
            intent="CASE_GENERATE",
            intent_confidence=1.0,
            status="completed",
            target_case_ids=[],
            citations=[],
            message_metadata={
                "answers": [item.model_dump(mode="json") for item in payload.answers]
            },
        )
    )
    assistant = db.scalar(
        select(ConversationMessage).where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.related_job_id == job.id,
            ConversationMessage.role == "assistant",
        )
    )
    if assistant is not None:
        assistant.status = "running"
        assistant.content = "已收到澄清信息，正在从需求分析阶段继续原任务。"
    conversation.updated_at = datetime.now(UTC)
    runtime.enqueue_task(db, "casepilot.agent.generate", [str(job.id)], task_id=job.id)
    from casepilot_api.workbench_continuation import record_approval

    record_approval(
        db,
        conversation,
        "generation_job",
        job.id,
        reviewed_revision,
        next_job_id=job.id,
        preapproval_binding=approval_binding,
    )
    db.commit()
    after_commit(
        db,
        lambda: Redis.from_url(settings.redis_url).delete(f"casepilot:generation:{job.id}:events"),
    )
    db.refresh(conversation)
    return _conversation_view(db, conversation)
