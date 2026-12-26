"""Message construction and the bounded model-visible history."""

from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from casepilot_api.models import ConversationMessage

AGENT_MEMORY_MESSAGE_LIMIT = 100
AGENT_MEMORY_CONTENT_LIMIT = 1200


def _new_assistant_message(
    conversation_id: UUID,
    *,
    content: str,
    intent: str,
    confidence: float,
    status: str,
    target_case_ids: list[str],
    metadata: dict[str, Any] | None = None,
) -> ConversationMessage:
    return ConversationMessage(
        conversation_id=conversation_id,
        role="assistant",
        content=content,
        intent=intent,
        intent_confidence=confidence,
        status=status,
        target_case_ids=target_case_ids,
        citations=[],
        message_metadata=metadata or {},
    )


def _agent_conversation_memory(
    db: Session,
    conversation_id: UUID,
    *,
    limit: int = AGENT_MEMORY_MESSAGE_LIMIT,
    exclude_message_id: UUID | None = None,
) -> list[dict[str, str]]:
    query = select(ConversationMessage).where(
        ConversationMessage.conversation_id == conversation_id,
        func.length(func.trim(ConversationMessage.content)) > 0,
    )
    if exclude_message_id is not None:
        query = query.where(ConversationMessage.id != exclude_message_id)
    messages = list(
        db.scalars(
            query.order_by(
                ConversationMessage.created_at.desc(), ConversationMessage.id.desc()
            ).limit(limit)
        )
    )[:limit]
    memory: list[dict[str, str]] = []
    for message in reversed(messages):
        content = message.content.strip()
        if len(content) > AGENT_MEMORY_CONTENT_LIMIT:
            content = f"{content[: AGENT_MEMORY_CONTENT_LIMIT - 1]}…"
        memory.append({"role": message.role, "content": content})
    return memory
