"""Handle new messages, submission receipts and user-directed routing."""

import json
import re
from datetime import UTC, datetime
from hashlib import sha256
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from casepilot_api.agent_router import plan_intents
from casepilot_api.auth import CurrentAccount
from casepilot_api.candidate_scope import current_candidates
from casepilot_api.conversation import runtime
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.assets import confirm_generation_assets
from casepilot_api.conversation.attachments import _resolve_turn_attachments
from casepilot_api.conversation.briefs import confirm_test_brief
from casepilot_api.conversation.collections import _collection_catalog, _collection_gate
from casepilot_api.conversation.dispatch import (
    execute_operations,
    explicit_operations,
    require_supported_inputs,
    resolve_message_scope,
    validate_source_operation,
)
from casepilot_api.conversation.intents import (
    _looks_like_brief_confirmation,
    classify_intent,
    summarize_conversation_title,
)
from casepilot_api.conversation.messages import _agent_conversation_memory, _new_assistant_message
from casepilot_api.conversation.mutations import _open_mutation_operation
from casepilot_api.conversation.operations import resume_conversation_operation
from casepilot_api.conversation.runtime import DbSession, settings
from casepilot_api.conversation.views import (
    _message_view,
    _operation_plan_view,
    _operation_runtime_status,
)
from casepilot_api.models import (
    Conversation,
    ConversationMessage,
    ConversationOperation,
    ConversationSubmission,
    GenerationJob,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.rewrite_state import routing_draft_context
from casepilot_api.schemas import (
    ConversationMessageCreate,
    ConversationOperationResumeRequest,
    ConversationTurnView,
    GenerationAssetConfirmRequest,
    TestBriefConfirmRequest,
)
from casepilot_api.space_catalog import LABELS as CATALOG_LABELS
from casepilot_api.space_catalog import (
    CatalogQuery,
    catalog_available,
    catalog_request,
    read_catalog,
)
from casepilot_api.submissions import SubmissionTransaction

router = APIRouter()


def _is_generation_retry(content: str) -> bool:
    # Full commands only: requests to design retry test cases are ordinary input.
    return bool(
        re.fullmatch(
            r"(?:请|帮我)?(?:确认)?(?:重试|重新执行|再试一次)"
            r"(?:(?:一下|一次)|(?:(?:刚才|上次|本次|这个|当前|失败的|未完成的|中断的|的)*)"
            r"(?:(?:生成|修改|删除|查询|评审)(?:任务|请求)?|任务|请求))?[。！!？?\s]*"
            r"|(?:please\s+)?(?:retry|try again)(?:\s+(?:the\s+)?(?:failed\s+)?"
            r"(?:generation|request|task))?[.!?\s]*",
            content.strip(),
            re.I,
        )
    )


def _retry_generation_from_text(
    db: Session,
    account: CurrentAccount,
    conversation: Conversation,
    payload: ConversationMessageCreate,
) -> ConversationTurnView | None:
    if payload.intent_override or payload.source_operation_id:
        return None
    latest_operation_query = (
        select(ConversationOperation)
        .where(ConversationOperation.conversation_id == conversation.id)
        .order_by(ConversationOperation.created_at.desc(), ConversationOperation.sequence.desc())
        .limit(1)
    )
    retry_details = None
    if settings.agent_provider != "mock":
        recent = list(
            db.scalars(
                select(ConversationMessage)
                .where(ConversationMessage.conversation_id == conversation.id)
                .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
                .limit(2)
            )
        )
        # A new conversation has no task to retry. Avoid an extra model round trip.
        if not recent:
            return None
        latest_operation = db.scalar(latest_operation_query)
        # Retry interpretation is useful only when the current task can retry.
        # Ordinary replies to a healthy non-generation task go straight to the
        # intent/draft interpreter; generation may have missing completed slots.
        if (
            latest_operation is not None
            and latest_operation.intent != "CASE_GENERATE"
            and latest_operation.status not in {"failed", "queued"}
        ):
            if _is_generation_retry(payload.content):
                raise HTTPException(status_code=409, detail="message_not_retryable")
            return None
        retry_details = runtime.interpret_generation_choice(
            payload.content,
            settings,
            retry_only=True,
            conversation_memory=[{"role": m.role, "content": m.content} for m in reversed(recent)],
        )
        if not retry_details.retry_requested:
            return None
    else:
        explicit = _is_generation_retry(payload.content)
        if not explicit:
            if payload.content.strip().strip("。！! ").casefold() not in {
                "确认",
                "是",
                "是的",
                "好的",
                "好",
                "确认重试",
                "yes",
                "ok",
                "confirm",
            }:
                return None
            recent = list(
                db.scalars(
                    select(ConversationMessage)
                    .where(ConversationMessage.conversation_id == conversation.id)
                    .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
                    .limit(2)
                )
            )
            # Support an outstanding retry question from older conversation turns.
            # A bare confirmation must never retry an unrelated failure.
            if (
                len(recent) != 2
                or recent[0].role != "assistant"
                or recent[1].role != "user"
                or not _is_generation_retry(recent[1].content)
                or not re.search(
                    r"(?:是否|要不要|确认|要).*重试|retry.*\?", recent[0].content, re.I
                )
            ):
                return None
        latest_operation = db.scalar(latest_operation_query)
    # A compound request may end in queued steps blocked by an earlier failure.
    # Retry that failed predecessor, never skip ahead to the queued mutation.
    if latest_operation is not None and latest_operation.status == "queued":
        failed_predecessor = db.scalar(
            select(ConversationOperation)
            .where(
                ConversationOperation.message_id == latest_operation.message_id,
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.sequence < latest_operation.sequence,
                ConversationOperation.status == "failed",
            )
            .order_by(ConversationOperation.sequence)
            .limit(1)
        )
        if failed_predecessor is not None:
            latest_operation = failed_predecessor
    requested_kind = (
        retry_details.retry_kind
        if retry_details
        else next(
            (
                intent
                for label, intent in {
                    "生成": "CASE_GENERATE",
                    "修改": "CASE_MODIFY",
                    "删除": "CASE_DELETE",
                    "查询": "CASE_QUERY",
                    "评审": "CASE_REVIEW",
                }.items()
                if label in payload.content
            ),
            None,
        )
    )
    if (
        requested_kind
        and latest_operation is not None
        and latest_operation.intent != requested_kind
    ):
        raise HTTPException(status_code=409, detail="retry_context_mismatch")
    if (latest_operation is None or latest_operation.intent == "CASE_GENERATE") and (
        payload.document_ids or payload.knowledge_source_ids
    ):
        # New generation evidence needs normal planning, not replay of an old brief.
        return None
    if latest_operation is not None and latest_operation.intent != "CASE_GENERATE":
        if latest_operation.status != "failed":
            raise HTTPException(status_code=409, detail="message_not_retryable")
        retry_message = ConversationMessage(
            conversation_id=conversation.id,
            role="user",
            content=payload.content.strip(),
            intent=latest_operation.intent,
            intent_confidence=1.0,
            status="completed",
            target_case_ids=[],
            citations=[],
            message_metadata={"retry_operation_id": str(latest_operation.id)},
        )
        db.add(retry_message)
        turn = resume_conversation_operation(
            latest_operation.id,
            ConversationOperationResumeRequest(
                document_ids=payload.document_ids, knowledge_source_ids=payload.knowledge_source_ids
            ),
            account,
            db,
        )
        db.refresh(retry_message)
        return turn.model_copy(update={"user_message": _message_view(retry_message)})
    job = db.scalar(
        select(GenerationJob)
        .where(GenerationJob.input_payload["conversation_id"].astext == str(conversation.id))
        .order_by(GenerationJob.created_at.desc(), GenerationJob.id.desc())
        .limit(1)
    )
    # A completed compact job can still have explicitly reported missing slots.
    # Reconfirm just those slots under the same current brief; persisted successful
    # candidates are outside that selected scope and must remain unchanged.
    if (
        job is not None
        and job.status == "completed"
        and job.operation == "generate"
        and job.input_payload.get("output_contract") == "case_batch_v2"
    ):
        missing = {
            str(issue.get("object_id"))
            for issue in dict(job.output_payload or {}).get("quality", {}).get("issues", [])
            if issue.get("code") == "uncovered_test_point" and issue.get("object_id")
        }
        planned = {
            str(point["id"])
            for point in dict(job.input_payload.get("confirmed_plan") or {}).get("test_points", [])
        }
        if missing and missing <= planned:
            brief = db.scalar(
                select(WorkspaceTestBrief)
                .where(WorkspaceTestBrief.conversation_id == conversation.id)
                .order_by(WorkspaceTestBrief.version.desc())
                .limit(1)
            )
            if (
                latest_operation is None
                or latest_operation.related_job_id != job.id
                or brief is None
                or brief.source_operation_id != latest_operation.id
                or brief.version != job.input_payload.get("confirmed_test_brief_version")
            ):
                raise HTTPException(status_code=409, detail="retry_context_mismatch")
            retry_message = ConversationMessage(
                conversation_id=conversation.id,
                role="user",
                content=payload.content.strip(),
                intent="CASE_GENERATE",
                intent_confidence=1.0,
                status="completed",
                target_case_ids=[],
                citations=[],
                message_metadata={
                    "retry_job_id": str(job.id),
                    "missing_test_point_ids": sorted(missing),
                },
            )
            db.add(retry_message)
            turn = confirm_test_brief(
                conversation.id,
                TestBriefConfirmRequest(
                    version=brief.version,
                    selected_test_point_ids=sorted(missing),
                    model_id=str(job.input_payload.get("model_id") or "auto"),
                ),
                account,
                db,
            )
            db.refresh(retry_message)
            return turn.model_copy(update={"user_message": _message_view(retry_message)})
    # Do not revive an older failure after a newer generation succeeded.
    if job is None or job.status != "failed" or job.operation not in {"generate", "draft_brief"}:
        raise HTTPException(status_code=409, detail="message_not_retryable")
    assistant = db.scalar(
        select(ConversationMessage)
        .where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.related_job_id == job.id,
            ConversationMessage.role == "assistant",
        )
        .order_by(ConversationMessage.created_at.desc())
        .limit(1)
    )
    if assistant is None:
        raise HTTPException(status_code=409, detail="retry_context_missing")
    from casepilot_api.generation import retry_generation

    retry_message = ConversationMessage(
        conversation_id=conversation.id,
        role="user",
        content=payload.content.strip(),
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        status="completed",
        target_case_ids=[],
        citations=[],
        message_metadata={"retry_job_id": str(job.id)},
    )
    db.add(retry_message)
    retry_generation(job.id, account, db)
    db.refresh(assistant)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(retry_message),
        assistant_message=_message_view(assistant),
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        action={"type": "generation", "job_id": str(job.id)},
    )


