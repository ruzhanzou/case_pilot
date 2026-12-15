"""Read-only example for the downstream execution task page."""

from uuid import UUID

from casepilot_api.auth import DbSession
from casepilot_api.models import ExecutionRun
from fastapi import APIRouter
from sqlalchemy import select

router = APIRouter()


@router.get("/execution-tasks")
def recent_tasks(space_id: UUID, db: DbSession, collection_id: UUID | None = None):
    query = select(ExecutionRun).where(ExecutionRun.space_id == space_id)
    if collection_id is not None:
        query = query.where(ExecutionRun.collection_id == collection_id)
    runs = db.scalars(query.order_by(ExecutionRun.created_at.desc()).limit(50))
    return [
        {"id": run.id, "description": run.description, "status": run.status}
        for run in runs
    ]
