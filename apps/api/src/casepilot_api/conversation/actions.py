"""Gate a proposed action, resolve its targets and select a domain handler."""

import json
import re
from datetime import UTC, datetime
from hashlib import sha256
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from casepilot_api.candidate_scope import active_candidate_scope
from casepilot_api.case_management import case_to_view, ensure_collection
from casepilot_api.case_scope import requested_new_module
from casepilot_api.conversation import runtime
from casepilot_api.conversation.collections import _collection_gate
from casepilot_api.conversation.intents import (
    ANALYSIS_INTENTS,
    ASSET_INTENTS,
    CURRENT_CASE_REFERENCE,
    PENDING_CANDIDATE_SCOPE,
    small_talk_response,
)
from casepilot_api.conversation.jobs import _validate_reuse_source, prepare_job
from casepilot_api.conversation.messages import _new_assistant_message
from casepilot_api.conversation.mutations import _link_rewrite_round
from casepilot_api.conversation.runtime import settings
from casepilot_api.conversation.scope import (
    _expand_conversation_targets,
    _inventory_summary,
    _is_inventory_query,
    _resolve_action_scope,
    _resolve_workbench_scope,
)
from casepilot_api.generation_strategy import GenerationChoice
from casepilot_api.models import (
    CaseChangeSet,
    CaseCollection,
    CollectionCaseMembership,
    Conversation,
    ConversationMessage,
    ConversationOperation,
    GenerationJob,
    TestCase,
    TestCaseRevision,
    WorkspaceCandidate,
    WorkspaceTestBrief,
)
from casepilot_api.rewrite_state import settle_draft
from casepilot_api.schemas import ConversationMessageCreate


def _generation_input_hash(instruction: str, content: str) -> str:
    return sha256(json.dumps([instruction, content], ensure_ascii=False).encode()).hexdigest()


def _generation_choice_for_action(operation, instruction, content):
    """Carry only this operation's validated interpretation through collection approval."""
    from openai import APIConnectionError, APIStatusError

    from casepilot_api.model_client import model_failure_detail

    if operation is not None:
        state = dict(operation.payload)
        pending = state.pop("pending_generation_choice", None)
        if pending is not None:
            operation.payload = state
            if (
                state.get("collection_confirmation_request")
                and not state.get("collection_confirmation_receipt")
                and pending.get("instruction_hash") == _generation_input_hash(instruction, content)
            ):
                return GenerationChoice.model_validate(pending["choice"])
    try:
        return runtime.interpret_generation_choice(instruction, settings)
    except (APIConnectionError, APIStatusError, TimeoutError) as error:
        raise HTTPException(status_code=503, detail=model_failure_detail(error)) from error