@router.get("/conversations/{conversation_id}/catalog")
def get_conversation_catalog(
    conversation_id: UUID,
    query: Annotated[CatalogQuery, Query()],
    account: CurrentAccount,
    db: DbSession,
):
    conversation = _ensure_conversation(db, account.id, conversation_id)
    return read_catalog(db, account, conversation, query)


def _catalog_turn(db, account, conversation, payload, queries):
    # A read in a new conversation never binds it or creates a proposal, target
    # selection or job. Keep the bounded first page with the original message.
    pages = [read_catalog(db, account, conversation, query) for query in queries]
    user = ConversationMessage(
        conversation_id=conversation.id,
        role="user",
        content=payload.content.strip(),
        intent="CASE_QUERY",
        intent_confidence=1.0,
        status="completed",
        target_case_ids=[],
        citations=[],
        message_metadata={"request": payload.model_dump(mode="json")},
    )
    db.add(user)
    db.flush()
    summary = "、".join(f"{CATALOG_LABELS[p['kind']]} {p['total']}" for p in pages)
    assistant = _new_assistant_message(
        conversation.id,
        content=f"当前空间匹配结果：{summary}。",
        intent="CASE_QUERY",
        confidence=1.0,
        status="completed",
        target_case_ids=[],
        metadata={"space_catalog": pages},
    )
    db.add(assistant)
    if not conversation.context.get("title_initialized"):
        conversation.title = summarize_conversation_title(payload.content)
        conversation.context = {**conversation.context, "title_initialized": True}
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user),
        assistant_message=_message_view(assistant),
        intent="CASE_QUERY",
        intent_confidence=1,
        action={"type": "space_catalog", "counts": {p["kind"]: p["total"] for p in pages}},
    )


