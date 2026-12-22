"""Install the private directory and seed only explicitly requested spaces."""

import argparse
from collections.abc import Sequence
from uuid import UUID

from casepilot_api.database import get_session_factory
from casepilot_api.models import Space
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateSchema

from .service import projects


def install(db: Session, space_ids: Sequence[UUID]) -> None:
    spaces = set(space_ids)
    if not spaces or set(db.scalars(select(Space.id).where(Space.id.in_(spaces)))) != spaces:
        raise ValueError("Select one or more existing spaces.")
    db.execute(CreateSchema(projects.schema, if_not_exists=True))
    projects.create(db.connection(), checkfirst=True)
    db.execute(
        insert(projects).on_conflict_do_nothing(index_elements=["space_id", "id"]),
        [
            {
                "space_id": space_id,
                "id": "life-logger",
                "name": "Life Logger",
                "aliases": ["LifeLogger"],
            }
            for space_id in sorted(spaces)
        ],
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--space-id", type=UUID, required=True, action="append")
    args = parser.parse_args()
    try:
        with get_session_factory().begin() as db:
            install(db, args.space_id)
    except ValueError as error:
        parser.error(str(error))
    print(f"Directory ready for {len(set(args.space_id))} space(s).")


if __name__ == "__main__":
    main()
