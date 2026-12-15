from uuid import UUID

from casepilot_api.models import ExecutionRun
from sqlalchemy import select
from sqlalchemy.orm import Session


def list_recent_tasks(
    db: Session, space_id: UUID, collection_id: UUID | None, limit: int
) -> list[dict]:
    query = select(ExecutionRun).where(ExecutionRun.space_id == space_id)
    if collection_id is not None:
        query = query.where(ExecutionRun.collection_id == collection_id)
    runs = db.scalars(query.order_by(ExecutionRun.created_at.desc()).limit(limit))
    return [
        {"id": str(run.id), "description": run.description, "status": run.status}
        for run in runs
    ]
