"""Trusted enterprise queries. CasePilot owns scope, authorization and receipts."""

from __future__ import annotations

import inspect
import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from casepilot_api.auth import require_space_membership
from casepilot_api.database import get_session_factory
from casepilot_api.models import CaseCollection, Conversation
from casepilot_api.workbench_selection import effective_selection, selection_state

_RESERVED = {
    "account_id", "space_id", "role", "space_role", "conversation_id", "collection_id",
    "selection_version", "selected_case_ids", "case_ids", "targets", "scope", "_receipt",
}


@dataclass(frozen=True)
class ToolContext:
    account_id: UUID
    space_id: UUID
    role: str
    conversation_id: UUID
    collection_id: UUID | None
    selection_version: int | None = None
    selected_case_ids: tuple[UUID, ...] = ()


@dataclass(frozen=True)
class EnterpriseReadTool:
    name: str
    description: str
    scope: Literal["space", "collection", "selection"]
    args_schema: type[BaseModel]
    handler: Callable[[Session, ToolContext, BaseModel], dict]
    roles: tuple[str, ...] = ("owner",)
    label: str | None = None

    def __post_init__(self):
        if not re.fullmatch(r"enterprise_[a-z][a-z0-9_]{0,51}", self.name):
            raise ValueError("invalid_enterprise_tool_name")
        if not self.description.strip() or len(self.description) > 512:
            raise ValueError("invalid_enterprise_tool_description")
        if self.label is not None and (not isinstance(self.label, str) or not self.label.strip()):
            raise ValueError("invalid_enterprise_tool_label")
        if self.scope not in {"space", "collection", "selection"}:
            raise ValueError("invalid_enterprise_tool_scope")
        if (not isinstance(self.roles, tuple) or not self.roles
                or set(self.roles) - {"owner", "member"}):
            raise ValueError("invalid_enterprise_tool_roles")
        if (not isinstance(self.args_schema, type) or self.args_schema is BaseModel
                or not issubclass(self.args_schema, BaseModel)):
            raise TypeError("enterprise_tool_requires_pydantic_model")
        schema = self.args_schema.model_json_schema()
        if (schema.get("type") != "object" or schema.get("additionalProperties") is not False
                or _RESERVED.intersection(self.args_schema.model_fields)
                or _RESERVED.intersection(schema.get("properties", {}))):
            raise ValueError("invalid_enterprise_tool_arguments")
        if not callable(self.handler) or inspect.iscoroutinefunction(self.handler):
            raise TypeError("enterprise_tool_requires_sync_handler")
        inspect.signature(self.handler).bind(None, None, None)


def available_tools(role: str) -> list[dict[str, str]]:
    """Only public display metadata. Collection and selection checks apply at turn time."""
    from casepilot_api.extensions import installed_extensions

    _, tools = installed_extensions()
    return [
        {"name": tool.name, "label": tool.label or tool.name,
         "description": tool.description, "scope": tool.scope}
        for tool in tools if role in tool.roles
    ]


def confirmed_case_ids(db, account, conversation, selection_version: int) -> tuple[UUID, ...]:
    """No fallback from a stale, empty or mixed selection to collection-wide access."""
    state = selection_state(conversation)
    if (not state or state.get("schema_version") != 1
            or type(selection_version) is not int or state.get("version") != selection_version
            or not conversation.collection_id):
        raise HTTPException(409, "extension_selection_changed")
    selection = effective_selection(db, account, conversation)
    items = selection["items"]
    if not items or any(
        item["kind"] != "asset"
        or str(conversation.collection_id) not in item.get("collection_ids", ())
        for item in items
    ):
        raise HTTPException(409, "extension_selection_changed")
    return tuple(UUID(item["case_id"]) for item in items)


def _context(db, bridge, tool):
    conversation = bridge.conversation
    membership = require_space_membership(db, bridge.account.id, conversation.space_id)
    if membership.role not in tool.roles:
        raise HTTPException(403, "enterprise_tool_forbidden")
    current = db.get(Conversation, conversation.id)
    if (current is None or current.account_id != bridge.account.id
            or current.space_id != conversation.space_id
            or current.collection_id != conversation.collection_id):
        raise HTTPException(409, "enterprise_scope_changed")
    collection_id = None
    version = None
    ids = ()
    if tool.scope in {"collection", "selection"}:
        collection_id = current.collection_id
        if not collection_id or not db.scalar(select(CaseCollection.id).where(
            CaseCollection.id == collection_id, CaseCollection.space_id == current.space_id,
            CaseCollection.deleted_at.is_(None),
        )):
            raise HTTPException(409, "enterprise_scope_changed")
    if tool.scope == "selection":
        version = bridge.payload.selection_version
        if selection_state(current) != selection_state(conversation):
            raise HTTPException(409, "extension_selection_changed")
        ids = confirmed_case_ids(db, bridge.account, current, version)
    return ToolContext(bridge.account.id, current.space_id, membership.role,
                       current.id, collection_id, version, ids)


def _invoke(bridge, tool, args):
    try:
        bridge.authorize()
    except HTTPException as exc:
        if exc.status_code in {403, 404}:
            return {"error_code": "enterprise_tool_forbidden"}
        raise
    # Use a separate transaction. No commits, writes or pending ORM objects from
    # the conversation transaction are shared with an enterprise query.
    with get_session_factory()(autobegin=False) as db:
        # Keep the authorization checks and the query on one snapshot. A handler
        # ending the transaction cannot silently open a new read-write one.
        transaction = db.begin()
        db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
        try:
            context = _context(db, bridge, tool)
        except HTTPException as exc:
            return {"error_code": "enterprise_tool_forbidden" if exc.status_code == 403
                    else "enterprise_scope_changed"}
        try:
            result = tool.handler(db, context, args)
            if (db.get_transaction() is not transaction or db.new or db.dirty or db.deleted
                    or not isinstance(result, dict) or "_receipt" in result
                    or result.get("error") or result.get("error_code")
                    or result.get("success") is False
                    or result.get("status") in {"failed", "cancelled", "rejected", "error"}):
                return {"error_code": "invalid_enterprise_result"}
            encoded = json.dumps(result, ensure_ascii=False, allow_nan=False).encode()
            if len(encoded) > 16_384:
                return {"error_code": "enterprise_result_too_large"}
        except Exception:
            # Never send internal URLs, database errors or third-party payloads to the model.
            return {"error_code": "enterprise_query_failed"}
    return {"data": result}


def enterprise_specs(bridge):
    from casepilot_api.extensions import installed_extensions
    from casepilot_api.workbench_agent import ToolSpec

    _, tools = installed_extensions()
    payload = getattr(bridge, "payload", None)
    if not tools or payload is None or payload.workbench_action:
        return []
    enabled = getattr(payload, "enabled_tool_names", None)
    if enabled == []:
        return []
    role = require_space_membership(bridge.db, bridge.account.id, bridge.conversation.space_id).role
    return [
        ToolSpec(
            tool.name, f"Read-only {tool.scope} query. {tool.description}",
            tool.args_schema, lambda args, tool=tool: _invoke(bridge, tool, args),
            effect="read",
        )
        for tool in tools if role in tool.roles
        and (enabled is None or tool.name in enabled)
        and (tool.scope == "space" or bridge.conversation.collection_id)
    ]
