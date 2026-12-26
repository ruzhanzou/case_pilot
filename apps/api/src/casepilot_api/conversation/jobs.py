"""Build the authorized generation, rewrite or analysis job and its initial reply."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select, update

from casepilot_api.candidate_scope import active_candidate_scope, current_candidates
from casepilot_api.case_management import ensure_collection
from casepilot_api.case_scope import common_module_path, requested_new_module
from casepilot_api.conversation.intents import ANALYSIS_INTENTS, _generation_test_object
from casepilot_api.conversation.messages import _agent_conversation_memory, _new_assistant_message
from casepilot_api.conversation.mutations import (
    _assert_canonical_write_items,
    _brief_belongs_to_generation_task,
    _canonical_change_identity,
    _rewrite_proposal_source,
    _workbench_operation_binding_matches,
)
from casepilot_api.conversation.runtime import settings
from casepilot_api.conversation.scope import _load_scope_snapshots
from casepilot_api.models import (
    CaseChangeSet,
    CollectionCaseMembership,
    ConversationOperation,
    GenerationJob,
    KnowledgeDocument,
    KnowledgeSource,
    TestCase,
    TestCaseRevision,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)


def prepare_job(
    db,
    account,
    conversation,
    user_message,
    payload,
    intent,
    confidence,
    *,
    operation,
    operation_id,
    case_context,
    target_ids,
    generation_details,
    instruction,
    asset_rewrite,
    controlled_workbench,
):
    asset_references = (
        dict(operation.payload).get("asset_reference_sources", []) if operation else []
    )
    if intent == "CASE_MODIFY":
        for source in asset_references:
            _validate_reuse_source(db, conversation, account, source)
    conversation_memory = _agent_conversation_memory(db, conversation.id)
    # Only generation planning consumes a newly inferred test object. Existing
    # asset edits/analyses already have their resolved scope and persisted brief.
    provided_test_object = (
        _generation_test_object(generation_details, conversation_memory)
        if intent == "CASE_GENERATE"
        else ""
    )
    from casepilot_api.collection_references import capture_reference_binding

    input_payload = {
        "reference_binding": capture_reference_binding(db, conversation, payload),
        "prompt": payload.content.strip(),
        "markdown_content": payload.content.strip(),
        "file_names": [],
        "mode": settings.ai_mode,
        "model_id": payload.model_id,
        "document_ids": [str(item) for item in payload.document_ids],
        "knowledge_source_ids": [str(item) for item in payload.knowledge_source_ids],
        "use_space_knowledge": payload.use_space_knowledge,
        "answers": {},
        "persist_cases": False,
        "conversation_id": str(conversation.id),
        "user_message_id": str(user_message.id),
        "case_context": case_context,
        "asset_reference_sources": asset_references if intent == "CASE_MODIFY" else [],
        "analysis_kind": intent if intent in ANALYSIS_INTENTS else None,
        "conversation_memory": conversation_memory,
        "conversation_operation_id": str(operation_id) if operation_id else None,
        "task_revision": dict(operation.payload).get("task_revision", 1) if operation else 1,
    }
    previous_items = {}
    if intent == "CASE_MODIFY" and payload.source_operation_id:
        source = _rewrite_proposal_source(
            db, db.get(ConversationOperation, payload.source_operation_id)
        )
        previous = (
            db.get(CaseChangeSet, source.related_change_set_id)
            if (source and source.related_change_set_id)
            else None
        )
        if (
            previous
            and previous.status == "ready"
            and _workbench_operation_binding_matches(conversation, source)
        ):
            carried_items = list(previous.items)
            canonical = dict(conversation.context).get("workbench_selection")
            if canonical:
                allowed_refs = {item["ref"] for item in canonical.get("items", [])}
                # The selection is an upper bound, not permission to retain old
                # siblings excluded by this round's resolved NL predicate.
                round_refs = {
                    f"{'asset' if item['target_type'] == 'formal' else 'candidate'}:{item['ref']}"
                    for item in case_context
                }
                carried_items = [
                    item
                    for item in carried_items
                    if _canonical_change_identity(item)[0] in allowed_refs & round_refs
                ]
                _assert_canonical_write_items(
                    conversation,
                    [
                        item
                        for item in carried_items
                        if item.get("status") not in {"applied", "rejected"}
                    ],
                )
            previous_items = {item["ref"]: item for item in carried_items}
            if operation is not None:
                operation.target = {
                    **dict(operation.target),
                    "case_ids": list(
                        dict.fromkeys(
                            [
                                *dict(operation.target).get("case_ids", []),
                                *[
                                    item["ref"]
                                    for item in carried_items
                                    if item["target_type"] == "formal"
                                ],
                            ]
                        )
                    ),
                    "candidate_refs": list(
                        dict.fromkeys(
                            [
                                *dict(operation.target).get("candidate_refs", []),
                                *[
                                    item["ref"]
                                    for item in carried_items
                                    if item["target_type"] == "candidate"
                                ],
                            ]
                        )
                    ),
                }
            for current in case_context:
                earlier = previous_items.get(current["ref"])
                if earlier is None or earlier.get("status") in {"applied", "rejected"}:
                    continue
                if current["target_type"] == "formal" and (
                    current["snapshot"].get("current_revision_id")
                    != earlier.get("base_revision_id")
                ):
                    raise HTTPException(status_code=409, detail="revision_conflict")
                if current["target_type"] == "candidate":
                    actual = next(
                        item
                        for item in payload.target_candidate_snapshots
                        if item.ref == current["ref"]
                    )
                    if actual.version != earlier.get("base_version"):
                        raise HTTPException(status_code=409, detail="candidate_changed")
            input_payload["previous_change_set_id"] = str(previous.id)
            input_payload["previous_proposals"] = previous_items
    if intent == "CASE_GENERATE":
        input_payload["generation_strategy"] = payload.generation_strategy
        input_payload["predecessor_job_id"] = dict(conversation.context).get(
            "pending_predecessor_job_id"
        )
        if asset_rewrite:
            input_payload["asset_followup_intent"] = "CASE_MODIFY"
            input_payload["asset_target_request"] = payload.model_dump(mode="json")
            input_payload["case_context"] = []
        if payload.generation_strategy in {"generate", "select_and_generate"}:
            input_payload["case_context"] = []
        if payload.source_collection_ids and payload.generation_strategy != "generate":
            source_ids = set(payload.source_collection_ids)
            for source_id in source_ids:
                source_collection = ensure_collection(db, account, source_id)
                if source_collection.space_id != conversation.space_id:
                    raise HTTPException(422, "collection_space_mismatch")
            rows = db.execute(
                select(TestCase, TestCaseRevision)
                .join(TestCaseRevision, TestCaseRevision.id == TestCase.current_revision_id)
                .join(
                    CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id
                )
                .where(
                    CollectionCaseMembership.collection_id.in_(source_ids),
                    TestCase.space_id == conversation.space_id,
                    TestCase.deleted_at.is_(None),
                )
                .distinct()
                .limit(501)
            ).all()
            if len(rows) > 500:
                raise HTTPException(422, "source_cases_limit_exceeded")
            input_payload["case_context"] = [
                {
                    "ref": str(case.id),
                    "target_type": "formal",
                    "snapshot": {
                        "id": case.case_key,
                        "case_key": case.case_key,
                        "current_revision_id": str(revision.id),
                        **{
                            key: getattr(revision, key)
                            for key in (
                                "title",
                                "module",
                                "priority",
                                "case_type",
                                "tags",
                                "preconditions",
                                "steps",
                                "source_refs",
                            )
                        },
                    },
                }
                for case, revision in rows
            ]
            input_payload["source_collection_ids"] = [str(value) for value in source_ids]
        explicit_new_module = (
            generation_details.new_module
            if generation_details
            else (requested_new_module(payload.content) or requested_new_module(instruction))
        )
        input_payload["target_module_path"] = explicit_new_module or common_module_path(
            [str(item["snapshot"].get("module") or "") for item in case_context]
        )
        input_payload["target_module_exact"] = bool(explicit_new_module)

    if intent == "CASE_MODIFY" and not (
        payload.target_case_ids or payload.target_candidate_snapshots
    ):
        assistant = _new_assistant_message(
            conversation.id,
            content="请先选择要修改的当前用例或当前模块。",
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
            metadata={
                "questions": [
                    {
                        "id": "modify-target",
                        "question": "本次要修改哪些用例？",
                        "impact": "未确定修改对象，无法生成安全的字段差异。",
                    }
                ]
            },
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None

    latest_brief = db.scalar(
        select(WorkspaceTestBrief)
        .where(WorkspaceTestBrief.conversation_id == conversation.id)
        .order_by(WorkspaceTestBrief.version.desc())
    )
    if intent == "CASE_GENERATE" and latest_brief is not None and operation is not None:
        # Merge only revisions of this task. A completed generation is context,
        # not an instruction to regenerate its already accepted test points.
        brief_source = (
            db.get(ConversationOperation, latest_brief.source_operation_id)
            if latest_brief.source_operation_id
            else None
        )
        if not _brief_belongs_to_generation_task(latest_brief, brief_source, operation):
            latest_brief = None
    if latest_brief is not None:
        current_test_brief = dict(latest_brief.content)
        from casepilot_api.workbench_plan_authority import inherit_point_review

        if current_test_brief.get("planning"):
            current_test_brief["planning"] = inherit_point_review(
                current_test_brief["planning"], latest_brief
            )
        if provided_test_object and not str(current_test_brief.get("test_object") or "").strip():
            current_test_brief["test_object"] = provided_test_object
            current_test_brief["open_questions"] = []
        input_payload["current_test_brief"] = current_test_brief
        input_payload["current_test_brief_version"] = latest_brief.version
    if provided_test_object:
        input_payload["provided_test_object"] = provided_test_object
    brief_operation = "update" if latest_brief is not None else "draft"
    input_payload["brief_operation"] = brief_operation

    if (
        intent == "CASE_GENERATE"
        and generation_details
        and generation_details.continue_cases
        and generation_details.brief_action == "none"
        and payload.generation_strategy == "generate"
    ):
        previous_job = db.scalar(
            select(GenerationJob)
            .where(
                GenerationJob.input_payload["conversation_id"].astext == str(conversation.id),
                GenerationJob.operation == "generate",
                GenerationJob.status == "completed",
            )
            .order_by(GenerationJob.created_at.desc())
            .limit(1)
        )
        previous_plan = (
            dict(previous_job.input_payload.get("confirmed_plan") or {}) if previous_job else {}
        )
        unchanged_sources = previous_job is not None and (
            {str(value) for value in payload.document_ids}
            <= set(previous_job.input_payload.get("document_ids", []))
            and {str(value) for value in payload.knowledge_source_ids}
            <= set(previous_job.input_payload.get("knowledge_source_ids", []))
        )
        if previous_plan.get("test_points") and unchanged_sources:
            inventory = _load_scope_snapshots(db, conversation)
            candidates = list(
                db.scalars(
                    select(WorkspaceCandidate).where(
                        WorkspaceCandidate.conversation_id == conversation.id,
                        active_candidate_scope(conversation),
                        WorkspaceCandidate.status == "candidate",
                    )
                )
            )
            previous_plan.pop("generation_budget", None)
            previous_plan["generation_operation"] = "append"
            previous_plan["existing_cases"] = [
                {
                    "id": str(item["id"]),
                    "title": item.get("title", ""),
                    "module": item.get("module", ""),
                }
                for item in inventory
            ] + [
                {
                    "id": str(item.id),
                    "title": item.snapshot.get("title", ""),
                    "module": item.snapshot.get("module", ""),
                }
                for item in candidates
            ]
            continuation = {
                **dict(previous_job.input_payload),
                **input_payload,
                "confirmed_plan": previous_plan,
                "markdown_content": previous_job.input_payload.get("markdown_content", ""),
                "output_contract": "case_batch_v2",
                "generation_operation": "append",
                "predecessor_job_id": str(previous_job.id),
            }
            continuation.pop("assistant_message_id", None)
            job = GenerationJob(
                space_id=conversation.space_id,
                account_id=account.id,
                collection_id=conversation.collection_id,
                operation="generate",
                status="queued",
                stage="queued",
                input_payload=continuation,
                output_payload={},
            )
            db.add(job)
            db.flush()
            assistant = _new_assistant_message(
                conversation.id,
                content="正在沿用已确认的测试范围补充用例，保留现有用例。",
                intent=intent,
                confidence=confidence,
                status="running",
                target_case_ids=[],
                metadata={"workflow": True, "generation_operation": "append"},
            )
            db.add(assistant)
            db.flush()
            assistant.related_job_id = job.id
            job.input_payload = {**continuation, "assistant_message_id": str(assistant.id)}
            if operation:
                operation.related_job_id = job.id
                operation.status = "running"
            db.execute(
                update(ConversationOperation)
                .where(
                    ConversationOperation.conversation_id == conversation.id,
                    ConversationOperation.intent == "CASE_GENERATE",
                    ConversationOperation.status == "awaiting_confirmation",
                    ConversationOperation.id != operation_id,
                )
                .values(status="cancelled", completed_at=datetime.now(UTC))
            )
            conversation.context = {
                **dict(conversation.context),
                "phase": "generating",
                "selected_brief_version": previous_job.input_payload.get(
                    "confirmed_test_brief_version"
                ),
                "active_view": "list",
                "active_job_id": str(job.id),
                "active_operation_id": str(operation_id) if operation_id else None,
                "confirmed_brief_version": previous_job.input_payload.get(
                    "confirmed_test_brief_version"
                ),
                "last_intent": intent,
            }
            db.flush()
            return (
                assistant,
                {"type": "generation", "job_id": str(job.id)},
                "casepilot.agent.generate",
            )

    # Plain, fresh requests can run the existing end-to-end generation pipeline.
    # Never reinterpret a pending review, asset choice or agent approval as consent.
    direct = (
        intent == "CASE_GENERATE"
        and payload.direct_generation
        and not settings.workbench_agent_enabled
        and not controlled_workbench
        and (not generation_details or generation_details.brief_action == "none")
        and payload.generation_strategy == "generate"
        and not payload.source_collection_ids
        and not payload.targets
        and not target_ids
        and not payload.target_candidate_snapshots
        and not payload.document_ids
        and not payload.knowledge_source_ids
        and not payload.source_operation_id
        and not input_payload.get("predecessor_job_id")
        and not latest_brief
        and not db.scalar(current_candidates(conversation).limit(1))
    )
    if direct:
        input_payload["direct_generation"] = True

    job = GenerationJob(
        space_id=conversation.space_id,
        account_id=account.id,
        operation={
            "CASE_GENERATE": "generate" if direct else "draft_brief",
            "CASE_MODIFY": "conversation_modify",
            "CASE_REVIEW": "knowledge_qa",
            "CASE_DEDUP": "knowledge_qa",
            "COVERAGE_ANALYZE": "knowledge_qa",
            "KNOWLEDGE_QA": "knowledge_qa",
            "SMALL_TALK": "knowledge_qa",
        }[intent],
        collection_id=conversation.collection_id,
        status="queued",
        stage="queued",
        input_payload=input_payload,
        output_payload={},
    )
    db.add(job)
    db.flush()

    if intent == "CASE_GENERATE":
        previous_generations = db.scalars(
            select(ConversationOperation).where(
                ConversationOperation.conversation_id == conversation.id,
                ConversationOperation.intent == "CASE_GENERATE",
                ConversationOperation.status == "awaiting_confirmation",
                ConversationOperation.id != operation_id,
            )
        ).all()
        for previous in previous_generations:
            previous.status = "cancelled"
            previous.completed_at = datetime.now(UTC)
            previous.result = {
                **dict(previous.result),
                "discarded": True,
                "superseded_by": str(operation_id) if operation_id else None,
            }
            db.execute(
                update(ConversationOperation)
                .where(
                    ConversationOperation.message_id == previous.message_id,
                    ConversationOperation.sequence > previous.sequence,
                    ConversationOperation.status == "queued",
                )
                .values(status="cancelled", completed_at=datetime.now(UTC))
            )
        # Keep candidates live while planning. Quantity resolution needs this
        # inventory, and a failed/new plan must not discard previous work.
        # Replacement vs append is applied atomically when results are saved.
        assistant = _new_assistant_message(
            conversation.id,
            content="",
            intent=intent,
            confidence=confidence,
            status="running",
            target_case_ids=target_ids,
            metadata={
                "workflow": True,
                **({"direct_generation": True} if direct else {"brief_operation": brief_operation}),
            },
        )
        task_name = "casepilot.agent.generate" if direct else "casepilot.agent.draft_brief"
        action: dict[str, Any] = {
            "type": "generation" if direct else "test_brief",
            "job_id": str(job.id),
        }
    elif intent in {"KNOWLEDGE_QA", "SMALL_TALK"} | ANALYSIS_INTENTS:
        assistant = _new_assistant_message(
            conversation.id,
            content=(
                f"本次检查 {len(case_context)} 条用例。\n"
                "执行步骤：读取用例与需求依据 → 检查问题并记录用例引用 → 汇总建议。\n"
                "检查过程不会修改用例。"
                if intent in ANALYSIS_INTENTS
                else ""
            ),
            intent=intent,
            confidence=confidence,
            status="running",
            target_case_ids=target_ids,
            metadata={
                "hidden_progress": intent not in ANALYSIS_INTENTS,
                "analysis_kind": intent,
                "target_count": len(case_context),
            },
        )
        task_name = "casepilot.agent.answer_question"
        action = {
            "type": "small_talk" if intent == "SMALL_TALK" else "knowledge_qa",
            "job_id": str(job.id),
        }
    else:
        formal_targets = [
            {"case_id": item["ref"], "base_revision_id": item["snapshot"]["current_revision_id"]}
            for item in case_context
            if item["target_type"] == "formal"
        ]
        from casepilot_api.collection_references import capture_reference_binding

        change_set = CaseChangeSet(
            reference_binding=capture_reference_binding(db, conversation, payload),
            conversation_id=conversation.id,
            generation_job_id=job.id,
            instruction=payload.content.strip(),
            scope=payload.scope,
            status="generating",
            items=[],
            created_by=account.id,
        )
        db.add(change_set)
        db.flush()
        input_payload.update(
            {
                "instruction": payload.content.strip(),
                "change_set_id": str(change_set.id),
                "formal_targets": formal_targets,
                "candidate_targets": [
                    item.model_dump(mode="json") for item in payload.target_candidate_snapshots
                ],
            }
        )
        job.input_payload = input_payload
        assistant = _new_assistant_message(
            conversation.id,
            content=(
                f"正在为 {len(formal_targets) + len(payload.target_candidate_snapshots)} "
                "条用例生成字段差异。"
            ),
            intent=intent,
            confidence=confidence,
            status="running",
            target_case_ids=[
                *target_ids,
                *(item.ref for item in payload.target_candidate_snapshots),
            ],
            metadata={
                "change_set_id": str(change_set.id),
                "task_revision": input_payload.get("task_revision", 1),
                "task_case_count": len(
                    set(previous_items) | {item["ref"] for item in case_context}
                ),
            },
        )
        task_name = "casepilot.agent.rewrite_batch"
        action = {"type": "change_set", "job_id": str(job.id), "change_set_id": str(change_set.id)}

    db.add(assistant)
    db.flush()
    assistant.related_job_id = job.id
    job.input_payload = {**dict(job.input_payload), "assistant_message_id": str(assistant.id)}
    context_update = {
        **dict(conversation.context),
        "active_job_id": str(job.id),
        "last_intent": intent,
        "phase": ("generating" if direct else "brief_drafting")
        if intent == "CASE_GENERATE"
        else dict(conversation.context).get("phase", "maintenance"),
    }
    if intent in {"CASE_GENERATE", "CASE_MODIFY", "CASE_DELETE"}:
        context_update["active_operation_id"] = str(operation_id) if operation_id else None
    if intent == "CASE_GENERATE":
        context_update["generation_target_module_path"] = input_payload["target_module_path"]
        context_update["generation_target_module_exact"] = input_payload["target_module_exact"]
        context_update.pop("pending_predecessor_job_id", None)
        context_update["generation_strategy"] = payload.generation_strategy
        context_update["generation_source_collection_ids"] = [
            str(value) for value in payload.source_collection_ids
        ]
    conversation.context = context_update
    conversation.updated_at = datetime.now(UTC)
    db.flush()
    return assistant, action, task_name


def _validate_reuse_source(db, conversation, account, source):
    if source.get("test_object_match") != "same":
        raise HTTPException(409, "generation_asset_changed")
    if source.get("kind") == "excel":
        try:
            document_id = UUID(str(source.get("document_id", "")))
        except ValueError as exc:
            raise HTTPException(409, "generation_asset_changed") from exc
        row = db.execute(
            select(KnowledgeDocument, KnowledgeSource)
            .join(KnowledgeSource, KnowledgeSource.id == KnowledgeDocument.source_id)
            .where(
                KnowledgeDocument.id == document_id,
                KnowledgeDocument.space_id == conversation.space_id,
                KnowledgeSource.space_id == conversation.space_id,
                KnowledgeSource.deleted_at.is_(None),
            )
            .with_for_update()
        ).first()
        if row is None:
            raise HTTPException(409, "generation_asset_changed")
        document, origin = row
        if (
            document.status != "ready"
            or origin.status != "ready"
            or document.version != source.get("document_version")
            or document.checksum != source.get("document_checksum")
            or (document.expires_at and document.expires_at <= datetime.now(UTC))
            or (origin.persistence == "temporary" and origin.account_id != account.id)
        ):
            raise HTTPException(409, "generation_asset_changed")
        return
    try:
        case_id = UUID(str(source.get("case_id", "")))
    except ValueError as exc:
        raise HTTPException(409, "generation_asset_changed") from exc
    case = db.scalar(select(TestCase).where(TestCase.id == case_id).with_for_update())
    if (
        case is None
        or case.deleted_at is not None
        or case.space_id != conversation.space_id
        or str(case.current_revision_id) != str(source["snapshot"].get("current_revision_id"))
    ):
        raise HTTPException(409, "generation_asset_changed")
