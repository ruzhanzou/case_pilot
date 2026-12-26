"""Brief creation, download and explicit version-bound confirmation."""

import copy
from datetime import UTC, datetime
from urllib.parse import quote
from uuid import UUID

from casepilot_agent.brief_contract import render_test_brief_markdown
from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse
from sqlalchemy import func, select, update

from casepilot_api.auth import CurrentAccount
from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.case_management import ensure_collection
from casepilot_api.conversation import runtime
from casepilot_api.conversation.access import _ensure_conversation, _require_idle_conversation
from casepilot_api.conversation.intents import _test_object_from_memory
from casepilot_api.conversation.messages import _agent_conversation_memory, _new_assistant_message
from casepilot_api.conversation.mutations import (
    _assert_workbench_selection,
    _capture_workbench_approval,
)
from casepilot_api.conversation.runtime import DbSession, settings
from casepilot_api.conversation.scope import _load_scope_snapshots
from casepilot_api.conversation.views import _brief_view, _message_view, _operation_plan_view
from casepilot_api.models import (
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.planning_links import inherit_unchanged_links
from casepilot_api.reuse_choices import (
    apply_reviewer_choices,
    confirm_asset_reuse,
    reviewer_choices,
)
from casepilot_api.schemas import (
    ConversationTurnView,
    TestBriefConfirmRequest,
    TestBriefContent,
    TestBriefCreate,
    WorkspaceTestBriefView,
)

router = APIRouter()


@router.post(
    "/workspaces/{conversation_id}/test-briefs",
    response_model=WorkspaceTestBriefView,
    status_code=201,
)
def create_test_brief(
    conversation_id: UUID, payload: TestBriefCreate, account: CurrentAccount, db: DbSession
) -> WorkspaceTestBriefView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    db.scalar(select(Conversation).where(Conversation.id == conversation.id).with_for_update())
    active_job_id = dict(conversation.context).get("active_job_id")
    if active_job_id:
        active_job = db.get(GenerationJob, UUID(str(active_job_id)))
        active_status = (
            str(getattr(active_job.status, "value", active_job.status)) if active_job else ""
        )
        if active_status in {"queued", "running", "awaiting_input"}:
            raise HTTPException(status_code=409, detail="workspace_generation_in_progress")
    latest_version = (
        db.scalar(
            select(func.max(WorkspaceTestBrief.version)).where(
                WorkspaceTestBrief.conversation_id == conversation.id
            )
        )
        or 0
    )
    if payload.base_version is not None and payload.base_version != latest_version:
        raise HTTPException(status_code=409, detail="test_brief_version_changed")
    previous = db.scalar(
        select(WorkspaceTestBrief).where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.version == latest_version,
        )
    )
    from casepilot_api.collection_references import capture_brief_reference_binding
    from casepilot_api.planning_review import assert_revision_authority

    inherited = {}
    source_operation = None
    if previous is not None:
        db.refresh(previous, with_for_update=True)
        source_operation = (
            db.get(ConversationOperation, previous.source_operation_id)
            if previous.source_operation_id
            else None
        )
        if previous.source_operation_id and (
            source_operation is None or source_operation.conversation_id != conversation.id
        ):
            raise HTTPException(409, "test_brief_source_operation_changed")
        inherited = previous.reference_binding or (
            dict(source_operation.payload).get("reference_binding") if source_operation else {}
        )
    content_data = payload.content.model_dump(mode="json")
    planning = content_data["planning"]
    if "evidence_brief_id" in planning:
        # A compact snapshot may only inherit evidence from the exact locked
        # predecessor in this conversation. Never look up a client-supplied ID.
        if (
            previous is None
            or payload.base_version != previous.version
            or planning.pop("evidence_brief_id") != str(previous.id)
            or not (previous.content.get("planning") or {}).get("evidence")
        ):
            raise HTTPException(409, "test_brief_version_changed")
        planning["evidence"] = previous.content["planning"]["evidence"]
    from casepilot_api.workbench_plan_authority import edited_plan

    try:
        content_data["planning"] = edited_plan(
            content_data.get("planning"),
            (previous.content.get("planning") or {}) if previous else {},
            reviewer_choices(content_data.get("planning") or {}),
        )
    except ValueError as error:
        raise HTTPException(409, error.args[0]) from error
    # Client draft edits cannot hide an unresolved server-owned obligation.
    pending = content_data["planning"].get("pending_reserved_outputs")
    if pending and previous:
        reason = pending.get("reason")
        preserved = [
            question
            for question in previous.content.get("open_questions", [])
            if question.get("id") == reason and question.get("blocking")
        ]
        content_data["open_questions"] = [
            question
            for question in content_data.get("open_questions", [])
            if question.get("id") != reason
        ] + preserved
    if content_data["planning"].get("pending_planning_clarification") and previous:
        content_data["open_questions"] = [
            q
            for q in content_data.get("open_questions", [])
            if q.get("id") != "coverage_scope_limit"
        ] + [
            q
            for q in previous.content.get("open_questions", [])
            if q.get("id") == "coverage_scope_limit" and q.get("blocking")
        ]
    # Lock collection and the union of old/new sources before validating any
    # inherited subset; saves may legitimately cite an additional source.
    reference_snapshot = capture_brief_reference_binding(
        db,
        conversation,
        {
            "planning": {
                "previous": previous.content.get("planning", {}) if previous else {},
                "current": content_data.get("planning", {}),
            }
        },
        inherited=inherited,
    )
    if previous is not None:
        if source_operation is not None:
            _assert_workbench_selection(db, conversation, source_operation, account=account)
        assert_revision_authority(db, conversation, previous)
    from casepilot_api.brief_user_sources import KEY, capture_user_edits

    content_data[KEY] = capture_user_edits(
        previous.content if previous else {}, content_data, latest_version + 1
    )
    db.execute(
        update(WorkspaceTestBrief)
        .where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.status.in_(("draft", "confirmed")),
        )
        .values(status="superseded")
    )
    brief = WorkspaceTestBrief(
        conversation_id=conversation.id,
        source_operation_id=previous.source_operation_id if previous else None,
        reference_binding=reference_snapshot,
        version=latest_version + 1,
        content=content_data,
        markdown_content=render_test_brief_markdown(latest_version + 1, content_data),
        status="draft",
        created_by=account.id,
    )
    previous = db.scalar(
        select(WorkspaceTestBrief).where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.version == latest_version,
        )
    )
    db.add(brief)
    db.flush()
    inherit_unchanged_links(db, previous, brief)
    conversation.context = {
        **dict(conversation.context),
        "phase": "brief_review",
        "confirmed_brief_version": None,
        "selected_brief_version": brief.version,
        "active_job_id": None,
    }
    conversation.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(brief)
    return _brief_view(brief)


