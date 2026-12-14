"""Bound candidates belong to their generating collection, not the current chat tab."""

from sqlalchemy import or_, select

from casepilot_api.models import GenerationJob, WorkspaceCandidate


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
