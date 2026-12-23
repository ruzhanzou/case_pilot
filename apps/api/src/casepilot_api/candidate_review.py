"""Run optional reviews on frozen drafts without touching the conversation workflow."""

from datetime import UTC

from fastapi import HTTPException
from sqlalchemy import String, column, func, select, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import defer

from casepilot_api.candidate_scope import CANDIDATE_ORDER, current_candidates
from casepilot_api.generation import public_error_code
from casepilot_api.models import GenerationJob, GenerationJobStage, WorkspaceCandidate
from casepilot_api.schemas import (
    CandidateGenerationReview,
    CandidateReviewIssue,
    CandidateReviewView,
)
from casepilot_api.task_outbox import enqueue_task


def _source_jobs(conversation, job_ids):
    return select(GenerationJob).where(
        GenerationJob.id.in_(job_ids),
        GenerationJob.account_id == conversation.account_id,
        GenerationJob.space_id == conversation.space_id,
        GenerationJob.operation == "generate",
        GenerationJob.input_payload["conversation_id"].astext == str(conversation.id),
    )


def _review_available(conversation, job):
    if not job or not conversation.collection_id or job.collection_id != conversation.collection_id:
        return False
    data = job.input_payload
    return (
        job.status == "completed"
        and data.get("output_contract") == "case_batch_v2"
        and data.get("persist_cases") is False
        and data.get("runtime") != "codex_app_server"
        and not data.get("integration_generation_id")
        and bool(data.get("confirmed_plan"))
    )


def _review_jobs(conversation):
    return (
        select(GenerationJob)
        .where(
            GenerationJob.operation == "review_candidates",
            GenerationJob.account_id == conversation.account_id,
            GenerationJob.space_id == conversation.space_id,
            GenerationJob.collection_id == conversation.collection_id,
            GenerationJob.input_payload["review_conversation_id"].astext == str(conversation.id),
        )
    )


def _latest_review(conversation):
    return _review_jobs(conversation).order_by(
        GenerationJob.created_at.desc(), GenerationJob.id.desc()
    ).limit(1)


def _prior_results(db, conversation, latest):
    """Keep job progress separate from results for other current drafts."""
    current = current_candidates(conversation).with_only_columns(
        WorkspaceCandidate.id, WorkspaceCandidate.version
    ).where(WorkspaceCandidate.id.not_in([item["id"] for item in latest.candidates])).subquery()
    results = func.jsonb_array_elements(GenerationJob.output_payload["results"]).table_valued(
        column("value", JSONB)
    )
    result = results.c.value
    # Pick one result per exact saved draft before sending anything to the client.
    query = (
        _review_jobs(conversation)
        .where(GenerationJob.id != latest.id)
        .with_only_columns(result)
        .select_from(GenerationJob)
        .join(results, true())
        .join(current, (result["id"].astext == current.c.id.cast(String))
              & (result["version"].astext == current.c.version.cast(String)))
        .distinct(current.c.id)
        .order_by(current.c.id, GenerationJob.created_at.desc(), GenerationJob.id.desc())
    )
    return list(db.scalars(query))


def latest_review_view(db, conversation):
    # Strip the often large step and evidence snapshots in PostgreSQL on every poll.
    rows = func.jsonb_array_elements(GenerationJob.input_payload["candidates"]).table_valued(
        "value"
    )
    identities = select(func.jsonb_agg(rows.c.value.op("-")("snapshot"))).scalar_subquery()
    row = db.execute(
        _latest_review(conversation).with_only_columns(
            GenerationJob.id,
            GenerationJob.created_at,
            GenerationJob.status,
            GenerationJob.error_code,
            GenerationJob.output_payload,
            identities.label("candidates"),
        )
    ).one_or_none()
    if row is None:
        return None
    return _review_view(row, row.candidates, prior_results=_prior_results(db, conversation, row))


def _review_view(job, candidates, *, prior_results=()):
    results = job.output_payload.get("results", [])
    return CandidateReviewView(
        id=job.id,
        created_at=job.created_at.astimezone(UTC),
        status=job.status,
        total_count=len(candidates),
        reviewed_count=len(results),
        error_code=public_error_code(job.error_code),
        candidates=candidates,
        results=results,
        prior_results=prior_results,
    )


def queue_review(db, conversation, targets):
    """Caller locks the conversation to serialize double clicks and collection switches."""
    versions = {item.id: item.version for item in targets}
    candidates = list(
        db.scalars(
            current_candidates(conversation)
            .where(WorkspaceCandidate.id.in_(versions))
            .order_by(*CANDIDATE_ORDER)
            .with_for_update()
        )
    )
    if len(versions) != len(targets) or versions != {c.id: c.version for c in candidates}:
        raise HTTPException(409, "candidate_version_conflict")
    source_ids = {c.generation_job_id for c in candidates}
    sources = db.scalars(
        _source_jobs(conversation, source_ids).options(defer(GenerationJob.output_payload))
    )
    if source_ids != {s.id for s in sources if _review_available(conversation, s)}:
        raise HTTPException(409, "candidate_version_conflict")
    snapshots = [
        {
            "id": str(c.id),
            "version": c.version,
            "ref": c.ref,
            "generation_job_id": str(c.generation_job_id),
            "snapshot": c.snapshot,
        }
        for c in candidates
    ]
    previous = db.scalar(_latest_review(conversation))
    results = []
    if previous:
        unchanged = previous.input_payload["candidates"] == snapshots
        if previous.status in {"queued", "running"}:
            if unchanged:
                return _review_view(previous, snapshots)
            raise HTTPException(409, "candidate_review_running")
        if unchanged and previous.status in {"failed", "cancelled"}:
            results = previous.output_payload.get("results", [])
    # No active_job_id, chat message or conversation operation. Generation, edits
    # and adoption continue to use their existing independent write guards.
    job = GenerationJob(
        account_id=conversation.account_id,
        space_id=conversation.space_id,
        collection_id=conversation.collection_id,
        operation="review_candidates",
        status="queued",
        stage="queued",
        input_payload={"review_conversation_id": str(conversation.id), "candidates": snapshots},
        output_payload={"results": results},
    )
    db.add(job)
    db.flush()
    enqueue_task(db, "casepilot.agent.review_candidates", [str(job.id)], task_id=job.id)
    return _review_view(job, snapshots)


