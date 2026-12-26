"""Resolve authorized turn references without dispatching a conversation."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import or_, select

from casepilot_api.conversation.runtime import settings
from casepilot_api.knowledge_access import source_access_filter
from casepilot_api.models import KnowledgeDocument, KnowledgeSource


def _resolve_turn_attachments(
    db, conversation, payload, *, resuming=False, codex=False, for_model=True
):
    """Resolve authorized ready files; only actual inference needs the image-model gate."""
    stored_context = dict(conversation.context)
    if resuming:
        # Removal also applies to a paused task's saved request, without editing history.
        payload = payload.model_copy(
            update={
                "document_ids": [
                    v
                    for v in payload.document_ids
                    if str(v) not in stored_context.get("excluded_document_ids", [])
                ],
                "knowledge_source_ids": [
                    v
                    for v in payload.knowledge_source_ids
                    if str(v) not in stored_context.get("excluded_source_ids", [])
                ],
            }
        )
    context = stored_context if payload.inherit_attachments else {}
    explicit_docs, explicit_sources = set(payload.document_ids), set(payload.knowledge_source_ids)
    doc_ids = explicit_docs | {UUID(str(v)) for v in context.get("document_ids", [])}
    source_ids = explicit_sources | {UUID(str(v)) for v in context.get("knowledge_source_ids", [])}
    documents = (
        list(
            db.scalars(
                select(KnowledgeDocument)
                .join(KnowledgeSource)
                .where(
                    KnowledgeDocument.space_id == conversation.space_id,
                    KnowledgeDocument.id.in_(doc_ids),
                    KnowledgeSource.deleted_at.is_(None),
                    source_access_filter(conversation.account_id),
                    KnowledgeDocument.status == "ready",
                    or_(
                        KnowledgeDocument.expires_at.is_(None),
                        KnowledgeDocument.expires_at > datetime.now(UTC),
                    ),
                )
            )
        )
        if doc_ids
        else []
    )
    image_documents = [
        doc for doc in documents if getattr(doc, "mime_type", "").startswith("image/")
    ]
    if image_documents and for_model:
        image_models = {v.strip() for v in settings.image_models.split(",") if v.strip()}
        from casepilot_api.codex_models import selected_settings

        if codex:
            supported = selected_settings(settings, payload.model_id).codex_image_enabled
        else:
            supported = (
                settings.ai_mode != "mock"
                and settings.agent_provider != "mock"
                and settings.resolve_agent_model(payload.model_id) in image_models
            )
        if not supported:
            raise HTTPException(
                status_code=422,
                detail="当前模型不支持图片，请切换支持图片的模型或移除图片附件后发送。",
            )
        if (
            sum(int(getattr(doc, "size_bytes", 0)) for doc in image_documents)
            > settings.image_max_total_bytes
        ):
            raise HTTPException(
                status_code=422, detail="图片附件总大小超过单次发送限制，请移除部分图片后重试。"
            )
    ready_docs = {doc.id for doc in documents}
    sources = (
        list(
            db.scalars(
                select(KnowledgeSource).where(
                    KnowledgeSource.space_id == conversation.space_id,
                    KnowledgeSource.id.in_(source_ids),
                    KnowledgeSource.deleted_at.is_(None),
                    source_access_filter(conversation.account_id),
                    KnowledgeSource.status == "ready",
                )
            )
        )
        if source_ids
        else []
    )
    ready_sources = {source.id for source in sources}
    if explicit_docs - ready_docs or explicit_sources - ready_sources:
        raise HTTPException(status_code=422, detail="attachment_not_ready_or_expired")
    # Sources associated only with stale historical documents must not sneak back
    # into retrieval after their document was filtered out.
    inherited_doc_sources = (
        set(
            db.scalars(
                select(KnowledgeDocument.source_id).where(
                    KnowledgeDocument.id.in_(doc_ids - explicit_docs),
                    KnowledgeDocument.space_id == conversation.space_id,
                )
            )
        )
        if doc_ids - explicit_docs
        else set()
    )
    ready_sources -= inherited_doc_sources - {doc.source_id for doc in documents} - explicit_sources
    return payload.model_copy(
        update={
            "document_ids": sorted(ready_docs, key=str),
            "knowledge_source_ids": sorted(ready_sources, key=str),
        }
    )
