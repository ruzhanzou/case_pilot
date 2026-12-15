from uuid import UUID

from casepilot_api.auth import DbSession
from fastapi import APIRouter

from .service import list_recent_tasks

router = APIRouter()


@router.get("/execution-tasks")
def recent_tasks(space_id: UUID, db: DbSession, collection_id: UUID | None = None):
    return list_recent_tasks(db, space_id, collection_id, 50)
