"""Execute resolved operations. Tool preparation requires an existing user message."""

from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select

from casepilot_api.agent_router import draft_needs_confirmation
from casepilot_api.conversation import runtime
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.actions import _start_action
from casepilot_api.conversation.attachments import _resolve_turn_attachments
from casepilot_api.conversation.intents import INTENTS, summarize_conversation_title
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.mutations import _link_rewrite_round, _open_mutation_operation
from casepilot_api.conversation.runtime import settings
from casepilot_api.conversation.views import (
    _message_view,
    _operation_plan_view,
    _operation_runtime_status,
)
from casepilot_api.models import ConversationMessage, ConversationOperation
from casepilot_api.schemas import ConversationTurnView


def prepare_workbench_action(db, account, conversation, payload, root_message_id):
    """Prepare a tool action without running chat routing or interpreting approvals."""
    if root_message_id is None or not payload.intent_override:
        raise HTTPException(422, "workbench_root_requires_controlled_preparation")
    conversation = _ensure_conversation(db, account.id, conversation.id)
    root_message = db.get(ConversationMessage, root_message_id)
    if (
        root_message is None
        or root_message.conversation_id != conversation.id
        or root_message.role != "user"
        or root_message.content.strip() != payload.content.strip()
    ):
        raise HTTPException(409, "workbench_original_authority_mismatch")
    payload = resolve_message_scope(db, account, conversation, payload)
    _require_idle_conversation(db, conversation)
    validate_source_operation(db, conversation, payload)
    require_supported_inputs(payload, codex_freeform=False)
    payload = _resolve_turn_attachments(db, conversation, payload, codex=False)
    if not settings.is_agent_model_allowed(payload.model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    conversation.context = {**dict(conversation.context), "model_id": payload.model_id}
    return execute_operations(
        db, account, conversation, payload, explicit_operations(payload), root_message=root_message
    )


def resolve_message_scope(db, account, conversation, payload):
    if payload.reuse_destination is not None:
        from casepilot_api.reuse_destination import prepare_destination

        payload = payload.model_copy(
            update=prepare_destination(
                db, account, conversation, payload, payload.reuse_destination
            )
        )
    # Reject busy or invalid requests before any paid/slow routing call.
    if not settings.is_conversation_model_allowed(payload.model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    if settings.agent_provider != "mock":
        _require_idle_conversation(db, conversation)
    if dict(conversation.context).get("workbench_selection"):
        from casepilot_api.workbench_selection import resolve_selection_payload

        payload = resolve_selection_payload(db, account, conversation, payload)
    return payload


def validate_source_operation(db, conversation, payload):
    if payload.source_operation_id:
        source_operation = db.get(ConversationOperation, payload.source_operation_id)
        if source_operation is None or source_operation.conversation_id != conversation.id:
            raise HTTPException(status_code=422, detail="previous_result_not_found")
        if source_operation.status not in {"completed", "awaiting_confirmation"}:
            raise HTTPException(status_code=409, detail="source_task_not_ready")


def require_supported_inputs(payload, *, codex_freeform):
    if (
        payload.workbench_action in {"build_context", "reference_excel", "generate"}
        or payload.context_pack_version is not None
        or payload.requested_case_count is not None
    ) and not codex_freeform:
        raise HTTPException(422, "context_requires_codex")


def explicit_operations(payload):
    has_targets = bool(
        payload.target_case_ids or payload.target_candidate_snapshots or payload.targets
    )
    return [
        {
            "intent": payload.intent_override,
            "instruction": payload.content,
            "confidence": 1.0,
            "target_kind": "case" if has_targets else "none",
            "requires_confirmation": payload.intent_override == "CASE_DELETE",
        }
    ]


def execute_operations(db, account, conversation, payload, operation_drafts, *, root_message=None):
    phase = str(dict(conversation.context).get("phase", "idle"))
    # A single action must retain the user's exact identifiers and constraints.
    if len(operation_drafts) == 1:
        operation_drafts[0]["instruction"] = payload.content
    open_task = _open_mutation_operation(db, conversation)
    if (
        settings.agent_provider == "mock"
        and open_task
        and str(dict(open_task.payload).get("task_intent", open_task.intent)) == "CASE_GENERATE"
        and phase == "brief_review"
    ):
        for draft in operation_drafts:
            if draft["intent"] == "CASE_MODIFY":
                draft.update(intent="CASE_GENERATE", clarification_questions=[])
    # Reviewing generated candidates includes discarding individual candidates.
    # A separate deletion proposal must not force users to adopt them first.
    can_review_candidate_deletion = bool(
        open_task and open_task.intent == "CASE_GENERATE" and phase == "candidate_review"
    )
    blocked_new_task = bool(
        open_task
        and any(
            (draft["intent"] == "CASE_DELETE" and not can_review_candidate_deletion)
            or (
                draft["intent"] == "CASE_GENERATE"
                and dict(open_task.payload).get("task_intent", open_task.intent) == "CASE_MODIFY"
            )
            for draft in operation_drafts
        )
    )
    intent = str(operation_drafts[0]["intent"])
    confidence = float(operation_drafts[0]["confidence"])
    if intent not in INTENTS:
        raise HTTPException(status_code=422, detail="invalid_conversation_intent")
    user_message = root_message
    if user_message is None:
        request_metadata = {"request": payload.model_dump(mode="json")}
        user_message = ConversationMessage(
            conversation_id=conversation.id,
            role="user",
            content=payload.content.strip(),
            intent=intent,
            intent_confidence=confidence,
            status=(
                "awaiting_intent" if draft_needs_confirmation(operation_drafts[0]) else "completed"
            ),
            target_case_ids=[str(item) for item in payload.target_case_ids],
            citations=[],
            message_metadata=request_metadata,
        )
        db.add(user_message)
        db.flush()
    if blocked_new_task:
        assistant = _new_assistant_message(
            conversation.id,
            content="当前任务尚未采纳或放弃。请先前往工作区处理当前结果，再开始新的生成或删除任务；继续修改会保留在当前任务中。",
            intent="SMALL_TALK",
            confidence=1.0,
            status="completed",
            target_case_ids=[],
            metadata={
                "workstation_task_id": dict(open_task.payload).get("task_id", str(open_task.id))
            },
        )
        db.add(assistant)
        db.commit()
        return ConversationTurnView(
            conversation_id=conversation.id,
            user_message=_message_view(user_message),
            assistant_message=_message_view(assistant),
            intent=intent,
            intent_confidence=confidence,
            requires_intent_confirmation=False,
            action={"type": "task_review_required"},
            operation_plan=None,
        )
    operations: list[ConversationOperation] = []
    # Multiple durable segments share the same real user message. Preserve the
    # unique operation sequence without replacing old operations or their gates.
    previous_sequence = (
        db.scalar(
            select(func.max(ConversationOperation.sequence)).where(
                ConversationOperation.message_id == user_message.id
            )
        )
        if root_message is not None
        else None
    )
    sequence_offset = previous_sequence + 1 if previous_sequence is not None else 0
    for sequence, draft in enumerate(operation_drafts, start=sequence_offset):
        use_input_targets = (
            draft.get("routing_source") != "semantic"
            or draft.get("target_kind") == "previous_result"
            or bool(draft.get("uses_selected_targets"))
        )
        from casepilot_api.collection_references import capture_reference_binding

        operation = ConversationOperation(
            conversation_id=conversation.id,
            message_id=user_message.id,
            sequence=sequence,
            intent=str(draft["intent"]),
            confidence=float(draft["confidence"]),
            status=("awaiting_intent" if draft_needs_confirmation(draft) else "queued"),
            target={
                "kind": draft.get("target_kind", "none"),
                "selectors": [item.model_dump(mode="json") for item in payload.targets]
                if use_input_targets
                else [],
                "case_ids": [str(item) for item in payload.target_case_ids]
                if use_input_targets
                else [],
                "candidate_refs": [item.ref for item in payload.target_candidate_snapshots]
                if use_input_targets
                else [],
            },
            payload={
                # Root authority stays immutable. Server-resolved preparation
                # choices belong to the specific operation and its human gate.
                **(
                    {"prepared_request": payload.model_dump(mode="json")}
                    if root_message is not None
                    else {}
                ),
                "reference_binding": capture_reference_binding(db, conversation, payload),
                "plan": {"version": 2, **draft},
                "instruction": str(draft["instruction"]),
                "action": str(draft.get("action") or ""),
                "reason_codes": list(draft.get("reason_codes") or []),
                "depends_on": draft.get("depends_on"),
                "predecessor_job_id": dict(conversation.context).get("pending_predecessor_job_id"),
                "source_operation_id": str(payload.source_operation_id)
                if payload.source_operation_id
                else None,
            },
            requires_confirmation=bool(draft.get("requires_confirmation")),
        )
        if conversation.context.get("workbench_selection"):
            # Pin the first round before it can become the source of a later rewrite.
            from casepilot_api.workbench_selection import stamp_operation_binding

            stamp_operation_binding(conversation, operation)
        db.add(operation)
        operations.append(operation)
    db.flush()
    if operations and operations[0].intent in {"CASE_MODIFY", "CASE_GENERATE"}:
        payload = _link_rewrite_round(db, conversation, operations[0], payload)
    if not bool(dict(conversation.context).get("title_initialized")):
        conversation.title = summarize_conversation_title(payload.content)
        conversation.context = {**dict(conversation.context), "title_initialized": True}
    assistant: ConversationMessage | None = None
    action: dict[str, Any] = {}
    if not draft_needs_confirmation(operation_drafts[0]):
        operations[0].status = "running"
        operation_payload = payload.model_copy(
            update={"content": str(operation_drafts[0]["instruction"])}
        )
        assistant, action, task_name = _start_action(
            db,
            account,
            conversation,
            user_message,
            operation_payload,
            intent,
            confidence,
            operations[0].id,
            controlled_workbench=root_message is not None,
        )
        _operation_runtime_status(operations[0], assistant, action)
    else:
        task_name = None
    conversation.updated_at = datetime.now(UTC)
    if task_name and assistant and assistant.related_job_id:
        runtime.enqueue_task(
            db, task_name, [str(assistant.related_job_id)], task_id=assistant.related_job_id
        )
    db.commit()
    db.refresh(user_message)
    if assistant is not None:
        db.refresh(assistant)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user_message),
        assistant_message=_message_view(assistant) if assistant else None,
        intent=intent,
        intent_confidence=confidence,
        requires_intent_confirmation=draft_needs_confirmation(operation_drafts[0]),
        action=action,
        operation_plan=_operation_plan_view(operations),
    )
