from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from casepilot_api.database import get_db_session, get_engine
from casepilot_api.main import app
from casepilot_api.models import (
    AuditEvent,
    CaseCollection,
    CaseProject,
    CollectionCaseMembership,
    Space,
    SpaceMembership,
)
from casepilot_api.models import TestCaseRevision as Revision
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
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
@pytest.mark.parametrize("suffix", ["", "/collections"])
async def test_relations_require_current_membership_and_valid_query(db, client, suffix):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations{suffix}"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        assert (await other.get(url)).status_code == 401
        await register(other)
        assert (await other.get(url)).status_code == 403
    for invalid in ({"tab": "unknown"}, {"offset": -1}, {"limit": 101}, {"q": "x" * 201}):
        assert (await client.get(url, params=invalid)).status_code == 422
    if not suffix:
        assert (await client.get(url, params={"tab": "all"})).status_code == 422
    membership = db.scalar(select(SpaceMembership).where(SpaceMembership.space_id == space_id))
    membership.role = "member"
    db.flush()
    assert (await client.get(url)).json() == {"items": [], "total": 0}
    db.delete(membership)
    db.flush()
    assert (await client.get(url)).status_code == 403


@pytest.mark.asyncio
async def test_all_collections_search_and_recent_ids_are_scoped(db, client):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations/collections"
    initial = db.scalar(select(CaseCollection).where(CaseCollection.space_id == space_id))
    [first, _] = await import_cases(client, initial.id, [("Login %_", {}), ("Other", {})])
    other = Space(name="Different space")
    db.add(other)
    db.flush()
    linked = CaseCollection(
        space_id=space_id, name="Login suite", custom_fields={"fr_number": "007"}
    )
    foreign = CaseCollection(space_id=other.id, name="Login foreign")
    removed = CaseCollection(space_id=space_id, name="Login old", deleted_at=datetime.now(UTC))
    db.add_all([linked, foreign, removed])
    db.flush()

    async def rows(**params):
        response = await client.get(url, params={"tab": "all", **params})
        assert response.status_code == 200, response.text
        return response.json()["items"]

    all_items = await rows(q=" login ")
    assert [(item["id"], item["case_count"]) for item in all_items] == [
        (str(linked.id), 0),
        (str(initial.id), 2),
    ]
    assert await rows(q=first["case_key"]) == all_items[1:]
    assert await rows(q="%_") == all_items[1:]
    assert await rows(q="007") == all_items[:1]
    assert await rows(tab="fr", q="login") == all_items[:1]
    assert await rows(tab="other", q="login") == all_items[1:]
    assert await rows(limit=1, offset=1) == all_items[1:]
    assert await rows(collection_ids=[initial.id, foreign.id, removed.id]) == all_items[1:]
    assert await rows(collection_ids=[foreign.id]) == []
    for invalid in ([""], [uuid4() for _ in range(4)]):
        assert (await client.get(url, params={"collection_ids": invalid})).status_code == 422


