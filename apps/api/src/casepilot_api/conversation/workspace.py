"""Workspace lifecycle, history, uploads, selection and design views."""

import base64
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Header, HTTPException, Query, UploadFile
from sqlalchemy import func, or_, select, text, update

from casepilot_api.auth import CurrentAccount, require_space_membership
from casepilot_api.case_management import ensure_collection
from casepilot_api.codex_threads import ThreadControl
from casepilot_api.conversation.access import (
    _ensure_conversation,
    _require_idle_conversation,
    collection_workspace_context,
    recover_terminal_workspace_job,
)
from casepilot_api.conversation.runtime import DbSession, settings
from casepilot_api.conversation.views import _conversation_view, _stable_conversation_view
from casepilot_api.design_lifecycle import DesignRequest
from casepilot_api.knowledge import _store_uploads
from casepilot_api.models import (
    CaseCollection,
    CollectionCaseMembership,
    Conversation,
    ConversationMessage,
    KnowledgeDocument,
    TestCase,
)
from casepilot_api.planning_links import link_existing_case, links_view
from casepilot_api.schemas import (
    ChatPreviewConfirmation,
    ChatPreviewDestination,
    ContextEditionScope,
    ConversationBindingUpdate,
    ConversationCreate,
    ConversationHistoryPage,
    ConversationSummaryView,
    ConversationView,
    KnowledgeUploadView,
    PlanningCaseLinkRequest,
    SendAttachments,
    WorkbenchCollectionConfirmRequest,
    WorkspaceStateUpdate,
)

router = APIRouter()


@router.post("/conversations", response_model=ConversationView, status_code=201)
def create_conversation(
    payload: ConversationCreate, account: CurrentAccount, db: DbSession
) -> ConversationView:
    collection = (
        ensure_collection(db, account, payload.collection_id) if payload.collection_id else None
    )
    if collection and payload.space_id and collection.space_id != payload.space_id:
        raise HTTPException(status_code=422, detail="collection_space_mismatch")
    space_id = collection.space_id if collection else payload.space_id
    if space_id is None:
        raise HTTPException(status_code=422, detail="conversation_space_required")
    require_space_membership(db, account.id, space_id)
    has_formal_cases = (
        collection is not None
        and db.scalar(
            select(CollectionCaseMembership.test_case_id)
            .join(TestCase, TestCase.id == CollectionCaseMembership.test_case_id)
            .where(
                CollectionCaseMembership.collection_id == collection.id,
                TestCase.deleted_at.is_(None),
            )
            .limit(1)
        )
        is not None
    )
    conversation = Conversation(
        space_id=space_id,
        collection_id=collection.id if collection else None,
        account_id=account.id,
        title=payload.title.strip(),
        status="active",
        context={
            "knowledge_source_ids": [str(item) for item in payload.knowledge_source_ids],
            "document_ids": [str(item) for item in payload.document_ids],
            "use_space_knowledge": payload.use_space_knowledge,
            "phase": "maintenance" if has_formal_cases else "idle",
            "draft_text": "",
            "active_view": "list" if has_formal_cases else "plan",
            "search_query": "",
            "filters": {},
            "chat_width": 360,
            "inspector_width": 360,
            "selected_brief_version": None,
            "title_initialized": False,
        },
    )
    db.add(conversation)
    db.commit()
    db.refresh(conversation)
    return _conversation_view(db, conversation)


WorkspaceViewHeader = Annotated[str | None, Header(alias="X-CasePilot-View")]


@router.put("/collections/{collection_id}/workspace", response_model=ConversationView)
def get_or_create_workspace(
    collection_id: UUID, account: CurrentAccount, db: DbSession,
    view: WorkspaceViewHeader = None,
) -> ConversationView:
    collection = ensure_collection(db, account, collection_id)
    db.refresh(collection, with_for_update=True)
    existing = db.scalar(
        select(Conversation)
        .where(
            Conversation.collection_id == collection.id,
            Conversation.account_id == account.id,
            Conversation.status == "active",
        )
        .order_by(Conversation.updated_at.desc())
    )
    if existing is None:
        created = create_conversation(
            ConversationCreate(
                space_id=collection.space_id, collection_id=collection_id, title="集合工作区"
            ),
            account,
            db,
        )
        existing = _ensure_conversation(db, account.id, created.id)

    # Message handlers lock the conversation before touching its collection.
    # Release the creation lock before recovery acquires a conversation lock.
    db.commit()
    recover_terminal_workspace_job(db, existing)
    db.refresh(existing, with_for_update=True)
    if existing.collection_id != collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    normalized_context = collection_workspace_context(dict(existing.context))
    if normalized_context != dict(existing.context):
        existing.context = normalized_context
        existing.updated_at = datetime.now(UTC)
        db.commit()
        db.refresh(existing)
    return _stable_conversation_view(
        db, existing, expected_collection_id=collection_id, compact=view == "workbench"
    )


