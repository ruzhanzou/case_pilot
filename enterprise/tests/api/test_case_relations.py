from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from casepilot_api.database import get_db_session, get_engine
from casepilot_api.main import app
from casepilot_api.models import (
    CaseCollection,
    CaseProject,
    CollectionCaseMembership,
    Space,
    SpaceMembership,
)
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.orm import Session


@pytest.fixture()
def db(monkeypatch):
    # Exercise real registration, session checks and imports, rolling back their commits.
    with get_engine().connect() as connection:
        transaction = connection.begin()
        with Session(bind=connection, join_transaction_mode="create_savepoint") as session:
            monkeypatch.setitem(app.dependency_overrides, get_db_session, lambda: session)
            yield session
        transaction.rollback()


@pytest_asyncio.fixture
async def client(db):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


async def register(client):
    response = await client.post(
        "/api/v1/auth/register",
        json={
            "email": f"relations-{uuid4().hex}@casepilot.test",
            "display_name": "Relations",
            "password": "CasePilot123!",
        },
    )
    assert response.status_code == 201, response.text
    user = response.json()
    return UUID(user["id"]), UUID(user["spaces"][0]["id"])


async def import_cases(client, collection_id, rows):
    response = await client.post(
        f"/api/v1/collections/{collection_id}/test-cases/batch",
        json={
            "cases": [
                {
                    "title": title,
                    "import_fields": fields,
                    "steps": [{"action": "提交", "expected": "成功"}],
                }
                for title, fields in rows
            ],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio
async def test_relations_require_current_membership_and_valid_query(db, client):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        assert (await other.get(url)).status_code == 401
        await register(other)
        assert (await other.get(url)).status_code == 403
    for invalid in ({"tab": "all"}, {"offset": -1}, {"limit": 101}, {"q": "x" * 201}):
        assert (await client.get(url, params=invalid)).status_code == 422
    membership = db.scalar(select(SpaceMembership).where(SpaceMembership.space_id == space_id))
    membership.role = "member"
    db.flush()
    assert (await client.get(url)).json() == {"items": [], "total": 0}
    db.delete(membership)
    db.flush()
    assert (await client.get(url)).status_code == 403


@pytest.mark.asyncio
async def test_relations_use_current_cases_and_literal_search(db, client):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations"
    collection = db.scalar(select(CaseCollection).where(CaseCollection.space_id == space_id))
    automation = '  {"spec": 3}\n登录  '
    first, second, other, deleted = await import_cases(
        client,
        collection.id,
        [
            ("Original", {"fr_number": "  FR-0003\n", "automation_info": automation}),
            ("Case %_A", {"fr_number": "007"}),
            ("Unlinked", {"fr_number": " \t\u3000 "}),
            ("Removed", {"fr_number": "4"}),
        ],
    )
    assert (await client.delete(f"/api/v1/test-cases/{deleted['id']}")).status_code == 204
    changed = await client.patch(
        f"/api/v1/test-cases/{first['id']}",
        json={
            "title": "Updated",
            "steps": first["steps"],
            "base_revision_id": first["current_revision_id"],
        },
    )
    assert changed.status_code == 200, changed.text
    page = (await client.get(url, params={"q": " fr-00 "})).json()
    assert page == {
        "total": 1,
        "items": [
            {
                "id": first["id"],
                "case_key": first["case_key"],
                "title": "Updated",
                "priority": "P1",
                "collections": [{"id": str(collection.id), "name": collection.name}],
                "fr_numbers": ["FR-0003"],
                "automation_info": automation,
            }
        ],
    }
    assert (await client.get(url, params={"q": first["case_key"].lower()})).json() == page
    assert (await client.get(url, params={"q": "%_"})).json()["items"][0]["id"] == second["id"]
    assert (await client.get(url, params={"q": "%_"})).json()["total"] == 1
    assert (await client.get(url, params={"q": collection.name})).json()["total"] == 2
    for offset, row in enumerate([second, first]):
        page = (await client.get(url, params={"offset": offset, "limit": 1})).json()
        assert page["total"] == 2
        assert [item["id"] for item in page["items"]] == [row["id"]]
    assert (await client.get(url, params={"offset": 2})).json() == {"items": [], "total": 2}
    page = (await client.get(url, params={"tab": "other"})).json()
    assert page["total"] == 1
    assert page["items"][0]["id"] == other["id"]
    assert page["items"][0]["fr_numbers"] == []
    collection.deleted_at = datetime.now(UTC)
    db.flush()
    assert (await client.get(url)).json() == {"items": [], "total": 0}


@pytest.mark.asyncio
async def test_project_relations_are_deduplicated_before_pagination_and_scoped(db, client):
    account_id, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations"
    collection = db.scalar(select(CaseCollection).where(CaseCollection.space_id == space_id))
    [row] = await import_cases(client, collection.id, [("Login", {})])
    other = Space(name="Other space")
    db.add(other)
    db.flush()
    now = datetime.now(UTC)
    for index, (name, scope, deleted_at, target, key, linked) in enumerate(
        [
            ("A", space_id, None, "fr_test", " FR-5 ", ["FR-5", 9]),
            ("B", space_id, None, "fr_test", "", []),
            ("C", space_id, None, "qpm_test", "QPM-X", ["FR-3", " 9 ", " "]),
            ("D", space_id, now, "fr_test", "Deleted", []),
            ("E", other.id, None, "fr_test", "Foreign", []),
        ]
    ):
        item = CaseCollection(space_id=scope, name=name, deleted_at=deleted_at)
        db.add(item)
        db.flush()
        db.add(
            CaseProject(
                public_id=uuid4().hex[:20],
                space_id=scope,
                account_id=account_id,
                collection_id=item.id,
                source_system="test",
                target_type=target,
                target_id=index + 10,
                target_key=key,
                title=name,
                linked_fr_ids=linked,
                platform_link_expires_at=now,
            )
        )
        db.add(CollectionCaseMembership(collection_id=item.id, test_case_id=UUID(row["id"])))
    db.flush()
    page = (await client.get(url, params={"q": "fr-3", "limit": 1})).json()
    assert page["total"] == 1
    assert {link["name"] for link in page["items"][0]["collections"]} == {
        collection.name,
        "A",
        "B",
        "C",
    }
    assert page["items"][0]["fr_numbers"] == ["11", "9", "FR-3", "FR-5"]
    assert (await client.get(url, params={"tab": "other"})).json() == {"items": [], "total": 0}
