"""A per-space product directory, separate from imported case projects."""

from uuid import UUID

from casepilot_api.auth import require_space_membership
from casepilot_api.models import Space
from sqlalchemy import Column, ForeignKey, MetaData, String, Table, func, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

# Keep downstream tables outside the upstream Alembic metadata and default schema.
projects = Table(
    "internal_projects",
    MetaData(schema="casepilot_enterprise"),
    Column("space_id", ForeignKey(Space.id, ondelete="CASCADE"), primary_key=True),
    Column("id", String(80), primary_key=True),
    Column("name", String(120), nullable=False),
    Column("aliases", ARRAY(String(120)), nullable=False, server_default="{}"),
)


def internal_projects(db: Session, account_id: UUID, space_id: UUID) -> list[dict]:
    require_space_membership(db, account_id, space_id)
    # Installing the optional extension must not run DDL on a request path.
    if db.scalar(select(func.to_regclass(projects.fullname))) is None:
        return []
    rows = db.execute(
        select(projects.c.id, projects.c.name, projects.c.aliases)
        .where(projects.c.space_id == space_id)
        .order_by(projects.c.name, projects.c.id)
    )
    return [dict(row) for row in rows.mappings()]
