"""Workspace-bound external reads, using the real PostgreSQL models and HTTP dependencies."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from test_space_catalog import api, post, register, seed

from casepilot_api.auth import session_token_hash
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import (
    Account,
    AssetAccessToken,
    AuditEvent,
    PlaylistCaseMembership,
    SpaceMembership,
)

pytestmark = pytest.mark.asyncio


def external(token=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test/api/open/v1/", headers=headers
    )


async def issue(client, space_id):
    path = f"spaces/{space_id}/access-tokens"
    response = await client.post(path, json={"name": " Catalog reader "})
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    token = response.json()
    assert token["name"] == "Catalog reader" and token["scopes"] == ["assets:read"]
    return token


async def test_credential_is_one_time_only_and_bound_to_issuing_membership():
    async with api() as owner, api() as member:
        owner_account = await register(owner)
        member_account = await register(member)
        space_id = owner_account["spaces"][0]["id"]
        path = f"spaces/{space_id}/access-tokens"
        assert (await member.post(path, json={"name": "forbidden"})).status_code == 403
        await post(owner, f"spaces/{space_id}/members", email=member_account["email"])
        token = await issue(member, space_id)
        secret = token["token"]
        token_path = path + "/" + token["id"]
        assert (await owner.get(path)).json() == []
        assert (await owner.delete(token_path)).status_code == 404
        async with external(secret) as client:
            for method in ("get", "post"):
                result = await getattr(client, method)(f"http://test/api/v1/{path}")
                assert result.status_code == 401
            response = await client.get("me")
            assert response.status_code == 200 and response.json()["space_id"] == space_id
            assert response.headers["cache-control"] == "no-store"
            assert secret not in response.text
            listed = await member.get(path)
            assert "token" not in listed.json()[0] and "token_hash" not in listed.json()[0]
            assert listed.json()[0]["last_used_at"]
            with get_session_factory()() as db:
                stored = db.get(AssetAccessToken, UUID(token["id"]))
                assert stored.token_hash == session_token_hash(secret)
                assert stored.token_hash not in listed.text and secret not in listed.text
            assert (await member.delete(token_path)).status_code == 204
            assert (await client.get("catalog?kind=cases")).status_code == 401
            assert (await member.get(path)).json() == []
            with get_session_factory()() as db:
                events = db.scalars(
                    select(AuditEvent).where(AuditEvent.resource_id == UUID(token["id"]))
                ).all()
                assert {e.action for e in events} == {
                    "access_token.created",
                    "access_token.revoked",
                }
                assert all(secret not in str(e.payload) for e in events)


async def test_bearer_cannot_replace_login_and_login_cannot_replace_bearer():
    async with api() as client:
        account = await register(client)
        path = f"spaces/{account['spaces'][0]['id']}/access-tokens"
        for payload in [
            {"name": " "},
            {"scopes": ["cases:generate"]},
            {"scopes": ["admin"]},
            {"scopes": ["assets:read", "assets:read"]},
            {"expires_in_days": 366},
            {"expires_in_days": 0},
            {"space_id": account["spaces"][0]["id"]},
        ]:
            assert (await client.post(path, json={"name": "read", **payload})).status_code == 422
        for auth in ("", "Basic abc", "Bearer cpat_invalid", "Bearer unrelated-service"):
            result = await client.get("http://test/api/open/v1/me", headers={"Authorization": auth})
            assert result.status_code == 401 and result.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("change", ["expiry", "disabled", "membership"])
async def test_account_and_membership_are_rechecked_on_every_read(change):
    async with api() as owner:
        user = await register(owner)
        space = user["spaces"][0]["id"]
        token = await issue(owner, space)
        async with external(token["token"]) as client:
            assert (await client.get("me")).is_success
            with get_session_factory()() as db:
                stored = db.get(AssetAccessToken, UUID(token["id"]))
                if change == "expiry":
                    stored.expires_at = datetime.now(UTC) - timedelta(minutes=1)
                elif change == "disabled":
                    db.get(Account, UUID(user["id"])).is_active = False
                else:
                    db.delete(db.get(SpaceMembership, stored.membership_id))
                    db.flush()
                    db.add(SpaceMembership(account_id=UUID(user["id"]), space_id=UUID(space)))
                db.commit()
            assert (await client.get("me")).status_code == 401
            assert (await client.get("catalog?kind=collections")).status_code == 401


async def test_api_search_and_details_include_only_the_credential_space():
    async with api() as owner, api() as other:
        _, space, cases, groups, run = await seed(owner)
        _, foreign, foreign_cases, foreign_groups, foreign_run = await seed(other)
        # Even membership in both spaces must not widen an existing key.
        await post(
            other, f"spaces/{foreign}/members", email=(await owner.get("auth/me")).json()["email"]
        )
        token = await issue(owner, space)
        async with external(token["token"]) as client:
            for kind, count in {"cases": 6, "playlists": 1, "tasks": 1}.items():
                page = (await client.get("catalog", params={"kind": kind})).json()
                assert page["total"] == count
                if kind == "tasks":
                    assert page["items"][0]["counts"] == {"not_run": 6}
            page = (
                await client.get(
                    "catalog", params={"kind": "cases", "search": "P0", "collection_id": groups[1]}
                )
            ).json()
            assert page["total"] == 1
            assert page["items"][0]["id"] == cases[4]
            case = (await client.get(f"cases/{cases[4]}")).json()
            assert case["steps"][0]["expected"] == "成功"
            assert case["collection_ids"] == [groups[1]]
            assert not (
                {"source_refs", "creator", "import_fields", "automation_cases"} & case.keys()
            )
            for path in (
                f"cases/{foreign_cases[0]}",
                f"tasks/{foreign_run['id']}",
                f"playlists/{foreign_run['playlist_id']}",
                f"catalog?kind=cases&collection_id={foreign_groups[0]}",
            ):
                assert (await client.get(path)).status_code == 404, path
            for path in (
                "catalog?kind=cases&limit=26",
                f"catalog?kind=tasks&collection_id={groups[0]}",
                f"catalog?kind=cases&space_id={foreign}",
                f"tasks/{run['id']}?limit=101",
                f"playlists/{run['playlist_id']}?offset=-1",
            ):
                assert (await client.get(path)).status_code == 422, path
            assert (
                await client.post(
                    "generation-jobs", json={"collection_id": groups[0], "prompt": "生成登录测试"}
                )
            ).status_code == 403
            assert (await owner.delete(f"collections/{groups[1]}")).status_code == 204
            assert (await client.get(f"cases/{cases[4]}")).status_code == 404
            assert (await client.get("catalog?kind=cases")).json()["total"] == 3


async def test_playlist_pins_and_execution_records_keep_their_revision_and_order():
    async with api() as owner:
        _, space, cases, _, run = await seed(owner)
        token = await issue(owner, space)
        async with external(token["token"]) as client:
            path = f"playlists/{run['playlist_id']}"
            saved = (await client.get(f"cases/{cases[0]}")).json()
            with get_session_factory()() as db:
                link = db.scalar(
                    select(PlaylistCaseMembership).where(
                        PlaylistCaseMembership.playlist_id == UUID(run["playlist_id"]),
                        PlaylistCaseMembership.test_case_id == UUID(cases[0]),
                    )
                )
                link.revision_id = UUID(saved["current_revision_id"])
                db.commit()
            response = await owner.patch(
                f"test-cases/{cases[0]}",
                json={
                    "base_revision_id": saved["current_revision_id"],
                    "title": "新修订",
                    "steps": saved["steps"],
                },
            )
            assert response.is_success
            assert (await client.get(f"cases/{cases[0]}")).json()["title"] == "新修订"
            first = (await client.get(path, params={"limit": 2})).json()
            assert first["has_more"] and first["total"] == 6
            assert first["items"][0]["title"] == saved["title"]
            rest = (await client.get(path, params={"offset": 2})).json()
            assert [row["case_id"] for row in first["items"] + rest["items"]] == cases
            task = (await client.get(f"tasks/{run['id']}")).json()
            assert task["counts"] == {"not_run": 6} and task["total"] == 6
            record = next(item for item in task["items"] if item["case_id"] == cases[0])
            assert record["title"] == saved["title"]
            assert record["revision_id"] == saved["current_revision_id"]
