"""Compose the installed enterprise features here."""

from fastapi import APIRouter

from .features import execution_tasks

router = APIRouter()
router.include_router(execution_tasks.router)
agent_tools = (*execution_tasks.agent_tools,)
