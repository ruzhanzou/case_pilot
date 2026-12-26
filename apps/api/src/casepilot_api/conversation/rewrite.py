"""Resume a reviewed rewrite and retain the instruction and approved scope."""

import copy
import logging
import re
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select

from casepilot_api.conversation import runtime
from casepilot_api.conversation.actions import _start_action
from casepilot_api.conversation.attachments import _resolve_turn_attachments
from casepilot_api.conversation.changes import cancel_conversation_operation
from casepilot_api.conversation.collections import _collection_catalog
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.mutations import (
    _capture_workbench_approval,
    _operation_prepared_request,
)
from casepilot_api.conversation.runtime import settings
from casepilot_api.conversation.views import (
    _message_view,
    _operation_plan_view,
    _operation_runtime_status,
)
from casepilot_api.models import ConversationMessage, ConversationOperation
from casepilot_api.rewrite_dialogue import CollectionAwareRewriteReply, RewriteReply
from casepilot_api.rewrite_state import reduce_draft, settle_draft
from casepilot_api.schemas import ConversationMessageCreate, ConversationTurnView


def _rewrite_reply_turn(
    db, conversation, operation, user_message, assistant, action, task_name=None
):
    if action.get("type") != "cancelled":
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


def _invalidate_refined_workbench_operation(db, conversation, operation, reviewed_version):
    from casepilot_api.models import WorkbenchRun
    from casepilot_api.workbench_artifact_version import operation_review_version
    from casepilot_api.workbench_continuation import TERMINAL, invalidate_run

    if operation_review_version(operation) == reviewed_version:
        return
    runs = list(
        db.scalars(
            select(WorkbenchRun)
            .where(
                WorkbenchRun.conversation_id == conversation.id,
                WorkbenchRun.status.not_in(TERMINAL),
            )
            .with_for_update()
        )
    )
    for run in runs:
        if str(run.checkpoint.get("waiting_operation_id")) == str(operation.id):
            invalidate_run(db, run.id, reason="new_mutating_instruction")


