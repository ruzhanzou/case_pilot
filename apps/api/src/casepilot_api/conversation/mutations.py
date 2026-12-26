"""Versioned mutation bindings, rewrite history and task cleanup."""

import copy
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select, update

from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.conversation.intents import ANALYSIS_INTENTS
from casepilot_api.conversation.views import _independent_candidate_review
from casepilot_api.models import (
    CaseChangeSet,
    Conversation,
    ConversationOperation,
    WorkspaceCandidate,
)
from casepilot_api.schemas import ConversationTarget


def _workbench_operation_binding_matches(conversation, operation):
    state = dict(conversation.context).get("workbench_selection")
    if not state:
        return True
    payload = dict(operation.payload or {})
    return payload.get("selection_version", 0) == state["version"] and payload.get(
        "destination_collection_id"
    ) == (str(conversation.collection_id) if conversation.collection_id else None)


def _canonical_change_identity(item):
    """Change refs are typed; a formal item's display ref cannot alias another ID."""
    kind, ref = item.get("target_type"), item.get("ref")
    if kind == "formal":
        try:
            identifier = str(UUID(str(item["test_case_id"])))
            if str(UUID(str(ref))) != identifier:
                raise ValueError("mismatched formal identity")
        except (ValueError, TypeError, KeyError) as error:
            raise HTTPException(409, "workbench_selection_target_conflict") from error
        return f"asset:{identifier}", str(item.get("base_revision_id", ""))
    if kind == "candidate" and isinstance(ref, str) and ref:
        return f"candidate:{ref}", str(item.get("base_version", ""))
    raise HTTPException(409, "workbench_selection_target_conflict")


def _assert_canonical_write_items(conversation, items):
    state = dict(conversation.context).get("workbench_selection")
    if not state:
        return  # Existing non-workbench review contracts remain unchanged.
    allowed = {item["ref"]: item for item in state.get("items", [])}
    for item in items:
        ref, version = _canonical_change_identity(item)
        source = allowed.get(ref)
        expected_kind = "asset" if item["target_type"] == "formal" else "candidate"
        if source is None or source.get("kind") != expected_kind:
            raise HTTPException(409, "workbench_selection_target_conflict")
        if version != str(source.get("version", "")):
            raise HTTPException(409, "workbench_source_changed")


def _open_mutation_operation(db, conversation, exclude_id=None):
    context = dict(conversation.context)
    if "active_mutation_task_id" in context:
        operation_id = context.get("active_mutation_operation_id")
        if not operation_id or str(operation_id) == str(exclude_id):
            return None
        operation = db.get(ConversationOperation, UUID(str(operation_id)))
        return (
            operation
            if operation and _workbench_operation_binding_matches(conversation, operation)
            else None
        )
    # Restore older conversations that predate explicit task lifecycles.
    pending = list(
        db.scalars(
            select(ConversationOperation)
            .where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent.in_({"CASE_MODIFY", "CASE_GENERATE"}),
                ConversationOperation.status == "awaiting_confirmation",
                ConversationOperation.id != exclude_id,
            )
            .order_by(ConversationOperation.created_at.desc())
        )
    )
    return next(
        (item for item in pending if _workbench_operation_binding_matches(conversation, item)), None
    )


def _rewrite_proposal_source(db, source):
    """Skip unsuccessful rounds without losing the last reviewable proposal."""
    seen = set()
    while source is not None and source.id not in seen:
        seen.add(source.id)
        change_id = getattr(source, "related_change_set_id", None)
        if change_id:
            change = db.get(CaseChangeSet, change_id)
            if change is not None and change.status == "superseded":
                successor_id = dict(source.result).get("superseded_by")
                if successor_id:
                    successor = db.scalar(
                        select(ConversationOperation).where(
                            ConversationOperation.conversation_id == source.conversation_id,
                            ConversationOperation.related_change_set_id == UUID(successor_id),
                        )
                    )
                    if successor is not None:
                        source = successor
                        continue
            # Applied/discarded/conflicting proposals are boundaries, not drafts
            # to resurrect. Only failed attempts may fall back to their parent.
            if change is not None and change.status != "failed":
                return source
        # Generation/query results are valid target sources without a change set.
        result = dict(getattr(source, "result", {}) or {})
        if any(
            result.get(key)
            for key in ("candidate_ids", "workspace_candidate_ids", "test_case_ids", "query_cases")
        ):
            return source
        parent_id = dict(source.payload).get("source_operation_id")
        if not parent_id:
            return source
        parent = db.get(ConversationOperation, UUID(str(parent_id)))
        if parent is None or parent.conversation_id != source.conversation_id:
            return source
        source = parent
    return source


