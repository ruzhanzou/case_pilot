from typing import Annotated
from uuid import UUID

from casepilot_api.auth import DbSession
from fastapi import APIRouter, Query

from .service import RelationPage, RelationTab, list_case_relations

router = APIRouter()


@router.get("/case-relations")
def case_relations(
    space_id: UUID,
    db: DbSession,
    tab: RelationTab = "fr",
    q: Annotated[str, Query(max_length=200, pattern=r"^[^\x00]*$")] = "",
    offset: Annotated[int, Query(ge=0, le=2**31 - 1)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> RelationPage:
    return list_case_relations(db, space_id, tab, q.strip(), offset, limit)
