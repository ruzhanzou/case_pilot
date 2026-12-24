"""Active candidates belong to their generating collection and design project."""

from sqlalchemy import String, and_, or_, select
from sqlalchemy.orm import aliased

from casepilot_api.models import ConversationOperation, GenerationJob, WorkspaceCandidate

# Display numbers span conversation history, including already adopted rows.
CANDIDATE_HISTORY_ORDER = (
    WorkspaceCandidate.created_at, WorkspaceCandidate.position, WorkspaceCandidate.id,
)

# Preserve the existing ordering of active rows and adoption receipts.
CANDIDATE_ORDER = (
    WorkspaceCandidate.position, WorkspaceCandidate.created_at, WorkspaceCandidate.id,
)


_CURRENT_COLLECTION = object()


def active_candidate_scope(conversation, *, collection_id=_CURRENT_COLLECTION):
    """Preserve legacy jobs without a project key and conversation-owned imports."""
    from casepilot_api.workbench_scope import project_binding

    if collection_id is _CURRENT_COLLECTION:
        collection_id = conversation.collection_id
    payload = GenerationJob.input_payload
    foreign_collection = and_(
        or_(
            GenerationJob.collection_id.is_not(None),
            payload["runtime"].astext == "codex_app_server",
        ),
        GenerationJob.collection_id.is_distinct_from(collection_id),
    )
    # JSON null means the design was explicitly created without a project.
    foreign_project = and_(
        payload.op("?")("design_project"),
        payload["design_project"].astext.is_distinct_from(project_binding(conversation).get("id")),
    )
    return ~(
        select(GenerationJob.id)
        .where(
            GenerationJob.id == WorkspaceCandidate.generation_job_id,
            or_(foreign_collection, foreign_project),
        )
        .correlate(WorkspaceCandidate)
        .exists()
    )


def current_brief_scope():
    """Legacy partial generations may still mark a superseded brief as editable."""
    latest = aliased(GenerationJob)
    original = GenerationJob.input_payload
    replacement = latest.input_payload
    superseded = (
        select(GenerationJob.id)
        .join(ConversationOperation, ConversationOperation.id.cast(String)
              == original["conversation_operation_id"].astext)
        .join(latest, latest.id == ConversationOperation.related_job_id)
        .where(
            GenerationJob.id == WorkspaceCandidate.generation_job_id,
            ConversationOperation.conversation_id == WorkspaceCandidate.conversation_id,
            latest.collection_id == GenerationJob.collection_id,
            latest.status == "completed",
            replacement["conversation_operation_id"].astext
            == original["conversation_operation_id"].astext,
            replacement["confirmed_test_brief_version"].astext
            != original["confirmed_test_brief_version"].astext,
        )
        .correlate(WorkspaceCandidate)
        .exists()
    )
    return ~superseded


def latest_candidate_ids(conversation):
    """Choose the latest revision before filtering, so discarded drafts stay hidden."""
    return select(WorkspaceCandidate.id).where(
        WorkspaceCandidate.conversation_id == conversation.id,
        active_candidate_scope(conversation),
    ).distinct(WorkspaceCandidate.ref).order_by(
        WorkspaceCandidate.ref, WorkspaceCandidate.version.desc(),
    )


def current_candidates(conversation):
    return select(WorkspaceCandidate).where(
        WorkspaceCandidate.id.in_(latest_candidate_ids(conversation)),
        WorkspaceCandidate.status == "candidate",
        current_brief_scope(),
    )