def _brief_belongs_to_generation_task(brief, source, operation) -> bool:
    if source is None:
        # Manually authored draft briefs remain editable before generation.
        return brief.source_operation_id is None and brief.status == "draft"
    source_task = str(dict(source.payload).get("task_id") or source.id)
    current_task = str(dict(operation.payload).get("task_id") or operation.id)
    return source_task == current_task


def _link_rewrite_round(db, conversation, operation, payload, original_instruction=None):
    """A mutation task stays open until a review action closes it."""
    if operation is None or operation.intent not in {"CASE_MODIFY", "CASE_GENERATE"}:
        return payload
    if dict(conversation.context).get("workbench_selection") and payload.source_operation_id:
        explicit_source = db.get(ConversationOperation, payload.source_operation_id)
        if (
            explicit_source is None
            or explicit_source.conversation_id != conversation.id
            or not _workbench_operation_binding_matches(conversation, explicit_source)
        ):
            # A historic explicit source is evidence, not authority to restore
            # an earlier selection/task. The new canonical request starts anew.
            payload = payload.model_copy(update={"source_operation_id": None})
    if not dict(operation.payload).get("task_id"):
        source = _open_mutation_operation(db, conversation, operation.id)
        operation.payload = {
            **dict(operation.payload),
            "task_id": str(dict(source.payload).get("task_id") or source.id)
            if source
            else str(operation.id),
            "task_intent": dict(source.payload).get("task_intent", source.intent)
            if source
            else operation.intent,
            "task_revision": int(dict(source.payload).get("task_revision", 1)) + 1 if source else 1,
            "source_operation_id": str(source.id) if source else None,
            **(
                {"preparation_mode": "canonical_draft_compute"}
                if source
                and dict(source.payload).get("preparation_mode") == "canonical_draft_compute"
                else {}
            ),
            "asset_reference_sources": dict(operation.payload).get(
                "asset_reference_sources",
                dict(source.payload).get("asset_reference_sources", []) if source else [],
            ),
            "asset_reference_target_scope": dict(operation.payload).get(
                "asset_reference_target_scope",
                dict(source.payload).get("asset_reference_target_scope") if source else None,
            ),
        }
        if source is None and payload.source_operation_id:
            evidence = db.get(ConversationOperation, payload.source_operation_id)
            if (
                evidence is not None
                and evidence.conversation_id == conversation.id
                and evidence.intent in ANALYSIS_INTENTS | {"CASE_QUERY"}
            ):
                operation.payload = {
                    **dict(operation.payload),
                    "source_operation_id": str(evidence.id),
                }
    conversation.context = {
        **dict(conversation.context),
        "active_mutation_task_id": operation.payload["task_id"],
        "active_mutation_operation_id": str(operation.id),
    }
    source_id = dict(operation.payload).get("source_operation_id")
    if source_id:
        updates = {"source_operation_id": UUID(source_id)}
        if operation.intent == "CASE_MODIFY" and not (
            payload.targets or payload.target_case_ids or payload.target_candidate_snapshots
        ):
            source = _rewrite_proposal_source(db, db.get(ConversationOperation, UUID(source_id)))
            updates["targets"] = [
                ConversationTarget(
                    kind="previous_result",
                    source_operation_id=source.id if source else UUID(source_id),
                )
            ]
        payload = payload.model_copy(update=updates)
    return payload


def _discard_generation_drafts(db, conversation, context, job_ids):
    """Discard only drafts explicitly owned by these generation jobs."""
    discarded_refs = set(
        db.scalars(
            update(WorkspaceCandidate)
            .where(
                WorkspaceCandidate.conversation_id == conversation.id,
                WorkspaceCandidate.generation_job_id.in_(job_ids),
                WorkspaceCandidate.status == "candidate",
            )
            .values(status="excluded")
            .returning(WorkspaceCandidate.ref)
        )
    )
    selection = context.get("workbench_selection")
    if discarded_refs and selection:
        from casepilot_api.workbench_selection import remove_discarded_candidate_selection

        context = remove_discarded_candidate_selection(conversation, context, discarded_refs)
    if context.get("phase") == "candidate_review":
        pending = db.scalar(
            select(WorkspaceCandidate.id)
            .where(
                WorkspaceCandidate.conversation_id == conversation.id,
                active_candidate_scope(conversation),
                WorkspaceCandidate.status == "candidate",
            )
            .limit(1)
        )
        context["phase"] = "candidate_review" if pending else "maintenance"
    return context


