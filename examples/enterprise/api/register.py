"""Read-only example for the downstream execution task page."""

from uuid import UUID

from casepilot_api.auth import DbSession
from casepilot_api.extension_tools import EnterpriseReadTool, ToolContext
from casepilot_api.models import ExecutionRun
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

router = APIRouter()


@router.get("/execution-tasks")
def recent_tasks(space_id: UUID, db: DbSession, collection_id: UUID | None = None):
    return _tasks(db, space_id, collection_id, 50)


def _tasks(db, space_id, collection_id, limit):
    query = select(ExecutionRun).where(ExecutionRun.space_id == space_id)
    if collection_id is not None:
        query = query.where(ExecutionRun.collection_id == collection_id)
    runs = db.scalars(query.order_by(ExecutionRun.created_at.desc()).limit(limit))
    return [
        {"id": str(run.id), "description": run.description, "status": run.status}
        for run in runs
    ]


class RecentTasks(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    limit: int = Field(default=5, ge=1, le=20)


def read_tasks(db: Session, context: ToolContext, args: RecentTasks) -> dict:
    return {"tasks": _tasks(db, context.space_id, context.collection_id, args.limit)}


agent_tools = (
    EnterpriseReadTool(
        name="enterprise_recent_tasks",
        description="查询当前用例集合最近的执行任务及状态，不启动执行。",
        scope="collection",
        roles=("owner", "member"),
        args_schema=RecentTasks,
        handler=read_tasks,
    ),
)