@router.post(
    "/conversations/{conversation_id}/chat-preview/{message_id}/prepare",
    response_model=ConversationView,
)
def prepare_chat_preview(
    conversation_id: UUID,
    message_id: UUID,
    payload: ChatPreviewDestination,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationView:
    from casepilot_api.chat_preview import prepare_preview

    conversation = _ensure_conversation(db, account.id, conversation_id)
    _require_idle_conversation(db, conversation)
    prepare_preview(db, account, conversation, message_id, payload)
    db.flush()
    view = _conversation_view(db, conversation)
    db.commit()
    return view


@router.post(
    "/conversations/{conversation_id}/chat-preview/{message_id}/confirm",
    response_model=ConversationView,
)
def confirm_chat_preview(
    conversation_id: UUID,
    message_id: UUID,
    payload: ChatPreviewConfirmation,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationView:
    from casepilot_api.chat_preview import confirm_preview

    conversation = _ensure_conversation(db, account.id, conversation_id)
    _require_idle_conversation(db, conversation)
    confirm_preview(db, account, conversation, message_id, payload)
    db.flush()
    view = _conversation_view(db, conversation)
    db.commit()
    return view


@router.patch("/conversations/{conversation_id}/collection", response_model=ConversationView)
def bind_conversation_collection(
    conversation_id: UUID,
    payload: ConversationBindingUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    collection = ensure_collection(db, account, payload.collection_id)
    if collection.space_id != conversation.space_id:
        raise HTTPException(status_code=422, detail="collection_space_mismatch")
    if conversation.collection_id is not None:
        if conversation.collection_id == collection.id:
            return _conversation_view(db, conversation)
        raise HTTPException(status_code=409, detail="conversation_collection_locked")
    conversation.collection_id = collection.id
    current_phase = str(dict(conversation.context).get("phase", "idle"))
    conversation.context = {
        **dict(conversation.context),
        "phase": "maintenance" if current_phase == "idle" else current_phase,
    }
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(conversation)
    return _conversation_view(db, conversation)


@router.post("/workspaces/{conversation_id}/collection-proposals/{proposal_id}/confirm")
def approve_workbench_collection_proposal(
    conversation_id: UUID,
    proposal_id: UUID,
    payload: WorkbenchCollectionConfirmRequest,
    account: CurrentAccount,
    db: DbSession,
):
    from casepilot_api.workbench_tools import confirm_collection_proposal

    conversation = _ensure_conversation(db, account.id, conversation_id)
    proposal = dict(conversation.context).get("workbench_collection_proposal") or {}
    if proposal.get("action") == "delete":
        from casepilot_api.workbench_collection_delete import lock_nowait

        lock_nowait(db, conversation)
    else:
        db.refresh(conversation, with_for_update=True)
    proposal = dict(conversation.context).get("workbench_collection_proposal") or {}
    if proposal.get("status") != "confirmed":
        _require_idle_conversation(db, conversation)
    return confirm_collection_proposal(db, account, conversation, proposal_id, payload)


@router.post("/workspaces/{conversation_id}/collection-proposals/{proposal_id}/reject")
def reject_workbench_collection_proposal(
    conversation_id: UUID, proposal_id: UUID, account: CurrentAccount, db: DbSession
):
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    proposal = dict(conversation.context).get("workbench_collection_proposal") or {}
    if proposal.get("id") != str(proposal_id):
        raise HTTPException(404, "collection_proposal_not_found")
    if proposal.get("status") not in {"pending", "rejected"}:
        raise HTTPException(409, "collection_proposal_not_pending")
    conversation.context = {
        **dict(conversation.context),
        "workbench_collection_proposal": {**proposal, "status": "rejected"},
    }
    db.commit()
    return {"status": "rejected"}


@router.patch("/workspaces/{conversation_id}/selection", response_model=ConversationView)
def update_workbench_selection(
    conversation_id: UUID, payload: dict, account: CurrentAccount, db: DbSession
) -> ConversationView:
    from pydantic import ValidationError

    from casepilot_api.workbench_selection import SelectionUpdate, update_selection

    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    _require_idle_conversation(db, conversation)
    try:
        update = SelectionUpdate.model_validate(payload)
    except ValidationError as error:
        raise HTTPException(422, "invalid_workbench_selection") from error
    previous_destination = conversation.collection_id
    update_selection(db, account, conversation, update)
    if conversation.collection_id != previous_destination:
        from casepilot_api.workbench_continuation import invalidate_runs

        invalidate_runs(db, conversation.id, reason="workbench_destination_changed")
    db.commit()
    return _conversation_view(db, conversation)


def _stop_referencing(context, document_id, source_id, *, keep_history):
    """A mixed upload can still be referenced by the remaining individual IDs."""
    doc_id = str(document_id)
    source_id = str(source_id)
    if keep_history:
        context["past_attachment_ids"] = [*context.get("past_attachment_ids", []), doc_id]
    for field, value in (("document_ids", doc_id), ("knowledge_source_ids", source_id)):
        context[field] = [v for v in context.get(field, []) if str(v) != value]
    for field, value in (("excluded_document_ids", doc_id), ("excluded_source_ids", source_id)):
        context[field] = list(dict.fromkeys([*context.get(field, []), value]))


@router.post("/conversations/{conversation_id}/attachments/send", response_model=ConversationView)
def send_attachments(
    conversation_id: UUID, payload: SendAttachments, account: CurrentAccount, db: DbSession
):
    """Send the exact pending batch without inventing a user prompt or starting an agent."""
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    _require_idle_conversation(db, conversation)
    pending = _conversation_view(db, conversation).context["pending_attachments"]
    if {str(item) for item in payload.document_ids} != {item["id"] for item in pending} or any(
        item["status"] != "ready" for item in pending
    ):
        raise HTTPException(409, "attachment_not_ready_or_expired")
    if payload.preview_only:
        if not set(payload.preview_only).issubset(payload.document_ids):
            raise HTTPException(422, "attachment_not_ready_or_expired")
        context = dict(conversation.context)
        for document in db.scalars(
            select(KnowledgeDocument).where(KnowledgeDocument.id.in_(payload.preview_only))
        ):
            _stop_referencing(context, document.id, document.source_id, keep_history=True)
        conversation.context = context
    db.add(
        ConversationMessage(
            conversation_id=conversation.id,
            role="user",
            status="completed",
            content="",
            message_metadata={"attachment_only": True},
        )
    )
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    return _stable_conversation_view(db, conversation)


@router.post(
    "/conversations/{conversation_id}/attachments",
    response_model=KnowledgeUploadView,
    status_code=202,
)
def upload_conversation_attachments(
    conversation_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    files: Annotated[list[UploadFile], File()],
) -> KnowledgeUploadView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    allowed = {
        ".png": {"image/png"},
        ".jpg": {"image/jpeg"},
        ".jpeg": {"image/jpeg"},
        ".pdf": {"application/pdf"},
        ".txt": {"text/plain", "application/octet-stream", ""},
        ".md": {"text/markdown", "text/plain", "application/octet-stream", ""},
        ".csv": {"text/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"},
        ".docx": {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/octet-stream",
        },
        ".mp4": {"video/mp4", "application/octet-stream", ""},
        ".webm": {"video/webm", "application/octet-stream", ""},
        ".mov": {"video/quicktime", "application/octet-stream", ""},
        ".xlsx": {
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/octet-stream",
            "",
        },
        ".xls": {"application/vnd.ms-excel", "application/excel", "application/octet-stream", ""},
    }
    for upload in files:
        extension = Path(upload.filename or "").suffix.lower()
        mime_type = (upload.content_type or "").lower()
        if extension not in allowed or mime_type not in allowed[extension]:
            raise HTTPException(
                status_code=415, detail="conversation_attachment_type_not_supported"
            )
    result = _store_uploads(
        db, account.id, conversation.space_id, f"对话附件 {conversation.title}", files, "temporary"
    )
    # Storage commits independently; its pre-upload ORM snapshot is now stale.
    # Merge attachment references under the same lock used by message sends.
    db.refresh(conversation, with_for_update=True)
    source_ids = list(dict(conversation.context).get("knowledge_source_ids", []))
    source_ids.append(str(result.source.id))
    document_ids = list(dict(conversation.context).get("document_ids", []))
    document_ids.extend(str(item) for item in result.document_ids)
    conversation.context = {
        **dict(conversation.context),
        "knowledge_source_ids": list(dict.fromkeys(source_ids)),
        "document_ids": list(dict.fromkeys(document_ids)),
    }
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    return result


@router.get("/collections/{collection_id}/conversations/latest", response_model=ConversationView)
def get_latest_conversation(
    collection_id: UUID, account: CurrentAccount, db: DbSession
) -> ConversationView:
    collection = ensure_collection(db, account, collection_id)
    conversation = db.scalar(
        select(Conversation)
        .where(
            Conversation.collection_id == collection.id,
            Conversation.account_id == account.id,
            Conversation.status == "active",
        )
        .order_by(Conversation.updated_at.desc())
    )
    if conversation is None:
        raise HTTPException(status_code=404, detail="conversation_not_found")
    recover_terminal_workspace_job(db, conversation)
    return _stable_conversation_view(db, conversation, expected_collection_id=collection_id)


def _encode_history_cursor(conversation: Conversation) -> str:
    payload = json.dumps(
        {"updated_at": conversation.updated_at.isoformat(), "id": str(conversation.id)},
        separators=(",", ":"),
    )
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def _decode_history_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        padding = "=" * (-len(cursor) % 4)
        payload = json.loads(base64.urlsafe_b64decode(cursor + padding).decode())
        return datetime.fromisoformat(payload["updated_at"]), UUID(payload["id"])
    except (ValueError, TypeError, KeyError, json.JSONDecodeError) as error:
        raise HTTPException(status_code=422, detail="invalid_history_cursor") from error


@router.get("/conversations/history", response_model=ConversationHistoryPage)
def list_conversation_history(
    account: CurrentAccount,
    db: DbSession,
    space_id: Annotated[UUID | None, Query()] = None,
    query: Annotated[str, Query(alias="q", max_length=160)] = "",
    cursor: Annotated[str | None, Query(max_length=500)] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 30,
) -> ConversationHistoryPage:
    last_message = (
        select(ConversationMessage.content)
        .where(ConversationMessage.conversation_id == Conversation.id)
        .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc())
        .limit(1)
        .scalar_subquery()
    )
    statement = (
        select(
            Conversation,
            CaseCollection.name.label("collection_name"),
            last_message.label("last_message"),
        )
        .outerjoin(CaseCollection, CaseCollection.id == Conversation.collection_id)
        .where(
            Conversation.account_id == account.id,
            Conversation.status == "active",
            or_(Conversation.collection_id.is_(None), CaseCollection.deleted_at.is_(None)),
        )
    )
    if space_id is not None:
        require_space_membership(db, account.id, space_id)
        statement = statement.where(Conversation.space_id == space_id)
    normalized_query = " ".join(query.split())
    if normalized_query:
        escaped = normalized_query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        statement = statement.where(
            or_(
                Conversation.title.ilike(pattern, escape="\\"),
                CaseCollection.name.ilike(pattern, escape="\\"),
                last_message.ilike(pattern, escape="\\"),
            )
        )
    if cursor:
        cursor_time, cursor_id = _decode_history_cursor(cursor)
        statement = statement.where(
            or_(
                Conversation.updated_at < cursor_time,
                ((Conversation.updated_at == cursor_time) & (Conversation.id < cursor_id)),
            )
        )
    rows = db.execute(
        statement.order_by(Conversation.updated_at.desc(), Conversation.id.desc()).limit(limit + 1)
    ).all()
    visible_rows = rows[:limit]
    items = []
    for conversation, collection_name, latest_message in visible_rows:
        items.append(
            ConversationSummaryView(
                id=conversation.id,
                collection_id=conversation.collection_id,
                title=(
                    conversation.title
                    if dict(conversation.context).get("title_initialized")
                    else f"{collection_name or '新对话'}（未开始）"
                ),
                collection_name=collection_name,
                phase=str(dict(conversation.context).get("phase", "idle")),
                last_message_preview=" ".join(str(latest_message or "").split())[:80],
                created_at=conversation.created_at,
                updated_at=conversation.updated_at,
            )
        )
    return ConversationHistoryPage(
        items=items,
        next_cursor=(
            _encode_history_cursor(visible_rows[-1][0])
            if len(rows) > limit and visible_rows
            else None
        ),
    )


@router.get("/collections/{collection_id}/workspace", response_model=ConversationView)
def get_workspace(collection_id: UUID, account: CurrentAccount, db: DbSession) -> ConversationView:
    return get_latest_conversation(collection_id, account, db)


@router.get("/conversations/{conversation_id}", response_model=ConversationView)
def get_conversation(
    conversation_id: UUID, account: CurrentAccount, db: DbSession,
    view: WorkspaceViewHeader = None,
) -> ConversationView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    recover_terminal_workspace_job(db, conversation)
    return _stable_conversation_view(db, conversation, compact=view == "workbench")


@router.patch("/workspaces/{conversation_id}", response_model=ConversationView)
def update_workspace_state(
    conversation_id: UUID, payload: WorkspaceStateUpdate, account: CurrentAccount, db: DbSession,
    view: WorkspaceViewHeader = None,
) -> ConversationView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    updates = payload.model_dump(exclude_none=True, exclude={"expected_collection_id"})
    base_draft = updates.pop("draft_base_revision", None)
    if base_draft is not None and "draft_text" not in updates:
        raise HTTPException(422, "workspace_draft_text_required")
    model_id = updates.get("model_id")
    if model_id and not settings.is_conversation_model_allowed(model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    # UI autosaves may have loaded an older snapshot while a model request held
    # the conversation lock. Merge in SQL so they cannot rewind task pointers.
    write = update(Conversation).where(Conversation.id == conversation.id)
    bound_to_scope = "expected_collection_id" in payload.model_fields_set
    if bound_to_scope:
        write = write.where(
            Conversation.collection_id.is_not_distinct_from(payload.expected_collection_id)
        )
    context = Conversation.context.op("||")(updates)
    if "draft_text" in updates:
        revision = func.coalesce(Conversation.context["draft_revision"].as_integer(), 0)
        if base_draft is not None:
            write = write.where(revision == base_draft)
        context = context.op("||")(func.jsonb_build_object(text("'draft_revision'"), revision + 1))
    changed = db.execute(
        write.values(
            context=context,
            # SQL may wait behind a concurrent turn. Advance against the row
            # actually being updated, rather than a pre-lock application time.
            updated_at=func.greatest(
                func.clock_timestamp(), Conversation.updated_at + text("interval '1 microsecond'")
            ),
        )
        .execution_options(synchronize_session=False)
        .returning(Conversation.id)
    ).scalar_one_or_none()
    if changed is None:
        db.rollback()
        if bound_to_scope and conversation.collection_id != payload.expected_collection_id:
            raise HTTPException(409, "workbench_destination_changed")
        raise HTTPException(409, "workspace_draft_changed")
    db.commit()
    db.refresh(conversation)
    return _stable_conversation_view(db, conversation, compact=view == "workbench")


@router.delete(
    "/conversations/{conversation_id}/attachments/{document_id}", response_model=ConversationView
)
def detach_conversation_attachment(
    conversation_id: UUID, document_id: UUID, account: CurrentAccount, db: DbSession
):
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    _require_idle_conversation(db, conversation)
    context = dict(conversation.context)
    if str(document_id) not in {str(v) for v in context.get("document_ids", [])}:
        return _conversation_view(db, conversation)
    removed = db.get(KnowledgeDocument, document_id)
    if removed and removed.space_id == conversation.space_id:
        sent = getattr(removed, "created_at", None) and db.scalar(
            select(ConversationMessage.id)
            .where(
                ConversationMessage.conversation_id == conversation_id,
                ConversationMessage.role == "user",
                ConversationMessage.created_at >= removed.created_at,
            )
            .limit(1)
        )
        _stop_referencing(context, document_id, removed.source_id, keep_history=bool(sent))
    else:
        context["document_ids"] = [
            v for v in context.get("document_ids", []) if str(v) != str(document_id)
        ]
    conversation.context = context
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    return _conversation_view(db, conversation)


@router.put("/workspaces/{conversation_id}/test-point-links")
def save_planning_case_link(
    conversation_id: UUID, payload: PlanningCaseLinkRequest, account: CurrentAccount, db: DbSession
):
    from casepilot_api.design_lifecycle import latest_brief

    conversation = _ensure_conversation(db, account.id, conversation_id)
    _require_idle_conversation(db, conversation)
    brief = latest_brief(db, conversation, lock=True)
    if brief is None or brief.version != payload.brief_version:
        raise HTTPException(409, "test_brief_version_changed")
    link_existing_case(
        db,
        conversation,
        brief,
        payload.test_point_id,
        payload.test_case_id,
        payload.revision_id,
        payload.remove,
    )
    db.commit()
    return links_view(db, conversation)


@router.post("/workspaces/{conversation_id}/design", response_model=ConversationView)
def review_design(
    conversation_id: UUID, payload: DesignRequest, account: CurrentAccount, db: DbSession
):
    from casepilot_api.design_lifecycle import apply_design

    conv = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conv, with_for_update=True)
    _require_idle_conversation(db, conv)
    ensure_collection(db, account, payload.collection_id)
    apply_design(db, conv, account, payload)
    result = _conversation_view(db, conv)
    db.commit()
    return result


def _context_workspace(db, account, conversation_id, scope: ContextEditionScope):
    from casepilot_api.workbench_scope import project_binding

    conv = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conv, with_for_update=True)
    _require_idle_conversation(db, conv)
    if conv.collection_id != scope.expected_collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    if (
        not conv.context.get("context_build_enabled")
        or project_binding(conv).get("id") != scope.expected_project_id
    ):
        raise HTTPException(409, "context_pack_changed")
    ensure_collection(db, account, conv.collection_id)
    return conv


@router.post(
    "/workspaces/{conversation_id}/context/{version}/publish", response_model=ConversationView
)
def publish_context(
    conversation_id: UUID,
    version: int,
    scope: ContextEditionScope,
    account: CurrentAccount,
    db: DbSession,
):
    from casepilot_api.codex_context_build import publish

    conv = _context_workspace(db, account, conversation_id, scope)
    publish(db, conv, account, version)
    result = _conversation_view(db, conv)
    db.commit()
    return result


@router.post(
    "/workspaces/{conversation_id}/context/{version}/reuse", response_model=ConversationView
)
def reuse_context(
    conversation_id: UUID,
    version: int,
    current_version: int,
    scope: ContextEditionScope,
    account: CurrentAccount,
    db: DbSession,
):
    from casepilot_api.codex_context_build import reuse

    conv = _context_workspace(db, account, conversation_id, scope)
    reuse(db, conv, account, version, current_version)
    result = _conversation_view(db, conv)
    db.commit()
    return result


@router.get("/workspaces/{conversation_id}/designs")
def design_history(conversation_id: UUID, account: CurrentAccount, db: DbSession):
    conv = _ensure_conversation(db, account.id, conversation_id)
    context = _conversation_view(db, conv).context
    return {k: context.get(k, []) for k in ("designs", "context_history")}


def _thread_workspace(db, account, conversation_id, payload):
    from casepilot_api.codex_threads import guard_version

    conv = _ensure_conversation(db, account.id, conversation_id)
    if (
        not settings.workbench_agent_enabled
        or settings.workbench_agent_runtime != "codex_app_server"
    ):
        raise HTTPException(409, "context_requires_codex")
    if conv.collection_id != payload.expected_collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    row = guard_version(db, conv.collection_id, payload.base_version)
    _require_idle_conversation(db, conv)
    if (
        conv.collection_id != payload.expected_collection_id
        or conv.status != "active"
        or ensure_collection(db, account, conv.collection_id).space_id != conv.space_id
    ):
        raise HTTPException(409, "workbench_destination_changed")
    return conv, row


@router.post("/workspaces/{conversation_id}/codex-thread/reset", response_model=ConversationView)
def reset_codex_thread(
    conversation_id: UUID, payload: ThreadControl, account: CurrentAccount, db: DbSession
):
    from casepilot_api.codex_threads import reset, retire

    conv, row = _thread_workspace(db, account, conversation_id, payload)
    old_id = reset(db, conv, row)
    db.commit()
    retire(settings.codex_app_server_command, old_id)
    return _stable_conversation_view(
        db, conv, expected_collection_id=payload.expected_collection_id
    )


@router.post("/workspaces/{conversation_id}/codex-thread/compact", response_model=ConversationView)
def compact_codex_thread(
    conversation_id: UUID, payload: ThreadControl, account: CurrentAccount, db: DbSession
):
    from casepilot_api.codex_threads import compact

    conv, row = _thread_workspace(db, account, conversation_id, payload)
    compact(db, account, conv, row, settings)
    db.commit()
    return _stable_conversation_view(
        db, conv, expected_collection_id=payload.expected_collection_id
    )
