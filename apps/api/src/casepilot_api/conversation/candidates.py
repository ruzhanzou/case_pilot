"""Candidate editing, AI review and atomic adoption of confirmed revisions."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import ValidationError
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount
from casepilot_api.candidate_scope import (
    CANDIDATE_ORDER,
    active_candidate_scope,
    current_brief_scope,
    current_candidates,
    latest_candidate_ids,
)
from casepilot_api.case_management import case_to_view, create_test_case_record, ensure_collection
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.intents import CANDIDATE_EDIT_FIELDS, CHANGE_FIELDS
from casepilot_api.conversation.mutations import (
    _assert_workbench_selection,
    _capture_workbench_approval,
    _finish_mutation_task,
    _workbench_operation_binding_matches,
)
from casepilot_api.conversation.runtime import DbSession
from casepilot_api.conversation.views import _candidate_view, _operation_scope_stale
from casepilot_api.models import (
    CaseChangeSet,
    CollectionCaseMembership,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    TestCase,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.planning_links import link_committed_candidate, reusable_current_case
from casepilot_api.schemas import (
    SOURCE_REF_EXCERPT_MAX_LENGTH,
    CandidateReviewRequest,
    CandidateReviewView,
    TestCaseCreate,
    TestCaseView,
    WorkspaceCandidateCommitRequest,
    WorkspaceCandidateInclusionUpdate,
    WorkspaceCandidateUpdate,
    WorkspaceCandidateView,
)

router = APIRouter()


@router.post("/conversations/{conversation_id}/candidate-reviews", status_code=202)
def start_candidate_review(
    conversation_id: UUID, payload: CandidateReviewRequest, account: CurrentAccount, db: DbSession
) -> CandidateReviewView:
    from casepilot_api.candidate_review import queue_review

    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    if conversation.collection_id is None:
        raise HTTPException(409, "conversation_collection_required")
    ensure_collection(db, account, conversation.collection_id)
    view = queue_review(db, conversation, payload.candidates)
    db.commit()
    return view


@router.get("/conversations/{conversation_id}/candidate-reviews/latest")
def get_latest_candidate_review(
    conversation_id: UUID, account: CurrentAccount, db: DbSession
) -> CandidateReviewView | None:
    from casepilot_api.candidate_review import latest_review_view

    conversation = _ensure_conversation(db, account.id, conversation_id)
    if conversation.collection_id is None:
        return None
    ensure_collection(db, account, conversation.collection_id)
    return latest_review_view(db, conversation)


def _candidate_source_refs(snapshot: dict) -> Any:
    """Bound excerpt previews without changing the stored candidate evidence."""
    refs = snapshot.get("source_refs", [])
    if not isinstance(refs, list):
        return refs  # Let the case schema reject malformed references.
    return [
        {**ref, "excerpt": ref["excerpt"][:SOURCE_REF_EXCERPT_MAX_LENGTH]}
        if isinstance(ref, dict) and isinstance(ref.get("excerpt"), str)
        else ref
        for ref in refs
    ]


def _edited_candidate_snapshot(candidate: WorkspaceCandidate, changes: dict) -> dict:
    """Keep the generation binding even when an editor or proposal sends a partial snapshot."""
    original = candidate.snapshot
    snapshot = {**original, **{key: changes[key] for key in CHANGE_FIELDS if key in changes}}
    has_evidence = "step_evidence_ids" in original or getattr(candidate, "ref", "").startswith(
        "codex-"
    )
    if has_evidence:
        from casepilot_api.codex_draft_revision import aligned_step_evidence

        snapshot["step_evidence_ids"] = aligned_step_evidence(original, snapshot["steps"])
    if has_evidence or original.get("test_point_ids"):
        # A planning reference may identify a pinned asset being reused at commit.
        snapshot["source_refs"] = _candidate_source_refs(original)
    return snapshot


@router.patch("/workspaces/{conversation_id}/candidates/inclusion", status_code=204)
def set_candidate_inclusion(
    conversation_id: UUID,
    payload: WorkspaceCandidateInclusionUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    """Set the adoption checkboxes for an explicit set of current drafts atomically."""
    conversation = _ensure_conversation(db, account.id, conversation_id)
    _require_idle_conversation(db, conversation)
    if conversation.collection_id != payload.expected_collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    ensure_collection(db, account, payload.expected_collection_id)
    versions = payload.candidate_versions
    rows = list(
        db.scalars(
            current_candidates(conversation)
            .where(WorkspaceCandidate.id.in_(list(versions)))
            .order_by(*CANDIDATE_ORDER)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    if len(rows) != len(versions) or any(row.version != versions[row.id] for row in rows):
        raise HTTPException(409, "candidate_version_conflict")
    now = datetime.now(UTC)
    for row in rows:
        if row.included != payload.included:
            row.included = payload.included
            row.updated_at = conversation.updated_at = now
    db.commit()
    return Response(status_code=204)


@router.patch("/workspace-candidates/{candidate_id}", response_model=WorkspaceCandidateView)
def update_workspace_candidate(
    candidate_id: UUID, payload: WorkspaceCandidateUpdate, account: CurrentAccount, db: DbSession
) -> WorkspaceCandidateView:
    conversation_id = db.scalar(
        select(WorkspaceCandidate.conversation_id).where(WorkspaceCandidate.id == candidate_id)
    )
    if conversation_id is None:
        raise HTTPException(status_code=404, detail="workspace_candidate_not_found")
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    candidate = db.scalar(
        select(WorkspaceCandidate)
        .where(
            WorkspaceCandidate.id == candidate_id,
            WorkspaceCandidate.id.in_(latest_candidate_ids(conversation)),
            current_brief_scope(),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if candidate is None:
        raise HTTPException(status_code=409, detail="candidate_source_job_changed")
    if candidate.status != "candidate":
        raise HTTPException(status_code=409, detail="workspace_candidate_not_editable")
    if candidate.version != payload.base_version:
        raise HTTPException(status_code=409, detail="candidate_changed")
    if payload.snapshot is not None:
        snapshot = candidate.snapshot
        changes = {
            key: value for key, value in payload.snapshot.items() if key in CANDIDATE_EDIT_FIELDS
        }
        try:
            validated = TestCaseCreate.model_validate(
                {
                    **{key: snapshot[key] for key in CANDIDATE_EDIT_FIELDS if key in snapshot},
                    **changes,
                    "source": snapshot.get("source", "CasePilot 工作区候选"),
                    "source_refs": _candidate_source_refs(snapshot),
                }
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail="invalid_workspace_candidate") from error
        normalized = validated.model_dump(mode="json")
        candidate.revisions = [
            *(getattr(candidate, "revisions", None) or []),
            {"version": candidate.version, "snapshot": candidate.snapshot},
        ]
        candidate.snapshot = _edited_candidate_snapshot(
            candidate,
            {**{key: normalized[key] for key in changes}, "source_refs": normalized["source_refs"]},
        )
        candidate.version += 1
        from casepilot_api.workbench_selection import refresh_selection_after_candidate_edit

        refresh_selection_after_candidate_edit(conversation, candidate)
    if payload.included is not None:
        candidate.included = payload.included
    candidate.updated_at = datetime.now(UTC)
    conversation.updated_at = candidate.updated_at
    db.commit()
    db.refresh(candidate)
    return _candidate_view(candidate)


def _same_confirmed_generation_branch(
    db: Session,
    account: Any,
    conversation: Conversation,
    operation: ConversationOperation,
    job: GenerationJob,
) -> bool:
    """A second partial generation moves related_job_id but keeps untouched candidates."""
    if operation.intent != "CASE_GENERATE" or not operation.related_job_id:
        return False
    latest = db.get(GenerationJob, operation.related_job_id)
    version = job.input_payload.get("confirmed_test_brief_version")
    if latest is None or type(version) is not int or version < 1:
        return False
    for source in (job, latest):
        data = source.input_payload
        if (
            source.operation != "generate"
            or source.status != "completed"
            or source.account_id != account.id
            or source.space_id != conversation.space_id
            or source.collection_id != conversation.collection_id
            or data.get("runtime") == "codex_app_server"
            or data.get("conversation_id") != str(conversation.id)
            or data.get("conversation_operation_id") != str(operation.id)
            or data.get("confirmed_test_brief_version") != version
        ):
            return False
    # Confirm provenance through server-owned records, not just the job payload.
    brief = db.scalar(
        select(WorkspaceTestBrief.id).where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.source_operation_id == operation.id,
            WorkspaceTestBrief.version == version,
            WorkspaceTestBrief.status == "confirmed",
        )
    )
    if brief is None:
        return False
    messages = db.scalars(
        select(ConversationMessage).where(
            ConversationMessage.conversation_id == conversation.id,
            ConversationMessage.role == "assistant",
            ConversationMessage.related_job_id.in_([job.id, latest.id]),
        )
    )
    confirmations = {
        (message.related_job_id, str(message.id))
        for message in messages
        if message.message_metadata.get("brief_operation") == "confirm"
        and message.message_metadata.get("brief_version") == version
    }
    return all(
        (source.id, source.input_payload.get("assistant_message_id")) in confirmations
        for source in (job, latest)
    )


@router.post("/workspaces/{conversation_id}/candidates/commit", response_model=list[TestCaseView])
def commit_workspace_candidates(
    conversation_id: UUID,
    payload: WorkspaceCandidateCommitRequest,
    account: CurrentAccount,
    db: DbSession,
) -> list[TestCaseView]:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    _assert_workbench_selection(db, conversation, account=account, explicit_adoption=True)
    _require_idle_conversation(db, conversation)
    if conversation.collection_id is None:
        raise HTTPException(status_code=409, detail="conversation_collection_required")
    from casepilot_api.codex_workflow import adoption_replay, record_step
    from casepilot_api.workbench_selection import selection_state

    scoped = payload.expected_collection_id is not None
    if scoped and conversation.collection_id != payload.expected_collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    replay = adoption_replay(db, conversation, payload)
    if replay is not None:
        return replay
    query = select(WorkspaceCandidate).where(
        WorkspaceCandidate.conversation_id == conversation.id,
        WorkspaceCandidate.status == "candidate",
        WorkspaceCandidate.included.is_(True),
        WorkspaceCandidate.id.in_(payload.candidate_ids),
        WorkspaceCandidate.id.in_(latest_candidate_ids(conversation)),
    )
    candidates = list(db.scalars(query.order_by(*CANDIDATE_ORDER).with_for_update()))
    expected_versions = payload.candidate_versions
    missing = set(expected_versions) - {item.id for item in candidates}
    if missing and db.scalar(
        select(WorkspaceCandidate.id)
        .where(
            WorkspaceCandidate.conversation_id == conversation.id,
            WorkspaceCandidate.id.in_(missing),
            ~active_candidate_scope(conversation),
        )
        .limit(1)
    ):
        raise HTTPException(409, "candidate_source_job_changed")
    conflicts = missing | {c.id for c in candidates if c.version != expected_versions[c.id]}
    if conflicts:
        raise HTTPException(
            409,
            {
                "code": "candidate_version_conflict",
                "candidate_ids": [str(key) for key in payload.candidate_ids if key in conflicts],
            }
            if scoped
            else "candidate_version_conflict",
        )
    # Every candidate keeps its own producing job's material authority. Validating
    # only the currently active operation would let a mixed batch hide stale jobs.
    from casepilot_api.collection_references import assert_reference_binding
    from casepilot_api.workbench_skills import assert_bindings

    codex_batch = False
    jobs_by_operation: dict[UUID, set[UUID]] = {}
    for job_id in sorted({c.generation_job_id for c in candidates if c.generation_job_id}, key=str):
        job = db.scalar(
            select(GenerationJob)
            .where(GenerationJob.id == job_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if job is None or job.space_id != conversation.space_id:
            raise HTTPException(409, "candidate_source_job_changed")
        original = dict(job.input_payload)
        if job.collection_id is not None and job.collection_id != conversation.collection_id:
            raise HTTPException(409, "candidate_source_job_changed")
        if original.get("runtime") == "codex_app_server" and (
            job.collection_id != conversation.collection_id
            or original.get("conversation_id") != str(conversation.id)
        ):
            raise HTTPException(409, "candidate_source_job_changed")
        if original.get("runtime") == "codex_app_server":
            codex_batch = True
            if job.account_id != account.id:
                raise HTTPException(409, "candidate_version_conflict")
        if original.get("reference_binding") and (
            job.account_id != account.id or original.get("conversation_id") != str(conversation.id)
        ):
            raise HTTPException(409, "candidate_source_job_changed")
        if ("codex_evidence_spans" in original or original.get("codex_image_evidence")) and (
            original.get("runtime") != "codex_app_server" or not original.get("reference_binding")
        ):
            raise HTTPException(409, "candidate_source_job_changed")
        from casepilot_api.design_evidence import validate_adoption

        validate_adoption(
            db,
            account,
            conversation,
            original,
            [c for c in candidates if c.generation_job_id == job_id],
            scoped,
        )
        operation_id = original.get("conversation_operation_id")
        if operation_id:
            operation = db.get(ConversationOperation, UUID(str(operation_id)))
            if (
                operation is None
                or operation.conversation_id != conversation.id
                or (
                    operation.related_job_id != job.id
                    and not _same_confirmed_generation_branch(
                        db, account, conversation, operation, job
                    )
                )
            ):
                raise HTTPException(409, "candidate_source_operation_changed")
            jobs_by_operation.setdefault(operation.id, set()).add(job.id)
            assert_bindings(dict(operation.payload).get("skill_bindings"))
            assert_reference_binding(
                db, account, conversation, dict(operation.payload).get("reference_binding")
            )
    from casepilot_api.candidate_review import generation_reviews

    review_states = generation_reviews(db, conversation, candidates)
    selected_refs = {candidate.ref for candidate in candidates}
    pending_changes = db.execute(
        select(CaseChangeSet, ConversationOperation)
        .outerjoin(
            ConversationOperation, ConversationOperation.related_change_set_id == CaseChangeSet.id
        )
        .where(CaseChangeSet.conversation_id == conversation.id, CaseChangeSet.status == "ready")
    )
    if any(
        item.get("target_type") == "candidate"
        and item.get("ref") in selected_refs
        and item.get("status") not in {"applied", "rejected"}
        for change, operation in pending_changes
        if operation is None or not _operation_scope_stale(conversation, operation)
        for item in change.items
    ):
        raise HTTPException(status_code=409, detail="candidate_changes_need_review")
    position = db.scalar(
        select(func.max(CollectionCaseMembership.position)).where(
            CollectionCaseMembership.collection_id == conversation.collection_id
        )
    )
    position = (position if position is not None else -1) + 1
    collection = ensure_collection(db, account, conversation.collection_id)
    # Validate the entire selection before creating records or changing statuses.
    validated_candidates: list[TestCaseCreate] = []
    for candidate in candidates:
        snapshot = dict(candidate.snapshot)
        try:
            validated = TestCaseCreate.model_validate(
                {
                    "case_key": f"CP-{uuid4().hex[:8].upper()}",
                    "title": snapshot.get("title") or candidate.ref,
                    "module": snapshot.get("module", ""),
                    "priority": snapshot.get("priority", "P1"),
                    "case_type": snapshot.get("case_type", "功能"),
                    "tags": snapshot.get("tags", []),
                    "preconditions": snapshot.get("preconditions", []),
                    "steps": snapshot.get("steps", []),
                    "source": "CasePilot 工作区候选",
                    "source_refs": _candidate_source_refs(snapshot),
                }
            )
        except ValidationError as error:
            raise HTTPException(status_code=422, detail="invalid_workspace_candidate") from error
        validated_candidates.append(validated)
    approval_bindings = {
        job_id: _capture_workbench_approval(db, conversation, "candidates", job_id, str(job_id))
        for job_id in {item.generation_job_id for item in candidates}
        if job_id
    }
    created: list[TestCase] = []
    link_context: dict = {}
    reuse_context: dict = {}
    linked_count = 0
    for index, (candidate, validated) in enumerate(
        zip(candidates, validated_candidates, strict=True)
    ):
        test_case = reusable_current_case(db, conversation, candidate, reuse_context)
        if test_case is not None:
            linked_count += 1
        else:
            test_case = create_test_case_record(
                db,
                collection=collection,
                payload=validated,
                account=account,
                case_key=f"CP-{uuid4().hex[:8].upper()}",
                position=position + index,
            )
        link_committed_candidate(db, conversation, candidate, test_case, link_context)
        candidate.adoption = {
            "version": candidate.version,
            "test_case_id": str(test_case.id),
            "revision_id": str(test_case.current_revision_id),
            "batch_id": str(candidate.generation_job_id),
            "ref": candidate.ref,
        }
        candidate.status = "incorporated"
        created.append(test_case)
    db.flush()
    remaining = list(
        db.scalars(
            select(WorkspaceCandidate).where(
                WorkspaceCandidate.conversation_id == conversation.id,
                WorkspaceCandidate.status.in_(["candidate", "generating"]),
                WorkspaceCandidate.id.in_(latest_candidate_ids(conversation)),
                current_brief_scope(),
            )
        )
    )
    generation_job_ids = {item.generation_job_id for item in candidates}
    pending_job_ids = {item.generation_job_id for item in remaining}
    pending_operation_ids = (
        set(
            db.scalars(
                select(GenerationJob.input_payload["conversation_operation_id"].astext).where(
                    GenerationJob.id.in_(pending_job_ids),
                    GenerationJob.input_payload["conversation_id"].astext == str(conversation.id),
                )
            )
        )
        if pending_job_ids
        else set()
    )
    generation_operations = list(
        db.scalars(
            select(ConversationOperation)
            .where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent == "CASE_GENERATE",
                or_(
                    ConversationOperation.related_job_id.in_(generation_job_ids),
                    ConversationOperation.id.in_(jobs_by_operation.keys()),
                ),
            )
            .order_by(ConversationOperation.created_at.desc())
        )
    )
    source_generation = next(iter(generation_operations), None)
    current_source = next(
        (
            operation
            for operation in generation_operations
            if _workbench_operation_binding_matches(conversation, operation)
        ),
        None,
    )
    conversation.context = {
        **dict(conversation.context),
        "phase": "candidate_review"
        if any(item.status == "candidate" for item in remaining)
        else "maintenance",
        "active_job_id": None,
        "active_operation_id": None,
    }
    for operation in generation_operations:
        pending = (
            operation.related_job_id in pending_job_ids
            or str(operation.id) in pending_operation_ids
        )
        source_jobs = jobs_by_operation.get(operation.id, set())
        job_pairs = [
            (item, case)
            for item, case in zip(candidates, created, strict=True)
            if item.generation_job_id == operation.related_job_id
            or item.generation_job_id in source_jobs
        ]
        operation.status = "awaiting_confirmation" if pending else "completed"
        operation.result = {
            **dict(operation.result),
            "candidate_ids": list(
                dict.fromkeys(
                    [
                        *dict(operation.result).get("candidate_ids", []),
                        *[str(item.id) for item, _ in job_pairs],
                    ]
                )
            ),
            "test_case_ids": [
                *dict(operation.result).get("test_case_ids", []),
                *[str(case.id) for _, case in job_pairs],
            ],
        }
        operation.completed_at = None if pending else datetime.now(UTC)
        if not _workbench_operation_binding_matches(conversation, operation):
            # A user can adopt a parked batch after returning to its collection.
            # That does not reauthorize later actions from its earlier turn.
            db.execute(
                update(ConversationOperation)
                .where(
                    ConversationOperation.message_id == operation.message_id,
                    ConversationOperation.sequence > operation.sequence,
                    ConversationOperation.status == "queued",
                )
                .values(status="cancelled", completed_at=datetime.now(UTC))
            )
            if not pending and conversation.context.get("active_mutation_operation_id") == str(
                operation.id
            ):
                # Close only this review. Older proposals in the task retain
                # their original approval state and cannot be resumed.
                operation.result = {**operation.result, "task_closed": True}
                conversation.context = {
                    **conversation.context,
                    "active_mutation_task_id": None,
                    "active_mutation_operation_id": None,
                }
        elif not pending and not remaining:
            _finish_mutation_task(db, operation)
    if dict(conversation.context).get("workbench_selection") and current_source is not None:
        from casepilot_api.workbench_selection import refresh_selection_after_apply

        refresh_selection_after_apply(
            db,
            account,
            conversation,
            current_source,
            [],
            removed_refs=[f"candidate:{item.ref}" for item in candidates],
        )
    elif dict(conversation.context).get("workbench_selection"):
        from casepilot_api.workbench_selection import remove_discarded_candidate_selection

        # A fresh adoption is authorized by the current exact candidates and
        # job evidence; clear their live pins without touching an old plan.
        conversation.context = remove_discarded_candidate_selection(
            conversation, dict(conversation.context), {item.ref for item in candidates}
        )
    from casepilot_api.workbench_continuation import record_approval

    db.flush()
    for generation_job_id in sorted((value for value in generation_job_ids if value), key=str):
        pending_for_job = db.scalar(
            select(WorkspaceCandidate.id)
            .where(
                WorkspaceCandidate.conversation_id == conversation.id,
                WorkspaceCandidate.generation_job_id == generation_job_id,
                WorkspaceCandidate.status.in_(["candidate", "generating"]),
            )
            .limit(1)
        )
        record_approval(
            db,
            conversation,
            "candidates",
            generation_job_id,
            str(generation_job_id),
            complete=pending_for_job is None,
            preapproval_binding=approval_bindings[generation_job_id],
            removed_refs=[
                f"candidate:{item.ref}"
                for item in candidates
                if item.generation_job_id == generation_job_id
            ],
            adopted_sources={
                f"candidate:{item.ref}": {
                    "ref": f"asset:{case.id}",
                    "version": str(case.current_revision_id),
                }
                for item, case in zip(candidates, created, strict=True)
                if item.generation_job_id == generation_job_id
                and approval_bindings[generation_job_id] is not None
            },
        )
    adopted = [
        {
            "candidate_id": str(row.id),
            "version": row.version,
            "case_id": str(case.id),
            "revision_id": str(case.current_revision_id),
            "title": row.snapshot.get("title") or row.ref,
        }
        for row, case in zip(candidates, created, strict=True)
    ]
    if codex_batch:
        record_step(
            conversation,
            "adopt",
            count=len(created),
            adopted=adopted,
            adopted_selection_version=(selection_state(conversation) or {}).get("version"),
        )
    conversation.updated_at = datetime.now(UTC)
    db.add(
        ConversationMessage(
            conversation_id=conversation.id,
            role="assistant",
            content=f"已采纳 {len(created)} 条候选用例（关联已有 {linked_count} 条，新"
            f"建 {len(created) - linked_count} 条），剩余 "
            f"{len(remaining)} 条待审阅。"
            + (
                "当前任务继续，您可以继续修改或放弃剩余建议。"
                if remaining
                else "当前任务已结束，可以发起新任务。"
            )
            + (
                "采纳仅保存用例，不代表业务预期或覆盖已独立认证；未核事项仍需人工复核。"
                if review_states
                else ""
            ),
            intent="CASE_GENERATE",
            intent_confidence=1.0,
            status="completed",
            target_case_ids=[str(item.id) for item in created],
            citations=[],
            message_metadata={
                "action": "candidates_committed",
                "collection_id": str(conversation.collection_id),
                "adopted": adopted,
                "generation_review_states": {
                    job_id: {"status": review.status, "independent_quality_verified": False}
                    for job_id, review in review_states.items()
                },
                "operation_id": str(source_generation.id) if source_generation else None,
            },
        )
    )
    db.commit()
    for test_case in created:
        db.refresh(test_case)
    return [TestCaseView.model_validate(case_to_view(db, test_case)) for test_case in created]
