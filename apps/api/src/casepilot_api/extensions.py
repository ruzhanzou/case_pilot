"""Mount the optional, trusted API entry from the downstream checkout."""

import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI

from casepilot_api.auth import CurrentAccount, DbSession, require_space_membership

ENTRY = Path(__file__).resolve().parents[4] / "enterprise" / "api" / "register.py"
PREFIX = "/api/v1/spaces/{space_id}/extensions"


def require_extension_space(space_id: UUID, account: CurrentAccount, db: DbSession) -> None:
    require_space_membership(db, account.id, space_id)


def install_extensions(app: FastAPI, entry: Path = ENTRY) -> None:
    if not entry.exists():
        return

    # Resolve only this checkout's entry. Relative imports work without adding
    # the repository or enterprise directory to the process-wide sys.path.
    spec = spec_from_file_location(
        "casepilot_enterprise", entry, submodule_search_locations=[str(entry.parent)]
    )
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load {entry}")
    module = module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
        if not isinstance(getattr(module, "router", None), APIRouter):
            raise TypeError(f"{entry} must export a FastAPI APIRouter named router")
        app.include_router(
            module.router,
            prefix=PREFIX,
            dependencies=[Depends(require_extension_space)],
        )
    except Exception:
        sys.modules.pop(spec.name, None)
        raise
