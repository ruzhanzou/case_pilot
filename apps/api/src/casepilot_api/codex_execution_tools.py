"""Receipt-backed Playlist/task proposals. The model cannot confirm or launch them.

Register ``CodexExecutionTools(bridge).tools()`` with Codex, call ``persist()`` only
inside the successful-turn transaction, and include this router in the host app.
The confirmation endpoint is a human/API action, never an exposed dynamic tool.
Creation means a Playlist or manual task with NOT_RUN records, not external execution.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount
from casepilot_api.case_management import (
    available_playlist_name,
    create_execution_run_from_cases,
    ensure_playlist,
    playlist_to_view,
    write_audit,
)
from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.codex_workflow import adopted_pins, record_step, workflow
from casepilot_api.database import get_db_session
from casepilot_api.models import (
    CaseCollection,
    CollectionCaseMembership,
    Conversation,
    Playlist,
    PlaylistCaseMembership,
    PlaylistSourceCollection,
    SpaceMembership,
    TestCase,
    TestCaseRevision,
)
from casepilot_api.schemas import ExecutionRunCreate
from casepilot_api.workbench_selection import authorize, effective_selection, selection_state

router = APIRouter(prefix="/api/v1", tags=["codex-execution-proposals"])
DbSession = Annotated[Session, Depends(get_db_session)]
_KEY = "codex_execution_proposal"


class CasePin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    case_id: UUID
    revision_id: UUID


class PlaylistPreparation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=160)
    cases: list[CasePin] = Field(min_length=1, max_length=100)


class WorkspacePlaylistPreparation(PlaylistPreparation):
    collection_id: UUID
    selection_version: int = Field(ge=0)
    request_id: str = Field(min_length=12, max_length=80, pattern=r"^[a-zA-Z0-9_-]+$")


class TaskPreparation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    description: str = Field(min_length=1, max_length=2000)
    playlist_id: UUID | None = None
    cases: list[CasePin] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def one_source(self):
        if bool(self.playlist_id) == bool(self.cases):
            raise ValueError("exactly_one_task_source_required")
        return self


class PlaylistQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    query: str = Field(default="", max_length=100)
    limit: int = Field(default=10, ge=1, le=30)
    offset: int = Field(default=0, ge=0, le=10000)


class ProposalConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1)


def _scope(conversation):
    return {
        "collection_id": str(conversation.collection_id) if conversation.collection_id else None,
        "selection_version": (selection_state(conversation) or {}).get("version", 0),
    }


def _touch(conversation):
    conversation.updated_at = max(
        datetime.now(UTC), conversation.updated_at + timedelta(microseconds=1),
    )


def _locked_conversation(db, account, conversation_id):
    conversation = db.scalar(select(Conversation).where(
        Conversation.id == conversation_id, Conversation.account_id == account.id,
    ).with_for_update().execution_options(populate_existing=True))
    if conversation is None:
        raise HTTPException(404, "conversation_not_found")
    authorize(db, account, conversation)
    return conversation


def _resolve_cases(db, conversation, pins, *, lock=False, require_current=True,
                   require_collection=True):
    ids = [pin.case_id for pin in pins]
    if not ids or len(ids) != len(set(ids)):
        raise HTTPException(422, "distinct_formal_case_revisions_required")
    if require_collection:
        collection_query = select(CaseCollection).where(
            CaseCollection.id == conversation.collection_id,
            CaseCollection.space_id == conversation.space_id,
            CaseCollection.deleted_at.is_(None),
        )
        if lock:
            collection_query = collection_query.with_for_update()
        if db.scalar(collection_query) is None:
            raise HTTPException(409, "current_collection_unavailable")
    query = select(TestCase).where(TestCase.id.in_(ids)).order_by(TestCase.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    cases = {case.id: case for case in db.scalars(query)}
    revisions = {rev.id: rev for rev in db.scalars(select(TestCaseRevision).where(
        TestCaseRevision.id.in_([pin.revision_id for pin in pins]),
    ))}
    for pin in pins:
        case, revision = cases.get(pin.case_id), revisions.get(pin.revision_id)
        if (case is None or case.space_id != conversation.space_id or case.deleted_at is not None
                or revision is None or revision.test_case_id != pin.case_id):
            raise HTTPException(422, "unavailable_formal_case_revision")
        if require_current and case.current_revision_id != pin.revision_id:
            raise HTTPException(409, "case_revision_changed")
    if require_collection:
        members = set(db.scalars(select(CollectionCaseMembership.test_case_id).where(
            CollectionCaseMembership.collection_id == conversation.collection_id,
            CollectionCaseMembership.test_case_id.in_(ids),
        )))
        if members != set(ids):
            raise HTTPException(409, "cases_not_in_current_collection")
    return [cases[pin.case_id] for pin in pins]


def _playlist_pins(db, account, conversation, playlist_id, *, lock=False):
    playlist = ensure_playlist(db, account, playlist_id)
    if playlist.space_id != conversation.space_id:
        raise HTTPException(404, "playlist_not_found")
    if lock:
        playlist = db.scalar(select(Playlist).where(Playlist.id == playlist.id)
                             .with_for_update().execution_options(populate_existing=True))
        if playlist.deleted_at is not None:
            raise HTTPException(409, "playlist_changed")
    links = list(db.scalars(select(PlaylistCaseMembership).where(
        PlaylistCaseMembership.playlist_id == playlist.id,
    ).order_by(PlaylistCaseMembership.position, PlaylistCaseMembership.id)))
    if not links or len(links) > 100:
        raise HTTPException(422, "playlist_size_not_supported")
    # Legacy live playlists are snapshotted at preparation, then compared on confirmation.
    pins = []
    for link in links:
        case = db.get(TestCase, link.test_case_id)
        revision_id = link.revision_id or (case.current_revision_id if case else None)
        if revision_id is None:
            raise HTTPException(422, "unavailable_formal_case_revision")
        pins.append(CasePin(case_id=link.test_case_id, revision_id=revision_id))
    _resolve_cases(db, conversation, pins, lock=lock,
                   require_current=False, require_collection=False)
    if lock:
        for link, pin in zip(links, pins, strict=True):
            if link.revision_id is None and (
                db.get(TestCase, link.test_case_id).current_revision_id != pin.revision_id
            ):
                raise HTTPException(409, "playlist_changed")
    return playlist, pins


_STALE_PROPOSAL_ERRORS = {
    "execution_proposal_scope_changed", "execution_selection_scope_conflict",
    "current_collection_unavailable", "unavailable_formal_case_revision", "case_revision_changed",
    "cases_not_in_current_collection", "playlist_not_found", "playlist_changed",
    "playlist_size_not_supported", "workbench_source_changed", "source_not_found",
    "workbench_destination_changed", "invalid_workbench_selection", "invalid_execution_proposal",
}


class ProposalExpired(HTTPException):
    """Only raised before a durable creation was attempted."""


def _expire(proposal, detail):
    return {**proposal, "status": "expired", "expiry_reason": detail}


def _resolve_proposal(db, account, conversation, proposal, *, lock=False):
    if proposal.get("scope") != _scope(conversation):
        raise HTTPException(409, "execution_proposal_scope_changed")
    try:
        payload = proposal["payload"]
        pins = [CasePin.model_validate(pin) for pin in payload["cases"]]
        playlist_id = UUID(payload["playlist_id"]) if payload.get("playlist_id") else None
        if playlist_id and not isinstance(payload.get("source_name"), str):
            raise ValueError("missing playlist name")
        if not pins or len(pins) > 100 or proposal.get("kind") not in {"playlist", "execute_task"}:
            raise ValueError("unsupported proposal shape")
    except (KeyError, TypeError, ValueError, ValidationError) as error:
        raise HTTPException(409, "invalid_execution_proposal") from error
    if selection_state(conversation) is not None:
        selection = effective_selection(db, account, conversation)
        allowed = {item["case_id"]: item["version"] for item in selection["items"]
                   if item["kind"] == "asset"}
        allowed = allowed or adopted_pins(conversation)
        if any(allowed.get(str(pin.case_id)) != str(pin.revision_id) for pin in pins):
            raise HTTPException(409, "execution_selection_scope_conflict")
    playlist = None
    if playlist_id:
        playlist, actual_pins = _playlist_pins(db, account, conversation, playlist_id, lock=lock)
        if actual_pins != pins or playlist.name != payload["source_name"]:
            raise HTTPException(409, "playlist_changed")
    cases = _resolve_cases(db, conversation, pins, lock=lock,
                           require_current=playlist is None, require_collection=playlist is None)
    return payload, pins, playlist, cases


def project_execution_proposal(db, conversation, account=None):
    """Read-only projection of stale scope or sources; no artificial user rejection."""
    proposal = (conversation.context or {}).get(_KEY)
    if not isinstance(proposal, dict) or proposal.get("status") != "pending":
        return proposal
    if account is None:
        from casepilot_api.models import Account

        account = db.get(Account, conversation.account_id)
    try:
        _resolve_proposal(db, account, conversation, proposal)
    except HTTPException as error:
        if error.detail in _STALE_PROPOSAL_ERRORS:
            return _expire(proposal, error.detail)
        raise
    return proposal


class CodexExecutionTools:
    def __init__(self, bridge):
        self.bridge = bridge
        self.proposal = None
        self.selection_limit = None
        self.selection_error = None
        # Freeze the user's initial selection, before any model navigation tools.
        # A later agent select_assets call cannot broaden this authority.
        payload = getattr(bridge, "payload", None)
        explicit_ids = {str(value) for value in getattr(payload, "target_case_ids", [])}
        try:
            state = effective_selection(bridge.db, bridge.account, bridge.conversation)
            if (selection_state(bridge.conversation) is not None or state["items"]
                    or getattr(payload, "target_scope", None) == "selected" or explicit_ids):
                allowed = {item["case_id"]: item["version"] for item in state["items"]
                           if item["kind"] == "asset"}
                if selection_state(bridge.conversation) is None and not state["items"]:
                    allowed = {str(case.id): str(case.current_revision_id)
                               for case in bridge.db.scalars(select(TestCase).where(
                                   TestCase.id.in_([UUID(value) for value in explicit_ids]),
                                   TestCase.space_id == bridge.conversation.space_id,
                                   TestCase.deleted_at.is_(None),
                               ))}
                if explicit_ids:
                    allowed = {key: value for key, value in allowed.items() if key in explicit_ids}
                self.selection_limit = allowed or (adopted_pins(bridge.conversation)
                                                   if not explicit_ids else {})
        except HTTPException as error:
            self.selection_error = error.detail

    def _assert_selection(self, pins):
        if self.selection_error:
            raise HTTPException(409, self.selection_error)
        if self.selection_limit is not None and any(
            self.selection_limit.get(str(pin.case_id)) != str(pin.revision_id) for pin in pins
        ):
            raise HTTPException(409, "execution_selection_scope_conflict")
        # Also honor an exact subset selected after construction.
        if selection_state(self.bridge.conversation) is not None:
            current = effective_selection(self.bridge.db, self.bridge.account,
                                          self.bridge.conversation)
            allowed = {item["case_id"]: item["version"] for item in current["items"]
                       if item["kind"] == "asset"}
            allowed = allowed or adopted_pins(self.bridge.conversation)
            if any(allowed.get(str(pin.case_id)) != str(pin.revision_id) for pin in pins):
                raise HTTPException(409, "execution_selection_scope_conflict")

    def tools(self):
        return [
            CodexTool("query_playlists", "Search authorized Playlist summaries with paging. "
                      "prepare_execute_task snapshots and validates its chosen Playlist revisions.",
                      PlaylistQuery.model_json_schema(),
                      self.query_playlists),
            CodexTool("prepare_playlist", "Prepare a Playlist from current formal case revisions. "
                      "Requires human confirmation; does not create or execute a task. "
                      "Use case IDs and revision IDs from workspace query results, not drafts.",
                      PlaylistPreparation.model_json_schema(), self.prepare_playlist,
                      effect="prepare"),
            CodexTool("prepare_execute_task", "Prepare a manual Execute Task from exact formal "
                      "case revisions OR a Playlist. Human confirmation creates NOT_RUN records "
                      "assigned only to the current user. This does not launch automation, send "
                      "notifications, or execute tests. Never call it proof of execution.",
                      TaskPreparation.model_json_schema(), self.prepare_task, effect="prepare"),
        ]

    def query_playlists(self, args):
        payload = PlaylistQuery.model_validate(args)
        self.bridge.authorize()
        query = select(Playlist).where(
            Playlist.space_id == self.bridge.conversation.space_id,
            Playlist.deleted_at.is_(None),
        )
        if payload.query:
            query = query.where(Playlist.name.icontains(payload.query, autoescape=True))
        rows = list(self.bridge.db.scalars(query.order_by(Playlist.updated_at.desc(), Playlist.id)
                    .offset(payload.offset).limit(payload.limit + 1)))
        counts = {pid: (total, pinned) for pid, total, pinned in self.bridge.db.execute(select(
            PlaylistCaseMembership.playlist_id, func.count(PlaylistCaseMembership.id),
            func.count(PlaylistCaseMembership.revision_id),
        ).where(PlaylistCaseMembership.playlist_id.in_([r.id for r in rows[:payload.limit]]))
            .group_by(PlaylistCaseMembership.playlist_id))}
        return {
            "playlists": [{"id": str(row.id), "name": row.name,
                           "case_count": counts.get(row.id, (0, 0))[0],
                           "pinned_case_count": counts.get(row.id, (0, 0))[1]}
                          for row in rows[:payload.limit]],
            "has_more": len(rows) > payload.limit,
            "next_offset": payload.offset + min(len(rows), payload.limit),
        }

    def prepare_playlist(self, args):
        payload = PlaylistPreparation.model_validate(args)
        self.bridge.authorize()
        self._assert_selection(payload.cases)
        _resolve_cases(self.bridge.db, self.bridge.conversation, payload.cases)
        return self._stage("playlist", payload.model_dump(mode="json"))

    def prepare_task(self, args):
        payload = TaskPreparation.model_validate(args)
        self.bridge.authorize()
        body = payload.model_dump(mode="json")
        if payload.playlist_id:
            playlist, pins = _playlist_pins(self.bridge.db, self.bridge.account,
                                            self.bridge.conversation, payload.playlist_id)
            body["cases"] = [pin.model_dump(mode="json") for pin in pins]
            body["source_name"] = playlist.name
        else:
            _resolve_cases(self.bridge.db, self.bridge.conversation, payload.cases)
        self._assert_selection([CasePin.model_validate(pin) for pin in body["cases"]])
        return self._stage("execute_task", body)

    def _stage(self, kind, payload):
        existing = project_execution_proposal(
            self.bridge.db, self.bridge.conversation, self.bridge.account) or {}
        if self.proposal or existing.get("status") == "pending":
            raise HTTPException(409, "execution_proposal_already_pending")
        self.proposal = {
            "id": str(uuid4()), "version": 1, "kind": kind, "status": "pending",
            "scope": _scope(self.bridge.conversation), "payload": payload,
            "requires_confirmation": True, "execution_started": False,
            "preview": _preview(self.bridge.db, payload["cases"]),
        }
        return {**deepcopy(self.proposal), "status": "staged"}

    def persist(self):
        if self.proposal is None:
            return None
        self.bridge.authorize()
        if self.proposal["scope"] != _scope(self.bridge.conversation):
            raise HTTPException(409, "execution_proposal_scope_changed")
        self._assert_selection([CasePin.model_validate(pin)
                                for pin in self.proposal["payload"]["cases"]])
        self.bridge.conversation.context = {
            **(self.bridge.conversation.context or {}), _KEY: deepcopy(self.proposal),
        }
        self.bridge.db.flush()
        return {"type": "execution_proposal", **deepcopy(self.proposal)}


def confirm_proposal(db, account, conversation_id, proposal_id, version):
    """Host-only trusted confirmation; transaction and final commit belong to caller."""
    conversation = _locked_conversation(db, account, conversation_id)
    proposal = deepcopy((conversation.context or {}).get(_KEY, {}))
    if proposal.get("id") != str(proposal_id) or proposal.get("version") != version:
        raise HTTPException(409, "execution_proposal_changed")
    if proposal.get("status") == "confirmed":
        return proposal["result"]
    if proposal.get("status") != "pending":
        raise HTTPException(409, "execution_proposal_not_pending")
    try:
        payload, pins, playlist, cases = _resolve_proposal(
            db, account, conversation, proposal, lock=True)
    except HTTPException as error:
        if error.detail not in _STALE_PROPOSAL_ERRORS:
            raise
        conversation.context = {
            **(conversation.context or {}), _KEY: _expire(proposal, error.detail),
        }
        _touch(conversation)
        raise ProposalExpired(error.status_code, error.detail) from error
    if proposal["kind"] == "playlist":
        playlist = Playlist(space_id=conversation.space_id, creator_id=account.id,
                            name=available_playlist_name(
                                db, conversation.space_id, payload["name"]))
        db.add(playlist)
        db.flush()
        for position, pin in enumerate(pins):
            db.add(PlaylistCaseMembership(playlist_id=playlist.id, test_case_id=pin.case_id,
                                          revision_id=pin.revision_id, position=position))
        db.add(PlaylistSourceCollection(playlist_id=playlist.id,
                                       collection_id=conversation.collection_id, position=0))
        write_audit(db, space_id=conversation.space_id, actor_id=account.id,
                    action="playlist.created", resource_type="playlist", resource_id=playlist.id,
                    payload={"proposal_id": str(proposal_id), "revision_pins": payload["cases"]})
        db.flush()
        # Read through the same projection used by the workspace.
        view = playlist_to_view(db, playlist)
        result = {"kind": "playlist", "resource_id": str(view.id), "name": view.name,
                  "case_count": view.case_count, "revision_pins": payload["cases"]}
    elif proposal["kind"] == "execute_task":
        # Assign to self only; choosing another person is a separate authorized workflow.
        membership = db.scalar(select(SpaceMembership).where(
            SpaceMembership.space_id == conversation.space_id,
            SpaceMembership.account_id == account.id,
        ))
        if membership is None:
            raise HTTPException(403, "space_membership_required")
        view = create_execution_run_from_cases(
            db, account=account, payload=ExecutionRunCreate(
                description=payload["description"], assignee_ids=[account.id]),
            space_id=conversation.space_id, cases=cases,
            collection_id=None if playlist else conversation.collection_id,
            playlist_id=playlist.id if playlist else None,
            source_type="playlist" if playlist else "collection",
            source_name=(playlist.name if playlist
                         else db.get(CaseCollection, conversation.collection_id).name),
            source_collection_count=(db.scalar(select(func.count(PlaylistSourceCollection.id))
                .where(PlaylistSourceCollection.playlist_id == playlist.id)) if playlist else 1),
            revision_ids={p.case_id: p.revision_id for p in pins},
            commit=False, creation_only=True,
        )
        result = {"kind": "execute_task", "resource_id": str(view.id),
                  "case_count": len(pins), "revision_pins": payload["cases"],
                  "record_status": "not_run", "assigned_to": str(account.id)}
    else:
        raise HTTPException(422, "unknown_execution_proposal")
    result.update(status="created", execution_started=False,
                  proposal_id=str(proposal_id), proposal_version=version)
    proposal.update(status="confirmed", result=result)
    conversation.context = {**(conversation.context or {}), _KEY: proposal}
    record_step(conversation, proposal["kind"], count=len(pins),
                **{proposal["kind"]: {
                    **result, "label": payload.get("description", result.get("name")),
                }})
    _touch(conversation)
    db.flush()
    return result


@router.post("/workspaces/{conversation_id}/playlist-proposals")
def prepare_workspace_playlist(
    conversation_id: UUID,
    request: WorkspacePlaylistPreparation,
    account: CurrentAccount,
    db: DbSession,
):
    """Stage an ordered snapshot from the current formal selection, without a model call."""
    from casepilot_api.conversation.access import _require_idle_conversation

    conversation = _locked_conversation(db, account, conversation_id)
    scope = {
        "collection_id": str(request.collection_id), "selection_version": request.selection_version,
    }
    if scope != _scope(conversation):
        raise HTTPException(409, "execution_proposal_scope_changed")
    body = PlaylistPreparation(name=request.name, cases=request.cases).model_dump(mode="json")
    existing = project_execution_proposal(db, conversation, account) or {}
    if existing.get("source") == "workbench" and existing.get("request_id") == request.request_id:
        if existing["scope"] != scope or existing["payload"] != body:
            raise HTTPException(409, "execution_proposal_changed")
        return existing
    if existing.get("status") == "pending":
        raise HTTPException(409, "execution_proposal_already_pending")
    _require_idle_conversation(db, conversation)
    selection = effective_selection(db, account, conversation)
    selected = {
        (item["case_id"], item["version"]) for item in selection["items"] if item["kind"] == "asset"
    }
    pins = {(str(pin.case_id), str(pin.revision_id)) for pin in request.cases}
    if (not selection_state(conversation) or len(selection["items"]) != len(selected)
            or pins != selected):
        raise HTTPException(409, "execution_selection_scope_conflict")
    _resolve_cases(db, conversation, request.cases)
    proposal = {
        "id": str(uuid4()), "version": 1, "kind": "playlist", "status": "pending",
        "source": "workbench", "request_id": request.request_id, "scope": scope, "payload": body,
        "requires_confirmation": True, "execution_started": False,
        "preview": _preview(db, body["cases"]),
    }
    conversation.context = {**(conversation.context or {}), _KEY: proposal}
    record_step(conversation, "prepare_playlist", count=len(request.cases))
    _touch(conversation)
    db.commit()
    return proposal


def _preview(db, cases):
    revisions = {str(r.id): r for r in db.scalars(select(TestCaseRevision).where(
        TestCaseRevision.id.in_([UUID(row["revision_id"]) for row in cases]),
    ))}
    return [{"title": revisions[row["revision_id"]].title,
             "version": revisions[row["revision_id"]].revision_number,
             **row} for row in cases]


class FollowupTask(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    playlist_id: UUID
    description: str = Field(min_length=1, max_length=2000)


@router.post("/workspaces/{conversation_id}/task-proposals")
def prepare_followup_task(conversation_id: UUID, request: FollowupTask,
                          account: CurrentAccount, db: DbSession):
    return _prepare_playlist_task(conversation_id, request, account, db, followup=True)


@router.post("/workspaces/{conversation_id}/playlist-task-proposals")
def prepare_playlist_task(conversation_id: UUID, request: FollowupTask,
                          account: CurrentAccount, db: DbSession):
    """Preview a saved Playlist in this space, without creating or starting a task."""
    return _prepare_playlist_task(conversation_id, request, account, db, followup=False)


def _prepare_playlist_task(conversation_id, request, account, db, *, followup: bool):
    from types import SimpleNamespace

    from casepilot_api.conversation.access import _require_idle_conversation

    conversation = _locked_conversation(db, account, conversation_id)
    _require_idle_conversation(db, conversation)
    latest = workflow(conversation).get("playlist", {}) if followup else None
    if followup and latest.get("resource_id") != str(request.playlist_id):
        raise HTTPException(409, "playlist_changed")
    bridge = SimpleNamespace(db=db, conversation=conversation, account=account,
                             authorize=lambda: authorize(db, account, conversation))
    tools = CodexExecutionTools(bridge)
    staged = tools.prepare_task(request.model_dump(mode="json"))
    if followup and staged["payload"]["cases"] != latest["revision_pins"]:
        raise HTTPException(409, "playlist_changed")
    tools.proposal["source"] = "workbench"
    result = tools.persist()
    record_step(conversation, "prepare_execute_task", count=len(staged["payload"]["cases"]))
    _touch(conversation)
    db.commit()
    return result


@router.post("/workspaces/{conversation_id}/codex-execution-proposals/{proposal_id}/confirm")
def confirm_execution_proposal(conversation_id: UUID, proposal_id: UUID,
                               payload: ProposalConfirmation, account: CurrentAccount,
                               db: DbSession):
    try:
        result = confirm_proposal(db, account, conversation_id, proposal_id, payload.version)
    except ProposalExpired:
        db.commit()
        raise
    db.commit()
    return result


@router.post("/workspaces/{conversation_id}/codex-execution-proposals/{proposal_id}/cancel")
def cancel_execution_proposal(conversation_id: UUID, proposal_id: UUID,
                              payload: ProposalConfirmation, account: CurrentAccount,
                              db: DbSession):
    conversation = _locked_conversation(db, account, conversation_id)
    proposal = deepcopy((conversation.context or {}).get(_KEY, {}))
    if (proposal.get("id") != str(proposal_id) or proposal.get("version") != payload.version
            or proposal.get("status") not in {"pending", "cancelled"}):
        raise HTTPException(409, "execution_proposal_changed")
    projected = project_execution_proposal(db, conversation, account)
    if projected["status"] == "expired":
        conversation.context = {**(conversation.context or {}), _KEY: projected}
        _touch(conversation)
        db.commit()
        raise HTTPException(409, "execution_proposal_not_pending")
    proposal["status"] = "cancelled"
    conversation.context = {**(conversation.context or {}), _KEY: proposal}
    _touch(conversation)
    db.commit()
    return {"status": "cancelled", "proposal_id": str(proposal_id), "execution_started": False}