@router.get(
    "/workspaces/{conversation_id}/test-briefs/{version}/download", response_class=PlainTextResponse
)
def download_test_brief(
    conversation_id: UUID, version: int, account: CurrentAccount, db: DbSession
) -> PlainTextResponse:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    brief = db.scalar(
        select(WorkspaceTestBrief).where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.version == version,
        )
    )
    if brief is None:
        raise HTTPException(status_code=404, detail="test_brief_not_found")
    collection = ensure_collection(db, account, conversation.collection_id)
    safe_name = (
        "".join(character for character in collection.name if character not in '\\/:*?"<>|').strip()
        or "CasePilot"
    )
    file_name = f"{safe_name}-结构化测试说明-V{version}.md"
    stored_content = dict(brief.content)
    normalized_content = TestBriefContent.model_validate(stored_content).model_dump(mode="json")
    markdown = (
        brief.markdown_content
        if "test_object" in stored_content and brief.markdown_content
        else render_test_brief_markdown(brief.version, normalized_content)
    )
    return PlainTextResponse(
        markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": (f"attachment; filename*=UTF-8''{quote(file_name)}")},
    )


def validate_reuse_confirmation(content, planning):
    reuse = planning.get("reuse") or {}
    if reuse.get("strategy") not in {"regression", "change"}:
        return
    choices = reviewer_choices(planning)
    inherited_points = [p for p in planning.get("test_points", []) if choices.get(p["id"]) != "new"]
    if not inherited_points:
        return
    snapshots = reuse.get("brief_snapshot", {})
    features = {f["id"]: f for f in reuse.get("feature_snapshots", [])}
    decisions = {d["point_id"]: d for d in reuse.get("decisions", [])}
    reserved_points = {
        key: value
        for item in planning.get("reserved_reuse_outputs", [])
        for key, value in item.get("point_snapshots", {}).items()
    }
    if (
        any(content.get(k) != v for k, v in snapshots.items())
        or any(features.get(f["id"]) != f for f in planning.get("feature_points", []))
        or any(
            decisions.get(p["id"], {}).get("point_snapshot") != p
            and reserved_points.get(p["id"]) != p
            for p in inherited_points
        )
    ):
        raise HTTPException(status_code=409, detail="reuse_plan_changed_reanalyze_required")


