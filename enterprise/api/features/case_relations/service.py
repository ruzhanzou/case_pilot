from datetime import datetime
from typing import Literal
from uuid import UUID

from casepilot_api.models import (
    AuditEvent,
    CaseCollection,
    CaseProject,
    CollectionCaseMembership,
    TestCase,
    TestCaseRevision,
)
from pydantic import BaseModel
from sqlalchemy import Text, and_, case, cast, func, join, or_, select, true
from sqlalchemy.orm import Session

RelationTab = Literal["fr", "other"]
CollectionTab = Literal["all", "fr", "other"]


class CollectionLink(BaseModel):
    id: UUID
    name: str


class CollectionRelation(CollectionLink):
    case_count: int
    created_at: datetime
    updated_at: datetime
    fr_numbers: list[str]


class CollectionPage(BaseModel):
    items: list[CollectionRelation]
    total: int


class CaseRelation(BaseModel):
    id: UUID
    case_key: str
    title: str
    priority: str
    collections: list[CollectionLink]
    fr_numbers: list[str]
    automation_info: str


class RelationPage(BaseModel):
    items: list[CaseRelation]
    total: int


def _number(column):
    return func.nullif(func.btrim(column, " \t\r\n\v\f\u00a0\u3000"), "")


def _relations(space_id: UUID, tab: CollectionTab, q: str, *, by_collection: bool):
    # Join each live membership to its own case and revision before the outer join.
    # Empty collections survive, but deleted or foreign cases add neither data nor time.
    current_cases = join(
        CollectionCaseMembership,
        TestCase,
        and_(
            TestCase.id == CollectionCaseMembership.test_case_id,
            TestCase.space_id == space_id,
            TestCase.deleted_at.is_(None),
        ),
    ).join(
        TestCaseRevision,
        and_(
            TestCaseRevision.id == TestCase.current_revision_id,
            TestCaseRevision.test_case_id == TestCase.id,
        ),
    )
    # A shared case contributes its imported number to each collection, but each
    # collection only contributes its own project and custom number to this row.
    project_number = case(
        (
            CaseProject.target_type == "fr_test",
            func.coalesce(_number(CaseProject.target_key), cast(CaseProject.target_id, Text)),
        )
    )
    numbers = func.jsonb_array_elements_text(
        func.jsonb_build_array(
            TestCase.import_fields["fr_number"].astext,
            CaseCollection.custom_fields["fr_number"].astext,
            project_number,
        ).op("||")(func.coalesce(CaseProject.linked_fr_ids, func.jsonb_build_array()))
    ).table_valued("value")
    number = _number(numbers.c.value)
    query = (
        select(func.array_agg(number.distinct()).filter(number.is_not(None)).label("fr_numbers"))
        .select_from(CaseCollection)
        .join(
            current_cases,
            CollectionCaseMembership.collection_id == CaseCollection.id,
            isouter=by_collection,
        )
        .outerjoin(
            CaseProject,
            and_(
                CaseProject.collection_id == CaseCollection.id,
                CaseProject.space_id == space_id,
            ),
        )
        .join(numbers, true())
        .where(
            CaseCollection.space_id == space_id,
            CaseCollection.deleted_at.is_(None),
        )
    )
    if tab != "all":
        query = query.having(func.count(number) > 0 if tab == "fr" else func.count(number) == 0)
    if q:
        # Search after grouping to keep all links and the full case count.
        matches = [
            func.bool_or(CaseCollection.name.icontains(q, autoescape=True)),
            func.bool_or(number.icontains(q, autoescape=True)),
            func.bool_or(TestCase.case_key.icontains(q, autoescape=True)),
            func.bool_or(TestCaseRevision.title.icontains(q, autoescape=True)),
        ]
        query = query.having(or_(*matches))
    return query


def _page(db: Session, query, offset: int, limit: int):
    rows = db.execute(
        query.add_columns(func.count().over().label("total")).offset(offset).limit(limit)
    ).all()
    total = rows[0].total if rows else 0
    if offset and not rows:
        total = db.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
    return rows, total


def list_collection_relations(
    db: Session,
    space_id: UUID,
    tab: CollectionTab,
    q: str,
    offset: int,
    limit: int,
    collection_ids: list[UUID] | None = None,
) -> CollectionPage:
    # Collection edits are recorded in the audit log, not on the collection row.
    last_edit = (
        select(func.max(AuditEvent.created_at))
        .where(
            AuditEvent.space_id == space_id,
            AuditEvent.resource_type == "case_collection",
            AuditEvent.resource_id == CaseCollection.id,
            AuditEvent.action == "collection.updated",
        )
        .scalar_subquery()
    )
    updated_at = func.greatest(
        CaseCollection.created_at,
        last_edit,
        func.max(CollectionCaseMembership.created_at),
        func.max(TestCaseRevision.created_at),
    ).label("updated_at")
    query = (
        _relations(space_id, tab, q, by_collection=True)
        .add_columns(
            CaseCollection.id,
            CaseCollection.name,
            CaseCollection.created_at,
            updated_at,
            func.count(TestCase.id.distinct()).label("case_count"),
        )
        .group_by(CaseCollection.id)
        .order_by(updated_at.desc(), CaseCollection.id.desc())
    )
    if collection_ids is not None:
        query = query.where(CaseCollection.id.in_(collection_ids))
    rows, total = _page(db, query, offset, limit)
    return CollectionPage(
        total=total,
        items=[
            CollectionRelation(
                id=row.id,
                name=row.name,
                case_count=row.case_count,
                created_at=row.created_at,
                updated_at=row.updated_at,
                fr_numbers=sorted(row.fr_numbers or []),
            )
            for row in rows
        ],
    )


def list_case_relations(
    db: Session, space_id: UUID, tab: RelationTab, q: str, offset: int, limit: int
) -> RelationPage:
    collection = func.jsonb_build_object("id", CaseCollection.id, "name", CaseCollection.name)
    query = (
        _relations(space_id, tab, q, by_collection=False)
        .add_columns(
            TestCase.id,
            TestCase.case_key,
            TestCaseRevision.title,
            TestCaseRevision.priority,
            func.jsonb_agg(collection.distinct()).label("collections"),
            TestCase.import_fields["automation_info"].astext.label("automation_info"),
        )
        .group_by(TestCase.id, TestCaseRevision.id)
        .order_by(TestCase.created_at.desc(), TestCase.id.desc())
    )
    rows, total = _page(db, query, offset, limit)
    return RelationPage(
        total=total,
        items=[
            CaseRelation(
                id=row.id,
                case_key=row.case_key,
                title=row.title,
                priority=row.priority,
                collections=sorted(row.collections, key=lambda c: (c["name"], c["id"])),
                fr_numbers=sorted(row.fr_numbers or []),
                automation_info=row.automation_info or "",
            )
            for row in rows
        ],
    )
