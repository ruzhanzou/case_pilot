"""Collection lookup and explicit destination selection."""

import re
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from casepilot_api.conversation import runtime
from casepilot_api.conversation.intents import ASSET_INTENTS
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.runtime import settings
from casepilot_api.models import (
    CaseCollection,
    Conversation,
    ConversationMessage,
    ConversationOperation,
)
from casepilot_api.schemas import ConversationMessageCreate


def _explicit_collection_mention(content: str, name: str) -> bool:
    """Only collection references, not words in ordinary case instructions."""
    escaped = re.escape(name.strip())
    if not escaped:
        return False
    # Quoted names or collection-qualified names express a target explicitly.
    patterns = (
        rf'["“「《]\s*{escaped}\s*["”」》]',
        rf"(?<!\w)collection\s+(?:named\s+)?['\"]?{escaped}(?![\w-])",
        rf"(?<![\w-]){escaped}\s+collection(?!\w)",
        rf"(?:用例集(?:合)?|集合)\s*[：:]?\s*['\"]?{escaped}(?![a-zA-Z0-9_-])",
        rf"{escaped}\s*(?:用例集(?:合)?|集合)",
        rf"^\s*(?:请|帮我)?(?:查询|查找|列出|查看|搜索)\s*{escaped}\s*(?:中|里)的"
        r"(?:全部|所有|正式|测试|\s*P[0-3]\s*)*用例",
    )
    return any(re.search(pattern, content, re.IGNORECASE) for pattern in patterns)


def _collection_catalog(
    db: Session, conversation: Conversation, content: str = ""
) -> list[dict[str, str]]:
    # Recency is a prompt-size hint, never a reason to hide the bound collection
    # or an exact name present in the user's message. Names only provide model
    # candidates; the semantic evidence gate still decides whether to switch.
    rows = db.execute(
        select(CaseCollection.id, CaseCollection.name)
        .where(
            CaseCollection.space_id == conversation.space_id, CaseCollection.deleted_at.is_(None)
        )
        .order_by(CaseCollection.created_at.desc(), CaseCollection.name, CaseCollection.id)
        .execution_options(yield_per=500)
    )
    message = content.casefold()
    candidates = []
    for index, (collection_id, name) in enumerate(rows):
        mentioned = bool(name.strip()) and name.casefold() in message
        if index < 100 or collection_id == conversation.collection_id or mentioned:
            candidates.append({"id": str(collection_id), "name": name})
    return candidates


def _collection_candidates(
    db: Session, conversation: Conversation, content: str, *, explicit_only: bool = False
) -> tuple[list[dict[str, str]], UUID | None]:
    candidates = _collection_catalog(db, conversation, content)
    normalized = "".join(content.casefold().split())
    if settings.agent_provider != "mock":
        if not candidates:
            return candidates, None
        # The only valid target is already bound. The evidence validator
        # normalizes both that ID and an absent reference to no switch.
        if (explicit_only and len(candidates) == 1
                and candidates[0]["id"] == str(conversation.collection_id)):
            return candidates, None
        from openai import APIConnectionError, APIStatusError

        from casepilot_api.model_client import model_failure_detail

        try:
            choice = runtime.interpret_generation_choice(
                content,
                settings,
                collection_catalog=candidates,
                explicit_collection_only=explicit_only,
                current_collection_id=str(conversation.collection_id)
                if getattr(conversation, "collection_id", None)
                else None,
            )
        except (APIConnectionError, APIStatusError, TimeoutError) as error:
            # Do not guess the current collection when target interpretation is unavailable.
            raise HTTPException(status_code=503, detail=model_failure_detail(error)) from error
        except ValueError as error:
            # A missing/invalid citation is a model failure, not permission to switch.
            raise HTTPException(
                status_code=503, detail="集合识别暂时未完成，未执行本次操作，请重试。"
            ) from error
        return candidates, UUID(
            choice.target_collection_id
        ) if choice.target_collection_id else None
    matches = [
        UUID(item["id"])
        for item in candidates
        if len("".join(item["name"].casefold().split())) >= 2
        and "".join(item["name"].casefold().split()) in normalized
        and (not explicit_only or _explicit_collection_mention(content, item["name"]))
    ]
    return candidates, matches[0] if len(matches) == 1 else None


def _collection_gate(
    db: Session,
    conversation: Conversation,
    payload: ConversationMessageCreate,
    intent: str,
    confidence: float,
    operation_id: UUID | None,
    resolved_collection: tuple[list[dict[str, str]], UUID | None] | None = None,
) -> tuple[ConversationMessage, dict[str, Any], str | None] | None:
    if intent not in ASSET_INTENTS:
        return None
    if intent == "CASE_GENERATE" and payload.reuse_destination is not None:
        from casepilot_api.reuse_destination import approved, proposal_metadata

        operation = db.get(ConversationOperation, operation_id) if operation_id else None
        if approved(operation):
            return None
        metadata = proposal_metadata(conversation, payload.reuse_destination)
        assistant = _new_assistant_message(
            conversation.id,
            content="请确认本次复用结果的输出集合；确认前不会创建集合或写入用例。",
            intent=intent,
            confidence=confidence,
            status="awaiting_collection",
            target_case_ids=[],
            metadata={**metadata, "operation_id": str(operation_id)},
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "collection_confirmation", **metadata}, None
    candidates, mentioned_collection_id = (
        resolved_collection
        if resolved_collection is not None
        else _collection_candidates(
            db, conversation, payload.content, explicit_only=conversation.collection_id is not None
        )
    )
    if conversation.collection_id is None:
        assistant = _new_assistant_message(
            conversation.id,
            content="请先确认本次对话要维护的用例集合。确认后，该对话将只维护这一集合。",
            intent=intent,
            confidence=confidence,
            status="awaiting_collection",
            target_case_ids=[],
            metadata={
                "collection_candidates": candidates,
                "suggested_collection_id": (
                    str(mentioned_collection_id) if mentioned_collection_id else None
                ),
                "allow_create_collection": intent == "CASE_GENERATE",
                "require_new_collection": payload.generation_strategy
                in {"select", "select_and_generate"},
                "operation_id": str(operation_id) if operation_id else None,
            },
        )
        db.add(assistant)
        db.flush()
        return (
            assistant,
            {
                "type": "collection_confirmation",
                "suggested_collection_id": (
                    str(mentioned_collection_id) if mentioned_collection_id else None
                ),
                "allow_create_collection": intent == "CASE_GENERATE",
            },
            None,
        )
    if (
        mentioned_collection_id
        and mentioned_collection_id != conversation.collection_id
        and payload.generation_strategy not in {"select", "select_and_generate"}
    ):
        requested = next(item for item in candidates if item["id"] == str(mentioned_collection_id))
        current = db.get(CaseCollection, conversation.collection_id)
        assistant = _new_assistant_message(
            conversation.id,
            content=(
                f"当前对话已绑定“{current.name if current else '当前集合'}”，"
                f"不能切换到“{requested['name']}”。请新建对话后继续。"
            ),
            intent=intent,
            confidence=confidence,
            status="awaiting_confirmation",
            target_case_ids=[],
            metadata={
                "action": "new_conversation_required",
                "current_collection_id": str(conversation.collection_id),
                "requested_collection_id": requested["id"],
                "requested_collection_name": requested["name"],
                "draft_text": payload.content.strip(),
                "operation_id": str(operation_id) if operation_id else None,
            },
        )
        db.add(assistant)
        db.flush()
        return (
            assistant,
            {
                "type": "new_conversation_required",
                "requested_collection_id": requested["id"],
                "draft_text": payload.content.strip(),
            },
            None,
        )
    return None
