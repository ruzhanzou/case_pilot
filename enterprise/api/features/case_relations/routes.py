from typing import Annotated
from uuid import UUID

from casepilot_api.auth import DbSession
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from .service import (
    CollectionPage,
    CollectionTab,
    RelationPage,
    RelationTab,
    list_case_relations,
    list_collection_relations,
)

router = APIRouter()


class SearchFilters(BaseModel):
    q: str = Field(default="", max_length=200, pattern=r"^[^\x00]*$")
    offset: int = Field(default=0, ge=0, le=2**31 - 1)
    limit: int = Field(default=30, ge=1, le=100)


class RelationFilters(SearchFilters):
    tab: RelationTab = "fr"


class CollectionFilters(SearchFilters):
    # Existing API clients that omit tab still receive the FR view.
    tab: CollectionTab = "fr"
    collection_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=3)


@router.get("/case-relations")
def case_relations(
    space_id: UUID, db: DbSession, filters: Annotated[RelationFilters, Query()]
) -> RelationPage:
    return list_case_relations(
        db, space_id, filters.tab, filters.q.strip(), filters.offset, filters.limit
    )


@router.get("/case-relations/collections")
def collection_relations(
    space_id: UUID, db: DbSession, filters: Annotated[CollectionFilters, Query()]
) -> CollectionPage:
    return list_collection_relations(
        db,
        space_id,
        filters.tab,
        filters.q.strip(),
        filters.offset,
        filters.limit,
        filters.collection_ids,
    )
