"""Resolve the optional workspace directory before dispatching a user turn."""

import re
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy.orm import Session

from casepilot_api.extensions import installed_project_directory
from casepilot_api.models import CaseCollection, Conversation
from casepilot_api.schemas import ConversationMessageCreate

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class Project(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    name: Name
    aliases: list[Name] = Field(default_factory=list)


def list_projects(db: Session, account_id: UUID, space_id: UUID) -> list[dict]:
    provider = installed_project_directory()
    if provider is None:
        return []
    directory = [Project.model_validate(row) for row in provider(db, account_id, space_id)]
    ids = {row.id for row in directory}
    if ids.intersection({"auto", "off"}) or len(ids) != len(directory):
        raise ValueError("invalid_internal_project_directory")
    return [row.model_dump() for row in directory]


def mentions(name: str, normalized_text: str) -> bool:
    # A name can touch Chinese text but must not be part of another Latin identifier.
    token = re.escape(" ".join(name.lower().split()))
    return bool(re.search(r"(?<![a-z0-9])" + token + r"(?![a-z0-9])", normalized_text))


def matches(projects: list[dict], text: str) -> list[dict]:
    normalized = " ".join(text.lower().split())
    return [row for row in projects if any(
        mentions(name, normalized) for name in (row["name"], *row["aliases"])
    )]


def bind_project(db: Session, account_id: UUID, conversation: Conversation,
                 payload: ConversationMessageCreate) -> None:
    """Called under the conversation lock. Never trust browser-supplied project names."""
    choice = payload.internal_project_id
    context = dict(conversation.context)
    if choice is None and context.get("internal_project_disabled"):
        return
    previous = context.get("internal_project")
    if choice == "off":
        context.pop("internal_project", None)
        context["internal_project_disabled"] = True
    else:
        projects = list_projects(db, account_id, conversation.space_id)
        if not projects and not previous and choice is None:
            return
        context.pop("internal_project_disabled", None)
        if choice is None and previous:
            choice = previous["id"]
        if choice and choice != "auto":
            project = next((row for row in projects if row["id"] == choice), None)
            if not project:
                raise HTTPException(422, "internal_project_unavailable")
        else:
            found = matches(projects, payload.content)
            if not found and projects and conversation.collection_id:
                collection = db.get(CaseCollection, conversation.collection_id)
                if collection and collection.space_id == conversation.space_id:
                    found = matches(projects, collection.name)
            project = found[0] if len(found) == 1 else None
        if project:
            context["internal_project"] = {"id": project["id"], "name": project["name"]}
        else:
            context.pop("internal_project", None)
    if context != conversation.context:
        conversation.context = context
        # The workbench refreshes the locked conversation before creating its run.
        db.flush()
