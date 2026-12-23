"""Mount the optional, trusted API entry from the downstream checkout."""

import inspect
import sys
from collections.abc import Callable
from functools import cache
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount, DbSession, require_space_membership
from casepilot_api.extension_tools import EnterpriseReadTool

ENTRY = Path(__file__).resolve().parents[4] / "enterprise" / "api" / "register.py"
PREFIX = "/api/v1/spaces/{space_id}/extensions"
ProjectDirectory = Callable[[Session, UUID, UUID], list[dict]]


def require_extension_space(space_id: UUID, account: CurrentAccount, db: DbSession) -> None:
    require_space_membership(db, account.id, space_id)


def _registration(entry: Path) -> tuple[
    APIRouter | None, tuple[EnterpriseReadTool, ...], ProjectDirectory | None, dict[str, str]
]:
    if not entry.exists():
        return None, (), None, {}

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
        router = getattr(module, "router", None)
        tools = getattr(module, "agent_tools", ())
        projects = getattr(module, "internal_projects", None)
        # Deployment-wide vocabulary only. Never load paths or prompts from a request.
        terms = getattr(module, "context_terms", {})
        if not isinstance(terms, dict) or not all(
            isinstance(term, str) and 0 < len(term.strip()) <= 120
            and isinstance(hint, str) and 0 < len(hint.strip()) <= 400
            for term, hint in terms.items()
        ):
            raise TypeError("context_terms must map short names to descriptions")
        if projects is not None:
            if not callable(projects) or inspect.iscoroutinefunction(projects):
                raise TypeError("internal_projects must be a synchronous function")
            inspect.signature(projects).bind(None, None, None)
        if not isinstance(tools, (list, tuple)) or not all(
            isinstance(tool, EnterpriseReadTool) for tool in tools
        ):
            raise TypeError("agent_tools must contain EnterpriseReadTool entries")
        if len({tool.name for tool in tools}) != len(tools):
            raise ValueError("duplicate_enterprise_tool")
        if not isinstance(router, APIRouter) and (
            router is not None or not (tools or projects or terms)
        ):
            raise TypeError(
                f"{entry} must export an APIRouter, agent_tools, internal_projects or context_terms"
            )
        return router, tuple(tools), projects, terms.copy()
    except Exception:
        sys.modules.pop(spec.name, None)
        raise


@cache
def _installed():
    """One registration per API or workbench continuation process."""
    return _registration(ENTRY)


def _load(entry: Path):
    return _registration(entry)[:2]


def installed_extensions():
    return _installed()[:2]


def installed_project_directory() -> ProjectDirectory | None:
    return _installed()[2]


def installed_context_terms() -> dict[str, str]:
    return _installed()[3]


def install_extensions(app: FastAPI, entry: Path = ENTRY) -> None:
    router, _ = installed_extensions() if entry == ENTRY else _load(entry)
    if router is not None:
        app.include_router(router, prefix=PREFIX, dependencies=[Depends(require_extension_space)])