@router.post(
    "/workspaces/{conversation_id}/test-briefs/confirm",
    response_model=ConversationTurnView,
    status_code=202,
)
def confirm_test_brief(
    conversation_id: UUID, payload: TestBriefConfirmRequest, account: CurrentAccount, db: DbSession
) -> ConversationTurnView:
    conversation = _ensure_conversation(db, account.id, conversation_id)
    _assert_workbench_selection(db, conversation, account=account)
    _require_idle_conversation(db, conversation)
    db.scalar(select(Conversation).where(Conversation.id == conversation.id).with_for_update())
    if not settings.is_agent_model_allowed(payload.model_id):
        raise HTTPException(status_code=422, detail="generation_model_not_configured")
    brief = db.scalar(
        select(WorkspaceTestBrief).where(
            WorkspaceTestBrief.conversation_id == conversation.id,
            WorkspaceTestBrief.version == payload.version,
        )
    )
    if brief is None or brief.design:
        raise HTTPException(status_code=404, detail="test_brief_not_found")
    source_operation = (
        db.get(ConversationOperation, brief.source_operation_id)
        if brief.source_operation_id
        else None
    )
    if brief.source_operation_id and (
        source_operation is None or source_operation.conversation_id != conversation.id
    ):
        raise HTTPException(409, "test_brief_source_operation_changed")
    if source_operation is not None:
        _assert_workbench_selection(db, conversation, source_operation, account=account)
    from casepilot_api.planning_review import assert_revision_authority

    assert_revision_authority(db, conversation, brief)
    latest_version = db.scalar(
        select(func.max(WorkspaceTestBrief.version)).where(
            WorkspaceTestBrief.conversation_id == conversation.id
        )
    )
    if brief.version != latest_version or brief.status not in {"draft", "confirmed"}:
        raise HTTPException(status_code=409, detail="test_brief_version_changed")
    approval_binding = _capture_workbench_approval(
        db, conversation, "test_brief", brief.id, str(brief.version)
    )
    brief_content = dict(brief.content)
    if brief_content.get("asset_selection", {}).get("status") == "awaiting_confirmation":
        raise HTTPException(409, "generation_asset_confirmation_required")
    planning = dict(brief_content.get("planning") or {})
    if planning.get("pending_reserved_outputs"):
        raise HTTPException(409, "reserved_reuse_clarification_required")
    if planning.get("pending_planning_clarification"):
        raise HTTPException(409, "planning_scope_clarification_required")
    if planning:
        points = planning.get("test_points", [])
        choices = reviewer_choices(planning)
        selected = set(payload.selected_test_point_ids)
        allowed = {str(point["id"]) for point in points}
        if selected - allowed:
            raise HTTPException(status_code=422, detail="planning_selection_invalid")
        blocked = {point["id"] for point in points if point.get("executable") is False}
        if selected & blocked:
            raise HTTPException(409, "planning_selection_not_executable")
        points = [
            point
            for point in points
            if (not selected or point["id"] in selected)
            and choices.get(point["id"]) != "exclude"
            and point["id"] not in blocked
        ]
        if not points:
            raise HTTPException(status_code=409, detail="planning_has_no_test_points")
        feature_ids = {ref for point in points for ref in point["feature_point_ids"]}
        planning = {
            **planning,
            "test_points": points,
            "feature_points": [
                feature
                for feature in planning.get("feature_points", [])
                if feature["id"] in feature_ids
            ],
            "coverage_matrix": [],
            "brief_version": brief.version,
            "selection_context": {
                "original_test_point_ids": sorted(allowed),
                "selected_test_point_ids": [point["id"] for point in points],
            },
            **(
                {
                    "reuse": {
                        **planning["reuse"],
                        "user_choices": {
                            key: value
                            for key, value in choices.items()
                            if key in {p["id"] for p in points}
                        },
                        "decisions": [
                            item
                            for item in planning["reuse"].get("decisions", [])
                            if item["point_id"] in {point["id"] for point in points}
                        ],
                    }
                }
                if planning.get("reuse")
                else {}
            ),
        }
    elif payload.selected_test_point_ids:
        raise HTTPException(status_code=422, detail="planning_selection_invalid")
    from casepilot_agent.output_obligations import apply_reserved_review

    try:
        apply_reserved_review(planning, choices if planning else {})
    except ValueError as error:
        raise HTTPException(409, error.args[0]) from error
    planning = apply_reviewer_choices(planning)
    planning = confirm_asset_reuse(
        planning,
        payload.reuse_confirmation,
        confirmed_keys=(
            dict(conversation.context).get("confirmed_asset_keys", [])
            if brief_content.get("test_object")
            == dict(conversation.context).get("confirmed_asset_test_object")
            else []
        ),
    )
    validate_reuse_confirmation(brief_content, planning)
    resolved_test_object = str(brief_content.get("test_object") or "").strip()
    if not resolved_test_object:
        resolved_test_object = _test_object_from_memory(
            _agent_conversation_memory(db, conversation.id)
        )
    if resolved_test_object:
        brief_content["test_object"] = resolved_test_object
        brief_content["open_questions"] = []
    brief_content = TestBriefContent.model_validate(brief_content).model_dump(mode="json")
    blockers = [item for item in brief_content.get("open_questions", []) if item.get("blocking")]
    if blockers or not str(brief_content.get("test_object") or "").strip():
        raise HTTPException(status_code=409, detail="test_brief_has_blocking_questions")
    active_job_id = dict(conversation.context).get("active_job_id")
    if active_job_id:
        active_job = db.get(GenerationJob, UUID(str(active_job_id)))
        active_status = (
            active_job.status.value
            if active_job is not None and hasattr(active_job.status, "value")
            else str(active_job.status)
            if active_job is not None
            else ""
        )
        if active_status in {"queued", "running", "awaiting_input"}:
            raise HTTPException(status_code=409, detail="workspace_generation_in_progress")

    from casepilot_api.workbench_plan_authority import stamp_point_review

    stamp_point_review(planning, brief, kind="points")
    if planning.get("point_review_receipt"):
        brief_content["planning"] = {
            **dict(brief_content.get("planning") or {}),
            "point_review_receipt": copy.deepcopy(planning["point_review_receipt"]),
        }
    from casepilot_api.brief_user_sources import KEY, user_sources_for_brief

    if isinstance(brief.content.get(KEY), dict):
        brief_content[KEY] = copy.deepcopy(brief.content[KEY])
    # Only regenerate text we can identify as our own. Older renderers and
    # edited briefs may carry constraints absent from the structured content.
    if not brief.markdown_content or (
        brief.content != brief_content
        and brief.markdown_content == render_test_brief_markdown(brief.version, brief.content)
    ):
        brief.markdown_content = render_test_brief_markdown(brief.version, brief_content)
    brief.content = brief_content
    explicit_user_sources = user_sources_for_brief(db, conversation, brief)
    if brief.status == "draft":
        brief.status = "confirmed"
        brief.confirmed_by = account.id
        brief.confirmed_at = datetime.now(UTC)
    system_user = ConversationMessage(
        conversation_id=conversation.id,
        role="user",
        content=f"确认结构化测试说明 V{brief.version} 并开始生成",
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        status="completed",
        target_case_ids=[],
        citations=[],
        message_metadata={
            "brief_version": brief.version,
            "brief_operation": "confirm",
            "confirmation": True,
        },
    )
    db.add(system_user)
    db.flush()
    active_operation = (
        db.scalar(
            select(ConversationOperation)
            .where(
                ConversationOperation.id == brief.source_operation_id,
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent == "CASE_GENERATE",
            )
            .with_for_update()
        )
        if brief.source_operation_id
        else db.scalar(
            select(ConversationOperation)
            .where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent == "CASE_GENERATE",
                ConversationOperation.status == "awaiting_confirmation",
            )
            .order_by(ConversationOperation.created_at.desc())
            .limit(1)
            .with_for_update()
        )
    )
    prompt = str(brief_content.get("test_objective") or "生成测试用例")
    prompt_origin = "unknown"
    # Preserve explicit quantities and scope that a brief summary may omit.
    if active_operation:
        original_request = db.get(ConversationMessage, active_operation.message_id)
        if (
            original_request is not None
            and original_request.role == "user"
            and original_request.conversation_id == conversation.id
        ):
            prompt = original_request.content[:8000]
            prompt_origin = "provided"
    # Snapshot the live inventory at confirmation, not historical chat counts.
    existing_cases = _load_scope_snapshots(db, conversation)
    pending_candidates = list(
        db.scalars(
            select(WorkspaceCandidate).where(
                WorkspaceCandidate.conversation_id == conversation.id,
                active_candidate_scope(conversation),
                WorkspaceCandidate.status == "candidate",
            )
        )
    )
    planning["existing_cases"] = [
        {"id": str(item["id"]), "title": item.get("title", ""), "module": item.get("module", "")}
        for item in existing_cases
    ] + [
        {
            "id": str(item.id),
            "title": item.snapshot.get("title", ""),
            "module": item.snapshot.get("module", ""),
        }
        for item in pending_candidates
    ]
    job = GenerationJob(
        space_id=conversation.space_id,
        account_id=account.id,
        operation="generate",
        collection_id=conversation.collection_id,
        status="queued",
        stage="queued",
        input_payload={
            "prompt": prompt,
            "prompt_origin": prompt_origin,
            "explicit_user_sources": explicit_user_sources,
            "markdown_content": brief.markdown_content
            or render_test_brief_markdown(brief.version, brief_content),
            "file_names": [],
            "mode": settings.ai_mode,
            "model_id": payload.model_id,
            "document_ids": list(dict(conversation.context).get("document_ids", [])),
            "knowledge_source_ids": list(
                dict(conversation.context).get("knowledge_source_ids", [])
            ),
            "use_space_knowledge": bool(
                dict(conversation.context).get("use_space_knowledge", True)
            ),
            "answers": {
                str(item.get("id")): "已在确认的测试说明中解决"
                for item in brief_content.get("open_questions", [])
                if item.get("id")
            }
            | {"Q-TEST-OBJECT": str(brief_content.get("test_object") or "")},
            "persist_cases": False,
            "conversation_id": str(conversation.id),
            "conversation_memory": _agent_conversation_memory(db, conversation.id),
            "confirmed_plan": planning,
            "output_contract": "case_batch_v2",
            "confirmed_test_brief": brief_content,
            "confirmed_test_brief_version": brief.version,
            "target_module_path": str(
                dict(conversation.context).get("generation_target_module_path") or ""
            ),
            "target_module_exact": bool(
                dict(conversation.context).get("generation_target_module_exact", False)
            ),
            "conversation_operation_id": (str(active_operation.id) if active_operation else None),
        },
        output_payload={},
    )
    db.add(job)
    db.flush()
    assistant = _new_assistant_message(
        conversation.id,
        content="",
        intent="CASE_GENERATE",
        confidence=1.0,
        status="running",
        target_case_ids=[],
        metadata={"workflow": True, "brief_version": brief.version, "brief_operation": "confirm"},
    )
    db.add(assistant)
    db.flush()
    assistant.related_job_id = job.id
    if active_operation is not None:
        active_operation.status = "running"
        active_operation.related_job_id = job.id
    job.input_payload = {**dict(job.input_payload), "assistant_message_id": str(assistant.id)}
    conversation.context = {
        **dict(conversation.context),
        "phase": "generating",
        "confirmed_brief_version": brief.version,
        "active_job_id": str(job.id),
        "model_id": payload.model_id,
    }
    conversation.updated_at = datetime.now(UTC)
    runtime.enqueue_task(db, "casepilot.agent.generate", [str(job.id)], task_id=job.id)
    from casepilot_api.workbench_continuation import record_approval

    approval_event = record_approval(
        db,
        conversation,
        "test_brief",
        brief.id,
        str(brief.version),
        next_job_id=job.id,
        preapproval_binding=approval_binding,
    )
    if approval_event is not None:
        system_user.role = "assistant"
        system_user.message_metadata = {
            **dict(system_user.message_metadata),
            "human_approval_event_id": str(approval_event.id),
            "approved_by": str(account.id),
        }
    db.commit()
    db.refresh(assistant)
    db.refresh(system_user)
    return ConversationTurnView(
        conversation_id=conversation.id,
        user_message=_message_view(system_user),
        assistant_message=_message_view(assistant),
        intent="CASE_GENERATE",
        intent_confidence=1.0,
        action={"type": "generation", "job_id": str(job.id)},
        operation_plan=(_operation_plan_view([active_operation]) if active_operation else None),
    )
