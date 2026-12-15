from casepilot_api.extension_tools import EnterpriseReadTool, ToolContext
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from .service import list_recent_tasks


class RecentTasks(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    limit: int = Field(default=5, ge=1, le=20)


def read_tasks(db: Session, context: ToolContext, args: RecentTasks) -> dict:
    return {"tasks": list_recent_tasks(db, context.space_id, context.collection_id, args.limit)}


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
