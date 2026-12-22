from uuid import UUID, uuid4

import pytest
from casepilot_api.config import get_settings
from casepilot_api.conversation_projects import bind_project
from casepilot_api.database import get_db_session, get_engine
from casepilot_api.main import app
from casepilot_api.models import Account, Conversation, Space, SpaceMembership
from casepilot_api.schemas import ConversationMessageCreate
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import MetaData, select
from sqlalchemy.orm import Session

from enterprise.api.features.internal_projects import service
from enterprise.api.features.internal_projects.install import install
from enterprise.api.features.internal_projects.service import (
    internal_projects,
    projects,
)

SEED = {"id": "life-logger", "name": "Life Logger", "aliases": ["LifeLogger"]}


@pytest.fixture
def db(monkeypatch):
    with get_engine().connect() as connection:
        transaction = connection.begin()
        with Session(bind=connection, join_transaction_mode="create_savepoint") as session:
            monkeypatch.setitem(app.dependency_overrides, get_db_session, lambda: session)
            yield session
        transaction.rollback()


def test_directory_installs_only_requested_spaces_without_overwriting_edits(db, monkeypatch):
    owner = Account(
        email=f"{uuid4().hex}@casepilot.test", display_name="QA", password_hash="unused"
    )
    first, second, third = [Space(name=name) for name in ("One", "Two", "Three")]
    db.add_all([owner, first, second, third])
    db.flush()
    for space in (first, second):
        db.add(SpaceMembership(space_id=space.id, account_id=owner.id, role="member"))
    db.flush()
    with monkeypatch.context() as patch:
        missing = projects.to_metadata(MetaData(), schema=f"missing_{uuid4().hex}")
        patch.setattr(service, "projects", missing)
        assert internal_projects(db, owner.id, first.id) == []

    with pytest.raises(ValueError):
        install(db, [first.id, uuid4()])
    install(db, [first.id, first.id])
    assert internal_projects(db, owner.id, first.id) == [SEED]
    assert internal_projects(db, owner.id, second.id) == []
    db.execute(projects.update().where(projects.c.space_id == first.id).values(aliases=["Custom"]))
    install(db, [first.id, second.id, third.id])
    assert internal_projects(db, owner.id, first.id) == [{**SEED, "aliases": ["Custom"]}]
    assert internal_projects(db, owner.id, second.id) == [SEED]
    with pytest.raises(HTTPException) as denied:
        internal_projects(db, owner.id, third.id)
    assert denied.value.status_code == 403
    db.delete(third)
    db.flush()
    assert not db.scalar(select(projects.c.id).where(projects.c.space_id == third.id))


def test_seed_matches_only_the_product_name_or_its_alias_and_binds_the_chat(db):
    owner = Account(
        email=f"{uuid4().hex}@casepilot.test", display_name="QA", password_hash="unused"
    )
    space = Space(name="QA")
    db.add_all([owner, space])
    db.flush()
    db.add(SpaceMembership(space_id=space.id, account_id=owner.id, role="owner"))
    chat = Conversation(space_id=space.id, account_id=owner.id)
    db.add(chat)
    db.flush()
    install(db, [space.id])

    def identify(content):
        bind_project(db, owner.id, chat, ConversationMessageCreate(content=content))
        db.flush()
        db.expire(chat)
        return chat.context.get("internal_project")

    assert identify("MyLifeLogger / Life LoggerPro") is None
    assert identify("测试LifeLogger登录") == {"id": SEED["id"], "name": SEED["name"]}
    assert identify("增加异常场景") == {"id": SEED["id"], "name": SEED["name"]}
    bind_project(
        db, owner.id, chat, ConversationMessageCreate(content="解绑", internal_project_id="auto")
    )
    assert identify("测试 LIFE   logger 的登录") == {"id": SEED["id"], "name": SEED["name"]}


@pytest.mark.asyncio
async def test_generation_models_exposes_only_registered_projects_for_member_spaces(
    db, monkeypatch
):
    settings = get_settings()
    monkeypatch.setattr(settings, "workbench_agent_enabled", True)
    monkeypatch.setattr(settings, "workbench_agent_runtime", "agents_sdk")
    monkeypatch.setattr(settings, "agent_provider", "mock")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1/") as c:
        assert (await c.get("generation-models")).status_code == 401
        result = await c.post(
            "auth/register",
            json={
                "email": f"registry-{uuid4().hex}@casepilot.test",
                "display_name": "Registry",
                "password": "CasePilot123!",
            },
        )
        assert result.status_code == 201
        space_id = UUID(result.json()["spaces"][0]["id"])
        other = Space(name="Other")
        db.add(other)
        db.flush()
        install(db, [space_id, other.id])
        assert not (await c.get("generation-models")).json().get("internal_projects")
        listed = await c.get("generation-models", params={"space_id": space_id})
        assert listed.status_code == 200
        assert listed.json()["internal_projects"] == [SEED]
        denied = await c.get("generation-models", params={"space_id": other.id})
        assert denied.status_code == 403
        assert "Life Logger" not in denied.text
        existing = await c.get(f"spaces/{space_id}/extensions/case-relations")
        assert existing.status_code == 200
