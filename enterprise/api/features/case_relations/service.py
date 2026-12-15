from typing import Literal
from uuid import UUID

from casepilot_api.models import (
    CaseCollection,
    CaseProject,
    CollectionCaseMembership,
    TestCase,
    TestCaseRevision,
)
from pydantic import BaseModel
from sqlalchemy import Text, and_, case, cast, func, or_, select, true
from sqlalchemy.orm import Session

RelationTab = Literal["fr", "other"]


class CollectionLink(BaseModel):
    id: UUID
    name: str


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


def list_case_relations(
    db: Session, space_id: UUID, tab: RelationTab, q: str, offset: int, limit: int
) -> RelationPage:
    # The extension mount enforces the same space membership as the case library.
    # Include direct and inherited numbers. The two nullable entries guarantee
    # an expanded row even for a case with no project and no imported number.
    project_number = case(
        (
            CaseProject.target_type == "fr_test",
            func.coalesce(_number(CaseProject.target_key), cast(CaseProject.target_id, Text)),
        )
    )
    numbers = func.jsonb_array_elements_text(
        func.jsonb_build_array(TestCase.import_fields["fr_number"].astext, project_number).op("||")(
            func.coalesce(CaseProject.linked_fr_ids, func.jsonb_build_array())
        )
    ).table_valued("value")
    number = _number(numbers.c.value)
    collection = func.jsonb_build_object("id", CaseCollection.id, "name", CaseCollection.name)
    query = (
        select(
            TestCase.id,
            TestCase.case_key,
            TestCaseRevision.title,
            TestCaseRevision.priority,
            func.jsonb_agg(collection.distinct()).label("collections"),
            func.array_agg(number.distinct()).filter(number.is_not(None)).label("fr_numbers"),
            TestCase.import_fields["automation_info"].astext.label("automation_info"),
        )
        .select_from(TestCase)
        .join(
            TestCaseRevision,
            and_(
                TestCaseRevision.id == TestCase.current_revision_id,
                TestCaseRevision.test_case_id == TestCase.id,
            ),
        )
        .join(CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id)
        .join(CaseCollection, CaseCollection.id == CollectionCaseMembership.collection_id)
        .outerjoin(
            CaseProject,
            and_(
                CaseProject.collection_id == CaseCollection.id,
                CaseProject.space_id == space_id,
            ),
        )
        .join(numbers, true())
        .where(
            TestCase.space_id == space_id,
            TestCase.deleted_at.is_(None),
            CaseCollection.space_id == space_id,
            CaseCollection.deleted_at.is_(None),
        )
        .group_by(TestCase.id, TestCaseRevision.id)
        .having(func.count(number) > 0 if tab == "fr" else func.count(number) == 0)
    )
    if q:
        # Match after grouping so a search never hides other links of a matching case.
        query = query.having(
            or_(
                TestCase.case_key.icontains(q, autoescape=True),
                TestCaseRevision.title.icontains(q, autoescape=True),
                func.bool_or(CaseCollection.name.icontains(q, autoescape=True)),
                func.bool_or(number.icontains(q, autoescape=True)),
            )
        )

    rows = db.execute(
        query.add_columns(func.count().over().label("total"))
        .order_by(TestCase.created_at.desc(), TestCase.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    total = rows[0].total if rows else 0
    if offset and not rows:
        total = db.scalar(select(func.count()).select_from(query.subquery()))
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
