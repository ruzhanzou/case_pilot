"""Conversation ownership, active-job guards and terminal state recovery."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from casepilot_api.auth import require_space_membership
from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.models import (
    Conversation,
    ConversationMessage,
    GenerationJob,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)


def _ensure_conversation(db: Session, account_id: UUID, conversation_id: UUID) -> Conversation:
    conversation = db.get(Conversation, conversation_id)
    if conversation is None or conversation.account_id != account_id:
        raise HTTPException(status_code=404, detail="conversation_not_found")
    require_space_membership(db, account_id, conversation.space_id)
    return conversation


def collection_workspace_context(context: dict[str, Any]) -> dict[str, Any]:
    """Enter formal-case maintenance when opening a collection workspace."""
    normalized = dict(context)
    if str(normalized.get("phase", "idle")) == "idle":
        normalized["phase"] = "maintenance"
    return normalized


def terminal_workspace_context(
    context: dict[str, Any], *, operation: str, has_candidates: bool, has_brief: bool
) -> dict[str, Any]:
    phase = (
        "candidate_review"
        if has_candidates
        else "brief_review"
        if has_brief or operation == "generate"
        else "maintenance"
    )
    return {**context, "phase": phase, "active_job_id": None, "active_operation_id": None}


def recover_terminal_workspace_job(db: Session, conversation: Conversation) -> None:
    # A GET may have loaded this object before another request started a new job.
    # Serialize recovery with message sends and re-read the current job pointer.
    if conversation.context.get("phase") not in {"generating", "brief_drafting"}:
        return
    db.refresh(conversation, with_for_update=True)
    context = dict(conversation.context)
    if context.get("phase") not in {"generating", "brief_drafting"}:
        return
    raw_job_id = context.get("active_job_id")
    if not raw_job_id:
        return
    try:
        job = db.get(GenerationJob, UUID(str(raw_job_id)))
    except ValueError:
        job = None
    if job is None:
        return
    status = job.status.value if hasattr(job.status, "value") else str(job.status)
    if status not in {"completed", "failed", "cancelled"}:
        return
    if job.operation not in {"generate", "draft_brief"}:
        return
    has_candidates = (
        db.scalar(
            select(WorkspaceCandidate.id)
            .where(
                WorkspaceCandidate.conversation_id == conversation.id,
                active_candidate_scope(conversation),
                WorkspaceCandidate.status == "candidate",
            )
            .limit(1)
        )
        is not None
    )
    has_brief = (
        db.scalar(
            select(WorkspaceTestBrief.id)
            .where(WorkspaceTestBrief.conversation_id == conversation.id)
            .limit(1)
        )
        is not None
    )
    conversation.context = terminal_workspace_context(
        context, operation=job.operation, has_candidates=has_candidates, has_brief=has_brief
    )
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(conversation)


def _require_idle_conversation(db: Session, conversation: Conversation) -> None:
    db.refresh(conversation, with_for_update=True)
    active_job = db.scalar(
        select(GenerationJob.id)
        .join(ConversationMessage, ConversationMessage.related_job_id == GenerationJob.id)
        .where(
            ConversationMessage.conversation_id == conversation.id,
            GenerationJob.status.in_(["queued", "running"]),
        )
        .limit(1)
    )
    if active_job is not None:
        raise HTTPException(status_code=409, detail="conversation_task_running")