def _send_message_with_model_error_handling(conversation_id, payload, account, db):
    from openai import APIConnectionError, InternalServerError, RateLimitError

    try:
        return _send_message(conversation_id, payload, account, db)
    except (APIConnectionError, InternalServerError, RateLimitError) as error:
        raise HTTPException(
            status_code=503, detail="模型服务暂时不可用，未执行本次操作，请稍后重试。"
        ) from error


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=ConversationTurnView,
    status_code=202,
)
def send_message(
    conversation_id: UUID,
    payload: ConversationMessageCreate,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationTurnView:
    from casepilot_api.failure_diagnostics import correlate_failure

    correlate_failure(conversation_id=conversation_id, client_request_id=payload.client_request_id)
    if payload.client_request_id is None:
        return _send_message_with_model_error_handling(conversation_id, payload, account, db)
    conversation = _ensure_conversation(db, account.id, conversation_id)
    # Preserve submission receipts created before optional composer controls existed.
    excluded = {"client_request_id"}
    if not payload.direct_generation:
        excluded.add("direct_generation")
    if not payload.context_confirm_partial:
        excluded.add("context_confirm_partial")
    if payload.context_depth == "standard":
        excluded.add("context_depth")
    for field in (
        "enabled_tool_names",
        "context_build_enabled",
        "internal_project_id",
        "codex_thread_version",
        "context_scope",
    ):
        if getattr(payload, field) is None:
            excluded.add(field)
    fingerprint = sha256(
        json.dumps(
            payload.model_dump(mode="json", exclude=excluded), sort_keys=True, ensure_ascii=False
        ).encode()
    ).hexdigest()
    lock_key = int.from_bytes(
        sha256(str(conversation_id).encode()).digest()[:8], "big", signed=True
    )
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_key})
    db.refresh(conversation)
    receipt = db.get(ConversationSubmission, (conversation_id, payload.client_request_id))
    if receipt is not None:
        if receipt.request_hash != fingerprint:
            raise HTTPException(409, "submission_request_mismatch")
        return ConversationTurnView.model_validate(receipt.response)
    transaction = SubmissionTransaction(db)
    try:
        turn = _send_message_with_model_error_handling(
            conversation_id, payload, account, transaction
        )
        user_message = db.get(ConversationMessage, turn.user_message.id)
        if user_message is None:
            raise RuntimeError("submission_user_message_missing")
        user_message.message_metadata = {
            **dict(user_message.message_metadata),
            "submission_request_id": str(payload.client_request_id),
        }
        turn.user_message.metadata = dict(user_message.message_metadata)
        db.add(
            ConversationSubmission(
                conversation_id=conversation_id,
                request_id=payload.client_request_id,
                request_hash=fingerprint,
                response=turn.model_dump(mode="json"),
            )
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    transaction.publish_committed_effects()
    return turn


def _resume_model_selected_operation(db, account, conversation, payload, operation_drafts):
    if len(operation_drafts) == 1 and operation_drafts[0].get("resume_operation_id"):
        draft = operation_drafts[0]
        try:
            resume_id = UUID(draft["resume_operation_id"])
        except (TypeError, ValueError) as error:
            raise HTTPException(422, "invalid_resume_reference") from error
        pending = db.get(ConversationOperation, resume_id)
        if (
            pending is None
            or pending.conversation_id != conversation.id
            or pending.status != "awaiting_target"
            or pending.intent != draft["intent"]
        ):
            raise HTTPException(422, "invalid_resume_reference")
        return resume_conversation_operation(
            resume_id,
            ConversationOperationResumeRequest(
                content=payload.content,
                document_ids=payload.document_ids,
                knowledge_source_ids=payload.knowledge_source_ids,
                targets=payload.targets if draft.get("uses_selected_targets") else [],
                target_case_ids=payload.target_case_ids
                if draft.get("uses_selected_targets")
                else [],
                target_candidate_snapshots=(
                    payload.target_candidate_snapshots if draft.get("uses_selected_targets") else []
                ),
            ),
            account,
            db,
        )
    return None


def _request_context_collection(db, conversation, payload):
    """Ask for an explicit destination before spending a turn or preparing any context."""
    from casepilot_api.collection_references import capture_reference_binding
    from casepilot_api.workbench_selection import stamp_operation_binding

    if conversation.collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    if (
        payload.generation_strategy not in {None, "generate"}
        or payload.workbench_action
        or payload.context_pack_version is not None
        or payload.context_restart
        or payload.context_mode != "requirement"
        or payload.source_collection_ids
        or payload.reuse_destination
        or payload.targets
        or payload.target_case_ids
        or payload.target_candidate_snapshots
    ):
        raise HTTPException(422, "workbench_action_mismatch")
    user = ConversationMessage(
        conversation_id=conversation.id,
        role="user",
        content=payload.content.strip(),
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        status="completed",
        message_metadata={"request": payload.model_dump(mode="json")},
    )
    db.add(user)
    db.flush()
    operation = ConversationOperation(
        conversation_id=conversation.id,
        message_id=user.id,
        sequence=0,
        intent=user.intent,
        confidence=1.0,
        status="awaiting_collection",
        payload={
            "action": "build_context",
            "instruction": user.content,
            "context_project_id": (conversation.context.get("internal_project") or {}).get("id"),
            "reference_binding": capture_reference_binding(db, conversation, payload),
        },
    )
    stamp_operation_binding(conversation, operation)
    db.add(operation)
    db.flush()
    assistant, action, _ = _collection_gate(
        db,
        conversation,
        payload,
        operation.intent,
        operation.confidence,
        operation.id,
        resolved_collection=(_collection_catalog(db, conversation, user.content), None),
    )
    assistant.content = "请确认要使用的用例集合。确认后将先梳理需求，暂不生成用例。"
    _operation_runtime_status(operation, assistant, action)
    if not conversation.context.get("title_initialized"):
        conversation.title = summarize_conversation_title(user.content)
    conversation.context = {
        **conversation.context,
        "title_initialized": True,
        "model_id": payload.model_id,
    }
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user),
        assistant_message=_message_view(assistant),
        intent=operation.intent,
        intent_confidence=operation.confidence,
        action=action,
        operation_plan=_operation_plan_view([operation]),
    )