def generation_reviews(db, conversation, candidates):
    job_ids = {item.generation_job_id for item in candidates if item.generation_job_id}
    if not job_ids:
        return {}
    jobs = {job.id: job for job in db.scalars(_source_jobs(conversation, job_ids))}
    history = {}
    for job_id, _attempt, checks in db.execute(
        select(
            GenerationJobStage.generation_job_id,
            GenerationJobStage.attempt,
            GenerationJobStage.output_payload["checks"],
        )
        .where(
            GenerationJobStage.generation_job_id.in_(jobs),
            GenerationJobStage.stage == "test_case.semantics_checked",
            GenerationJobStage.status == "completed",
        )
        .order_by(GenerationJobStage.created_at, GenerationJobStage.attempt)
    ):
        unreadable = not isinstance(checks, list)
        for check in checks if isinstance(checks, list) else []:
            if not isinstance(check, dict):
                unreadable = True
                continue
            risks = check.get("assertion_risks", [])
            if not isinstance(risks, list):
                unreadable = True
                continue
            for risk in risks:
                if isinstance(risk, str) and risk.strip():
                    history.setdefault(job_id, []).append(
                        {
                            "code": "prior_assertion_risk",
                            "severity": "warning",
                            "message": "此前候选检查曾报告，重生成不代表已独立消除该风险：" + risk,
                        }
                    )
                elif not isinstance(risk, str):
                    unreadable = True
        if unreadable:
            history.setdefault(job_id, []).append(
                {
                    "code": "prior_review_record_unreadable",
                    "severity": "unknown",
                    "message": (
                        "部分历史检查记录格式不完整，不能据此认定风险已消除，请人工复核原始资料。"
                    ),
                }
            )
    result = {}
    for job_id in job_ids:
        job = jobs.get(job_id)
        output = job.output_payload if job and isinstance(job.output_payload, dict) else {}
        quality = output.get("quality")
        quality = quality if isinstance(quality, dict) else {}
        issues = []
        raw_issues = quality.get("issues", [])
        malformed = not isinstance(raw_issues, list)
        for issue in raw_issues if isinstance(raw_issues, list) else []:
            if not isinstance(issue, dict) or not isinstance(issue.get("message"), str):
                malformed = True
                continue
            issues.append(
                CandidateReviewIssue(
                    code=issue.get("code") if isinstance(issue.get("code"), str) else "unknown",
                    message=issue["message"],
                    object_id=issue.get("object_id")
                    if isinstance(issue.get("object_id"), str)
                    else None,
                    severity=issue.get("severity")
                    if isinstance(issue.get("severity"), str)
                    else "unknown",
                )
            )
        if malformed:
            issues.append(
                CandidateReviewIssue(
                    code="review_record_incomplete",
                    severity="unknown",
                    message="部分生成复核记录格式不完整，不能视为已复核，请检查原始资料。",
                )
            )
        grounding = quality.get("grounding_status")
        result[str(job_id)] = CandidateGenerationReview(
            generation_job_id=job_id,
            ai_review_available=_review_available(conversation, job),
            status="pending_manual" if quality and not malformed else "not_assessed",
            structural_passed=(
                quality.get("structural_passed")
                if type(quality.get("structural_passed")) is bool
                else None
            ),
            grounding_status=(
                grounding
                if isinstance(grounding, str) and grounding in {"unverified", "model_reviewed"}
                else "unknown"
            ),
            issues=[
                CandidateReviewIssue.model_validate(note)
                for note in merge_generation_notes(
                    [issue.model_dump(mode="json") for issue in issues],
                    history.get(job_id),
                )
            ],
        )
    return result


def merge_generation_notes(*groups):
    """Retain historical notes; an equal current note cannot weaken an old error."""
    merged = {}
    severity_rank = {"error": 3, "warning": 2, "unknown": 1, "info": 0}
    for group in groups:
        for raw in group if isinstance(group, list) else []:
            if not isinstance(raw, dict) or not isinstance(raw.get("message"), str):
                continue
            note = {
                key: raw[key]
                for key in ("code", "message", "object_id", "severity")
                if isinstance(raw.get(key), str)
                or key == "object_id"
                and raw.get(key) is None
                and key in raw
            }
            identity = (note.get("code"), note.get("object_id"), note["message"])
            old = merged.get(identity)
            if old is None or severity_rank.get(note.get("severity"), 1) > severity_rank.get(
                old.get("severity"), 1
            ):
                merged[identity] = note
    return list(merged.values())
