"""Confirm an explicit selection of reuse assets."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from casepilot_api.auth import CurrentAccount
from casepilot_api.case_management import ensure_collection, write_audit
from casepilot_api.conversation import runtime
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.actions import _start_action
from casepilot_api.conversation.jobs import _validate_reuse_source
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.mutations import (
    _assert_workbench_selection,
    _capture_workbench_approval,
)
from casepilot_api.conversation.runtime import DbSession
from casepilot_api.conversation.views import _message_view, _operation_runtime_status
from casepilot_api.models import (
    CollectionCaseMembership,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    WorkspaceTestBrief,
)
from casepilot_api.schemas import (
    ConversationMessageCreate,
    ConversationTurnView,
    GenerationAssetConfirmRequest,
)

router = APIRouter()


@router.post(
    "/workspaces/{conversation_id}/generation-assets/confirm", response_model=ConversationTurnView
)
def confirm_generation_assets(
    conversation_id: UUID,
    payload: GenerationAssetConfirmRequest,
    account: CurrentAccount,
    db: DbSession,
) -> ConversationTurnView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.refresh(conversation, with_for_update=True)
    _require_idle_conversation(db, conversation)
    brief = db.scalar(
        select(WorkspaceTestBrief)
        .where(WorkspaceTestBrief.conversation_id == conversation.id)
        .order_by(WorkspaceTestBrief.version.desc())
        .limit(1)
    )
    if brief is None or brief.version != payload.version or brief.status != "draft":
        raise HTTPException(409, "test_brief_version_changed")
    selection = dict(brief.content).get("asset_selection") or {}
    if selection.get("status") != "awaiting_confirmation":
        raise HTTPException(409, "generation_asset_selection_not_pending")
    try:
        source_job_id = UUID(str(selection.get("job_id", "")))
    except ValueError as exc:
        raise HTTPException(422, "generation_asset_selection_invalid") from exc
    original = db.get(GenerationJob, source_job_id)
    if (
        original is None
        or original.account_id != account.id
        or str(original.input_payload.get("conversation_id")) != str(conversation.id)
        or original.output_payload.get("test_brief", {}).get("asset_selection") != selection
        or brief.content.get("test_object") != selection.get("test_object")
        or (brief.content.get("asset_base_planning") or {})
        != (original.output_payload.get("test_brief", {}).get("asset_base_planning") or {})
    ):
        raise HTTPException(409, "reuse_plan_changed_reanalyze_required")
    if original.collection_id != conversation.collection_id:
        raise HTTPException(409, "workbench_destination_changed")
    source_operation = (
        db.get(ConversationOperation, brief.source_operation_id)
        if brief.source_operation_id
        else None
    )
    if source_operation is not None and source_operation.conversation_id != conversation.id:
        raise HTTPException(409, "reuse_plan_changed_reanalyze_required")
    if dict(conversation.context).get("workbench_selection"):
        if source_operation is None or "selection_version" not in dict(source_operation.payload):
            raise HTTPException(409, "workbench_selection_unbound")
        _assert_workbench_selection(db, conversation, source_operation, account=account)
    approval_binding = _capture_workbench_approval(
        db, conversation, "test_brief", brief.id, str(brief.version)
    )
    allowed = {source["case_id"]: source for source in selection["sources"]}
    chosen = list(dict.fromkeys(str(value) for value in payload.case_ids))
    if set(chosen) - allowed.keys():
        raise HTTPException(422, "generation_asset_selection_invalid")
    if selection["strategy"] == "select" and not chosen:
        raise HTTPException(422, "generation_assets_required")
    sources = [allowed[key] for key in chosen]
    formal_sources = [source for source in sources if source.get("kind") != "excel"]
    formal_ids = [source["case_id"] for source in formal_sources]
    if selection["strategy"] == "select" and len(formal_sources) != len(sources):
        raise HTTPException(422, "generation_asset_selection_invalid")
    base_plan = dict(brief.content.get("asset_base_planning") or {})
    allowed_points = {p["id"] for p in base_plan.get("test_points", [])}
    if original.input_payload.get("asset_followup_intent") == "CASE_MODIFY":
        allowed_points = set()
        base_plan = {}
    if allowed_points and (
        not payload.test_point_ids or set(payload.test_point_ids) - allowed_points
    ):
        raise HTTPException(422, "asset_target_scope_required")
    if payload.test_point_ids and not allowed_points:
        raise HTTPException(422, "asset_target_scope_invalid")
    if allowed_points:
        base_plan = {
            **base_plan,
            "test_points": [
                p for p in base_plan["test_points"] if p["id"] in payload.test_point_ids
            ],
        }
        feature_ids = {
            key for point in base_plan["test_points"] for key in point["feature_point_ids"]
        }
        base_plan["feature_points"] = [
            f for f in base_plan["feature_points"] if f["id"] in feature_ids
        ]
        base_plan.pop("reuse", None)
    for source in sources:
        _validate_reuse_source(db, conversation, account, source)
    operation = (
        db.get(ConversationOperation, brief.source_operation_id)
        if brief.source_operation_id
        else None
    )
    from casepilot_api.workbench_plan_authority import stamp_point_review

    if allowed_points:
        stamp_point_review(base_plan, brief, kind="asset_points")
    else:
        base_plan.pop("point_review_receipt", None)
    user_message = ConversationMessage(
        conversation_id=conversation.id,
        role="user",
        content=f"确认选用 {len(sources)} 条现有用例资产。",
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        status="completed",
        target_case_ids=formal_ids,
        citations=[],
        message_metadata={"generation_asset_confirmation": True, "brief_version": brief.version},
    )
    db.add(user_message)
    brief.status = "confirmed"
    brief.confirmed_by = account.id
    brief.confirmed_at = datetime.now(UTC)
    collection = ensure_collection(db, account, conversation.collection_id)
    existing = set(
        db.scalars(
            select(CollectionCaseMembership.test_case_id).where(
                CollectionCaseMembership.collection_id == collection.id
            )
        )
    )
    for index, source in enumerate(sources if selection["strategy"] == "select" else []):
        case_id = UUID(source["case_id"])
        if case_id not in existing:
            db.add(
                CollectionCaseMembership(
                    collection_id=collection.id,
                    test_case_id=case_id,
                    position=len(existing) + index,
                )
            )
    write_audit(
        db,
        space_id=conversation.space_id,
        actor_id=account.id,
        action="collection.assets_selected",
        resource_type="case_collection",
        resource_id=collection.id,
    )
    conversation.context = {
        **dict(conversation.context),
        "confirmed_asset_keys": [source["key"] for source in sources],
        "confirmed_asset_test_object": selection["test_object"],
        "selected_asset_provenance": {
            **dict(conversation.context).get("selected_asset_provenance", {}),
            **{
                source["case_id"]: {
                    "case_key": source["snapshot"].get("case_key", ""),
                    "revision": source["snapshot"].get("current_revision_id", ""),
                    "collections": source.get("collections", []),
                    "kind": "selected",
                }
                for source in formal_sources
            },
        },
    }
    if original.input_payload.get("asset_followup_intent") == "CASE_MODIFY":
        if operation is None:
            raise HTTPException(409, "asset_target_operation_missing")
        operation.intent = "CASE_MODIFY"
        operation.payload = {
            **dict(operation.payload),
            "task_intent": "CASE_MODIFY",
            "asset_reference_sources": sources,
            "instruction": original.input_payload["asset_target_request"]["content"],
        }
        request_data = {
            **original.input_payload["asset_target_request"],
            "generation_strategy": "generate",
        }
        user_message.message_metadata = {
            **dict(user_message.message_metadata),
            "request": request_data,
        }
        request = ConversationMessageCreate.model_validate(request_data)
        assistant, action, task_name = _start_action(
            db, account, conversation, user_message, request, "CASE_MODIFY", 1.0, operation.id
        )
        _operation_runtime_status(operation, assistant, action)
        conversation.context = {
            **dict(conversation.context),
            "phase": "maintenance",
            "active_job_id": None,
            "active_operation_id": str(operation.id),
        }
        db.add(assistant)
        from casepilot_api.workbench_continuation import record_approval

        approval_event = record_approval(
            db,
            conversation,
            "test_brief",
            brief.id,
            str(brief.version),
            next_job_id=action.get("job_id"),
            preapproval_binding=approval_binding,
            complete=bool(action.get("job_id"))
            or action.get("type") not in {"clarification", "collection_confirmation"},
        )
        if approval_event is not None and not action.get("job_id"):
            from casepilot_api.models import WorkbenchRun
            from casepilot_api.workbench_artifact_version import operation_review_version

            run = db.get(WorkbenchRun, approval_event.run_id)
            if run is not None:
                kind = (
                    "operation_collection"
                    if action.get("type") == "collection_confirmation"
                    else "operation_confirmation"
                )
                run.checkpoint = {
                    **run.checkpoint,
                    "waiting_operation_id": str(operation.id),
                    "waiting_artifact_kind": kind,
                    "waiting_artifact_id": str(operation.id),
                    "waiting_artifact_version": (
                        str(operation.id)
                        if kind == "operation_collection"
                        else operation_review_version(operation)
                    ),
                }
        if approval_event is not None:
            user_message.role = "assistant"
            user_message.message_metadata = {
                **dict(user_message.message_metadata),
                "human_approval_event_id": str(approval_event.id),
                "approved_by": str(account.id),
            }
        db.commit()
        return ConversationTurnView(
            conversation_id=conversation.id,
            user_message=_message_view(user_message),
            assistant_message=_message_view(assistant),
            intent="CASE_MODIFY",
            intent_confidence=1.0,
            action=action,
        )
    if selection["strategy"] == "select":
        assistant = _new_assistant_message(
            conversation.id,
            content=f"已将 {len(sources)} 条现有用例选入新集合，可在工作区查看。未生成新用例。",
            intent="CASE_GENERATE",
            confidence=1.0,
            status="completed",
            target_case_ids=chosen,
            metadata={
                "action": "assets_selected",
                "case_count": len(sources),
                **({"operation_id": str(operation.id)} if operation else {}),
            },
        )
        conversation.context = {
            **dict(conversation.context),
            "phase": "maintenance",
            "active_job_id": None,
            "active_view": "list",
        }
        if operation:
            operation.status = "completed"
            operation.result = {
                **dict(operation.result),
                "task_closed": True,
                "selected_case_ids": chosen,
            }
            task_id = str(operation.payload.get("task_id") or operation.id)
            if str(conversation.context.get("active_mutation_task_id", "")) == task_id:
                conversation.context = {
                    **dict(conversation.context),
                    "active_mutation_task_id": None,
                }
        action = {"type": "assets_selected", "case_count": len(sources)}
    else:
        job = GenerationJob(
            space_id=conversation.space_id,
            account_id=account.id,
            collection_id=conversation.collection_id,
            operation="draft_brief",
            status="queued",
            stage="queued",
            input_payload={
                **dict(original.input_payload),
                "asset_selection_confirmed": True,
                "confirmed_asset_sources": sources,
                "provided_test_object": selection["test_object"],
                "case_context": [
                    {
                        "ref": source["case_id"],
                        "target_type": "formal",
                        "snapshot": source["snapshot"],
                    }
                    for source in formal_sources
                ],
                "current_test_brief": {
                    **dict(brief.content),
                    "asset_selection": {},
                    "planning": base_plan,
                },
                "current_test_brief_version": brief.version,
            },
            output_payload={},
        )
        db.add(job)
        db.flush()
        assistant = _new_assistant_message(
            conversation.id,
            content="已确认复用范围，正在规划测试点并识别剩余覆盖缺口。",
            intent="CASE_GENERATE",
            confidence=1.0,
            status="running",
            target_case_ids=formal_ids,
            metadata={"workflow": True},
        )
        db.add(assistant)
        db.flush()
        assistant.related_job_id = job.id
        job.input_payload = {**dict(job.input_payload), "assistant_message_id": str(assistant.id)}
        conversation.context = {
            **dict(conversation.context),
            "phase": "brief_drafting",
            "active_job_id": str(job.id),
        }
        if operation:
            operation.status = "running"
            operation.related_job_id = job.id
        runtime.enqueue_task(db, "casepilot.agent.draft_brief", [str(job.id)], task_id=job.id)
        action = {"type": "test_brief", "job_id": str(job.id)}
    db.add(assistant)
    from casepilot_api.workbench_continuation import record_approval

    approval_event = record_approval(
        db,
        conversation,
        "test_brief",
        brief.id,
        str(brief.version),
        next_job_id=action.get("job_id"),
        preapproval_binding=approval_binding,
    )
    if approval_event is not None:
        user_message.role = "assistant"
        user_message.message_metadata = {
            **dict(user_message.message_metadata),
            "human_approval_event_id": str(approval_event.id),
            "approved_by": str(account.id),
        }
    db.commit()
    db.refresh(user_message)
    db.refresh(assistant)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(user_message),
        assistant_message=_message_view(assistant),
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        action=action,
    )
