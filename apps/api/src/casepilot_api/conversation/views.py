"""Render conversation snapshots without taking over HTTP dispatch."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from casepilot_agent.brief_contract import render_test_brief_markdown
from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy import select
from sqlalchemy.orm import Session

from casepilot_api.candidate_scope import (
    CANDIDATE_HISTORY_ORDER,
    CANDIDATE_ORDER,
    current_candidates,
)
from casepilot_api.conversation.intents import _test_object_from_messages
from casepilot_api.conversation.runtime import settings
from casepilot_api.knowledge_access import source_access_filter
from casepilot_api.models import (
    CaseChangeSet,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    GenerationJobStage,
    KnowledgeDocument,
    KnowledgeSource,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.planning_links import links_view
from casepilot_api.schemas import (
    CaseChangeSetView,
    ConversationMessageView,
    ConversationOperationPlanView,
    ConversationOperationView,
    ConversationView,
    ConversationWorkflowRunView,
    ConversationWorkflowStageView,
    TestBriefContent,
    WorkspaceCandidateView,
    WorkspaceTestBriefView,
)

STAGE_PROGRESS = {
    "queued": 0,
    "context.prepared": 10,
    "requirement.analyzed": 22,
    "generation.awaiting_input": 25,
    "feature.generated": 38,
    "test_point.generated": 52,
    "test_case.generated": 72,
    "test_case.grounded": 76,
    "enhancement.completed": 86,
    "quality.completed": 96,
    "knowledge.answered": 96,
    "completed": 100,
    "failed": 100,
    "cancelled": 100,
}


def public_error_code(error_code: str | None) -> str | None:
    if not error_code:
        return None
    if error_code in {"TimeoutError", "ConnectionError"}:
        return "provider_temporarily_unavailable"
    if error_code in {"ProviderResponseError", "ValidationError"}:
        return "provider_response_invalid"
    if error_code == "GenerationQualityError":
        return "generation_quality_blocked"
    return "generation_failed"


def _message_view(message: ConversationMessage) -> ConversationMessageView:
    from casepilot_api.chat_preview import public_preview_metadata

    return ConversationMessageView(
        id=message.id,
        role=message.role,
        content=message.content,
        intent=message.intent,
        intent_confidence=message.intent_confidence,
        status=message.status,
        target_case_ids=list(message.target_case_ids),
        related_job_id=message.related_job_id,
        citations=list(message.citations),
        metadata=public_preview_metadata(message.message_metadata),
        created_at=message.created_at,
    )


def _operation_view(operation: ConversationOperation) -> ConversationOperationView:
    payload = dict(operation.payload)
    payload.pop("pending_generation_choice", None)
    return ConversationOperationView(
        source_message_id=operation.message_id,
        completed_at=operation.completed_at,
        id=operation.id,
        sequence=operation.sequence,
        intent=operation.intent,
        confidence=operation.confidence,
        status=operation.status,
        target=dict(operation.target),
        payload=payload,
        result=dict(operation.result),
        requires_confirmation=operation.requires_confirmation,
        related_job_id=operation.related_job_id,
        related_change_set_id=operation.related_change_set_id,
        error_code=operation.error_code,
        created_at=operation.created_at,
    )


def _operation_scope_stale(conversation: Conversation, operation: ConversationOperation) -> bool:
    # Old clients' unbound operations remain compatible. Where a scope was
    # explicitly captured, use exactly the same predicate as approval.
    from casepilot_api.workbench_selection import assert_selection_binding

    try:
        assert_selection_binding(conversation, operation)
    except HTTPException as error:
        if error.detail in {"workbench_selection_changed", "workbench_destination_changed"}:
            return True
        raise
    return False


def _independent_candidate_review(db, conversation, operation):
    """Saved drafts survive changes to rewrite targets, unlike the original plan.

    Only the active, completed generation in this collection is eligible. Do
    not rebind the operation: retry, plan approval, and queued steps must keep
    validating the original selection. Durable approvals have their own scope.
    """
    context = conversation.context
    destination = str(conversation.collection_id)
    if (
        not conversation.collection_id
        or context.get("phase") != "candidate_review"
        or context.get("active_mutation_operation_id") != str(operation.id)
        or operation.conversation_id != conversation.id
        or operation.intent != "CASE_GENERATE"
        or operation.status != "awaiting_confirmation"
        or operation.related_change_set_id
        or not operation.related_job_id
        or operation.payload.get("destination_collection_id") != destination
        or (context.get("workbench_selection") or {}).get("active_collection_id") != destination
    ):
        return False
    job = db.get(GenerationJob, operation.related_job_id)
    return (
        job is not None
        and job.operation == "generate"
        and job.status == "completed"
        and job.account_id == conversation.account_id
        and job.space_id == conversation.space_id
        and job.collection_id == conversation.collection_id
        and job.input_payload.get("conversation_id") == str(conversation.id)
        and job.input_payload.get("conversation_operation_id") == str(operation.id)
        and not job.input_payload.get("workbench_run_id")
        and job.input_payload.get("runtime") != "codex_app_server"
    )


def _operation_plan_view(
    operations: list[ConversationOperation],
) -> ConversationOperationPlanView | None:
    if not operations:
        return None
    current = next(
        (
            item
            for item in operations
            if item.status not in {"completed", "failed", "cancelled", "skipped"}
        ),
        None,
    )
    status = (
        "failed"
        if any(item.status == "failed" for item in operations)
        else "completed"
        if all(item.status in {"completed", "skipped"} for item in operations)
        else "paused"
        if current and current.status.startswith("awaiting_")
        else "running"
    )
    return ConversationOperationPlanView(
        status=status,
        source_message_id=operations[0].message_id,
        current_operation_id=current.id if current else None,
        operations=[_operation_view(item) for item in operations],
    )


def _operation_runtime_status(
    operation: ConversationOperation, assistant: ConversationMessage, action: dict[str, Any]
) -> None:
    assistant.message_metadata = {
        **dict(assistant.message_metadata),
        "operation_id": str(operation.id),
        "source_message_id": str(operation.message_id),
        "source_operation_id": dict(operation.payload).get("source_operation_id"),
    }
    if assistant.status == "completed" and not action.get("job_id"):
        operation.status = "completed"
        operation.completed_at = datetime.now(UTC)
    elif assistant.status == "awaiting_confirmation":
        operation.status = "awaiting_confirmation"
    elif assistant.status.startswith("awaiting_"):
        operation.status = (
            "awaiting_intent"
            if operation.intent == "UNRESOLVED"
            else "awaiting_collection"
            if assistant.status == "awaiting_collection"
            else "awaiting_target"
        )
    else:
        operation.status = "running"
    # Persist the confirmation receipt in the same transaction as collection
    # binding, the assistant message and job dispatch. A lost response must not
    # require starting another task or recreating the collection.
    confirmation = dict(operation.payload).get("collection_confirmation_request")
    if confirmation and not dict(operation.payload).get("collection_confirmation_receipt"):
        operation.payload = {
            **dict(operation.payload),
            "collection_confirmation_receipt": {
                "assistant_message_id": str(assistant.id),
                "action": jsonable_encoder(action),
            },
        }
    if assistant.related_job_id:
        operation.related_job_id = assistant.related_job_id
    if action.get("change_set_id"):
        operation.related_change_set_id = UUID(str(action["change_set_id"]))
    if action.get("type") == "new_conversation_required":
        operation.result = {
            **dict(operation.result),
            "requested_collection_id": action["requested_collection_id"],
            "draft_text": action.get("draft_text", ""),
        }


def _brief_view(
    brief: WorkspaceTestBrief, resolved_test_object: str = ""
) -> WorkspaceTestBriefView:
    stored_content = dict(brief.content)
    recovered_test_object = bool(
        resolved_test_object and not str(stored_content.get("test_object") or "").strip()
    )
    if recovered_test_object:
        stored_content["test_object"] = resolved_test_object
        stored_content["open_questions"] = []
    content = TestBriefContent.model_validate(stored_content)
    return WorkspaceTestBriefView(
        id=brief.id,
        source_operation_id=brief.source_operation_id,
        version=brief.version,
        content=content,
        markdown_content=(
            brief.markdown_content
            if not recovered_test_object and brief.markdown_content
            else render_test_brief_markdown(brief.version, content.model_dump(mode="json"))
        ),
        status=brief.status,
        confirmed_at=brief.confirmed_at,
        created_at=brief.created_at,
    )


def _candidate_view(candidate: WorkspaceCandidate) -> WorkspaceCandidateView:
    return WorkspaceCandidateView(
        id=candidate.id,
        generation_job_id=candidate.generation_job_id,
        ref=candidate.ref,
        version=candidate.version,
        position=candidate.position,
        snapshot=dict(candidate.snapshot),
        included=candidate.included,
        status=candidate.status,
        updated_at=candidate.updated_at,
    )


def _messages_with_attachments(db, conversation, messages, pending=None):
    """Attach uploads to the next sent user message; retain unsent files in the composer."""
    views = [_message_view(message) for message in messages]
    context = dict(conversation.context)
    document_ids = [*context.get("document_ids", []), *context.get("past_attachment_ids", [])]
    if not document_ids:
        return views
    documents = db.scalars(
        select(KnowledgeDocument)
        .join(KnowledgeSource, KnowledgeSource.id == KnowledgeDocument.source_id)
        .where(
            KnowledgeDocument.id.in_([UUID(str(item)) for item in document_ids]),
            KnowledgeDocument.space_id == conversation.space_id,
            KnowledgeSource.deleted_at.is_(None),
            source_access_filter(conversation.account_id),
        )
    )
    user_views = sorted(
        (view for view in views if view.role == "user"),
        key=lambda view: (view.created_at, str(view.id)),
    )
    for document in documents:
        expires_at = getattr(document, "expires_at", None)
        expired = expires_at is not None and expires_at <= datetime.now(UTC)
        attachment = {
            "id": str(document.id),
            "name": document.original_name,
            "size": document.size_bytes,
            "mime_type": document.mime_type,
            "status": "expired" if expired else document.status,
            "expires_at": expires_at.isoformat() if expires_at else None,
            "error_code": getattr(document, "error_code", None),
        }
        owner = next((view for view in user_views if view.created_at >= document.created_at), None)
        if owner is None:
            if pending is not None:
                pending.append(attachment)
            continue
        # Return a projection; reading a conversation must not mutate persisted metadata.
        attached = [
            item
            for item in owner.metadata.get("attachments", [])
            if item.get("id") != str(document.id)
        ]
        owner.metadata = {**owner.metadata, "attachments": [*attached, attachment]}
    return views


def _conversation_view(db: Session, conversation: Conversation) -> ConversationView:
    from casepilot_api.design_lifecycle import coverage, visible_brief_scope

    messages = list(
        db.scalars(
            select(ConversationMessage)
            .where(ConversationMessage.conversation_id == conversation.id)
            .order_by(ConversationMessage.created_at, ConversationMessage.id)
        )
    )
    briefs = list(
        db.scalars(
            select(WorkspaceTestBrief)
            .where(visible_brief_scope(conversation))
            .order_by(WorkspaceTestBrief.version)
        )
    )
    candidates = list(db.scalars(current_candidates(conversation).order_by(*CANDIDATE_ORDER)))
    operations = list(
        db.scalars(
            select(ConversationOperation)
            .where(ConversationOperation.conversation_id == conversation.id)
            .order_by(
                ConversationOperation.created_at,
                ConversationOperation.message_id,
                ConversationOperation.sequence,
            )
        )
    )
    operation_history = list(operations)
    stale_operation_ids = {
        item.id
        for item in operation_history
        if item.status not in {"completed", "failed", "cancelled", "skipped"}
        and _operation_scope_stale(conversation, item)
    }
    # Keep whole turns in history rather than shortening a queue and letting
    # a follower bypass a stale predecessor.
    stale_turns = {item.message_id for item in operation_history if item.id in stale_operation_ids}
    if operations:
        active_operation = next(
            (
                item
                for item in sorted(
                    operations,
                    key=lambda item: (item.status == "running", item.created_at, item.sequence),
                    reverse=True,
                )
                if item.status == "running" and item.message_id not in stale_turns
            ),
            None,
        )
        latest_operation_message_id = (
            active_operation.message_id
            if active_operation is not None
            else operations[-1].message_id
        )
        operations = [
            item
            for item in operations
            if item.message_id == latest_operation_message_id and item.message_id not in stale_turns
        ]
    message_by_job_id = {
        message.related_job_id: message
        for message in messages
        if message.related_job_id is not None
    }
    jobs = (
        list(
            db.scalars(
                select(GenerationJob)
                .where(GenerationJob.id.in_(message_by_job_id))
                .order_by(GenerationJob.created_at)
            )
        )
        if message_by_job_id
        else []
    )
    workflow_runs: list[ConversationWorkflowRunView] = []
    for job in jobs:
        stages = list(
            db.scalars(
                select(GenerationJobStage)
                .where(GenerationJobStage.generation_job_id == job.id)
                .order_by(GenerationJobStage.created_at, GenerationJobStage.attempt)
            )
        )
        status = job.status.value if hasattr(job.status, "value") else str(job.status)
        workflow_runs.append(
            ConversationWorkflowRunView(
                job_id=job.id,
                message_id=message_by_job_id[job.id].id,
                operation=job.operation,
                status=status,
                current_stage=job.stage,
                progress=(
                    int((job.output_payload or {})["analysis_progress"].get("progress", 0))
                    if status == "running" and (job.output_payload or {}).get("analysis_progress")
                    else STAGE_PROGRESS.get(job.stage, 0)
                ),
                error_code=public_error_code(job.error_code),
                stages=[
                    ConversationWorkflowStageView(
                        stage=stage.stage,
                        attempt=stage.attempt,
                        status=stage.status,
                        progress=STAGE_PROGRESS.get(stage.stage, 0),
                        model=stage.model,
                        latency_ms=stage.latency_ms,
                        created_at=stage.created_at,
                    )
                    for stage in stages
                ],
                created_at=job.created_at,
                updated_at=stages[-1].created_at if stages else job.created_at,
            )
        )
    pending_attachments = []
    message_views = _messages_with_attachments(db, conversation, messages, pending_attachments)
    from casepilot_api.candidate_review import generation_reviews, merge_generation_notes

    # Project persisted quality notes without another request or mutating messages.
    quality_by_job = {}
    for job in jobs:
        if job.operation != "generate":
            continue
        output = job.output_payload if isinstance(job.output_payload, dict) else {}
        quality = output.get("quality")
        issues = quality.get("issues") if isinstance(quality, dict) else None
        if isinstance(issues, list):
            quality_by_job[job.id] = issues
    from casepilot_api.workbench_run_projection import project_durable_state
    from casepilot_api.workbench_tools import refresh_agent_domain_state

    for view in message_views:
        agent_state = view.metadata.get("workbench_agent")
        if isinstance(agent_state, dict):
            view.metadata = {
                **view.metadata,
                "workbench_agent": project_durable_state(
                    db, conversation, refresh_agent_domain_state(db, conversation, agent_state)
                ),
            }
        issues = quality_by_job.get(view.related_job_id)
        if issues is not None:
            merged_issues = merge_generation_notes(
                view.metadata.get("generation_quality_issues"), issues
            )
            if merged_issues:
                view.metadata = {**view.metadata, "generation_quality_issues": merged_issues}
    provenance = {}
    if conversation.collection_id:
        for source_context in db.scalars(
            select(Conversation.context["selected_asset_provenance"])
            .where(
                Conversation.collection_id == conversation.collection_id,
                Conversation.context.op("?")("selected_asset_provenance"),
            )
            .order_by(Conversation.created_at)
        ):
            provenance.update(dict(source_context or {}))
    provenance.update(dict(conversation.context).get("selected_asset_provenance", {}))
    projected_context = {
        key: value
        for key, value in dict(conversation.context).items()
        if key != "_workbench_collection_delete_impact"
    }
    flows = projected_context.get("codex_flows", {})
    if str(conversation.collection_id) in flows:
        from casepilot_api.codex_workflow import workflow

        projected_context["codex_flows"] = {
            **flows,
            str(conversation.collection_id): workflow(conversation),
        }
    if "codex_execution_proposal" in projected_context:
        from casepilot_api.codex_execution_tools import project_execution_proposal

        projected_context["codex_execution_proposal"] = project_execution_proposal(db, conversation)
    if isinstance(projected_context.get("workbench_agent"), dict):
        projected_context["workbench_agent"] = project_durable_state(
            db,
            conversation,
            refresh_agent_domain_state(db, conversation, projected_context["workbench_agent"]),
            latest=True,
        )
    candidate_history = list(
        db.scalars(
            select(WorkspaceCandidate)
            .where(WorkspaceCandidate.conversation_id == conversation.id)
            .order_by(*CANDIDATE_HISTORY_ORDER)
        )
    )
    if (
        settings.workbench_agent_enabled
        and settings.workbench_agent_runtime == "codex_app_server"
        and conversation.collection_id
        and conversation.account_id
    ):
        from casepilot_api.codex_context_build import history, pack_view
        from casepilot_api.codex_threads import thread_view

        projected_context["codex_thread"] = thread_view(db, conversation)
        projected_context["context_history"] = history(db, conversation)

        projected_context["context_pack"] = pack_view(
            db, conversation, messages=message_views, pending_attachments=pending_attachments
        )
    links = links_view(db, conversation)
    projected_context["designs"] = coverage(db, conversation, briefs, candidate_history, links)
    return ConversationView(
        generation_reviews=generation_reviews(db, conversation, candidate_history),
        id=conversation.id,
        space_id=conversation.space_id,
        collection_id=conversation.collection_id,
        title=conversation.title,
        status=conversation.status,
        context={
            **projected_context,
            "pending_attachments": pending_attachments,
            "selected_asset_provenance": provenance,
        },
        planning_case_links=links,
        messages=message_views,
        test_briefs=[
            _brief_view(brief, _test_object_from_messages(messages, before=brief.created_at))
            for brief in briefs
            if not brief.design
        ],
        candidates=[_candidate_view(candidate) for candidate in candidates],
        workflow_runs=workflow_runs,
        operation_plan=_operation_plan_view(operations),
        operation_history=[
            view.model_copy(update={"result": {**view.result, "scope_stale": True}})
            if item.message_id in stale_turns
            and not _independent_candidate_review(db, conversation, item)
            and item.status not in {"completed", "failed", "cancelled", "skipped"}
            else view
            for item in operation_history
            for view in [_operation_view(item)]
        ],
        candidate_history=[_candidate_view(item) for item in candidate_history],
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
    )


def _change_set_view(change_set: CaseChangeSet) -> CaseChangeSetView:
    return CaseChangeSetView(
        id=change_set.id,
        conversation_id=change_set.conversation_id,
        generation_job_id=change_set.generation_job_id,
        instruction=change_set.instruction,
        scope=change_set.scope,
        status=change_set.status,
        reference_binding=getattr(change_set, "reference_binding", None) or {},
        items=list(change_set.items),
        created_at=change_set.created_at,
        applied_at=change_set.applied_at,
    )


def _compact_workbench_view(view: ConversationView) -> ConversationView:
    # Project only the response DTOs. Jobs, approvals and downloads always
    # operate on the original plan and immutable evidence stored in the DB.
    for brief in view.test_briefs:
        planning = brief.content.planning
        if planning.get("evidence"):
            brief.content.planning = {
                **{key: value for key, value in planning.items() if key != "evidence"},
                "evidence_brief_id": str(brief.id),
            }
    for operation in view.operation_history:
        operation.result.pop("test_brief", None)
    if view.operation_plan:
        for operation in view.operation_plan.operations:
            operation.result.pop("test_brief", None)
    return view


def _stable_conversation_view(
    db: Session, conversation: Conversation, *, expected_collection_id: UUID | None = None,
    compact: bool = False,
) -> ConversationView:
    # This projection reads several tables under READ COMMITTED. Retry if a
    # concurrent turn changed the workspace while we were assembling it.
    for _ in range(3):
        if expected_collection_id and conversation.collection_id != expected_collection_id:
            raise HTTPException(409, "workbench_destination_changed")
        observed = (conversation.updated_at, conversation.collection_id)
        view = _conversation_view(db, conversation)
        current = db.execute(
            select(Conversation.updated_at, Conversation.collection_id).where(
                Conversation.id == conversation.id
            )
        ).one_or_none()
        if current is None:
            raise HTTPException(404, "conversation_not_found")
        if tuple(current) == observed:
            return _compact_workbench_view(view) if compact else view
        # Also discard any mapped child rows retained by this session.
        db.expire_all()
        db.refresh(conversation)
    raise HTTPException(409, "workbench_snapshot_changed")