def _finish_mutation_task(db, operation, *, discard=False):
    payload = getattr(operation, "payload", None)
    if not isinstance(payload, dict) or not payload.get("task_id"):
        return
    conversation = db.get(Conversation, operation.conversation_id)
    if conversation is None:
        return
    operation.result = {**dict(operation.result), "task_closed": True}
    if str(dict(conversation.context).get("active_mutation_task_id")) != payload["task_id"]:
        return
    context = {
        **dict(conversation.context),
        "active_mutation_task_id": None,
        "active_mutation_operation_id": None,
    }
    db.execute(
        update(ConversationOperation)
        .where(
            ConversationOperation.conversation_id == conversation.id,
            ConversationOperation.payload["task_id"].astext == payload["task_id"],
            ConversationOperation.id != operation.id,
            ConversationOperation.status.like("awaiting_%"),
        )
        .values(status="cancelled" if discard else "completed", completed_at=datetime.now(UTC))
    )
    if discard:
        task_messages = select(ConversationOperation.message_id).where(
            ConversationOperation.conversation_id == conversation.id,
            ConversationOperation.payload["task_id"].astext == payload["task_id"],
        )
        db.execute(
            update(ConversationOperation)
            .where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.message_id.in_(task_messages),
                ConversationOperation.status == "queued",
            )
            .values(status="cancelled", completed_at=datetime.now(UTC))
        )
    if discard and payload.get("task_intent") == "CASE_GENERATE":
        jobs = select(ConversationOperation.related_job_id).where(
            ConversationOperation.conversation_id == conversation.id,
            ConversationOperation.payload["task_id"].astext == payload["task_id"],
            ConversationOperation.intent == "CASE_GENERATE",
            ConversationOperation.related_job_id.is_not(None),
        )
        context = _discard_generation_drafts(db, conversation, context, jobs)
        active_id = context.get("active_operation_id")
        if active_id:
            active_operation = db.get(ConversationOperation, UUID(str(active_id)))
            if active_operation and active_operation.payload.get("task_id") == payload["task_id"]:
                context.update(active_operation_id=None, active_job_id=None)
    conversation.context = context


def _assert_workbench_selection(
    db, conversation, operation=None, *, account=None, explicit_adoption=False, deferred_refs=()
):
    db.refresh(conversation, with_for_update=True)
    if operation is not None and account is not None:
        from casepilot_api.workbench_skills import assert_bindings

        assert_bindings(dict(operation.payload).get("skill_bindings"))
        from casepilot_api.collection_references import assert_reference_binding

        assert_reference_binding(
            db, account, conversation, dict(operation.payload).get("reference_binding")
        )
    if not dict(conversation.context).get("workbench_selection"):
        return
    from casepilot_api.workbench_selection import _resolve_sources, assert_selection_binding

    if operation is None:
        operation_id = dict(conversation.context).get("active_mutation_operation_id")
        operation = db.get(ConversationOperation, UUID(str(operation_id))) if operation_id else None
        if explicit_adoption and (
            operation is None or _independent_candidate_review(db, conversation, operation)
        ):
            # The commit endpoint validates every supplied ID/version, originating
            # job and review before writing. Rewrite pins are not the adoption list.
            return
    if account is not None:
        items = conversation.context["workbench_selection"].get("items", [])
        _resolve_sources(
            db, account, conversation, [item for item in items if item["ref"] not in deferred_refs]
        )
    if operation is not None:
        assert_selection_binding(conversation, operation)


def _operation_prepared_request(operation, user_message) -> dict:
    """Resume the server's validated tool request, never rewrite the user's goal."""
    prepared = dict(operation.payload or {}).get("prepared_request") if operation else None
    if isinstance(prepared, dict):
        return copy.deepcopy(prepared)
    if user_message is None:
        return {}
    return copy.deepcopy(dict(user_message.message_metadata or {}).get("request", {}))


def _capture_workbench_approval(db, conversation, kind, artifact_id, version, *, deferred_refs=()):
    from casepilot_api.workbench_continuation import capture_approval_binding

    return capture_approval_binding(
        db, conversation, kind, artifact_id, version, deferred_refs=deferred_refs
    )
