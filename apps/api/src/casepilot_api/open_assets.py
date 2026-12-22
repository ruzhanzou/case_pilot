"""External read API. Expose case content, not internal sources, profiles or tool logs."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select

from casepilot_api.auth import DbSession
from casepilot_api.models import (
    CaseCollection,
    CollectionCaseMembership,
    ExecutionRecord,
    ExecutionRun,
    Playlist,
    PlaylistCaseMembership,
    TestCase,
    TestCaseRevision,
)
from casepilot_api.open_access import ReadAccess, Scope
from casepilot_api.schemas import CaseStepInput
from casepilot_api.space_catalog import CatalogQuery, authorized_catalog

router = APIRouter(prefix="/api/open/v1", tags=["open-assets"])


class TokenInfo(BaseModel):
    space_id: UUID
    scopes: list[Scope]
    expires_at: datetime


class AssetQuery(CatalogQuery):
    collection_id: UUID | None = Field(default=None, description="Filter cases by collection")


class PageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    offset: int = Field(default=0, ge=0, le=2_147_483_647)
    limit: int = Field(default=20, ge=1, le=100)


class CaseEntry(BaseModel):
    id: UUID
    case_key: str
    title: str
    module: str
    priority: str
    revision_number: int
    collection_id: UUID
    collection_name: str


class GroupEntry(BaseModel):
    id: UUID
    title: str
    case_count: int


class TaskEntry(GroupEntry):
    source_name: str
    status: str
    counts: dict[str, int]


class CatalogPage(AssetQuery):
    items: list[CaseEntry | TaskEntry | GroupEntry]
    total: int
    has_more: bool


class CaseDetail(BaseModel):
    id: UUID
    case_key: str
    collection_ids: list[UUID]
    current_revision_id: UUID
    revision_number: int
    title: str
    description: str
    module: str
    priority: str
    case_type: str
    tags: list[str]
    preconditions: list[str]
    steps: list[CaseStepInput]
    automation_type: str
    execution_level: str
    test_domains: list[str]


class PlaylistItem(BaseModel):
    position: int
    case_id: UUID
    case_key: str
    revision_id: UUID
    revision_number: int
    title: str
    priority: str


class PlaylistDetail(PageRequest):
    id: UUID
    name: str
    items: list[PlaylistItem]
    total: int
    has_more: bool


class TaskItem(BaseModel):
    id: UUID
    case_id: UUID
    case_key: str
    revision_id: UUID
    revision_number: int
    title: str
    status: str
    actual_result: str
    defect_ref: str


class TaskDetail(PageRequest):
    id: UUID
    description: str
    status: str
    source_name: str
    source_type: str
    playlist_id: UUID | None
    collection_id: UUID | None
    counts: dict[str, int]
    items: list[TaskItem]
    total: int
    has_more: bool


@router.get("/me")
def token_info(access: ReadAccess) -> TokenInfo:
    """Identify this token's workspace, permissions and expiration without revealing the token."""
    return TokenInfo(
        space_id=access.space_id, scopes=list(access.scopes), expires_at=access.expires_at
    )


@router.get("/catalog", response_model=CatalogPage)
def catalog(access: ReadAccess, db: DbSession, query: Annotated[AssetQuery, Query()]):
    """Search saved cases, collections, playlists or execution tasks in this workspace."""
    if query.collection_id is not None:
        if query.kind != "cases":
            raise HTTPException(422, "collection_filter_requires_cases")
        if not db.scalar(
            select(CaseCollection.id).where(
                CaseCollection.space_id == access.space_id,
                CaseCollection.id == query.collection_id,
                CaseCollection.deleted_at.is_(None),
            )
        ):
            raise HTTPException(404, "collection_not_found")
    return authorized_catalog(
        db,
        space_id=access.space_id,
        account_id=access.account.id,
        query=query,
        collection_id=query.collection_id,
    )


