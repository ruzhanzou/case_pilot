"""Compose conversation HTTP routes. Preserve the historical Python imports used by clients."""

from casepilot_agent.brief_contract import render_test_brief_markdown
from fastapi import APIRouter

from casepilot_api.conversation import (
    assets,
    briefs,
    candidates,
    changes,
    inbox,
    operations,
    workspace,
)
from casepilot_api.conversation.access import (
    _require_idle_conversation,
    collection_workspace_context,
    recover_terminal_workspace_job,
    terminal_workspace_context,
)
from casepilot_api.conversation.attachments import _resolve_turn_attachments
from casepilot_api.conversation.briefs import validate_reuse_confirmation
from casepilot_api.conversation.changes import _merge_change_fields
from casepilot_api.conversation.collections import _collection_candidates, _collection_catalog
from casepilot_api.conversation.intents import (
    _extract_explicit_test_object,
    _looks_like_brief_confirmation,
    _test_object_from_messages,
    classify_intent,
    small_talk_response,
    summarize_conversation_title,
)
from casepilot_api.conversation.jobs import _validate_reuse_source
from casepilot_api.conversation.messages import (
    AGENT_MEMORY_CONTENT_LIMIT,
    AGENT_MEMORY_MESSAGE_LIMIT,
    _agent_conversation_memory,
)
from casepilot_api.conversation.mutations import _brief_belongs_to_generation_task
from casepilot_api.conversation.runtime import settings
from casepilot_api.conversation.scope import _expand_conversation_targets, _resolve_action_scope
from casepilot_api.conversation.views import _operation_runtime_status

__all__ = [
    "AGENT_MEMORY_CONTENT_LIMIT",
    "AGENT_MEMORY_MESSAGE_LIMIT",
    "_agent_conversation_memory",
    "_brief_belongs_to_generation_task",
    "_collection_candidates",
    "_collection_catalog",
    "_expand_conversation_targets",
    "_extract_explicit_test_object",
    "_looks_like_brief_confirmation",
    "_merge_change_fields",
    "_operation_runtime_status",
    "_require_idle_conversation",
    "_resolve_action_scope",
    "_resolve_turn_attachments",
    "_test_object_from_messages",
    "_validate_reuse_source",
    "classify_intent",
    "collection_workspace_context",
    "recover_terminal_workspace_job",
    "render_test_brief_markdown",
    "router",
    "settings",
    "small_talk_response",
    "summarize_conversation_title",
    "terminal_workspace_context",
    "validate_reuse_confirmation",
]

router = APIRouter(prefix="/api/v1", tags=["conversations"])
router.include_router(workspace.router)
router.include_router(briefs.router)
router.include_router(candidates.router)
router.include_router(changes.router)
router.include_router(assets.router)
router.include_router(operations.router)
router.include_router(inbox.router)
