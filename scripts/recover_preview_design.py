"""Recover the provable point mappings of one historical preview, dry run by default."""

import argparse
from uuid import UUID

from casepilot_api.database import get_session_factory
from casepilot_api.design_lifecycle import recover_preview
from casepilot_api.models import Conversation


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("conversation", type=UUID)
    parser.add_argument("--collection", required=True, type=UUID)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with get_session_factory()() as db:
        conv = db.get(Conversation, args.conversation, with_for_update=True)
        if not conv or conv.collection_id != args.collection:
            raise SystemExit("Unexpected destination")
        count = recover_preview(db, conv)
        if recover_preview(db, conv):
            raise RuntimeError("Non-idempotent recovery")
        if args.apply:
            db.commit()
        print("Recovered" if args.apply else "Would recover", count, "designs")


if __name__ == "__main__":
    main()
