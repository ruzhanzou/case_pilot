"""Real API, PostgreSQL and generation worker with the offline mock provider."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from casepilot_agent import tasks
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from casepilot_api import generation
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import CaseCollection, GenerationJob, Space, SpaceMembership, TaskOutbox
from casepilot_api.task_outbox import enqueue_task

pytestmark = pytest.mark.asyncio
JOBS = "/api/open/v1/generation-jobs"


async def issue_token(client, space_id, *, read_only=False):
    response = await client.post(
        f"/api/v1/spaces/{space_id}/access-tokens",
        json={
            "name": f"Draft {uuid4()}",
            "scopes": ["assets:read"] if read_only else ["assets:read", "cases:generate"],
        },
    )
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


@pytest_asyncio.fixture
async def workspace(monkeypatch):
    # Leave the transactional outbox intact and invoke the worker deterministically.
    def enqueue_later(db, *args, **kwargs):
        enqueue_task(db, *args, **kwargs)
        for row in db.new:
            if isinstance(row, TaskOutbox):
                row.available_at = datetime.now(UTC) + timedelta(days=1)

    monkeypatch.setattr(generation, "enqueue_task", enqueue_later)
    monkeypatch.setattr(tasks, "create_embedding_provider", lambda: None)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        signup = await client.post(
            "/api/v1/auth/register",
            json={
                "email": f"{uuid4()}@casepilot.test",
                "password": "CasePilot123!",
                "display_name": "Draft QA",
            },
        )
        assert signup.is_success
        user = signup.json()
        space_id = user["spaces"][0]["id"]
        collection = await client.post(
            f"/api/v1/spaces/{space_id}/collections", json={"name": "Drafts"}
        )
        assert collection.status_code == 201
        payload = {"collection_id": collection.json()["id"], "prompt": "请生成测试用例"}
        yield client, user, space_id, payload, await issue_token(client, space_id)


async def test_generation_resumes_once_and_returns_drafts_without_formal_writes(workspace):
    client, _, space_id, payload, headers = workspace
    session = client.cookies
    client.cookies = {}
    response = await client.post(JOBS, json=payload, headers=headers)
    assert response.status_code == 202
    started = response.json()
    assert started["status"] == "queued" and started["space_id"] == space_id
    job_id = started["id"]
    url = f"{JOBS}/{job_id}"
    messages = select(TaskOutbox).where(TaskOutbox.task_id == job_id)
    with get_session_factory()() as db:
        job = db.get(GenerationJob, UUID(job_id))
        inputs = job.input_payload
        assert inputs["model_id"] == "auto"
        assert not inputs["persist_cases"] and not inputs["use_space_knowledge"]
        assert not inputs["document_ids"] and not inputs["knowledge_source_ids"]
        assert not inputs["markdown_content"] and not inputs["file_names"]
        assert inputs["open_access_token_id"] not in response.text
        assert headers["Authorization"].removeprefix("Bearer ") not in str(inputs)
        message = db.scalars(messages).one()
        assert message.task_name == "casepilot.agent.generate"
        assert message.task_args == [job_id]

    assert tasks.settings.provider == "mock"
    await asyncio.to_thread(tasks.generate_test_cases.run, job_id)
    pending = await client.get(url, headers=headers)
    assert pending.status_code == 200
    assert pending.json()["status"] == "awaiting_input"
    question_id = pending.json()["questions"][0]["id"]
    unknown = await client.post(
        f"{url}/answers", json={"answers": {"other": "ignore"}}, headers=headers
    )
    assert unknown.status_code == 422
    answers = {"answers": {question_id: "手机号验证码登录"}}
    results = await asyncio.gather(
        *(client.post(f"{url}/answers", json=answers, headers=headers) for _ in range(2))
    )
    assert sorted(result.status_code for result in results) == [202, 409]
    with get_session_factory()() as db:
        assert len(db.scalars(messages).all()) == 2
        assert db.get(GenerationJob, UUID(job_id)).input_payload["answers"] == answers["answers"]

    await asyncio.to_thread(tasks.generate_test_cases.run, job_id)
    completed = (await client.get(url, headers=headers)).json()
    assert completed["status"] == "completed"
    assert completed["test_cases"]
    assert not ({"stages", "requirement", "source_refs", "input_payload"} & completed.keys())
    client.cookies = session
    saved = await client.get(f"/api/v1/collections/{payload['collection_id']}/test-cases")
    assert saved.json() == []


async def test_generation_rejects_cookie_read_only_sibling_and_internal_jobs(workspace):
    client, _, space_id, payload, headers = workspace
    sibling = await issue_token(client, space_id)
    reader = await issue_token(client, space_id, read_only=True)
    started = await client.post(JOBS, json=payload, headers=headers)
    url = f"{JOBS}/{started.json()['id']}"
    answers = {"answers": {"Q1": "登录"}}
    for caller, status in [({}, 401), (reader, 403), (sibling, 404)]:
        if caller != sibling:
            assert (await client.post(JOBS, json=payload, headers=caller)).status_code == status
        assert (await client.get(url, headers=caller)).status_code == status
        result = await client.post(f"{url}/answers", json=answers, headers=caller)
        assert result.status_code == status
    internal = await client.post("/api/v1/generation-jobs", json=payload)
    assert internal.status_code == 202
    internal_url = f"{JOBS}/{internal.json()['id']}"
    assert (await client.get(internal_url, headers=headers)).status_code == 404
    result = await client.post(f"{internal_url}/answers", json=answers, headers=headers)
    assert result.status_code == 404


async def test_signed_in_generation_keeps_its_existing_answer_format(workspace):
    client, _, _, payload, _ = workspace
    response = await client.post(
        "/api/v1/generation-jobs", json={**payload, "use_space_knowledge": False}
    )
    job_id = response.json()["id"]
    url = f"/api/v1/generation-jobs/{job_id}"
    await asyncio.to_thread(tasks.generate_test_cases.run, job_id)
    question = (await client.get(url)).json()["questions"][0]
    result = await client.post(
        f"{url}/answers",
        json={"answers": [{"question_id": question["id"], "answer": "  登录  "}]},
    )
    assert result.status_code == 202
    with get_session_factory()() as db:
        inputs = db.get(GenerationJob, UUID(job_id)).input_payload
        assert "open_access_token_id" not in inputs
        assert inputs["answers"] == {question["id"]: "登录"}


async def test_generation_respects_token_space_and_collection_deletion(workspace):
    client, user, _, payload, headers = workspace
    with get_session_factory()() as db:
        space = Space(name="Another workspace")
        db.add(space)
        db.flush()
        other = CaseCollection(space_id=space.id, name="Another collection")
        db.add_all([other, SpaceMembership(space_id=space.id, account_id=UUID(user["id"]))])
        db.commit()
        other_payload = {**payload, "collection_id": str(other.id)}
    assert (await client.post(JOBS, json=other_payload, headers=headers)).status_code == 404
    started = await client.post(JOBS, json=payload, headers=headers)
    url = f"{JOBS}/{started.json()['id']}"
    deleted = await client.delete(f"/api/v1/collections/{payload['collection_id']}")
    assert deleted.status_code == 204
    assert (await client.post(JOBS, json=payload, headers=headers)).status_code == 404
    assert (await client.get(url, headers=headers)).status_code == 404
    result = await client.post(f"{url}/answers", json={"answers": {"Q": "登录"}}, headers=headers)
    assert result.status_code == 404


async def test_generation_rejects_unsupported_inputs_before_enqueue(workspace):
    client, _, space_id, payload, headers = workspace
    for extra in (
        {"space_id": space_id},
        {"model_id": "auto"},
        {"persist_cases": True},
        {"document_ids": [str(uuid4())]},
        {"knowledge_source_ids": [str(uuid4())]},
        {"use_space_knowledge": True},
        {"markdown_content": "content"},
        {"open_access_token_id": str(uuid4())},
        {"prompt": "  "},
        {"prompt": "text\x00"},
        {"prompt": "a" * 8001},
    ):
        result = await client.post(JOBS, json={**payload, **extra}, headers=headers)
        assert result.status_code == 422
    for invalid in (
        {"answers": {}},
        {"answers": {"q": "   "}},
        {"answers": {"q": "是"}, "persist_cases": True},
        {"answers": {"q": 123}},
        {"answers": {str(n): "value" for n in range(31)}},
    ):
        result = await client.post(f"{JOBS}/{uuid4()}/answers", json=invalid, headers=headers)
        assert result.status_code == 422
    with get_session_factory()() as db:
        assert (
            db.scalar(select(GenerationJob).where(GenerationJob.space_id == UUID(space_id))) is None
        )
