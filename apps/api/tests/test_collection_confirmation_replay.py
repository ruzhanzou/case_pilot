import asyncio
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from casepilot_api import conversations
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import (
    CaseCollection,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("create_new", [True, False])
@pytest.mark.parametrize("concurrent", [True, False])
@pytest.mark.parametrize("completed", [True, False])
async def test_collection_confirmation_replay_preserves_original_task(
    monkeypatch, create_new, concurrent, completed
):
    dispatched = []
    monkeypatch.setattr(conversations, "enqueue_task", lambda *a, **k: dispatched.append(a[1]))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        account = (
            await client.post(
                "/api/v1/auth/register",
                json={
                    "email": f"confirmation-{uuid4().hex}@casepilot.test",
                    "display_name": "Replay test",
                    "password": "CasePilot123!",
                },
            )
        ).json()
        space = account["spaces"][0]["id"]
        workspace = (await client.post("/api/v1/conversations", json={"space_id": space})).json()
        cid = workspace["id"]
        response = await client.post(
            f"/api/v1/conversations/{cid}/messages",
            json={
                "content": "为账号登录生成1条测试用例",
                "intent_override": "CASE_GENERATE",
            },
        )
        assert response.status_code == 202, response.text
        op_id = response.json()["operation_plan"]["current_operation_id"]
        choice = {
            "create_collection_name": f"Replay {uuid4().hex}",
            "create_collection_fields": {"ticket": " 0003 "},
        }
        if not create_new:
            collection = (
                await client.post(f"/api/v1/spaces/{space}/collections", json={"name": "Existing"})
            ).json()
            choice = {"collection_id": collection["id"]}
        url = f"/api/v1/conversation-operations/{op_id}/confirm-collection"
        if not create_new:
            invalid = {**choice, "create_collection_fields": {"ticket": "0003"}}
            assert (await client.post(url, json=invalid)).status_code == 422
        if concurrent:
            first, simultaneous = await asyncio.gather(
                client.post(url, json=choice),
                client.post(url, json=choice),
            )
            assert simultaneous.status_code == 202, simultaneous.text
            assert simultaneous.json()["action"] == first.json()["action"]
        else:
            first = await client.post(url, json=choice)
        assert first.status_code == 202, first.text
        assert len(dispatched) == 1

        def counts():
            with get_session_factory()() as db:
                return (
                    db.scalar(
                        select(func.count())
                        .select_from(CaseCollection)
                        .where(CaseCollection.space_id == UUID(space))
                    ),
                    db.scalar(
                        select(func.count())
                        .select_from(ConversationMessage)
                        .where(ConversationMessage.conversation_id == UUID(cid))
                    ),
                    db.scalar(
                        select(func.count())
                        .select_from(GenerationJob)
                        .where(GenerationJob.space_id == UUID(space))
                    ),
                    len(dispatched),
                )

        if completed:
            with get_session_factory()() as db:
                operation = db.get(ConversationOperation, UUID(op_id))
                operation.status = "completed"
                operation.result = {"completed_by_worker": True}
                db.get(GenerationJob, operation.related_job_id).status = "completed"
                db.get(
                    ConversationMessage, UUID(first.json()["assistant_message"]["id"])
                ).status = "completed"
                db.commit()
        before = counts()
        replay = await client.post(url, json=choice)
        assert replay.status_code == 202, replay.text
        assert replay.json()["action"] == first.json()["action"]
        assert replay.json()["assistant_message"]["id"] == first.json()["assistant_message"]["id"]
        assert replay.json()["conversation_id"] == cid
        assert counts() == before
        conflict = await client.post(url, json={"create_collection_name": "Different choice"})
        assert conflict.status_code == 409
        if create_new:
            changed = {**choice, "create_collection_fields": {"ticket": "0004"}}
            assert (await client.post(url, json=changed)).status_code == 409
            rows = (await client.get(f"/api/v1/spaces/{space}/collections")).json()
            saved = [row for row in rows if row["name"] == choice["create_collection_name"]]
            assert [row["custom_fields"] for row in saved] == [{"ticket": "0003"}]
        assert counts() == before
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as peer:
            await peer.post(
                "/api/v1/auth/register",
                json={
                    "email": f"peer-{uuid4().hex}@casepilot.test",
                    "display_name": "Peer",
                    "password": "CasePilot123!",
                },
            )
            denied = await peer.post(url, json=choice)
            assert denied.status_code in {403, 404}
        assert counts() == before


@pytest.mark.asyncio
async def test_confirmation_reuses_strategy_but_rechecks_collection_and_rolls_back_timeout(
    monkeypatch,
):
    import httpx
    from openai import APITimeoutError

    from casepilot_api.generation_strategy import GenerationChoice

    dispatched = []
    calls = []
    monkeypatch.setattr(conversations, "enqueue_task", lambda *a, **k: dispatched.append(a[1]))
    monkeypatch.setattr(conversations.settings, "agent_provider", "openai_compatible")

    def route(content, settings, **kwargs):
        if kwargs.get("collection_catalog"):
            calls.append("bound" if kwargs.get("current_collection_id") else "catalog")
            if calls[-1] == "bound" and calls.count("bound") == 1:
                raise APITimeoutError(request=httpx.Request("POST", "https://private.invalid"))
        else:
            calls.append("strategy")
        return GenerationChoice(strategy="generate", test_object="借阅系统")

    monkeypatch.setattr(conversations, "interpret_generation_choice", route)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        account = await client.post("/api/v1/auth/register", json={
            "email": f"route-{uuid4().hex}@casepilot.test",
            "display_name": "Route test", "password": "CasePilot123!",
        })
        space = account.json()["spaces"][0]["id"]
        cid = (await client.post("/api/v1/conversations", json={"space_id": space})).json()["id"]
        response = await client.post(f"/api/v1/conversations/{cid}/messages", json={
            "content": "为借阅系统全新生成2条用例", "intent_override": "CASE_GENERATE",
        })
        assert response.status_code == 202, response.text
        assert "pending_generation_choice" not in response.text
        op_id = response.json()["operation_plan"]["current_operation_id"]
        url = f"/api/v1/conversation-operations/{op_id}/confirm-collection"
        choice = {"create_collection_name": "借阅"}
        origin = conversations.settings.allowed_web_origins[0]
        timeout = await client.post(url, json=choice, headers={"Origin": origin})
        assert timeout.status_code == 503, timeout.text
        assert timeout.headers["access-control-allow-origin"] == origin
        assert "模型响应超时" in timeout.json()["detail"] and "private" not in timeout.text
        with get_session_factory()() as db:
            operation = db.get(ConversationOperation, UUID(op_id))
            assert operation.status == "awaiting_collection"
            assert not db.scalar(select(CaseCollection).where(
                CaseCollection.space_id == UUID(space),
                CaseCollection.name == choice["create_collection_name"],
            ))
            assert not db.scalar(select(GenerationJob).where(GenerationJob.space_id == UUID(space)))
        assert not dispatched
        accepted = await client.post(url, json=choice)
        assert accepted.status_code == 202, accepted.text
        replay = await client.post(url, json=choice)
        assert replay.json()["action"] == accepted.json()["action"]
        assert accepted.json()["action"]["job_id"]
        assert len(dispatched) == 1
        assert calls == ["strategy", "catalog", "bound", "bound"]
        with get_session_factory()() as db:
            operation = db.get(ConversationOperation, UUID(op_id))
            assert "pending_generation_choice" not in operation.payload


def test_generation_choice_is_not_reused_for_changed_request(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock

    from casepilot_api.generation_strategy import GenerationChoice

    original = "只复用历史用例"
    operation = SimpleNamespace(payload={
        "collection_confirmation_request": {"create_collection_name": "X"},
        "pending_generation_choice": {
            "instruction_hash": conversations._generation_input_hash(original, original),
            "choice": GenerationChoice(strategy="select").model_dump(),
        },
    })
    route = Mock(return_value=GenerationChoice(strategy="generate"))
    monkeypatch.setattr(conversations, "interpret_generation_choice", route)
    result = conversations._generation_choice_for_action(operation, original, "改为全新生成")
    assert result.strategy == "generate"
    route.assert_called_once()
