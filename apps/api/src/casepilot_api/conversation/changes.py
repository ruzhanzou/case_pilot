"""Review, apply, reject and cancel proposed changes."""

import copy
import re
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount
from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.case_management import cases_to_views, normalize_tags, write_audit
from casepilot_api.conversation.access import _ensure_conversation
from casepilot_api.conversation.candidates import _edited_candidate_snapshot
from casepilot_api.conversation.intents import CHANGE_FIELDS
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.mutations import (
    _assert_canonical_write_items,
    _assert_workbench_selection,
    _capture_workbench_approval,
    _discard_generation_drafts,
    _finish_mutation_task,
    _open_mutation_operation,
)
from casepilot_api.conversation.runtime import DbSession
from casepilot_api.conversation.views import (
    _change_set_view,
    _operation_scope_stale,
    _operation_view,
)
from casepilot_api.models import (
    CandidateRevision,
    CaseChangeSet,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    TestCase,
    TestCaseRevision,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.schemas import (
    CaseChangeSetApplyView,
    CaseChangeSetView,
    ChangeSetApplyRequest,
    ConversationOperationView,
)

router = APIRouter()


def _record_workbench_change_review(
    db,
    conversation,
    change_set,
    reviewed_version,
    *,
    complete=True,
    rejected=False,
    preapproval_binding=None,
    approved_updates=None,
    removed_refs=None,
):
    from casepilot_api.models import WorkbenchRun
    from casepilot_api.workbench_artifact_version import change_set_version
    from casepilot_api.workbench_continuation import record_approval

    event = record_approval(
        db,
        conversation,
        "change_set",
        change_set.id,
        reviewed_version,
        complete=complete,
        rejected=rejected,
        preapproval_binding=preapproval_binding,
        approved_updates=approved_updates,
        removed_refs=removed_refs,
    )
    if event is not None and not complete and not rejected:
        # The exact reviewed version authorized this partial write. Future review
        # must bind to the newly persisted artifact version, not the stale one.
        db.flush()
        run = db.get(WorkbenchRun, event.run_id)
        run.checkpoint = {
            **dict(run.checkpoint),
            "waiting_artifact_version": change_set_version(change_set),
        }
    return event


def _cancel_operation_workbench_runs(db, conversation, operation):
    from casepilot_api.models import WorkbenchRun
    from casepilot_api.workbench_continuation import TERMINAL, cancel_run

    runs = db.scalars(
        select(WorkbenchRun)
        .where(
            WorkbenchRun.conversation_id == conversation.id, WorkbenchRun.status.not_in(TERMINAL)
        )
        .with_for_update()
    )
    for run in runs:
        checkpoint = dict(run.checkpoint)
        matches = str(checkpoint.get("waiting_operation_id")) == str(operation.id)
        if operation.related_job_id:
            matches = matches or str(checkpoint.get("waiting_job_id")) == str(
                operation.related_job_id
            )
            matches = matches or (
                checkpoint.get("waiting_artifact_kind") == "candidates"
                and str(checkpoint.get("waiting_artifact_id")) == str(operation.related_job_id)
            )
        if operation.related_change_set_id:
            matches = matches or (
                checkpoint.get("waiting_artifact_kind") == "change_set"
                and str(checkpoint.get("waiting_artifact_id"))
                == str(operation.related_change_set_id)
            )
        if matches:
            cancel_run(db, run.id)


@router.post(
    "/conversation-operations/{operation_id}/cancel", response_model=ConversationOperationView
)
def cancel_conversation_operation(
    operation_id: UUID, account: CurrentAccount, db: DbSession
) -> ConversationOperationView:
    conversation_id = db.scalar(
        select(ConversationOperation.conversation_id).where(
            ConversationOperation.id == operation_id
        )
    )
    if conversation_id is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    conversation = _ensure_conversation(db, account.id, conversation_id)
    # Match candidate adoption and change-set apply: lock the owner row first.
    # The operation is read authoritatively only after taking that lock.
    db.refresh(conversation, with_for_update=True)
    operation = db.scalar(
        select(ConversationOperation)
        .where(
            ConversationOperation.id == operation_id,
            ConversationOperation.conversation_id == conversation.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if operation is None:
        raise HTTPException(status_code=404, detail="conversation_operation_not_found")
    is_open_task = str(dict(conversation.context).get("active_mutation_task_id")) == str(
        dict(operation.payload).get("task_id", operation.id)
    )
    if operation.status in {"completed", "skipped", "cancelled"} and not is_open_task:
        return _operation_view(operation)
    if not operation.status.startswith("awaiting_") and not (
        is_open_task and operation.status in {"completed", "failed"}
    ):
        raise HTTPException(status_code=409, detail="conversation_operation_not_cancellable")
    _cancel_operation_workbench_runs(db, conversation, operation)
    if operation.related_change_set_id:
        change_set = db.get(CaseChangeSet, operation.related_change_set_id)
        if change_set is not None and change_set.status == "ready":
            reject_change_set(change_set.id, account, db)
            _finish_mutation_task(db, operation, discard=True)
            db.commit()
            db.refresh(operation)
            return _operation_view(operation)
    if operation.intent == "CASE_GENERATE" and operation.status == "awaiting_confirmation":
        if operation.related_job_id:
            conversation.context = _discard_generation_drafts(
                db, conversation, dict(conversation.context), [operation.related_job_id]
            )
        db.execute(
            update(WorkspaceTestBrief)
            .where(
                WorkspaceTestBrief.source_operation_id == operation.id,
                WorkspaceTestBrief.status.in_(["draft", "confirmed"]),
            )
            .values(status="superseded")
        )
        operation.result = {**dict(operation.result), "discarded": True}
        conversation = db.get(Conversation, operation.conversation_id)
        if conversation and str(dict(conversation.context).get("active_operation_id")) == str(
            operation.id
        ):
            conversation.context = {
                **dict(conversation.context),
                "active_operation_id": None,
                "active_job_id": None,
            }
        db.add(
            _new_assistant_message(
                operation.conversation_id,
                content="已放弃本次生成方案，候选结果保留在任务历史中。",
                intent=operation.intent,
                confidence=1.0,
                status="completed",
                target_case_ids=[],
                metadata={"operation_id": str(operation.id), "action": "rejected"},
            )
        )
    else:
        db.add(
            _new_assistant_message(
                operation.conversation_id,
                content="任务已结束，可继续对话或发起新任务。",
                intent=operation.intent,
                confidence=1.0,
                status="completed",
                target_case_ids=[],
                metadata={"operation_id": str(operation.id), "action": "cancelled"},
            )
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
    _finish_mutation_task(db, operation, discard=True)
    operation.status = "cancelled"
    operation.completed_at = datetime.now(UTC)
    db.commit()
    db.refresh(operation)
    return _operation_view(operation)


def _ensure_change_set(db: Session, account_id: UUID, change_set_id: UUID) -> CaseChangeSet:
    change_set = db.get(CaseChangeSet, change_set_id)
    if change_set is None:
        raise HTTPException(status_code=404, detail="change_set_not_found")
    _ensure_conversation(db, account_id, change_set.conversation_id)
    return change_set


def _merge_change_fields(item: dict, accepted: set[str]) -> dict:
    merged = copy.deepcopy(item["base_snapshot"])
    proposed = item["proposed_snapshot"]
    for field in accepted:
        if field in CHANGE_FIELDS and field in proposed:
            merged[field] = copy.deepcopy(proposed[field])
            continue
        step_match = re.fullmatch(r"steps\[(\d+)\]\.(action|expected)", field)
        if step_match:
            index = int(step_match.group(1))
            part = step_match.group(2)
            if index < len(merged.get("steps", [])) and index < len(proposed.get("steps", [])):
                merged["steps"][index][part] = proposed["steps"][index][part]
            continue
        setup_match = re.fullmatch(r"preconditions\[(\d+)\]", field)
        if setup_match:
            index = int(setup_match.group(1))
            if index < len(merged.get("preconditions", [])) and index < len(
                proposed.get("preconditions", [])
            ):
                merged["preconditions"][index] = proposed["preconditions"][index]
    return merged


@router.get("/case-change-sets/{change_set_id}", response_model=CaseChangeSetView)
def get_change_set(
    change_set_id: UUID, account: CurrentAccount, db: DbSession
) -> CaseChangeSetView:
    change_set = _ensure_change_set(db, account.id, change_set_id)
    view = _change_set_view(change_set)
    if view.status in {"generating", "ready", "no_changes"}:
        operation = db.scalar(
            select(ConversationOperation).where(
                ConversationOperation.related_change_set_id == change_set.id
            )
        )
        if operation is not None:
            conversation = _ensure_conversation(db, account.id, change_set.conversation_id)
            if _operation_scope_stale(conversation, operation):
                return view.model_copy(update={"status": "superseded"})
    return view


def _reject_pending_revisions(db: DbSession, change_set: CaseChangeSet) -> None:
    # A generating preview can reference pending siblings still owned by the
    # previous ready change set. Ownership transfers on successful completion.
    if change_set.status != "ready":
        return
    ids = [UUID(value) for item in change_set.items if (value := item.get("candidate_revision_id"))]
    if ids:
        db.execute(
            update(CandidateRevision)
            .where(CandidateRevision.id.in_(ids), CandidateRevision.status == "pending")
            .values(status="rejected")
        )


def _mark_change_set_conflict(db: DbSession, change_set: CaseChangeSet) -> None:
    _reject_pending_revisions(db, change_set)
    change_set.status = "conflict"
    operation = db.scalar(
        select(ConversationOperation).where(
            ConversationOperation.related_change_set_id == change_set.id
        )
    )
    if operation is not None:
        operation.status = "failed"
        operation.completed_at = datetime.now(UTC)
        operation.result = {**dict(operation.result), "change_set_status": "conflict"}
    db.commit()


@router.post("/case-change-sets/{change_set_id}/apply", response_model=CaseChangeSetApplyView)
def apply_change_set(
    change_set_id: UUID, payload: ChangeSetApplyRequest, account: CurrentAccount, db: DbSession
) -> CaseChangeSetApplyView:
    change_set = _ensure_change_set(db, account.id, change_set_id)
    bound_conversation = _ensure_conversation(db, account.id, change_set.conversation_id)
    db.refresh(bound_conversation, with_for_update=True)
    db.refresh(change_set, with_for_update=True)
    from casepilot_api.workbench_artifact_version import change_set_version

    reviewed_version = change_set_version(change_set)
    if change_set.status in {"applied", "rejected"}:
        return CaseChangeSetApplyView(change_set=_change_set_view(change_set))
    from casepilot_api.collection_references import assert_reference_binding

    assert_reference_binding(
        db, account, bound_conversation, getattr(change_set, "reference_binding", None)
    )
    from casepilot_api.workbench_skills import assert_bindings

    bound_operation = db.scalar(
        select(ConversationOperation).where(
            ConversationOperation.related_change_set_id == change_set.id
        )
    )
    if bound_operation is not None:
        from casepilot_api.workbench_selection import assert_selection_binding

        assert_selection_binding(bound_conversation, bound_operation)
        assert_bindings(dict(bound_operation.payload).get("skill_bindings"))

    def capture_review(deferred_refs=()):
        binding = _capture_workbench_approval(
            db, bound_conversation, "change_set", change_set.id, reviewed_version,
            deferred_refs=deferred_refs,
        )
        if bound_conversation.context.get("workbench_selection"):
            _assert_workbench_selection(
                db, bound_conversation, bound_operation,
                account=account, deferred_refs=deferred_refs,
            )
        return binding

    pending_incomplete = [
        item
        for item in change_set.items
        if item.get("status") not in {"applied", "rejected"}
        and item.get("quality", {}).get("passed") is False
    ]
    if change_set.status == "no_changes":
        approval_binding = capture_review()
        if pending_incomplete:
            raise HTTPException(status_code=409, detail="change_item_needs_completion")
        operation = db.scalar(
            select(ConversationOperation).where(
                ConversationOperation.related_change_set_id == change_set.id
            )
        )
        change_set.status = "applied"
        change_set.applied_at = datetime.now(UTC)
        generation_task = (
            operation is not None and dict(operation.payload).get("task_intent") == "CASE_GENERATE"
        )
        if operation is not None:
            operation.status = "completed"
            if not generation_task:
                _finish_mutation_task(db, operation)
        summary = "已采纳当前结果，无需修改用例。" + (
            "请继续在工作区审阅并纳入候选用例。" if generation_task else "当前任务已结束。"
        )
        db.add(
            _new_assistant_message(
                change_set.conversation_id,
                content=summary,
                intent="CASE_MODIFY",
                confidence=1.0,
                status="completed",
                target_case_ids=[],
                metadata={
                    "change_set_id": str(change_set.id),
                    "operation_id": str(operation.id) if operation else None,
                    "action": "applied",
                },
            )
        )
        _record_workbench_change_review(
            db,
            bound_conversation,
            change_set,
            reviewed_version,
            preapproval_binding=approval_binding,
        )
        db.commit()
        return CaseChangeSetApplyView(change_set=_change_set_view(change_set))
    if change_set.status != "ready":
        raise HTTPException(status_code=409, detail="change_set_not_ready")

    if payload.review_refs is not None and (
        not payload.review_refs
        or not set(payload.review_refs) <= {item["ref"] for item in change_set.items}
    ):
        raise HTTPException(status_code=422, detail="invalid_review_refs")

    # A successful comparison with no diff is informational, including when a
    # legacy client submits every ref. Failed comparisons still require a decision.
    def pending_decision(item: dict) -> bool:
        return item.get("status") not in {"applied", "rejected"} and (
            bool(item.get("field_diff")) or (item.get("quality") or {}).get("passed") is False
        )

    review_items = [
        item
        for item in change_set.items
        if pending_decision(item)
        and (payload.review_refs is None or item["ref"] in payload.review_refs)
    ]
    if not review_items:
        return CaseChangeSetApplyView(change_set=_change_set_view(change_set))
    incomplete_accepts = [
        item["ref"]
        for item in review_items
        if item.get("quality", {}).get("passed") is False
        and (
            item["ref"] not in payload.accepted_fields
            or bool(
                set(payload.accepted_fields[item["ref"]])
                & {diff["field"] for diff in item.get("field_diff", [])}
            )
        )
    ]
    if incomplete_accepts:
        raise HTTPException(status_code=409, detail="change_item_needs_completion")
    reviewing = {item["ref"] for item in review_items}
    write_items = [
        item
        for item in review_items
        if set(
            payload.accepted_fields.get(
                item["ref"], [diff["field"] for diff in item.get("field_diff", [])]
            )
        )
        & {diff["field"] for diff in item.get("field_diff", [])}
    ]
    # Validate only actual writes: rejecting an out-of-scope item is safe, and
    # partial approval of an authorized subset must not apply carried siblings.
    _assert_canonical_write_items(bound_conversation, write_items)

    # Derive scope from the locked proposal, never from unchecked client refs.
    # Preserve all other dependencies (e.g. reference assets outside the diff).
    def source_ref(item):
        return f"{'asset' if item['target_type'] == 'formal' else 'candidate'}:{item['ref']}"

    affected = {source_ref(item) for item in write_items}
    deferred = (
        {source_ref(item) for item in change_set.items} - affected
        if payload.review_refs is not None else set()
    )
    approval_binding = capture_review(deferred)

    def write_conflict(detail):
        # An explicit multi-item review can still retry a subset or discard a
        # stale suggestion. Do not reject every pending revision on a late race.
        if payload.review_refs is None or len(change_set.items) == 1:
            _mark_change_set_conflict(db, change_set)
        raise HTTPException(status_code=409, detail=detail)

    formal_items = [item for item in write_items if item["target_type"] == "formal"]
    formal_ids = {UUID(item["test_case_id"]) for item in formal_items}
    # Lock the complete write set in stable order. A stale row still aborts
    # the entire decision, and deferred or rejected siblings stay unlocked.
    locked_cases = {
        case.id: case for case in db.scalars(
            select(TestCase).where(TestCase.id.in_(formal_ids)).order_by(TestCase.id)
            .with_for_update().execution_options(populate_existing=True)
        )
    } if formal_ids else {}
    formal_cases: dict[str, TestCase] = {}
    for item in formal_items:
        test_case = locked_cases.get(UUID(item["test_case_id"]))
        if (
            test_case is None
            or test_case.deleted_at is not None
            or str(test_case.current_revision_id) != item["base_revision_id"]
        ):
            write_conflict("revision_conflict")
        formal_cases[item["ref"]] = test_case

    candidate_cases: dict[str, WorkspaceCandidate] = {}
    for item in write_items:
        if item["target_type"] != "candidate":
            continue
        candidate = db.scalar(
            select(WorkspaceCandidate)
            .where(
                WorkspaceCandidate.conversation_id == change_set.conversation_id,
                WorkspaceCandidate.ref == item["ref"],
                active_candidate_scope(bound_conversation),
                WorkspaceCandidate.status == "candidate",
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if candidate is None or candidate.version != int(item.get("base_version", 1)):
            write_conflict("candidate_changed")
        candidate_cases[item["ref"]] = candidate

    editing = [formal_cases[item["ref"]] for item in formal_items
               if item.get("operation") != "delete"]
    current_revisions = {
        rev.id: rev for rev in db.scalars(select(TestCaseRevision).where(
            TestCaseRevision.id.in_([case.current_revision_id for case in editing])
        ))
    } if editing else {}
    # Rollbacks can point at an older revision, so allocate from the maximum.
    latest_numbers = dict(db.execute(
        select(TestCaseRevision.test_case_id, func.max(TestCaseRevision.revision_number))
        .where(TestCaseRevision.test_case_id.in_([case.id for case in editing]))
        .group_by(TestCaseRevision.test_case_id)
    ).all()) if editing else {}
    proposal_ids = {
        UUID(item["candidate_revision_id"]) for item in change_set.items
        if item["ref"] in reviewing and item.get("candidate_revision_id")
    }
    proposals = {
        rev.id: rev for rev in db.scalars(select(CandidateRevision).where(
            CandidateRevision.id.in_(proposal_ids)
        ))
    } if proposal_ids else {}
    new_revisions: list[TestCaseRevision] = []
    created_cases: list[TestCase] = []
    candidate_snapshots: list[dict] = []
    updated_items: list[dict] = []
    for item in change_set.items:
        if item["ref"] not in reviewing:
            updated_items.append(item)
            continue
        if item["ref"] in payload.accepted_fields:
            accepted = set(payload.accepted_fields[item["ref"]])
        else:
            accepted = {str(diff["field"]) for diff in item.get("field_diff", [])}
        accepted &= {str(diff["field"]) for diff in item.get("field_diff", [])}
        if not accepted:
            updated_items.append({**item, "status": "rejected"})
            if item.get("candidate_revision_id"):
                candidate_revision = proposals.get(UUID(item["candidate_revision_id"]))
                if candidate_revision is not None and candidate_revision.status == "pending":
                    candidate_revision.status = "rejected"
            continue
        if item.get("operation") == "delete" and item["target_type"] == "candidate":
            candidate = candidate_cases[item["ref"]]
            candidate.revisions = [
                *(getattr(candidate, "revisions", None) or []),
                {"version": candidate.version, "snapshot": candidate.snapshot},
            ]
            candidate.status = "discarded"
            candidate.version += 1
            candidate.updated_at = datetime.now(UTC)
            updated_items.append({**item, "status": "applied", "accepted_fields": ["delete"]})
            continue
        if item.get("operation") == "delete":
            test_case = formal_cases[item["ref"]]
            confirmed = "delete" in accepted
            if confirmed:
                test_case.deleted_at = datetime.now(UTC)
                write_audit(
                    db,
                    space_id=test_case.space_id,
                    actor_id=account.id,
                    action="test_case.deleted",
                    resource_type="test_case",
                    resource_id=test_case.id,
                    payload={"change_set_id": str(change_set.id), "soft_delete": True},
                )
            updated_items.append({**item, "status": "applied" if confirmed else "rejected"})
            continue
        merged = _merge_change_fields(item, accepted)

        if item["target_type"] == "candidate":
            candidate = candidate_cases[item["ref"]]
            merged = _edited_candidate_snapshot(candidate, merged)
            candidate.revisions = [
                *(getattr(candidate, "revisions", None) or []),
                {"version": candidate.version, "snapshot": candidate.snapshot},
            ]
            candidate.snapshot = merged
            candidate.version += 1
            candidate.updated_at = datetime.now(UTC)
            candidate_snapshots.append(
                {"ref": item["ref"], "version": candidate.version, "snapshot": merged}
            )
        else:
            test_case = formal_cases[item["ref"]]
            current_revision = current_revisions.get(test_case.current_revision_id)
            if current_revision is None:
                raise HTTPException(status_code=409, detail="test_case_revision_not_found")
            latest_number = latest_numbers[test_case.id]
            revision = TestCaseRevision(
                id=uuid4(),
                test_case_id=test_case.id,
                revision_number=latest_number + 1,
                title=str(merged["title"]).strip(),
                description=current_revision.description or "",
                module=str(merged.get("module", "")).strip(),
                priority=str(merged.get("priority", "P1")),
                case_type=str(merged.get("case_type", "功能")).strip(),
                tags=normalize_tags(list(merged.get("tags", []))),
                preconditions=[
                    str(value).strip()
                    for value in merged.get("preconditions", [])
                    if str(value).strip()
                ],
                steps=[
                    {
                        "id": str(step.get("id") or uuid4()),
                        "action": str(step["action"]).strip(),
                        "expected": str(step["expected"]).strip(),
                    }
                    for step in merged.get("steps", [])
                ],
                source_refs=list(merged.get("source_refs", [])),
                execution_level=current_revision.execution_level,
                test_domains=list(current_revision.test_domains),
                automation_type=current_revision.automation_type,
                automation_cases=list(current_revision.automation_cases),
            )
            new_revisions.append(revision)
            candidate_id = item.get("candidate_revision_id")
            if candidate_id:
                candidate = proposals.get(UUID(candidate_id))
                if candidate is not None:
                    candidate.status = "applied"
                    candidate.proposed_snapshot = merged
            write_audit(
                db,
                space_id=test_case.space_id,
                actor_id=account.id,
                action="candidate_revision.applied",
                resource_type="test_case",
                resource_id=test_case.id,
                payload={
                    "change_set_id": str(change_set.id),
                    "revision_id": str(revision.id),
                    "accepted_fields": sorted(accepted),
                },
            )
            created_cases.append(test_case)
        updated_items.append(
            {
                **item,
                "status": "applied",
                "applied_snapshot": merged,
                "accepted_fields": sorted(accepted),
            }
        )

    if new_revisions:
        db.add_all(new_revisions)
        db.flush()
        for test_case, revision in zip(created_cases, new_revisions, strict=True):
            test_case.current_revision_id = revision.id
    change_set.items = updated_items
    pending_count = sum(pending_decision(item) for item in updated_items)
    has_applied = any(item.get("status") == "applied" for item in updated_items)
    change_set.status = "ready" if pending_count else "applied" if has_applied else "rejected"
    change_set.applied_at = datetime.now(UTC) if not pending_count and has_applied else None
    operation = db.scalar(
        select(ConversationOperation).where(
            ConversationOperation.related_change_set_id == change_set.id
        )
    )
    if operation is not None:
        operation.status = "awaiting_confirmation" if pending_count else "completed"
        operation.result = {
            **dict(operation.result),
            "change_set_id": str(change_set.id),
            "scope_versions": {
                **dict(operation.result.get("scope_versions", {})),
                **{str(case.id): str(case.current_revision_id) for case in created_cases},
            },
            "updated_refs": [
                str(item["ref"]) for item in updated_items if item.get("status") == "applied"
            ],
        }
        operation.completed_at = None if pending_count else datetime.now(UTC)
        if (
            not pending_count
            and dict(getattr(operation, "payload", {}) or {}).get("task_intent") != "CASE_GENERATE"
        ):
            _finish_mutation_task(db, operation)
    deleted_count = sum(
        item.get("operation") == "delete"
        and item.get("status") == "applied"
        and item["target_type"] == "formal"
        for item in updated_items
    )
    discarded_refs = {
        item["ref"]
        for item in updated_items
        if item.get("operation") == "delete"
        and item.get("status") == "applied"
        and item["target_type"] == "candidate"
    }
    deleted_ids = {
        str(item["test_case_id"])
        for item in updated_items
        if item.get("operation") == "delete"
        and item.get("status") == "applied"
        and item["target_type"] == "formal"
    }
    if deleted_ids or discarded_refs:
        conversation = db.get(Conversation, change_set.conversation_id)
        if conversation is not None:
            context = dict(conversation.context)
            kept_targets = []
            for selection in context.get("selected_targets", []):
                target = dict(selection.get("target", {}))
                target["case_ids"] = [
                    value for value in target.get("case_ids", []) if value not in deleted_ids
                ]
                target["candidate_refs"] = [
                    value
                    for value in target.get("candidate_refs", [])
                    if value not in discarded_refs
                ]
                if (
                    target.get("kind") != "case"
                    or target["case_ids"]
                    or target.get("candidate_refs")
                ):
                    kept_targets.append({**selection, "target": target})
            context["selected_targets"] = kept_targets
            if context.get("selected_case_id") in deleted_ids | discarded_refs:
                context["selected_case_id"] = ""
            conversation.context = context
            if discarded_refs:
                db.flush()
                generation_task = _open_mutation_operation(db, conversation)
                if generation_task is not None and generation_task.intent == "CASE_GENERATE":
                    remaining_candidates = db.scalar(
                        select(WorkspaceCandidate.id)
                        .where(
                            WorkspaceCandidate.conversation_id == conversation.id,
                            active_candidate_scope(conversation),
                            WorkspaceCandidate.status.in_({"candidate", "generating"}),
                        )
                        .limit(1)
                    )
                    if remaining_candidates is None:
                        _finish_mutation_task(db, generation_task)
                        conversation.context = {
                            **dict(conversation.context),
                            "phase": "maintenance",
                        }
    has_deletions = any(item.get("operation") == "delete" for item in updated_items)
    result_message = (
        f"已确认软删除 {deleted_count} 条正式用例，丢弃 "
        f"{len(discarded_refs)} 条候选，剩余 {pending_count} 条待审"
        f"阅。"
        if has_deletions
        else (
            f"已采纳 {sum(item.get('status') == 'applied' for item in updated_items)} 条用例变更，"
            f"已丢弃 {sum(item.get('status') == 'rejected' for item in updated_items)} 条建议，"
            f"剩余 {pending_count} 条待审阅。"
        )
    )
    db.add(
        ConversationMessage(
            conversation_id=change_set.conversation_id,
            role="assistant",
            content=result_message,
            intent=operation.intent if operation is not None else "CASE_MODIFY",
            intent_confidence=1.0,
            status="awaiting_confirmation" if pending_count else "completed",
            target_case_ids=[str(item["ref"]) for item in updated_items],
            citations=[],
            message_metadata={
                "change_set_id": str(change_set.id),
                "action": "partially_reviewed" if pending_count else change_set.status,
                "operation_id": str(operation.id) if operation else None,
            },
        )
    )
    if operation is not None and dict(bound_conversation.context).get("workbench_selection"):
        from casepilot_api.workbench_selection import refresh_selection_after_apply

        removed = [f"asset:{value}" for value in deleted_ids]
        removed += [f"candidate:{value}" for value in discarded_refs]
        db.flush()  # Preserve pending revision writes before authoritative source reload.
        refresh_selection_after_apply(db, account, bound_conversation, operation, affected, removed)
    _record_workbench_change_review(
        db,
        bound_conversation,
        change_set,
        reviewed_version,
        complete=not pending_count,
        rejected=not pending_count and not has_applied,
        preapproval_binding=approval_binding,
        approved_updates={
            **{f"asset:{case.id}": str(case.current_revision_id) for case in created_cases},
            **{f"candidate:{item['ref']}": str(item["version"]) for item in candidate_snapshots},
        },
        removed_refs=[
            "{}:{}".format(
                ("asset" if item["target_type"] == "formal" else "candidate"), item["ref"]
            )
            for item in write_items
            if item.get("operation") == "delete"
        ],
    )
    db.commit()
    return CaseChangeSetApplyView(
        change_set=_change_set_view(change_set),
        test_cases=cases_to_views(db, created_cases),
        candidate_snapshots=candidate_snapshots,
    )


@router.post("/case-change-sets/{change_set_id}/reject", response_model=CaseChangeSetView)
def reject_change_set(
    change_set_id: UUID, account: CurrentAccount, db: DbSession
) -> CaseChangeSetView:
    change_set = _ensure_change_set(db, account.id, change_set_id)
    from casepilot_api.workbench_artifact_version import change_set_version

    conversation = _ensure_conversation(db, account.id, change_set.conversation_id)
    db.refresh(conversation, with_for_update=True)
    db.refresh(change_set, with_for_update=True)
    reviewed_version = change_set_version(change_set)
    if change_set.status == "ready" and any(
        item.get("status") == "applied" for item in change_set.items
    ):
        refs = [
            item["ref"]
            for item in change_set.items
            if item.get("status") not in {"applied", "rejected"}
        ]
        return apply_change_set(
            change_set_id,
            ChangeSetApplyRequest(accepted_fields={ref: [] for ref in refs}, review_refs=refs),
            account,
            db,
        ).change_set
    if change_set.status in {"generating", "ready", "no_changes"}:
        approval_binding = _capture_workbench_approval(
            db, conversation, "change_set", change_set.id, reviewed_version
        )
        _reject_pending_revisions(db, change_set)
        change_set.status = "rejected"
        operation = db.scalar(
            select(ConversationOperation).where(
                ConversationOperation.related_change_set_id == change_set.id
            )
        )
        stopped_followers = 0
        if operation is not None:
            operation.status = "cancelled"
            operation.completed_at = datetime.now(UTC)
            _finish_mutation_task(db, operation, discard=True)
            stopped_followers = db.execute(
                update(ConversationOperation)
                .where(
                    ConversationOperation.message_id == operation.message_id,
                    ConversationOperation.sequence > operation.sequence,
                    ConversationOperation.status == "queued",
                )
                .values(status="cancelled", completed_at=datetime.now(UTC))
            ).rowcount
        db.add(
            ConversationMessage(
                conversation_id=change_set.conversation_id,
                role="assistant",
                content="已拒绝本次修改，原用例内容保持不变。"
                + (
                    "同一请求中尚未执行的后续任务已停止，如需继续请重新发起。"
                    if stopped_followers
                    else ""
                ),
                intent=operation.intent if operation is not None else "CASE_MODIFY",
                intent_confidence=1.0,
                status="completed",
                target_case_ids=[str(item["ref"]) for item in change_set.items],
                citations=[],
                message_metadata={
                    "change_set_id": str(change_set.id),
                    "action": "rejected",
                    "operation_id": str(operation.id) if operation else None,
                },
            )
        )
        conversation = _ensure_conversation(db, account.id, change_set.conversation_id)
        _record_workbench_change_review(
            db,
            conversation,
            change_set,
            reviewed_version,
            rejected=True,
            preapproval_binding=approval_binding,
        )
        db.commit()
        db.refresh(change_set)
    return _change_set_view(change_set)
