import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from casepilot_api.auth import router as auth_router
from casepilot_api.database import get_session_factory
from casepilot_api.extensions import PREFIX, install_extensions
from casepilot_api.models import Account, Space

EXAMPLE = Path(__file__).resolve().parents[3] / "examples/enterprise/api/register.py"


@pytest.fixture
def host(monkeypatch):
    # Keep installing fixtures independent of a downstream app's real package.
    monkeypatch.setitem(sys.modules, "casepilot_enterprise", None)
    monkeypatch.delitem(sys.modules, "casepilot_enterprise.tasks", raising=False)
    return FastAPI()


def test_no_private_entry_is_a_noop(host, tmp_path):
    install_extensions(host, tmp_path / "register.py")
    assert host.openapi()["paths"] == {}


def test_bad_registration_fails_at_startup(host, tmp_path):
    entry = tmp_path / "register.py"
    entry.write_text("router = object()")
    with pytest.raises(TypeError, match="APIRouter"):
        install_extensions(host, entry)
    entry.write_text("from .missing import router")
    with pytest.raises(ModuleNotFoundError, match="missing"):
        install_extensions(host, entry)


def test_relative_imports_and_route_prefix(host, tmp_path):
    (tmp_path / "register.py").write_text("from .tasks import router")
    (tmp_path / "tasks.py").write_text(
        "from fastapi import APIRouter\n"
        "router = APIRouter()\n"
        "@router.post('/tasks')\n"
        "def create(): return {}\n"
    )
    try:
        install_extensions(host, tmp_path / "register.py")
        paths = host.openapi()["paths"]
        assert list(paths) == [f"{PREFIX}/tasks"]
        assert "post" in paths[f"{PREFIX}/tasks"]
    finally:
        sys.modules.pop("casepilot_enterprise.tasks", None)


@pytest.mark.asyncio
async def test_example_requires_session_and_membership_even_without_own_auth(host):
    host.include_router(auth_router)
    install_extensions(host, EXAMPLE)
    other_space = uuid4()
    path = f"/api/v1/spaces/{other_space}/extensions/execution-tasks"
    async with AsyncClient(transport=ASGITransport(app=host), base_url="http://test") as client:
        assert (await client.get(path)).status_code == 401
        registration = await client.post("/api/v1/auth/register", json={
            "email": f"extensions-{uuid4().hex}@casepilot.test",
            "display_name": "Extension test",
            "password": "CasePilot123!",
        })
        assert registration.status_code == 201
        account = registration.json()
        space_id = account["spaces"][0]["id"]
        try:
            assert (await client.get(path)).status_code == 403
            response = await client.get(f"/api/v1/spaces/{space_id}/extensions/execution-tasks")
            assert response.status_code == 200
            assert response.json() == []
        finally:
            with get_session_factory().begin() as db:
                db.execute(delete(Space).where(Space.id == UUID(space_id)))
                db.execute(delete(Account).where(Account.id == UUID(account["id"])))
