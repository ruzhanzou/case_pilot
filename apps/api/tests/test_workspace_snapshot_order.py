import asyncio
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event

from casepilot_api.database import get_engine, get_session_factory
from casepilot_api.main import app
from casepilot_api.models import Conversation, ConversationMessage


@pytest.mark.asyncio
async def test_stale_draft_write_and_clear_cannot_overwrite_a_newer_window():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        account = await client.post(
            "/api/v1/auth/register",
            json={
                "email": f"draft-{uuid4().hex}@casepilot.test",
                "password": "CasePilot123!",
                "display_name": "Draft review",
            },
        )
        sid = account.json()["spaces"][0]["id"]
        row = await client.post("/api/v1/conversations", json={"space_id": sid})
        path = f"/api/v1/workspaces/{row.json()['id']}"
        initial = await client.patch(
            path, json={"draft_text": "old text", "draft_base_revision": 0}
        )
        assert initial.status_code == 200 and initial.json()["context"]["draft_revision"] == 1
        fresh = await client.patch(
            path, json={"draft_text": "new tab text", "draft_base_revision": 1}
        )
        assert fresh.status_code == 200 and fresh.json()["context"]["draft_revision"] == 2
        for stale in ("delayed autosave", ""):
            response = await client.patch(
                path, json={"draft_text": stale, "draft_base_revision": 1}
            )
            assert (
                response.status_code == 409
                and response.json()["detail"] == "workspace_draft_changed"
            )
        preference = await client.patch(path, json={"active_view": "files"})
        context = preference.json()["context"]
        assert context["draft_text"] == "new tab text" and context["draft_revision"] == 2
        assert context["active_view"] == "files"


@pytest.mark.asyncio
async def test_old_collection_autosave_does_not_change_selected_case_or_draft():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        user = (
            await client.post(
                "/api/v1/auth/register",
                json={
                    "email": f"scope-save-{uuid4().hex}@casepilot.test",
                    "password": "CasePilot123!",
                    "display_name": "Scope review",
                },
            )
        ).json()
        sid = user["spaces"][0]["id"]
        a, b = [
            (await client.post(f"/api/v1/spaces/{sid}/collections", json={"name": name})).json()[
                "id"
            ]
            for name in ("Review old", "Review new")
        ]
        thread = (await client.post("/api/v1/conversations", json={"collection_id": a})).json()[
            "id"
        ]
        path = f"/api/v1/workspaces/{thread}"
        switched = await client.patch(
            f"{path}/selection",
            json={
                "base_version": 0,
                "action": "clear",
                "active_collection_id": b,
            },
        )
        assert switched.is_success, switched.text
        stale = await client.patch(
            path,
            json={
                "draft_text": "old scope draft",
                "draft_base_revision": 0,
                "expected_collection_id": a,
                "selected_case_id": "old scope case",
            },
        )
        assert (
            stale.status_code == 409 and stale.json()["detail"] == "workbench_destination_changed"
        )
        latest = (await client.get(f"/api/v1/conversations/{thread}")).json()
        assert latest["collection_id"] == b and not latest["context"].get("draft_text")
        assert not latest["context"].get("selected_case_id")


@pytest.mark.asyncio
async def test_delayed_autosave_advances_the_current_workspace_timestamp():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/v1/auth/register",
            json={
                "email": f"clock-recheck-{uuid4().hex}@casepilot.test",
                "password": "CasePilot123!",
                "display_name": "Review fixture",
            },
        )
        sid = response.json()["spaces"][0]["id"]
        collection = (
            await client.post(f"/api/v1/spaces/{sid}/collections", json={"name": "Clock review"})
        ).json()
        conv = (
            await client.post("/api/v1/conversations", json={"collection_id": collection["id"]})
        ).json()
        start, release = Event(), Event()
        marker = "known-synthetic-autosave"
        with get_session_factory()() as db:
            engine = db.bind

        @event.listens_for(engine, "before_cursor_execute")
        def intercept(conn, cursor, statement, params, context, executemany):
            if statement.lstrip().startswith("UPDATE conversations") and "||" in statement:
                start.set()
                assert release.wait(5)

        first = asyncio.create_task(
            client.patch(f"/api/v1/workspaces/{conv['id']}", json={"draft_text": marker})
        )
        try:
            assert await asyncio.to_thread(start.wait, 6)

            def newer():
                with get_session_factory()() as db:
                    row = db.get(Conversation, UUID(conv["id"]))
                    row.context = {**row.context, "synthetic_state": "new"}
                    row.updated_at = datetime.now(UTC) + timedelta(seconds=1)
                    stamp = row.updated_at
                    db.commit()
                    return stamp

            newer_stamp = await asyncio.to_thread(newer)
            published = (await client.get(f"/api/v1/conversations/{conv['id']}")).json()
            assert datetime.fromisoformat(published["updated_at"]) == newer_stamp
            release.set()
            result = await first
            assert result.is_success, result.text
            assert result.json()["context"]["synthetic_state"] == "new"
            assert result.json()["context"]["draft_text"] == marker
            assert datetime.fromisoformat(result.json()["updated_at"]) > newer_stamp
        finally:
            release.set()
            await first
            event.remove(engine, "before_cursor_execute", intercept)


@pytest.mark.asyncio
async def test_projection_retries_when_collection_and_messages_change():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        user = (
            await client.post(
                "/api/v1/auth/register",
                json={
                    "email": f"snapshot-{uuid4().hex}@casepilot.test",
                    "password": "CasePilot123!",
                    "display_name": "Review fixture",
                },
            )
        ).json()
        space = user["spaces"][0]["id"]
        a, b = [
            UUID(
                (
                    await client.post(
                        f"/api/v1/spaces/{space}/collections",
                        json={"name": name},
                    )
                ).json()["id"]
            )
            for name in ("Review old", "Review new")
        ]
        thread = UUID(
            (
                await client.post(
                    "/api/v1/conversations",
                    json={"collection_id": str(a)},
                )
            ).json()["id"]
        )
        entered, release = Event(), Event()
        engine = get_engine()

        @event.listens_for(engine, "before_cursor_execute")
        def intercept(conn, cursor, statement, params, context, executemany):
            if "FROM conversation_messages" in statement and not entered.is_set():
                entered.set()
                assert release.wait(5)

        task = asyncio.create_task(client.get(f"/api/v1/conversations/{thread}"))
        try:
            assert await asyncio.to_thread(entered.wait, 6)

            def switch():
                with get_session_factory()() as db:
                    row = db.get(Conversation, thread)
                    row.collection_id = b
                    db.add(
                        ConversationMessage(
                            conversation_id=thread,
                            role="assistant",
                            content="switched to B",
                        )
                    )
                    db.commit()

            await asyncio.to_thread(switch)
            release.set()
            result = await task
            assert result.is_success, result.text
            assert result.json()["collection_id"] == str(b)
            assert result.json()["messages"][-1]["content"] == "switched to B"
        finally:
            release.set()
            await task
            event.remove(engine, "before_cursor_execute", intercept)


@pytest.mark.asyncio
async def test_chat_width_persists_up_to_the_workbench_maximum():
    from test_workbench_bridge_integration import setup

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, _, workspace = await setup(client)
        url = f"/api/v1/workspaces/{workspace['id']}"
        saved = await client.patch(url, json={"chat_width": 720})
        assert saved.status_code == 200, saved.text
        assert (await client.patch(url, json={"chat_width": 721})).status_code == 422
        restored = await client.get(f"/api/v1/conversations/{workspace['id']}")
        assert restored.json()["context"]["chat_width"] == 720