def _start_action(
    db: Session,
    account: Any,
    conversation: Conversation,
    user_message: ConversationMessage,
    payload: ConversationMessageCreate,
    intent: str,
    confidence: float,
    operation_id: UUID | None = None,
    confirmed_targets: bool = False,
    confirm_modification: bool = False,
    resolved_collection: tuple[list[dict[str, str]], UUID | None] | None = None,
    controlled_workbench: bool = False,
) -> tuple[ConversationMessage, dict[str, Any], str | None]:
    from casepilot_api.collection_references import merge_references

    payload = merge_references(db, conversation, payload)
    instruction = user_message.content if user_message is not None else payload.content
    generation_details = None
    generation_operation = None
    if settings.agent_provider != "mock" and intent == "CASE_GENERATE":
        generation_operation = db.get(ConversationOperation, operation_id) if operation_id else None
        generation_details = _generation_choice_for_action(
            generation_operation, instruction, payload.content
        )
    if intent == "CASE_GENERATE":
        # The instruction is authoritative for each turn. A strategy carried by
        # the workspace can describe an earlier asset-reuse task and must not
        # turn a fresh generation request into a rewrite of existing cases.
        strategy = (
            generation_details or runtime.interpret_generation_choice(instruction, settings)
        ).strategy
        if (
            generation_details
            and generation_details.brief_action == "revise"
            and not generation_details.strategy_change_requested
        ):
            latest_brief = db.scalar(
                select(WorkspaceTestBrief)
                .where(WorkspaceTestBrief.conversation_id == conversation.id)
                .order_by(WorkspaceTestBrief.version.desc())
            )
            if latest_brief and latest_brief.content.get("generation_strategy"):
                strategy = latest_brief.content["generation_strategy"]
        if (
            generation_details
            and generation_details.continue_cases
            and not generation_details.strategy_change_requested
            and not generation_details.rewrite_existing_assets
        ):
            # Keeping current candidates is continuation, not asset discovery.
            strategy = "generate"
        payload = payload.model_copy(update={"generation_strategy": strategy})
    rewrite_instruction = re.sub(
        r"(?:不要|无需|禁止|勿|不(?:得)?)(?:修改|改写|重写)[^，,。；;\n]*", "", instruction
    )
    asset_rewrite = (
        intent == "CASE_GENERATE"
        and payload.generation_strategy == "select_and_generate"
        and (
            generation_details.rewrite_existing_assets
            if generation_details
            else (
                bool(re.search(r"改写|修改|重写", rewrite_instruction))
                and not re.search(r"测试点|重新规划", instruction)
            )
        )
        and bool(
            payload.targets
            or payload.target_case_ids
            or payload.target_candidate_snapshots
            or (
                conversation.collection_id
                and db.scalar(
                    select(CollectionCaseMembership.test_case_id)
                    .where(CollectionCaseMembership.collection_id == conversation.collection_id)
                    .limit(1)
                )
            )
            or db.scalar(
                select(WorkspaceCandidate.id)
                .where(
                    WorkspaceCandidate.conversation_id == conversation.id,
                    active_candidate_scope(conversation),
                    WorkspaceCandidate.status == "candidate",
                )
                .limit(1)
            )
        )
    )
    # Confirming an unchanged, resolved preview introduces no collection request.
    # Reinterpreting its old instruction can fail or redirect an already approved
    # scope. Target expansion below still checks membership and current revisions.
    confirmed_rewrite = (
        intent == "CASE_MODIFY"
        and confirm_modification
        and confirmed_targets
        and conversation.collection_id is not None
    )
    collection_gate = (
        None
        if confirmed_rewrite
        else _collection_gate(
            db,
            conversation,
            payload,
            intent,
            confidence,
            operation_id,
            resolved_collection=resolved_collection,
        )
    )
    if collection_gate is not None:
        if (
            generation_operation is not None
            and collection_gate[1].get("type") == "collection_confirmation"
            and isinstance(generation_details, GenerationChoice)
        ):
            generation_operation.payload = {
                **generation_operation.payload,
                "pending_generation_choice": {
                    "instruction_hash": _generation_input_hash(instruction, payload.content),
                    "choice": generation_details.model_dump(mode="json"),
                },
            }
        return collection_gate
    if (
        intent == "CASE_GENERATE"
        and payload.generation_strategy in {"select", "select_and_generate"}
        and not asset_rewrite
        and not (
            operation_id
            and db.get(ConversationOperation, operation_id).payload.get(
                "reuse_destination_approved"
            )
        )
        and not dict(conversation.context).get("generation_output_collection_created")
        and not (
            payload.generation_strategy == "select_and_generate"
            and db.scalar(
                select(GenerationJob.id)
                .where(
                    GenerationJob.input_payload["conversation_id"].astext == str(conversation.id),
                    GenerationJob.operation.in_(["draft_brief", "generate"]),
                )
                .limit(1)
            )
        )
        and not db.scalar(
            select(WorkspaceTestBrief.id)
            .where(WorkspaceTestBrief.conversation_id == conversation.id)
            .limit(1)
        )
    ):
        raise HTTPException(422, "generation_new_collection_required")
    if intent == "UNRESOLVED":
        assistant = _new_assistant_message(
            conversation.id,
            content="我还不能可靠判断这句话要执行什么操作，请补充具体对象和期望动作。",
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    if intent == "SMALL_TALK":
        assistant = _new_assistant_message(
            conversation.id,
            content=small_talk_response(payload.content),
            intent=intent,
            confidence=confidence,
            status="completed",
            target_case_ids=[],
            metadata={"instant_response": True},
        )
        db.add(assistant)
        conversation.context = {**dict(conversation.context), "last_intent": intent}
        conversation.updated_at = datetime.now(UTC)
        db.flush()
        return assistant, {"type": "small_talk"}, None
    new_module = (
        generation_details.new_module
        if generation_details
        else requested_new_module(payload.content)
        if settings.agent_provider == "mock"
        else ""
    )
    if new_module and (
        generation_details.create_empty_module
        if generation_details
        else re.search(
            r"空模块|(?:只|仅)(?:需|要)?(?:创建|新增|增加|添加).{0,20}模块|不生成.{0,8}用例",
            payload.content,
        )
    ):
        if controlled_workbench:
            raise HTTPException(409, "workbench_module_creation_requires_explicit_control")
        if new_module == "空":
            assistant = _new_assistant_message(
                conversation.id,
                content="请提供新模块名称。",
                intent=intent,
                confidence=confidence,
                status="awaiting_clarification",
                target_case_ids=[],
            )
            db.add(assistant)
            db.flush()
            return assistant, {"type": "clarification"}, None
        collection = ensure_collection(db, account, conversation.collection_id)
        db.refresh(collection, with_for_update=True)
        notes = list(collection.mind_map_notes or [])
        if not any(
            item.get("kind") == "module" and item.get("module") == new_module for item in notes
        ):
            collection.mind_map_notes = [
                *notes,
                {
                    "id": f"note-{uuid4().hex}",
                    "kind": "module",
                    "parent_id": "collection-root",
                    "text": new_module,
                    "module": new_module,
                },
            ]
        if operation_id:
            operation = db.get(ConversationOperation, operation_id)
            operation.payload = {**dict(operation.payload), "action": "MODULE_CREATE"}
            operation.result = {"module_path": new_module}
        assistant = _new_assistant_message(
            conversation.id,
            content=f"已创建模块「{new_module}」，可继续为该模块生成用例。",
            intent=intent,
            confidence=confidence,
            status="completed",
            target_case_ids=[],
            metadata={"action": "module_created", "module_path": new_module},
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "module_created", "module_path": new_module}, None
    operation = db.get(ConversationOperation, operation_id) if operation_id else None
    payload = _link_rewrite_round(db, conversation, operation, payload)
    canonical = dict(conversation.context).get("workbench_selection") or {}
    compute_mode = bool(
        intent == "CASE_MODIFY"
        and operation is not None
        and canonical.get("items")
        and (
            controlled_workbench
            or dict(operation.payload).get("preparation_mode") == "canonical_draft_compute"
        )
    )
    if compute_mode:
        controlled_workbench = True
        operation.payload = {
            **dict(operation.payload),
            "preparation_mode": "canonical_draft_compute",
        }
    plan = dict(operation.payload).get("plan", {}) if operation else {}
    questions = plan.get("clarification_questions", [])
    if (
        settings.agent_provider == "mock"
        and intent == "CASE_MODIFY"
        and re.fullmatch(
            r"\s*(?:请|帮我)?(?:重写|改写|优化|修改)(?:一下)?[^，,。；;：:\n]{0,100}(?:用例|一下)[。！!]?\s*",
            payload.content,
        )
        and not re.search(
            r"标题|步骤|优先级|预期|前置|补充|增加|删除|改为|改成|覆盖", payload.content
        )
        and not (
            operation and dict(operation.payload).get("rewrite_draft", {}).get("requirements_ready")
        )
    ):
        questions = ["希望修改哪些内容或达到什么效果？请补充重写方向，以及需要保留的内容。"]
    if (
        settings.agent_provider == "mock"
        and _is_inventory_query(intent, payload.content)
        and "TARGET_EVIDENCE_NOT_IN_REQUEST" in plan.get("reason_codes", [])
    ):
        questions = []
    if (
        settings.agent_provider == "mock"
        and questions
        and (intent == "CASE_QUERY" or (plan.get("changes") and intent == "CASE_MODIFY"))
        and dict(conversation.context).get("phase") == "candidate_review"
        and PENDING_CANDIDATE_SCOPE.search(payload.content)
        and all(re.search(r"指定|指明|具体|哪|范围|编号|名称", question) for question in questions)
    ):
        # Candidate membership is authoritative; the model need not ask the user
        # to repeat identities for an explicitly named remaining-candidate set.
        questions = []
    target_questions = (
        plan.get("clarification_kind") == "scope"
        if settings.agent_provider != "mock"
        else all(
            re.search(r"指定|指明|哪.*用例|范围|编号|模块名称", question) for question in questions
        )
    )
    needs_clarification = (
        questions
        and not confirm_modification
        and not (
            target_questions
            and (
                # Scope selection has the full catalog; routing only knows intent.
                # Let the selector resolve scope questions instead of blocking it.
                (settings.agent_provider != "mock" and intent in ASSET_INTENTS)
                or confirmed_targets
                or (
                    payload.source_operation_id
                    and payload.targets
                    and plan.get("target_kind") == "none"
                )
            )
        )
    )
    if needs_clarification and intent != "CASE_MODIFY":
        assistant = _new_assistant_message(
            conversation.id,
            content="\n".join(questions),
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    scope_text = plan.get("target_text") if plan.get("routing_source") == "semantic" else None
    if confirmed_targets:
        payload, scope_error = _expand_conversation_targets(db, conversation, payload), None
    elif (
        controlled_workbench
        and dict(conversation.context).get("workbench_selection")
        and intent in {"CASE_MODIFY", "CASE_DELETE"}
    ):
        payload, scope_error = _resolve_workbench_scope(db, conversation, payload, intent)
    else:
        # Semantic selection needs the original scope as well as the latest change.
        payload, scope_error = _resolve_action_scope(
            db,
            conversation,
            payload.model_copy(update={"content": payload.content.rsplit("\n补充说明：", 1)[-1]})
            if settings.agent_provider == "mock" and "\n补充说明：" in payload.content
            else payload,
            # Asset discovery is transported as generation, but its eventual
            # rewrite must bind a mutation scope before the asset review.
            "CASE_MODIFY" if asset_rewrite else intent,
            scope_text or None,
        )
        if operation:
            payload = payload.model_copy(
                update={"content": str(operation.payload.get("instruction") or payload.content)}
            )
    if scope_error:
        if operation is not None and intent == "CASE_MODIFY":
            operation.target = {**dict(operation.target), "resolved": False}
            operation.payload = {**dict(operation.payload), "modification_confirmation": None}
        assistant = _new_assistant_message(
            conversation.id,
            content=scope_error,
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    if operation_id:
        operation = db.get(ConversationOperation, operation_id)
        if operation is not None:
            operation.target = {
                **dict(operation.target),
                "case_ids": [str(item) for item in payload.target_case_ids],
                "candidate_refs": [item.ref for item in payload.target_candidate_snapshots],
                "resolved": intent != "CASE_MODIFY"
                or bool(payload.target_case_ids or payload.target_candidate_snapshots),
            }
            if intent in ASSET_INTENTS:
                refs = [("case_ids", str(item)) for item in payload.target_case_ids]
                refs += [
                    ("candidate_refs", item.ref) for item in payload.target_candidate_snapshots
                ]
                selections = []
                for offset in range(0, len(refs), 100):
                    group = refs[offset : offset + 100]
                    selections.append(
                        {
                            "label": f"{len(group)} cases",
                            "target": {
                                "kind": "case",
                                "case_ids": [ref for kind, ref in group if kind == "case_ids"],
                                "candidate_refs": [
                                    ref for kind, ref in group if kind == "candidate_refs"
                                ],
                            },
                        }
                    )
                conversation.context = {
                    **dict(conversation.context),
                    "selected_targets": selections,
                }
    if needs_clarification and intent == "CASE_MODIFY":
        # Scope and requirements are independent: retain resolved identities even
        # while asking for direction, so a short reply can resume this same draft.
        if operation is not None:
            operation.payload = {
                **dict(operation.payload),
                "modification_confirmation": None,
                "rewrite_draft": {
                    **dict(operation.payload).get("rewrite_draft", {}),
                    "version": 1,
                    "scope_instruction": str(plan.get("target_text") or payload.content),
                    "requirements": payload.content,
                    "requirements_ready": False,
                    "scope_resolved": bool(
                        payload.target_case_ids or payload.target_candidate_snapshots
                    ),
                },
            }
        assistant = _new_assistant_message(
            conversation.id,
            content="\n".join(questions),
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[str(item) for item in payload.target_case_ids],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    if intent == "CASE_MODIFY":
        payload = _link_rewrite_round(db, conversation, operation, payload, user_message.content)
    target_ids = [str(item) for item in payload.target_case_ids]
    case_context: list[dict[str, Any]] = [
        {"ref": item.ref, "target_type": "candidate", "snapshot": item.snapshot}
        for item in payload.target_candidate_snapshots
    ]
    canonical = dict(conversation.context).get("workbench_selection")
    if payload.target_case_ids:
        rows = db.execute(
            select(TestCase, TestCaseRevision)
            .join(TestCaseRevision, TestCaseRevision.id == TestCase.current_revision_id)
            .where(
                TestCase.id.in_(payload.target_case_ids),
                TestCase.space_id == conversation.space_id,
                TestCase.deleted_at.is_(None),
            )
        ).all()
        indexed = {item.id: (item, revision) for item, revision in rows}
        if set(indexed) != set(payload.target_case_ids):
            raise HTTPException(status_code=404, detail="test_case_not_found")
        memberships: dict[UUID, list[UUID]] = {case_id: [] for case_id in indexed}
        if canonical:
            for case_id, collection_id in db.execute(
                select(
                    CollectionCaseMembership.test_case_id, CollectionCaseMembership.collection_id
                )
                .join(CaseCollection, CaseCollection.id == CollectionCaseMembership.collection_id)
                .where(
                    CollectionCaseMembership.test_case_id.in_(indexed),
                    CaseCollection.space_id == conversation.space_id,
                    CaseCollection.deleted_at.is_(None),
                )
                .order_by(CollectionCaseMembership.collection_id)
            ):
                memberships[case_id].append(collection_id)
        for case_id in payload.target_case_ids:
            test_case, revision = indexed[case_id]
            case_context.append(
                {
                    "ref": str(test_case.id),
                    "target_type": "formal",
                    "snapshot": case_to_view(
                        db,
                        test_case,
                        prepared=(
                            revision,
                            memberships[case_id] if canonical else [conversation.collection_id],
                            [],
                            None,
                        ),
                    ).model_dump(mode="json"),
                }
            )

    if canonical:
        # Canonical projection and semantic selectors may order identical refs
        # differently; confirmation equality is about exact content, not ordering.
        case_context.sort(key=lambda item: (item["target_type"], item["ref"]))
    if canonical and intent in {"CASE_MODIFY", "CASE_DELETE"}:
        from casepilot_api.workbench_selection import _resolve_sources

        _resolve_sources(db, account, conversation, canonical.get("items", []))
        allowed = {item["ref"]: str(item["version"]) for item in canonical.get("items", [])}
        for item in case_context:
            key = f"{'asset' if item['target_type'] == 'formal' else 'candidate'}:{item['ref']}"
            if key not in allowed:
                raise HTTPException(409, "workbench_selection_target_conflict")
            if (
                item["target_type"] == "formal"
                and str(item["snapshot"].get("current_revision_id")) != allowed[key]
            ):
                raise HTTPException(409, "workbench_source_changed")

    if operation_id:
        operation = db.get(ConversationOperation, operation_id)
        if operation is not None:
            operation.result = {
                **dict(operation.result),
                "scope_versions": {
                    item["ref"]: item["snapshot"].get("current_revision_id")
                    for item in case_context
                    if item["target_type"] == "formal"
                },
                "scope_modules": sorted(
                    {str(item["snapshot"].get("module") or "") for item in case_context}
                ),
                "scope_count": len(case_context),
                **(
                    {"query_cases": [item["snapshot"] for item in case_context]}
                    if intent == "CASE_QUERY"
                    else {}
                ),
            }

    if (
        intent == "KNOWLEDGE_QA"
        and CURRENT_CASE_REFERENCE.search(payload.content)
        and not case_context
    ):
        assistant = _new_assistant_message(
            conversation.id,
            content="请先在当前集合中选中一条用例，再询问它的问题；我会依据该用例的步骤和预期结果回答。",
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None

    if intent == "CASE_QUERY":
        return _answer_query(db, conversation, payload, plan, case_context, confidence)
    if intent == "CASE_DELETE":
        return _propose_delete(db, account, conversation, payload, case_context, confidence)

    if intent in ANALYSIS_INTENTS and not case_context:
        assistant = _new_assistant_message(
            conversation.id,
            content="当前范围没有可检查的用例，请选择模块或用例。",
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    if intent == "CASE_MODIFY" and operation is not None:
        if operation.payload.get("asset_reference_sources"):
            for source in operation.payload["asset_reference_sources"]:
                _validate_reuse_source(db, conversation, account, source)
            scope = sorted(item["ref"] for item in case_context)
            confirmed_scope = operation.payload.get("asset_reference_target_scope")
            if confirmed_scope is not None and scope != confirmed_scope:
                raise HTTPException(409, "asset_target_scope_changed")
            operation.payload = {
                **dict(operation.payload),
                "asset_reference_target_scope": scope or None,
            }
        operation.requires_confirmation = True
        # Confirmation is bound to exact resolved assets and their current contents.
        # A supplement or a changed asset always needs a fresh preview.
        confirmation = {"instruction": payload.content, "cases": case_context}
        pending = dict(operation.payload).get("modification_confirmation")
        compute_draft = compute_mode and bool(case_context) and bool(payload.content.strip())
        if not compute_draft and (not confirm_modification or pending != confirmation):
            operation.payload = {
                **dict(operation.payload),
                "modification_confirmation": confirmation,
                "rewrite_draft": settle_draft(
                    {
                        **dict(operation.payload).get("rewrite_draft", {}),
                        "version": 1,
                        "scope_instruction": str(
                            dict(operation.payload)
                            .get("rewrite_draft", {})
                            .get("scope_instruction")
                            or plan.get("target_text")
                            or payload.content
                        ),
                        "requirements": payload.content,
                        "requirements_ready": bool(payload.content.strip()),
                    },
                    scope_resolved=bool(case_context),
                    confirmation=confirmation,
                    dispatched=False,
                ),
            }
            if not case_context:
                content = "请指定要修改的模块、用例编号或选中用例。"
            else:
                labels = [
                    str(item["snapshot"].get("case_key") or item["ref"])
                    + "："
                    + str(item["snapshot"].get("title") or "")
                    for item in case_context[:10]
                ]
                content = (
                    f"请确认本轮修改：共 {len(case_context)} 条用例。\n"
                    + "\n".join(f"- {label}" for label in labels)
                    + ("\n其余用例包含在本次已解析范围内。" if len(case_context) > 10 else "")
                    + "\n\n修改要求：\n"
                    + payload.content
                    + "\n\n确认后生成修改建议，审阅采纳后才会保存。"
                    + "也可以补充范围、修改要求或保留约束。"
                )
            assistant = _new_assistant_message(
                conversation.id,
                content=content,
                intent=intent,
                confidence=confidence,
                status="awaiting_clarification",
                target_case_ids=target_ids,
                metadata={"modification_confirmation": bool(case_context)},
            )
            db.add(assistant)
            db.flush()
            return assistant, {"type": "clarification"}, None
        if compute_draft:
            # This authorizes private draft computation, NOT human approval.
            # Final reviewed writes still require apply_change_set's exact gates.
            operation.payload = {
                **dict(operation.payload),
                "modification_confirmation": None,
                "prepared_modification": {
                    **confirmation,
                    "selection_version": canonical["version"],
                    "destination_collection_id": str(conversation.collection_id)
                    if conversation.collection_id
                    else None,
                    "sources": [
                        {
                            "ref": f"{'asset' if item['target_type'] == 'formal' else 'candidate'}:"
                            + item["ref"],
                            "version": str(item["snapshot"]["current_revision_id"])
                            if item["target_type"] == "formal"
                            else str(
                                next(
                                    value.version
                                    for value in payload.target_candidate_snapshots
                                    if value.ref == item["ref"]
                                )
                            ),
                        }
                        for item in case_context
                    ],
                    "document_ids": list(map(str, payload.document_ids)),
                    "knowledge_source_ids": list(map(str, payload.knowledge_source_ids)),
                },
                "rewrite_draft": settle_draft(
                    {
                        **dict(operation.payload).get("rewrite_draft", {}),
                        "version": 1,
                        "scope_instruction": str(plan.get("target_text") or payload.content),
                        "requirements": payload.content,
                        "requirements_ready": True,
                    },
                    scope_resolved=True,
                    confirmation=None,
                    dispatched=True,
                ),
            }
        else:
            operation.payload = {
                **dict(operation.payload),
                "modification_confirmation": None,
                "last_confirmed_modification": confirmation,
            }

    return prepare_job(
        db,
        account,
        conversation,
        user_message,
        payload,
        intent,
        confidence,
        operation=operation,
        operation_id=operation_id,
        case_context=case_context,
        target_ids=target_ids,
        generation_details=generation_details,
        instruction=instruction,
        asset_rewrite=asset_rewrite,
        controlled_workbench=controlled_workbench,
    )


def _answer_query(db, conversation, payload, plan, case_context, confidence):
    intent = "CASE_QUERY"
    items = [item["snapshot"] for item in case_context]
    summary = (
        "当前范围没有匹配用例。"
        if not items
        else f"匹配 {len(items)} 条用例：\n"
        + "\n".join(
            f"- {item.get('case_key', item.get('title', '候选'))}｜"
            f"{item.get('title', '')}｜{item.get('module') or '未分类'}"
            for item in items
        )
    )
    query_presentation = plan.get("query_presentation", "cases")
    if (
        query_presentation in {"inventory", "session_summary"}
        or settings.agent_provider == "mock"
        and _is_inventory_query(intent, payload.content)
    ):
        summary = _inventory_summary(case_context)
        if (
            query_presentation == "session_summary"
            or settings.agent_provider == "mock"
            and re.search(r"本次.*(?:新增|改写|删除).*结果", payload.content)
        ):
            incorporated = list(
                db.scalars(
                    select(WorkspaceCandidate).where(
                        WorkspaceCandidate.conversation_id == conversation.id,
                        WorkspaceCandidate.status == "incorporated",
                    )
                )
            )
            changes = list(
                db.scalars(
                    select(CaseChangeSet).where(CaseChangeSet.conversation_id == conversation.id)
                )
            )
            modified, deleted = set(), set()
            for change in changes:
                for item in change.items:
                    if item.get("status") != "applied":
                        continue
                    if item.get("operation", "modify") == "modify":
                        modified.add(item["ref"])
                    elif item.get("operation") == "delete":
                        deleted.add(item["ref"])
            summary += (
                f"\n本次会话累计纳入 {len(incorporated)} 条；已采纳改写涉及 "
                f"{len(modified)} 条用例（多轮去重）；"
                f"已确认删除 {len(deleted)} 条。改写数量包含候选阶段的修改。"
            )
    assistant = _new_assistant_message(
        conversation.id,
        content=summary,
        intent=intent,
        confidence=confidence,
        status="completed",
        target_case_ids=[item["ref"] for item in case_context],
        metadata={"result_count": len(items), "retrieval_performed": False},
    )
    db.add(assistant)
    db.flush()
    return assistant, {"type": "case_query", "count": len(items)}, None


def _propose_delete(db, account, conversation, payload, case_context, confidence):
    intent = "CASE_DELETE"
    if not case_context:
        assistant = _new_assistant_message(
            conversation.id,
            content="请先选择当前用例或当前模块，再说明删除原因。",
            intent=intent,
            confidence=confidence,
            status="awaiting_clarification",
            target_case_ids=[],
        )
        db.add(assistant)
        db.flush()
        return assistant, {"type": "clarification"}, None
    items = [
        {
            "operation": "delete",
            "ref": item["ref"],
            "target_type": item["target_type"],
            **(
                {
                    "test_case_id": item["ref"],
                    "base_revision_id": item["snapshot"]["current_revision_id"],
                }
                if item["target_type"] == "formal"
                else {
                    "base_version": next(
                        target.version
                        for target in payload.target_candidate_snapshots
                        if target.ref == item["ref"]
                    )
                }
            ),
            "base_snapshot": item["snapshot"],
            "proposed_snapshot": item["snapshot"],
            "field_diff": [{"field": "delete", "before": False, "after": True}],
            "status": "pending",
        }
        for item in case_context
    ]
    from casepilot_api.collection_references import capture_reference_binding

    change_set = CaseChangeSet(
        reference_binding=capture_reference_binding(db, conversation, payload),
        conversation_id=conversation.id,
        generation_job_id=None,
        instruction=payload.content.strip(),
        scope=payload.scope,
        status="ready",
        items=items,
        created_by=account.id,
    )
    db.add(change_set)
    db.flush()
    assistant = _new_assistant_message(
        conversation.id,
        content=(
            f"将软删除 {sum(item['target_type'] == 'formal' for item in items)} 条正式用例，"
            f"丢弃 {sum(item['target_type'] == 'candidate' for item in items)} 条候选。"
            "请审阅清单并确认；取消不会改变任何资产。"
        ),
        intent=intent,
        confidence=confidence,
        status="awaiting_confirmation",
        target_case_ids=[item["ref"] for item in items],
        metadata={"change_set_id": str(change_set.id), "operation": "delete"},
    )
    db.add(assistant)
    db.flush()
    return (assistant, {"type": "change_set", "change_set_id": str(change_set.id)}, None)