@router.get("/cases/{case_id}", response_model=CaseDetail)
def case_detail(case_id: UUID, access: ReadAccess, db: DbSession):
    """Read the current formal revision of a case in at least one live collection."""
    rev = TestCaseRevision
    membership = CollectionCaseMembership
    parents = (
        select(func.array_agg(CaseCollection.id))
        .join(membership, membership.collection_id == CaseCollection.id)
        .where(
            membership.test_case_id == TestCase.id,
            CaseCollection.space_id == access.space_id,
            CaseCollection.deleted_at.is_(None),
        )
        .correlate(TestCase)
        .scalar_subquery()
    )
    row = (
        db.execute(
            select(
                TestCase.id,
                TestCase.case_key,
                TestCase.current_revision_id,
                parents.label("collection_ids"),
                rev.revision_number,
                rev.title,
                rev.description,
                rev.module,
                rev.priority,
                rev.case_type,
                rev.tags,
                rev.preconditions,
                rev.steps,
                rev.automation_type,
                rev.execution_level,
                rev.test_domains,
            )
            .join(rev, rev.id == TestCase.current_revision_id)
            .where(
                TestCase.space_id == access.space_id,
                TestCase.id == case_id,
                TestCase.deleted_at.is_(None),
                rev.test_case_id == TestCase.id,
            )
        )
        .mappings()
        .one_or_none()
    )
    if not row or not row["collection_ids"]:
        raise HTTPException(404, "test_case_not_found")
    return row


def _page(db, query, page, total):
    rows = db.execute(query.offset(page.offset).limit(page.limit)).mappings().all()
    return {
        **page.model_dump(),
        "items": rows,
        "total": total,
        "has_more": page.offset + len(rows) < total,
    }


@router.get("/playlists/{playlist_id}", response_model=PlaylistDetail)
def playlist_detail(
    playlist_id: UUID, access: ReadAccess, db: DbSession, page: Annotated[PageRequest, Query()]
):
    """Read available entries in playback order, respecting any pinned revisions."""
    playlist = db.scalar(
        select(Playlist).where(
            Playlist.id == playlist_id,
            Playlist.space_id == access.space_id,
            Playlist.deleted_at.is_(None),
        )
    )
    if not playlist:
        raise HTTPException(404, "playlist_not_found")
    link = PlaylistCaseMembership
    rev = TestCaseRevision
    query = (
        select(
            link.position,
            TestCase.id.label("case_id"),
            TestCase.case_key,
            rev.id.label("revision_id"),
            rev.revision_number,
            rev.title,
            rev.priority,
        )
        .select_from(link)
        .join(TestCase, TestCase.id == link.test_case_id)
        .join(
            rev,
            and_(
                rev.id == func.coalesce(link.revision_id, TestCase.current_revision_id),
                rev.test_case_id == TestCase.id,
            ),
        )
        .where(
            link.playlist_id == playlist.id,
            TestCase.space_id == access.space_id,
            TestCase.deleted_at.is_(None),
            TestCase.current_revision_id.is_not(None),
        )
    )
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    return {
        "id": playlist.id,
        "name": playlist.name,
        **_page(db, query.order_by(link.position, link.id), page, total),
    }


@router.get("/tasks/{task_id}", response_model=TaskDetail)
def task_detail(
    task_id: UUID, access: ReadAccess, db: DbSession, page: Annotated[PageRequest, Query()]
):
    """Return progress and results against the revisions captured at task creation."""
    run = db.scalar(
        select(ExecutionRun).where(
            ExecutionRun.id == task_id, ExecutionRun.space_id == access.space_id
        )
    )
    if not run:
        raise HTTPException(404, "execution_run_not_found")
    record = ExecutionRecord
    rev = TestCaseRevision
    query = (
        select(
            record.id,
            record.status,
            record.actual_result,
            record.defect_ref,
            TestCase.id.label("case_id"),
            TestCase.case_key,
            rev.id.label("revision_id"),
            rev.revision_number,
            rev.title,
        )
        .select_from(record)
        .join(TestCase, TestCase.id == record.test_case_id)
        .join(rev, and_(rev.id == record.revision_id, rev.test_case_id == TestCase.id))
        .where(record.run_id == run.id, TestCase.space_id == access.space_id)
    )
    counts = {
        status.value: count
        for status, count in db.execute(
            query.with_only_columns(record.status, func.count()).group_by(record.status)
        )
    }
    return {
        "id": run.id,
        "description": run.description,
        "status": run.status,
        "source_type": run.source_type,
        "source_name": run.source_name,
        "playlist_id": run.playlist_id,
        "collection_id": run.collection_id,
        "counts": counts,
        **_page(db, query.order_by(record.created_at, record.id), page, sum(counts.values())),
    }
