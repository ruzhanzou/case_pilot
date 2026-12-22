import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from casepilot_api import auth
from casepilot_api.auth import hash_password, normalize_email, verify_password
from casepilot_api.config import Settings
from casepilot_api.database import get_db_session


def test_password_hash_round_trip() -> None:
    encoded = hash_password("CasePilot123!")

    assert encoded != "CasePilot123!"
    assert verify_password("CasePilot123!", encoded)
    assert not verify_password("wrong-password", encoded)


def test_email_is_normalized() -> None:
    assert normalize_email(" Demo@CasePilot.Local ") == "demo@casepilot.local"


def test_production_rejects_demo_account_seeding() -> None:
    with pytest.raises(ValidationError, match="CASEPILOT_SEED_DEMO_DATA"):
        Settings(
            _env_file=None,
            CASEPILOT_ENV="production",
            CASEPILOT_SEED_DEMO_DATA=True,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("env", "seed", "enabled"),
    [("development", True, True), ("development", False, False), ("production", False, False)],
)
async def test_demo_access_matches_public_options(monkeypatch, env, seed, enabled) -> None:
    monkeypatch.setattr(auth.settings, "env", env)
    monkeypatch.setattr(auth.settings, "seed_demo_data", seed)
    app = FastAPI()
    app.include_router(auth.router)
    db = object()
    app.dependency_overrides[get_db_session] = lambda: db
    attempts = []

    def login(payload, response, session):
        attempts.append((payload.email, payload.password, session))
        return {
            "id": "00000000-0000-0000-0000-000000000001",
            "email": payload.email,
            "display_name": "Demo",
            "spaces": [],
        }

    monkeypatch.setattr(auth, "login", login)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        options = await client.get("/api/v1/auth/options")
        assert options.json() == {"demo_enabled": enabled}
        assert options.headers["cache-control"] == "no-store"
        result = await client.post("/api/v1/auth/demo")
    assert auth.DEMO_PASSWORD not in result.text
    if enabled:
        assert result.status_code == 200
        assert attempts == [(auth.DEMO_EMAIL, auth.DEMO_PASSWORD, db)]
    else:
        assert result.status_code == 404
        assert attempts == []
