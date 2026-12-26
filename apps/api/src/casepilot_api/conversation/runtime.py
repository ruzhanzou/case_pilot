"""Shared conversation settings, model interpreters and transactional task dispatch."""

from typing import Annotated

from fastapi import Depends
from sqlalchemy.orm import Session

from casepilot_api.config import get_settings
from casepilot_api.database import get_db_session
from casepilot_api.generation_strategy import interpret_generation_choice
from casepilot_api.rewrite_dialogue import interpret_rewrite_reply
from casepilot_api.task_outbox import enqueue_task

settings = get_settings()
DbSession = Annotated[Session, Depends(get_db_session)]

__all__ = [
    "DbSession",
    "settings",
    "enqueue_task",
    "interpret_generation_choice",
    "interpret_rewrite_reply",
]
