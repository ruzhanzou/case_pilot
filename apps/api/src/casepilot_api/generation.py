import asyncio
import json
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from celery import Celery
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import StreamingResponse
from kombu.exceptions import OperationalError
from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount, require_space_membership
from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.config import get_settings
from casepilot_api.database import get_db_session
from casepilot_api.dictation import capabilities as dictation_capabilities
from casepilot_api.extension_tools import available_tools
from casepilot_api.knowledge_access import source_access_filter
from casepilot_api.models import (
    Account,
    CaseChangeSet,
    CaseCollection,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    GenerationJobStage,
    KnowledgeDocument,
    KnowledgeSource,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.schemas import (
    GenerationAnswersRequest,
    GenerationJobView,
    GenerationStartRequest,
)
from casepilot_api.submissions import after_commit
from casepilot_api.task_outbox import enqueue_task

router = APIRouter(prefix="/api/v1", tags=["generation"])
settings = get_settings()
DbSession = Annotated[Session, Depends(get_db_session)]
task_client = Celery(
    "casepilot-api",
    broker=settings.celery_broker_url,
    backend=settings.celery_result_backend,
)


@router.get("/generation-models")
def list_generation_models(
    account: CurrentAccount, db: DbSession, space_id: UUID | None = None,
) -> dict[str, object]:
    tools = []
    projects = []
    if settings.workbench_agent_enabled and space_id is not None:
        membership = require_space_membership(db, account.id, space_id)
        if membership is not None:
            tools = available_tools(membership.role)
            if db is not None:
                from casepilot_api.conversation_projects import list_projects

                projects = list_projects(db, account.id, space_id)
    if settings.workbench_agent_enabled and settings.workbench_agent_runtime == "codex_app_server":
        from casepilot_api.codex_knowledge_mcp import KnowledgeEndpoint

        available = False
        if space_id is not None:
            try:
                endpoint = KnowledgeEndpoint.load(settings)
            except ValueError:
                endpoint = None
            available = endpoint is not None and space_id in endpoint.space_ids
        from casepilot_api.codex_models import model_options

        return {
            "default_model_id": "auto",
            "workbench_agent_enabled": True,
            "direct_generation_available": True,
            **dictation_capabilities(),
            "available_tools": tools,
            "internal_projects": projects,
            "knowledge_search_available": available,
            "models": model_options(settings),
        }
    if settings.ai_mode == "mock" or settings.agent_provider == "mock":
        return {
            "default_model_id": "auto",
            "workbench_agent_enabled": settings.workbench_agent_enabled,
            "direct_generation_available": not settings.workbench_agent_enabled,
            **dictation_capabilities(),
            "available_tools": tools,
            "internal_projects": projects,
            "models": [
                {
                    "id": "auto",
                    "label": "Mock Agent",
                    "provider": "本地验收",
                    "supports_images": False,
                }
            ],
        }

    configured = [
        (model, model, settings.agent_provider_label) for model in settings.available_agent_models
    ]
    models: list[dict[str, object]] = []
    seen_labels: set[str] = set()
    for model_id, label, provider in configured:
        normalized_label = label.strip()
        if not normalized_label or normalized_label.casefold() in seen_labels:
            continue
        seen_labels.add(normalized_label.casefold())
        models.append(
            {
                "id": model_id,
                "label": normalized_label,
                "provider": provider,
                "supports_images": model_id
                in {v.strip() for v in settings.image_models.split(",") if v.strip()},
            }
        )
    configured_ids = {str(model["id"]) for model in models}
    default_model_id = (
        settings.agent_model
        if settings.agent_model in configured_ids
        else models[0]["id"]
        if models
        else "auto"
    )
    return {
        "default_model_id": default_model_id,
        "workbench_agent_enabled": settings.workbench_agent_enabled,
        "direct_generation_available": not settings.workbench_agent_enabled,
        **dictation_capabilities(),
        "available_tools": tools,
        "internal_projects": projects,
        "models": models,
    }


def ensure_job_access(db: Session, account: Account, job_id: UUID) -> GenerationJob:
    job = db.scalar(select(GenerationJob).where(GenerationJob.id == job_id))
    if job is None or (job.account_id is not None and job.account_id != account.id):
        raise HTTPException(status_code=404, detail="generation_job_not_found")
    require_space_membership(db, account.id, job.space_id)
    return job


STAGE_PROGRESS = {
    "knowledge.searching": 3,
    "documents.reading": 5,
    "cases.searching": 23,
    "reuse.comparing": 95,
    "reuse.compared": 95,
    "queued": 0,
    "context.prepared": 10,
    "requirement.analyzed": 22,
    "generation.awaiting_input": 25,
    "feature.generated": 38,
    "test_point.generated": 52,
    "test_case.allocated": 60,
    "test_case.allocation_reviewed": 62,
    "test_case.generated": 72,
    "test_case.grounded": 76,
    "enhancement.completed": 86,
    "quality.completed": 96,
    "completed": 100,
    "failed": 100,
    "cancelled": 100,
}


def public_error_code(error_code: str | None) -> str | None:
    if not error_code:
        return None
    if error_code in {"TimeoutError", "APITimeoutError", "ConnectionError", "APIConnectionError"}:
        return "provider_temporarily_unavailable"
    if error_code in {
        "ProviderResponseError",
        "ValidationError",
        "ModelBehaviorError",
        "StageContractError",
    }:
        return "provider_response_invalid"
    if error_code == "GenerationQualityError":
        return "generation_quality_blocked"
    return "generation_failed"


def job_view(db: Session, job: GenerationJob) -> GenerationJobView:
    output = job.output_payload or {}
    requirement = output.get("requirement", {})
    stages = db.scalars(
        select(GenerationJobStage)
        .where(GenerationJobStage.generation_job_id == job.id)
        .order_by(
            GenerationJobStage.created_at.asc(),
            GenerationJobStage.attempt.asc(),
        )
    ).all()
    return GenerationJobView(
        analysis_progress=output.get("analysis_progress"),
        planning_preview=output.get("planning_preview"),
        planning_progress=output.get("planning_progress"),
        retry_attempt=output.get("retry_attempt"),
        batch_start_index=output.get("batch_start_index"),
        batch_count=output.get("batch_count"),
        active_batches=output.get("active_batches", []),
        started_at=output.get("started_at"),
        generated_count=output.get("generated_count"),
        total_count=output.get("total_count"),
        id=job.id,
        status=job.status.value if hasattr(job.status, "value") else str(job.status),
        stage=job.stage,
        space_id=job.space_id,
        progress=(
            int(output["analysis_progress"].get("progress", 0))
            if job.status == "running" and output.get("analysis_progress")
            else int(output["planning_progress"].get("progress", 0))
            if job.status in {"running", "failed", "cancelled"} and output.get("planning_progress")
            else min(95, int(95 * output.get("generated_count", 0) / output["total_count"]))
            if job.status in {"running", "failed", "cancelled"}
            and job.input_payload.get("output_contract") == "case_batch_v2"
            and output.get("total_count")
            else min(90, 40 + int(50 * output["generated_count"] / output["total_count"]))
            if job.status == "running"
            and output.get("generated_count")
            and output.get("total_count")
            else STAGE_PROGRESS.get(job.stage, 0)
        ),
        error_code=public_error_code(job.error_code),
        questions=[item for item in requirement.get("open_questions", []) if item.get("blocking")],
        stages=[
            {
                "stage": stage.stage,
                "attempt": stage.attempt,
                "status": stage.status,
                "model": stage.model,
                "latency_ms": stage.latency_ms,
                "token_usage": stage.token_usage,
                "created_at": stage.created_at.isoformat(),
            }
            for stage in stages
        ],
        requirement=requirement,
        feature_points=output.get("feature_points", []),
        test_points=output.get("test_points", []),
        test_cases=output.get("test_cases", []),
        coverage_matrix=output.get("coverage_matrix", []),
        quality=output.get("quality", {}),
        source_refs=output.get("source_refs", []),
    )


@router.post("/generation-jobs", response_model=GenerationJobView, status_code=202)
def start_generation(
    payload: GenerationStartRequest,
    account: CurrentAccount,
    db: DbSession,
) -> GenerationJobView:
    return create_generation_job(payload, account, db)


def create_generation_job(
    payload: GenerationStartRequest,
    account: Account,
    db: Session,
    *,
    space_id: UUID | None = None,
    access_token_id: UUID | None = None,
) -> GenerationJobView:
    if not settings.is_agent_model_allowed(payload.model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    collection = db.scalar(
        select(CaseCollection).where(
            CaseCollection.id == payload.collection_id,
            CaseCollection.deleted_at.is_(None),
        )
    )
    if collection is None or (space_id is not None and collection.space_id != space_id):
        raise HTTPException(status_code=404, detail="collection_not_found")
    require_space_membership(db, account.id, collection.space_id)
    if payload.document_ids:
        documents = db.scalars(
            select(KnowledgeDocument)
            .join(KnowledgeSource)
            .where(
                source_access_filter(account.id),
                KnowledgeSource.deleted_at.is_(None),
                KnowledgeDocument.id.in_(payload.document_ids),
                KnowledgeDocument.space_id == collection.space_id,
                KnowledgeDocument.status == "ready",
            )
        ).all()
        if len(documents) != len(set(payload.document_ids)):
            raise HTTPException(status_code=409, detail="documents_not_ready_or_inaccessible")
    if payload.knowledge_source_ids:
        sources = db.scalars(
            select(KnowledgeSource).where(
                KnowledgeSource.id.in_(payload.knowledge_source_ids),
                source_access_filter(account.id),
                KnowledgeSource.space_id == collection.space_id,
                KnowledgeSource.status == "ready",
                KnowledgeSource.deleted_at.is_(None),
            )
        ).all()
        if len(sources) != len(set(payload.knowledge_source_ids)):
            raise HTTPException(status_code=409, detail="sources_not_ready_or_inaccessible")
    job = GenerationJob(
        space_id=collection.space_id,
        account_id=account.id,
        operation="generate",
        collection_id=collection.id,
        status="queued",
        stage="queued",
        input_payload={
            "prompt": payload.prompt,
            "markdown_content": payload.markdown_content,
            "file_names": payload.file_names,
            "mode": settings.ai_mode,
            "model_id": payload.model_id,
            "document_ids": [str(item) for item in payload.document_ids],
            "knowledge_source_ids": [str(item) for item in payload.knowledge_source_ids],
            "use_space_knowledge": payload.use_space_knowledge,
            "answers": {},
            "persist_cases": False,
            **({"open_access_token_id": str(access_token_id)} if access_token_id else {}),
        },
        output_payload={},
    )
    db.add(job)
    db.flush()
    enqueue_task(
        db,
        "casepilot.agent.generate",
        [str(job.id)],
        task_id=job.id,
    )
    db.commit()
    db.refresh(job)
    return job_view(db, job)


@router.get("/generation-jobs/{job_id}", response_model=GenerationJobView)
def get_generation(
    job_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> GenerationJobView:
    job = ensure_job_access(db, account, job_id)
    return job_view(db, job)


@router.post(
    "/generation-jobs/{job_id}/answers",
    response_model=GenerationJobView,
    status_code=202,
)
def answer_generation_questions(
    job_id: UUID,
    payload: GenerationAnswersRequest,
    account: CurrentAccount,
    db: DbSession,
) -> GenerationJobView:
    job = ensure_job_access(db, account, job_id)
    return submit_generation_answers(
        db, job, {item.question_id: item.answer.strip() for item in payload.answers}
    )


def submit_generation_answers(
    db: Session, job: GenerationJob, answers: dict[str, str]
) -> GenerationJobView:
    status = job.status.value if hasattr(job.status, "value") else str(job.status)
    if status != "awaiting_input":
        raise HTTPException(status_code=409, detail="generation_not_awaiting_input")
    input_payload = dict(job.input_payload)
    input_payload["answers"] = {**input_payload.get("answers", {}), **answers}
    job.input_payload = input_payload
    job.status = "queued"
    job.stage = "requirement.analyzed"
    job.error_code = None
    enqueue_task(db, "casepilot.agent.generate", [str(job.id)], task_id=job.id)
    db.commit()
    after_commit(
        db,
        lambda: Redis.from_url(settings.redis_url).delete(f"casepilot:generation:{job.id}:events"),
    )
    return job_view(db, job)


@router.post(
    "/generation-jobs/{job_id}/retry",
    response_model=GenerationJobView,
    status_code=202,
)
def retry_generation(
    job_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> GenerationJobView:
    job = ensure_job_access(db, account, job_id)
    status = job.status.value if hasattr(job.status, "value") else str(job.status)
    if status != "failed":
        raise HTTPException(status_code=409, detail="only_failed_generation_can_retry")
    if job.operation not in {"generate", "draft_brief"}:
        raise HTTPException(status_code=409, detail="only_generation_job_can_retry")
    conversation_id = job.input_payload.get("conversation_id")
    if conversation_id:
        from casepilot_api.conversation.access import _require_idle_conversation

        conversation = db.scalar(
            select(Conversation)
            .where(
                Conversation.id == UUID(str(conversation_id)),
            )
            .with_for_update()
        )
        if conversation is not None:
            _require_idle_conversation(db, conversation)
            operation_id = job.input_payload.get("conversation_operation_id")
            operation = (
                db.get(ConversationOperation, UUID(str(operation_id))) if operation_id else None
            )
            active_job_id = conversation.context.get("active_job_id")
            active_operation_id = conversation.context.get("active_operation_id")
            latest_brief_version = (
                db.scalar(
                    select(WorkspaceTestBrief.version)
                    .where(WorkspaceTestBrief.conversation_id == conversation.id)
                    .order_by(WorkspaceTestBrief.version.desc())
                    .limit(1)
                )
                if job.operation == "draft_brief"
                else None
            )
            if (
                (active_job_id and str(active_job_id) != str(job.id))
                or (active_operation_id and str(active_operation_id) != str(operation_id))
                or (operation and operation.related_job_id != job.id)
                or (
                    job.operation == "generate"
                    and conversation.context.get("confirmed_brief_version")
                    != job.input_payload.get("confirmed_test_brief_version")
                )
                or (
                    job.operation == "draft_brief"
                    and latest_brief_version != job.input_payload.get("current_test_brief_version")
                )
            ):
                raise HTTPException(status_code=409, detail="retry_context_mismatch")
            conversation.context = {
                **dict(conversation.context),
                "phase": "brief_drafting" if job.operation == "draft_brief" else "generating",
                "active_job_id": str(job.id),
                "active_operation_id": str(operation_id) if operation_id else None,
            }
    job.status = "queued"
    job.stage = "queued"
    job.error_code = None
    db.execute(
        update(ConversationOperation)
        .where(ConversationOperation.related_job_id == job.id)
        .values(status="queued", error_code=None, completed_at=None)
    )
    db.execute(
        update(ConversationMessage)
        .where(ConversationMessage.related_job_id == job.id)
        .values(status="running", content="", message_metadata={"retrying": True})
    )
    enqueue_task(
        db,
        "casepilot.agent.draft_brief"
        if job.operation == "draft_brief"
        else "casepilot.agent.generate",
        [str(job.id)],
        task_id=job.id,
    )
    db.commit()
    after_commit(
        db,
        lambda: Redis.from_url(settings.redis_url).delete(f"casepilot:generation:{job.id}:events"),
    )
    return job_view(db, job)


@router.post(
    "/generation-jobs/{job_id}/cancel",
    response_model=GenerationJobView,
)
def cancel_generation(
    job_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> GenerationJobView:
    job = ensure_job_access(db, account, job_id)
    status = job.status.value if hasattr(job.status, "value") else str(job.status)
    if status in {"completed", "failed", "cancelled"}:
        if status == "cancelled":
            return job_view(db, job)
        raise HTTPException(status_code=409, detail="generation_job_already_terminal")
    raw_conversation_id = job.input_payload.get("conversation_id")
    try:
        conversation_id = UUID(str(raw_conversation_id)) if raw_conversation_id else None
    except ValueError:
        raise HTTPException(409, "generation_job_conversation_changed") from None
    if conversation_id is None:
        # Older jobs can have an operation link without an embedded conversation ID.
        conversation_id = db.scalar(
            select(ConversationOperation.conversation_id)
            .where(ConversationOperation.related_job_id == job.id)
            .limit(1)
        )
    conversation = None
    if conversation_id is not None:
        conversation = db.scalar(
            select(Conversation)
            .where(Conversation.id == conversation_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if conversation is not None and (
            conversation.account_id != account.id or conversation.space_id != job.space_id
        ):
            raise HTTPException(404, "generation_job_not_found")
    cancelled_id = db.scalar(
        update(GenerationJob)
        .where(
            GenerationJob.id == job.id,
            GenerationJob.status.in_(("queued", "running", "awaiting_input")),
        )
        .values(
            status="cancelled",
            stage="cancelled",
            error_code=None,
        )
        .returning(GenerationJob.id)
    )
    if cancelled_id is None:
        db.expire(job)
        db.refresh(job)
        fresh_status = job.status.value if hasattr(job.status, "value") else str(job.status)
        if fresh_status == "cancelled":
            return job_view(db, job)
        raise HTTPException(status_code=409, detail="generation_job_already_terminal")
    db.execute(
        update(ConversationMessage)
        .where(ConversationMessage.related_job_id == job.id)
        .values(
            status="cancelled",
            content="任务已结束，未应用的结果不会写入正式用例。可继续对话或重新发起任务。",
            message_metadata=ConversationMessage.message_metadata.op("||")({"cancelled": True}),
        )
    )
    operation = db.scalar(select(ConversationOperation).where(
        ConversationOperation.related_job_id == job.id,
        ConversationOperation.conversation_id == conversation.id,
    )) if conversation is not None else None
    if operation is not None:
        operation.status = "cancelled"
        operation.completed_at = datetime.now(UTC)
        if operation.related_change_set_id:
            db.execute(
                update(CaseChangeSet)
                .where(
                    CaseChangeSet.id == operation.related_change_set_id,
                    CaseChangeSet.status.not_in(["applied", "rejected"]),
                )
                .values(status="rejected")
            )
        db.execute(
            update(ConversationOperation)
            .where(
                ConversationOperation.message_id == operation.message_id,
                ConversationOperation.sequence > operation.sequence,
                ConversationOperation.status == "queued",
            )
            .values(status="cancelled", completed_at=datetime.now(UTC))
        )
    if conversation is not None:
        context = dict(conversation.context)
        active_job = context.get("active_job_id")
        owns_workspace = str(active_job) == str(job.id) or (
            active_job is None and operation is not None
            and str(context.get("active_operation_id")) == str(operation.id)
        )
        if owns_workspace:
            restored_source = False
            phase = "brief_review" if context.get("confirmed_brief_version") else "idle"
            if operation is not None and operation.intent == "CASE_MODIFY":
                phase = (
                    "candidate_review"
                    if db.scalar(
                        select(WorkspaceCandidate.id)
                        .where(
                            WorkspaceCandidate.conversation_id == conversation.id,
                            active_candidate_scope(conversation),
                            WorkspaceCandidate.status == "candidate",
                        )
                        .limit(1)
                    )
                    else "maintenance"
                )
                source_id = dict(operation.payload).get("source_operation_id")
                if source_id:
                    source = db.get(ConversationOperation, UUID(str(source_id)))
                    if source is not None and dict(source.payload).get("task_id") == context.get(
                        "active_mutation_task_id"
                    ):
                        context["active_mutation_operation_id"] = str(source.id)
                        restored_source = True
            conversation.context = {
                **context,
                "phase": phase,
                "active_job_id": None,
                "active_operation_id": None,
            }
            if operation is not None and not restored_source:
                # A first-round cancellation has no previous draft to resume.
                # Close its task as well as its job so new writes are not blocked.
                from casepilot_api.conversation.mutations import _finish_mutation_task

                _finish_mutation_task(db, operation, discard=True)
                if not conversation.context.get("active_mutation_task_id"):
                    conversation.context = {**dict(conversation.context), "selected_targets": []}
        conversation.updated_at = max(conversation.updated_at, datetime.now(UTC))
    db.commit()

    def notify_cancelled():
        # Cancellation is already committed. Broker hints and the stream are
        # independent; neither may turn the durable receipt into an API error.
        try:
            task_client.control.revoke(str(job.id), terminate=False)
        except (OperationalError, RedisError, OSError):
            logging.getLogger(__name__).warning("generation_cancel_revoke_unavailable")
        try:
            Redis.from_url(settings.redis_url, decode_responses=True).rpush(
                f"casepilot:generation:{job.id}:events",
                json.dumps(
                    {
                        "event": "generation.cancelled",
                        "job_id": str(job.id),
                        "status": "cancelled",
                        "progress": 100,
                    },
                    ensure_ascii=False,
                ),
            )
        except (RedisError, OSError):
            logging.getLogger(__name__).warning("generation_cancel_stream_unavailable")

    after_commit(db, notify_cancelled)
    db.refresh(job)
    return job_view(db, job)


async def event_stream(job_id: UUID, start_cursor: int = 0) -> AsyncIterator[str]:
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    key = f"casepilot:generation:{job_id}:events"
    cursor = max(0, start_cursor)
    idle_cycles = 0
    while idle_cycles < 300:
        events = await asyncio.to_thread(redis_client.lrange, key, cursor, -1)
        if events:
            idle_cycles = 0
            for raw_event in events:
                cursor += 1
                event = json.loads(raw_event)
                event_name = event.pop("event")
                payload = json.dumps(event, ensure_ascii=False)
                yield f"id: {cursor}\nevent: {event_name}\ndata: {payload}\n\n"
                if event_name in {
                    "generation.awaiting_input",
                    "generation.completed",
                    "generation.failed",
                    "generation.cancelled",
                    "rewrite.completed",
                    "rewrite.failed",
                    "brief.completed",
                    "brief.failed",
                    "qa.completed",
                    "qa.failed",
                }:
                    return
        else:
            idle_cycles += 1
            yield ": keep-alive\n\n"
        await asyncio.sleep(0.25)


@router.get("/generation-jobs/{job_id}/events")
def stream_generation(
    job_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
) -> StreamingResponse:
    ensure_job_access(db, account, job_id)
    try:
        cursor = int(last_event_id or 0)
    except ValueError:
        cursor = 0
    return StreamingResponse(
        event_stream(job_id, cursor),
        media_type="text/event-stream",
    )