def _send_message(conversation_id, payload, account, db) -> ConversationTurnView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    payload = resolve_message_scope(db, account, conversation, payload)
    # A strategy label is not authorization to cancel an active task.
    # Preserve the deterministic demo flow only for the mock provider.
    phase = str(dict(conversation.context).get("phase", "idle"))
    codex_freeform = (
        settings.workbench_agent_enabled
        and settings.workbench_agent_runtime == "codex_app_server"
        and not payload.intent_override
    )
    if codex_freeform and payload.codex_thread_version is not None and conversation.collection_id:
        from casepilot_api.codex_threads import guard_version

        guard_version(
            db,
            conversation.collection_id,
            payload.codex_thread_version,
            writer=not payload.workbench_action,
        )
    if payload.context_build_enabled and not codex_freeform:
        raise HTTPException(422, "context_requires_codex")
    # A clear inventory lookup takes precedence over the mock provider's
    # inference that searching for cases also requests generation from them.
    queries = (
        catalog_request(payload.content)
        if phase == "idle"
        and catalog_available(conversation, payload)
        and payload.intent_override in {None, "CASE_QUERY"}
        and payload.generation_strategy in {None, "generate"}
        and not payload.document_ids
        and not payload.knowledge_source_ids
        and payload.context_pack_version is None
        and not payload.context_restart
        and not payload.coverage_report_id
        and payload.context_mode == "requirement"
        else []
    )
    # Live generation selects its strategy in _start_action. Only brief review
    # needs it before routing to recognize confirmation; ordinary queries and
    # rewrites must not pay for an unrelated model round trip.
    generation_choice = (
        runtime.interpret_generation_choice(payload.content, settings)
        if not queries
        and not codex_freeform
        and (settings.agent_provider == "mock" or phase == "brief_review")
        else None
    )
    if (
        generation_choice
        and settings.agent_provider == "mock"
        and generation_choice.strategy != "generate"
    ):
        active_id = dict(conversation.context).get("active_job_id")
        if active_id:
            from casepilot_api.generation import cancel_generation

            active = db.get(GenerationJob, UUID(str(active_id)))
            if active and active.status in {"queued", "running", "awaiting_input"}:
                cancel_generation(active.id, account, db)
                db.refresh(conversation)
                conversation.context = {
                    **dict(conversation.context),
                    "pending_predecessor_job_id": str(active.id),
                }
                db.flush()
    _require_idle_conversation(db, conversation)
    if codex_freeform and payload.context_pack_version is not None:
        from casepilot_api.codex_context_build import check_message_scope

        check_message_scope(db, conversation, payload)
    retry_turn = (
        None
        if queries or codex_freeform
        else _retry_generation_from_text(db, account, conversation, payload)
    )
    if retry_turn is not None:
        return retry_turn
    validate_source_operation(db, conversation, payload)
    strategy = generation_choice.strategy if generation_choice else payload.generation_strategy
    strategy_update = {"generation_strategy": strategy}
    if generation_choice and settings.agent_provider == "mock" and not payload.intent_override:
        strategy_update.update(
            {"intent_override": "CASE_GENERATE"}
            if strategy != "generate"
            else {"intent_override": "KNOWLEDGE_QA"}
            if generation_choice.strategy_question
            else {}
        )
    payload = payload.model_copy(update=strategy_update)
    require_supported_inputs(payload, codex_freeform=codex_freeform)
    attachment_request = payload if codex_freeform else None
    payload = _resolve_turn_attachments(db, conversation, payload, codex=codex_freeform)
    if not codex_freeform and not settings.is_agent_model_allowed(payload.model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    if settings.workbench_agent_enabled:
        from casepilot_api.conversation_projects import bind_project
        from casepilot_api.workbench_scope import project_binding

        previous_project = project_binding(conversation).get("id")
        bind_project(db, account.id, conversation, payload)
        project_changed = previous_project != project_binding(conversation).get("id")
        rebuilding = payload.workbench_action == "build_context" and payload.context_restart
        if project_changed and payload.context_pack_version and not rebuilding:
            raise HTTPException(409, "context_pack_changed")
        if project_changed and payload.target_candidate_snapshots:
            requested = {row.ref for row in payload.target_candidate_snapshots}
            visible = db.scalars(
                current_candidates(conversation)
                .with_only_columns(WorkspaceCandidate.ref)
                .where(WorkspaceCandidate.ref.in_(requested))
            )
            if set(visible) != requested:
                raise HTTPException(409, "candidate_source_job_changed")
        if payload.workbench_action == "fill_gaps" and codex_freeform:
            from casepilot_api.codex_workflow import workflow

            # Validate after resolving this message's project, before reserving an agent run.
            if not workflow(conversation).get("coverage"):
                raise HTTPException(409, "coverage_scope_changed")
        if rebuilding and project_changed:
            # The visible version belongs to the old project. Pin the target project's
            # current version under the conversation lock, before queuing the rebuild.
            from casepilot_api.codex_context_build import _row

            target = _row(db, conversation)
            version = {"context_pack_version": target.version if target else 0}
            payload = payload.model_copy(update=version)
            attachment_request = attachment_request.model_copy(update=version)
    if queries and not payload.document_ids and not payload.knowledge_source_ids:
        return _catalog_turn(db, account, conversation, payload, queries)
    if payload.context_build_enabled:
        return _request_context_collection(db, conversation, payload)
    conversation.context = {**dict(conversation.context), "model_id": payload.model_id}
    phase = str(dict(conversation.context).get("phase", "idle"))
    if not codex_freeform and phase == "brief_review":
        pending_brief = db.scalar(
            select(WorkspaceTestBrief)
            .where(WorkspaceTestBrief.conversation_id == conversation.id)
            .order_by(WorkspaceTestBrief.version.desc())
        )
        pending_selection = (
            (pending_brief.content.get("asset_selection") or {}) if pending_brief else {}
        )
        if pending_selection.get("status") == "awaiting_confirmation" and not pending_selection.get(
            "target_points"
        ):
            chosen = runtime.interpret_generation_choice(
                payload.content,
                settings,
                [source["case_id"] for source in pending_selection.get("sources", [])],
                conversation_memory=[
                    {
                        "role": "assistant",
                        "content": "当前待确认的用例资产（仅供选择的数据，按展示顺序）："
                        + json.dumps(
                            [
                                {
                                    "case_id": source["case_id"],
                                    "snapshot": source.get("snapshot", {}),
                                }
                                for source in pending_selection.get("sources", [])
                            ],
                            ensure_ascii=False,
                        ),
                    }
                ],
            ).selected_ids
            if chosen is not None:
                return confirm_generation_assets(
                    conversation_id,
                    GenerationAssetConfirmRequest(version=pending_brief.version, case_ids=chosen),
                    account,
                    db,
                )
    confirms_brief = (
        _looks_like_brief_confirmation(payload.content)
        if settings.agent_provider == "mock"
        else bool(generation_choice and generation_choice.confirms_brief)
    )
    if not codex_freeform and phase == "brief_review" and confirms_brief:
        latest_brief = db.scalar(
            select(WorkspaceTestBrief)
            .where(WorkspaceTestBrief.conversation_id == conversation.id)
            .order_by(WorkspaceTestBrief.version.desc())
        )
        if latest_brief is None:
            raise HTTPException(status_code=409, detail="test_brief_not_found")
        return confirm_test_brief(
            conversation_id,
            TestBriefConfirmRequest(version=latest_brief.version, model_id=payload.model_id),
            account,
            db,
        )
    # Pending reviews retain their exact approval/version state machines, but
    # must not divert free-form navigation or queries back to the old classifier.
    # Controlled tools may change selection/prepare work, never approve or apply.
    if settings.workbench_agent_enabled and not payload.intent_override:
        from casepilot_api.workbench_tools import run_workbench_turn

        if attachment_request is not None:
            return run_workbench_turn(
                db, account, conversation, payload, settings, attachment_request=attachment_request
            )
        return run_workbench_turn(db, account, conversation, payload, settings)
    has_targets = bool(
        payload.target_case_ids or payload.target_candidate_snapshots or payload.targets
    )
    if payload.intent_override:
        operation_drafts = explicit_operations(payload)
    elif (
        settings.agent_provider == "mock"
        and _open_mutation_operation(db, conversation)
        and classify_intent(payload.content, has_targets, phase)[0] == "CASE_DELETE"
    ):
        # A review gate never executes a write. Keep explicit deletion requests
        # out of model-failure fallbacks while a mutation is awaiting review.
        operation_drafts = [
            {
                "intent": "CASE_DELETE",
                "instruction": payload.content,
                "confidence": 1.0,
                "target_kind": "none",
                "requires_confirmation": False,
            }
        ]
    else:
        active_operation_context = [
            {
                "id": str(item.id),
                "intent": item.intent,
                "status": item.status,
                "target": dict(item.target),
                "result": dict(item.result),
                **routing_draft_context(dict(item.payload)),
            }
            for item in db.scalars(
                select(ConversationOperation)
                .where(
                    ConversationOperation.conversation_id == conversation.id,
                    ConversationOperation.status.not_in(
                        {"completed", "failed", "cancelled", "skipped"}
                    ),
                )
                .order_by(ConversationOperation.created_at, ConversationOperation.sequence)
            )
        ]
        operation_drafts = [
            item.model_dump(mode="json")
            for item in plan_intents(
                payload.content,
                lambda clause: classify_intent(clause, has_targets, phase),
                has_targets=has_targets,
                phase=phase,
                target_context=[item.model_dump(mode="json") for item in payload.targets],
                conversation_memory=_agent_conversation_memory(db, conversation.id),
                active_operations=active_operation_context,
                attachment_context={
                    "document_ids": list(map(str, payload.document_ids)),
                    "knowledge_source_ids": list(map(str, payload.knowledge_source_ids)),
                },
                provider=settings.agent_provider,
                model_name=settings.routing_model,
                base_url=settings.agent_base_url,
                api_key=settings.agent_api_key,
                timeout_seconds=settings.routing_timeout_seconds,
                tracing_enabled=settings.agent_tracing_enabled,
            ).operations
        ]
    if any(
        "SEMANTIC_ROUTING_UNAVAILABLE" in draft.get("reason_codes", [])
        for draft in operation_drafts
    ):
        # Infrastructure failure is not an ambiguous user request. Leave the
        # current draft and submission untouched so the same input can retry.
        raise HTTPException(
            status_code=503, detail="模型服务暂时不可用，未执行本次操作，请稍后重试。"
        )
    resumed = _resume_model_selected_operation(db, account, conversation, payload, operation_drafts)
    if resumed is not None:
        return resumed
    return execute_operations(db, account, conversation, payload, operation_drafts)
