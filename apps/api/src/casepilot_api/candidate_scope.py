"""Bound candidates belong to their generating collection, not the current chat tab."""

from sqlalchemy import or_, select

from casepilot_api.models import GenerationJob, WorkspaceCandidate

# Older batches can share positions. The UI and the agent must agree on "the third case".
CANDIDATE_ORDER = (
    WorkspaceCandidate.position, WorkspaceCandidate.created_at, WorkspaceCandidate.id,
)


def active_candidate_scope(collection_id):
    """Unbound legacy batches and imported drafts stay owned by the conversation."""
    foreign_job = (
        select(GenerationJob.id)
        .where(
            GenerationJob.id == WorkspaceCandidate.generation_job_id,
            or_(
                GenerationJob.collection_id.is_not(None),
                GenerationJob.input_payload["runtime"].astext == "codex_app_server",
            ),
            GenerationJob.collection_id.is_distinct_from(collection_id),
        )
        .correlate(WorkspaceCandidate)
        .exists()
    )
    return ~foreign_job


def current_candidates(conversation):
    """Choose the latest revision before filtering, so discarded drafts stay hidden."""
    latest = select(WorkspaceCandidate.id).where(
        WorkspaceCandidate.conversation_id == conversation.id,
        active_candidate_scope(conversation.collection_id),
    ).distinct(WorkspaceCandidate.ref).order_by(
        WorkspaceCandidate.ref, WorkspaceCandidate.version.desc(),
    )
    return select(WorkspaceCandidate).where(
        WorkspaceCandidate.id.in_(latest), WorkspaceCandidate.status == "candidate",
    )