def _resume_rewrite_draft(db, account, conversation, operation, user_message, supplement):
    from casepilot_api.workbench_artifact_version import operation_review_version

    reviewed_version = operation_review_version(operation)
    legacy_draft = not dict(operation.payload).get("rewrite_draft")
    pending = dict(operation.payload).get("modification_confirmation")
    if supplement.confirm_modification and (
        not pending
        or supplement.content
        or supplement.intent
        or supplement.targets
        or supplement.target_case_ids
        or supplement.target_candidate_snapshots
    ):
        raise HTTPException(status_code=422, detail="modification_confirmation_invalid")
    original = _without_confirmation_supplements(
        str(operation.payload.get("instruction") or user_message.content)
    )
    state = copy.deepcopy(
        dict(operation.payload).get("rewrite_draft")
        or {
            "version": 1,
            "scope_instruction": str(
                dict(operation.payload).get("plan", {}).get("target_text") or original
            ),
            "requirements": original,
            "requirements_ready": bool(
                pending or dict(operation.payload).get("plan", {}).get("changes")
            ),
            "scope_resolved": bool(dict(operation.target).get("resolved")),
        }
    )
    if pending and legacy_draft:
        state.update(
            requirements=_without_confirmation_supplements(pending["instruction"]),
            requirements_ready=True,
            scope_resolved=True,
        )
    # Auto-echoed UI selections are context; actual changed membership is a draft update.
    selection_changed = not _same_confirmation_targets(operation, supplement)
    if not state["scope_resolved"] and (
        supplement.target_case_ids or supplement.target_candidate_snapshots
    ):
        selection_changed = True
    text = supplement.content or ""
    resolved_collection = None
    if supplement.confirm_modification or (
        settings.agent_provider == "mock" and _MODIFICATION_ACKNOWLEDGEMENT.fullmatch(text)
    ):
        reply = RewriteReply(action="confirm")
    elif not text:
        reply = RewriteReply(action="update", requirements_ready=state["requirements_ready"])
    else:
        try:
            catalog = (
                _collection_catalog(db, conversation, text)
                if settings.agent_provider != "mock"
                else None
            )
            reply = runtime.interpret_rewrite_reply(
                text,
                {
                    **state,
                    "has_confirmation": bool(pending),
                    **(
                        {
                            "collection_catalog": catalog,
                            "current_collection_id": str(conversation.collection_id)
                            if conversation.collection_id
                            else None,
                            "explicit_collection_only": conversation.collection_id is not None,
                        }
                        if catalog is not None
                        else {}
                    ),
                    "available_attachments": dict(operation.payload).get("attachment_context")
                    or {
                        key: _operation_prepared_request(operation, user_message).get(key, [])
                        for key in ("document_ids", "knowledge_source_ids")
                    },
                    "scope_cases": (
                        pending or dict(operation.payload).get("prepared_modification") or {}
                    ).get("cases", [])
                    or dict(operation.target),
                },
                provider=settings.agent_provider,
                model_name=settings.resolve_agent_model(
                    _operation_prepared_request(operation, user_message).get("model_id", "auto")
                ),
                base_url=settings.agent_base_url,
                api_key=settings.agent_api_key,
                timeout_seconds=settings.agent_timeout_seconds,
                tracing_enabled=settings.agent_tracing_enabled,
            )
            if isinstance(reply, CollectionAwareRewriteReply):
                resolved_collection = (
                    catalog,
                    UUID(reply.collection.target_collection_id)
                    if reply.collection.target_collection_id
                    else None,
                )
        except Exception as exc:
            from casepilot_api.model_client import model_error_chain, model_failure_detail

            logging.getLogger(__name__).warning(
                "rewrite_reply_failed error_chain=%s", model_error_chain(exc)
            )
            # Keep the last preview and input intact when the model fails; only
            # a successful ambiguous interpretation may replace it with a question.
            raise HTTPException(status_code=503, detail=model_failure_detail(exc)) from exc
    if text:
        db.add(
            ConversationMessage(
                conversation_id=conversation.id,
                role="user",
                content=text,
                intent=operation.intent,
                intent_confidence=1.0,
                status="completed",
                target_case_ids=[],
                citations=[],
                message_metadata={"operation_id": str(operation.id), "rewrite_reply": reply.action},
            )
        )
    reduction = reduce_draft(
        state, reply, confirmation=pending, selection_changed=selection_changed
    )
    state, transition, clarification = reduction.state, reduction.action, reduction.clarification
    if transition == "cancel":
        operation.payload = {
            **dict(operation.payload),
            "rewrite_draft": state,
            "modification_confirmation": None,
        }
        cancel_conversation_operation(operation.id, account, db)
        assistant = db.scalar(
            select(ConversationMessage)
            .where(
                ConversationMessage.conversation_id == conversation.id,
                ConversationMessage.role == "assistant",
            )
            .order_by(ConversationMessage.created_at.desc())
            .limit(1)
        )
        return _rewrite_reply_turn(
            db, conversation, operation, user_message, assistant, {"type": "cancelled"}
        )
    if transition == "clarify":
        state["clarification"] = clarification or "请说明需要调整的范围或修改要求。"
        operation.payload = {
            **dict(operation.payload),
            "rewrite_draft": state,
            "modification_confirmation": None,
        }
        assistant = _new_assistant_message(
            conversation.id,
            content=state["clarification"],
            intent=operation.intent,
            confidence=operation.confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        if text or selection_changed:
            _invalidate_refined_workbench_operation(db, conversation, operation, reviewed_version)
        return _rewrite_reply_turn(
            db, conversation, operation, user_message, assistant, {"type": "clarification"}
        )
    scope_changed = reply.scope_action == "replace" or selection_changed
    confirm = transition == "confirm" and not scope_changed
    approval_binding = (
        _capture_workbench_approval(
            db, conversation, "operation_confirmation", operation.id, reviewed_version
        )
        if confirm
        else None
    )
    pending = reduction.confirmation
    if pending:
        pending = {
            **pending,
            "instruction": _without_confirmation_supplements(pending["instruction"]),
        }
    operation.payload = {
        **dict(operation.payload),
        "rewrite_draft": state,
        "instruction": state["requirements"],
        "modification_confirmation": pending,
        "plan": {
            **dict(operation.payload).get("plan", {}),
            "target_text": state["scope_instruction"],
            "clarification_questions": [],
        },
    }
    if not state["requirements_ready"]:
        # Resolve/save a changed selection even when direction is still missing.
        operation.payload = {
            **dict(operation.payload),
            "plan": {
                **dict(operation.payload).get("plan", {}),
                "clarification_questions": [
                    "希望这些用例达到什么修改效果？例如步骤更清晰，或只调整标题。"
                ],
            },
        }
    prior_targets = [
        {
            "kind": "case",
            "case_ids": dict(operation.target).get("case_ids", [])[i : i + 100],
            "candidate_refs": dict(operation.target).get("candidate_refs", [])[i : i + 100],
        }
        for i in range(
            0,
            max(
                len(dict(operation.target).get("case_ids", [])),
                len(dict(operation.target).get("candidate_refs", [])),
            ),
            100,
        )
    ]
    fixed_scope = state["scope_resolved"] or (selection_changed and reply.scope_action != "replace")
    data = {
        **_operation_prepared_request(operation, user_message),
        **dict(operation.payload).get("attachment_context", {}),
        "content": state["requirements"] if fixed_scope else state["scope_instruction"],
        "intent_override": "CASE_MODIFY",
        "target_scope": "inferred",
        "targets": prior_targets,
        "target_case_ids": [],
        "target_candidate_snapshots": [],
    }
    if (
        legacy_draft
        and not prior_targets
        and reply.scope_action != "replace"
        and not selection_changed
    ):
        # Older pending tasks may predate scope persistence. Recover only their
        # original explicit selectors, never an unrelated current UI selection.
        request = _operation_prepared_request(operation, user_message)
        data.update(
            targets=request.get("targets") or dict(operation.target).get("selectors", []),
            target_case_ids=request.get("target_case_ids", []),
            target_candidate_snapshots=request.get("target_candidate_snapshots", []),
        )
    if selection_changed and reply.scope_action != "replace":
        data.update(
            targets=[item.model_dump(mode="json") for item in supplement.targets],
            target_case_ids=[str(item) for item in supplement.target_case_ids],
            target_candidate_snapshots=[
                item.model_dump(mode="json") for item in supplement.target_candidate_snapshots
            ],
        )
    if operation.payload.get("source_operation_id"):
        data["source_operation_id"] = operation.payload["source_operation_id"]
    payload = _resolve_turn_attachments(
        db, conversation, ConversationMessageCreate.model_validate(data), resuming=True
    )
    operation.status = "running"
    assistant, action, task_name = _start_action(
        db,
        account,
        conversation,
        user_message,
        payload,
        "CASE_MODIFY",
        operation.confidence,
        operation.id,
        confirmed_targets=fixed_scope,
        confirm_modification=confirm,
        resolved_collection=resolved_collection,
    )
    # Scope failures must never leave an executable stale preview.
    state = settle_draft(
        state,
        scope_resolved=bool(dict(operation.target).get("resolved")),
        confirmation=dict(operation.payload).get("modification_confirmation"),
        dispatched=bool(action.get("job_id")),
        clarification=assistant.content if action.get("type") == "clarification" else "",
    )
    operation.payload = {**dict(operation.payload), "rewrite_draft": state}
    if not confirm and (text or selection_changed):
        _invalidate_refined_workbench_operation(db, conversation, operation, reviewed_version)
    if confirm and action.get("job_id"):
        from casepilot_api.workbench_continuation import record_approval

        record_approval(
            db,
            conversation,
            "operation_confirmation",
            operation.id,
            reviewed_version,
            next_job_id=action["job_id"],
            preapproval_binding=approval_binding,
        )
    return _rewrite_reply_turn(
        db, conversation, operation, user_message, assistant, action, task_name
    )


_MODIFICATION_ACKNOWLEDGEMENT = re.compile(
    r"\s*(?:确认|确认修改|确认并继续|确认修改并生成建议|可以|好的|confirm|yes|ok)[。！!.]?\s*",
    re.IGNORECASE,
)


def _same_confirmation_targets(operation, supplement):
    """UI selectors can differ from routing selectors while naming the same assets."""
    if not (
        supplement.targets or supplement.target_case_ids or supplement.target_candidate_snapshots
    ):
        return True
    if any(target.kind != "case" for target in supplement.targets):
        return (
            not supplement.target_case_ids
            and not supplement.target_candidate_snapshots
            and [item.model_dump(mode="json") for item in supplement.targets]
            == dict(operation.target).get("selectors", [])
        )
    confirmation = dict(operation.payload).get("modification_confirmation")
    expected = (
        confirmation.get("cases", [])
        if confirmation
        else [
            *[
                {"ref": ref, "target_type": "formal"}
                for ref in dict(operation.target).get("case_ids", [])
            ],
            *[
                {"ref": ref, "target_type": "candidate"}
                for ref in dict(operation.target).get("candidate_refs", [])
            ],
        ]
    )
    expected_cases = {str(item["ref"]) for item in expected if item["target_type"] == "formal"}
    expected_candidates = {
        str(item["ref"]) for item in expected if item["target_type"] == "candidate"
    }
    case_ids = {str(item) for item in supplement.target_case_ids}
    candidate_refs = {item.ref for item in supplement.target_candidate_snapshots}
    for target in supplement.targets:
        # A collection override is a changed scope, even if IDs happen to match.
        if target.collection_id is not None:
            return False
        case_ids.update(str(item) for item in target.case_ids)
        candidate_refs.update(target.candidate_refs)
    return case_ids == expected_cases and candidate_refs == expected_candidates


def _without_confirmation_supplements(instruction):
    if settings.agent_provider != "mock":
        # Preserve the complete request for semantic interpretation; acknowledgments
        # and quoted text cannot be classified safely by a keyword pattern.
        return instruction
    # Recover old pending requests polluted by this bug, retaining real additions.
    return "\n".join(
        line
        for line in instruction.split("\n")
        if not (line.startswith("补充说明：") and _MODIFICATION_ACKNOWLEDGEMENT.fullmatch(line[5:]))
    )