@pytest.mark.asyncio
async def test_collection_rows_include_empty_and_order_by_latest_activity(db, client):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations/collections"
    original = db.scalar(select(CaseCollection).where(CaseCollection.space_id == space_id))
    page = (await client.get(url, params={"tab": "other"})).json()
    assert page["total"] == 1 and page["items"][0]["case_count"] == 0
    assert page["items"][0]["updated_at"] == page["items"][0]["created_at"]
    created = (
        await client.post(
            f"/api/v1/spaces/{space_id}/collections",
            json={"name": "Empty %_A", "custom_fields": {"fr_number": "0007"}},
        )
    ).json()
    empty = {
        "id": created["id"],
        "name": "Empty %_A",
        "case_count": 0,
        "created_at": created["created_at"],
        "updated_at": created["created_at"],
        "fr_numbers": ["0007"],
    }
    assert (await client.get(url)).json() == {"items": [empty], "total": 1}
    first, _, deleted = await import_cases(
        client,
        original.id,
        [
            ("One", {"fr_number": "  FR-003\n"}),
            ("Two", {}),
            ("Deleted", {"fr_number": "FR-004"}),
        ],
    )
    assert (await client.delete(f"/api/v1/test-cases/{deleted['id']}")).status_code == 204
    filtered = (await client.get(url, params={"q": "  fr-003 "})).json()
    assert filtered["total"] == 1
    row = filtered["items"][0]
    assert row["id"] == str(original.id)
    assert row["fr_numbers"] == ["FR-003"] and row["case_count"] == 2
    assert datetime.fromisoformat(row["updated_at"]) == db.scalar(
        select(func.max(CollectionCaseMembership.created_at)).where(
            CollectionCaseMembership.collection_id == original.id,
            CollectionCaseMembership.test_case_id != UUID(deleted["id"]),
        )
    )
    assert (await client.get(url, params={"tab": "other"})).json() == {"items": [], "total": 0}
    assert (await client.get(url, params={"q": "%_"})).json() == {"items": [empty], "total": 1}
    for offset, expected in enumerate([row, empty]):
        result = await client.get(url, params={"offset": offset, "limit": 1})
        assert result.json() == {"items": [expected], "total": 2}
    assert (await client.get(url, params={"offset": 2})).json() == {"items": [], "total": 2}

    changed = await client.patch(f"/api/v1/collections/{created['id']}", json={"name": "Renamed"})
    assert changed.status_code == 200
    latest = (await client.get(url)).json()["items"][0]
    assert latest["name"] == "Renamed"
    assert datetime.fromisoformat(latest["updated_at"]) == db.scalar(
        select(AuditEvent.created_at).where(
            AuditEvent.resource_id == UUID(created["id"]), AuditEvent.action == "collection.updated"
        )
    )
    revised = await client.patch(
        f"/api/v1/test-cases/{first['id']}",
        json={
            "title": "Updated",
            "steps": first["steps"],
            "base_revision_id": first["current_revision_id"],
        },
    )
    assert revised.status_code == 200
    latest = (await client.get(url)).json()["items"][0]
    assert latest["id"] == str(original.id) and latest["created_at"] == row["created_at"]
    revision = db.get(Revision, UUID(revised.json()["current_revision_id"]))
    assert datetime.fromisoformat(latest["updated_at"]) == revision.created_at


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
async def test_collection_number_follows_membership_without_overwriting_imported_numbers(client):
    _, space_id = await register(client)
    url = f"/api/v1/spaces/{space_id}/extensions/case-relations"
    created = await client.post(
        f"/api/v1/spaces/{space_id}/collections",
        json={"name": "Reservations", "custom_fields": {"fr_number": " 0007 "}},
    )
    assert created.status_code == 201, created.text
    collection_id = created.json()["id"]
    item = f"/api/v1/collections/{collection_id}"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as outsider:
        assert (await outsider.patch(item, json={"custom_fields": {}})).status_code == 401
        await register(outsider)
        assert (await outsider.patch(item, json={"custom_fields": {}})).status_code == 403
    inherited, same, explicit = await import_cases(
        client,
        collection_id,
        [
            ("Inherited", {}),
            ("Same", {"fr_number": "0007"}),
            ("Explicit", {"fr_number": "FR-2"}),
        ],
    )
    page = (await client.get(url, params={"q": "0007"})).json()
    assert {item["id"]: item["fr_numbers"] for item in page["items"]} == {
        inherited["id"]: ["0007"],
        same["id"]: ["0007"],
        explicit["id"]: ["0007", "FR-2"],
    }
    assert (await client.get(url, params={"tab": "other"})).json()["total"] == 0
    assert (await client.patch(item, json={"custom_fields": {}})).status_code == 200
    remaining = (await client.get(url)).json()["items"]
    assert {row["id"]: row["fr_numbers"] for row in remaining} == {
        same["id"]: ["0007"],
        explicit["id"]: ["FR-2"],
    }
    unlinked = (await client.get(url, params={"tab": "other"})).json()["items"]
    assert [row["id"] for row in unlinked] == [inherited["id"]]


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
        item = CaseCollection(
            space_id=scope,
            name=name,
            deleted_at=deleted_at,
            custom_fields={"fr_number": f"collection-{name}"},
        )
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
    assert page["items"][0]["fr_numbers"] == [
        "11",
        "9",
        "FR-3",
        "FR-5",
        "collection-A",
        "collection-B",
        "collection-C",
    ]
    assert (await client.get(url, params={"tab": "other"})).json() == {"items": [], "total": 0}
    # Sharing a case doesn't share collection or project numbers between collections.
    collections = f"{url}/collections"
    page = (await client.get(collections)).json()
    assert page["total"] == 3
    assert all(item["case_count"] == 1 for item in page["items"])
    assert {item["name"]: item["fr_numbers"] for item in page["items"]} == {
        "A": ["9", "FR-5", "collection-A"],
        "B": ["11", "collection-B"],
        "C": ["9", "FR-3", "collection-C"],
    }
    unlinked = (await client.get(collections, params={"tab": "other"})).json()
    assert unlinked["total"] == 1 and unlinked["items"][0]["id"] == str(collection.id)
