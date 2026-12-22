"""Token-scoped draft generation. Formal writes remain in the review workflow."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from casepilot_api.generation import (
    DbSession,
    create_generation_job,
    job_view,
    submit_generation_answers,
)
from casepilot_api.models import CaseCollection, GenerationJob
from casepilot_api.open_access import GenerationAccess
from casepilot_api.schemas import GenerationJobView, GenerationStartRequest

router = APIRouter(prefix="/api/open/v1", tags=["open-generation"])

InputText = Annotated[str, Field(min_length=1, max_length=8000, pattern=r"^[^\x00]+$")]
QuestionId = Annotated[str, Field(min_length=1, max_length=120)]


class OpenGenerationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    collection_id: UUID
    prompt: InputText


class OpenGenerationAnswers(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    answers: dict[QuestionId, InputText] = Field(min_length=1, max_length=30)


class DraftJobView(BaseModel):
    """Expose the draft and its blocking questions without internal model and stage logs."""

    model_config = ConfigDict(from_attributes=True)
    id: UUID
    space_id: UUID
    status: str
    stage: str
    progress: int
    error_code: str | None
    questions: list[dict]
    test_cases: list[dict]


def _open_job(
    db: DbSession, access: GenerationAccess, job_id: UUID, *, lock: bool = False
) -> GenerationJob:
    # The binding is server-generated and stored in the same transaction as
    # the outbox message. A UI job or a sibling token never has this scope.
    query = (
        select(GenerationJob)
        .join(CaseCollection, CaseCollection.id == GenerationJob.collection_id)
        .where(
            GenerationJob.id == job_id,
            GenerationJob.operation == "generate",
            GenerationJob.space_id == access.space_id,
            GenerationJob.account_id == access.account.id,
            GenerationJob.input_payload["open_access_token_id"].astext == str(access.token_id),
            CaseCollection.space_id == access.space_id,
            CaseCollection.deleted_at.is_(None),
        )
    )
    if lock:
        query = query.with_for_update(of=GenerationJob)
    job = db.scalar(query)
    if job is None:
        raise HTTPException(status_code=404, detail="generation_job_not_found")
    return job


@router.post("/generation-jobs", status_code=202, response_model=DraftJobView)
def start_draft_generation(
    payload: OpenGenerationRequest, access: GenerationAccess, db: DbSession
) -> GenerationJobView:
    """Queue drafts from a prompt. No knowledge sources, attachments or formal writes."""
    return create_generation_job(
        GenerationStartRequest(
            collection_id=payload.collection_id,
            prompt=payload.prompt,
            use_space_knowledge=False,
        ),
        access.account,
        db,
        space_id=access.space_id,
        access_token_id=access.token_id,
    )


@router.get("/generation-jobs/{job_id}", response_model=DraftJobView)
def read_draft_generation(
    job_id: UUID, access: GenerationAccess, db: DbSession
) -> GenerationJobView:
    """Poll a job created with this token. Read test_cases after completion."""
    return job_view(db, _open_job(db, access, job_id))


@router.post("/generation-jobs/{job_id}/answers", status_code=202, response_model=DraftJobView)
def answer_draft_generation(
    job_id: UUID, payload: OpenGenerationAnswers, access: GenerationAccess, db: DbSession
) -> GenerationJobView:
    """Resume an awaiting_input job with answers keyed by the returned question IDs."""
    job = _open_job(db, access, job_id, lock=True)
    if job.status == "awaiting_input":
        pending = {
            item["id"]
            for item in job.output_payload.get("requirement", {}).get("open_questions", [])
            if item.get("blocking")
        }
        if not payload.answers.keys() <= pending:
            raise HTTPException(status_code=422, detail="unknown_generation_question")
    return submit_generation_answers(db, job, payload.answers)
