"""Structured, review-only suggestions for a chat without a destination."""

import re
from contextlib import suppress
from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated, Literal

from casepilot_agent.codex_voice_generation import (
    VoiceGenerationError,
    build_generation_request,
    validate_generation_output,
)
from casepilot_agent.contracts import MAX_CASE_STEPS, SourceRef
from fastapi import HTTPException
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    model_validator,
)
from sqlalchemy import select

from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.codex_workflow import (
    batch_duplicate_error,
    pending_preview_plan,
    record_step,
    workflow,
)
from casepilot_api.models import ConversationMessage
from casepilot_api.schemas import ConversationMessageCreate
from casepilot_api.workbench_selection import selection_state

Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1,
                                        pattern=r"^[^\x00\r\n]+$")]
DetailLine = Annotated[Line, Field(max_length=1000)]
StepText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000,
                                           pattern=r"^[^\x00\r\n]*$")]
NOTICE = "通用测试草案，待核实，未入库"


class PreviewStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: StepText
    expected: StepText

    @model_validator(mode="after")
    def require_content(self):
        if not self.action and not self.expected:
            raise ValueError("empty_preview_step")
        return self


class PreviewCase(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: Line = Field(max_length=300)
    platform: Line = Field(max_length=80, description="Applicable platform or scope")
    feature: Line = Field(
        default_factory=str, max_length=60,
        description="所属业务功能。同一功能下使用相同名称，平台、场景和步骤分别填写。",
    )
    test_point: Line = Field(
        max_length=400,
        description="一句话说明触发条件和可观察的验证目标，注明适用平台。",
    )
    priority: Literal["P0", "P1", "P2"]
    case_type: Line = Field(max_length=40)
    precondition: DetailLine
    steps: list[PreviewStep] = Field(min_length=1, max_length=MAX_CASE_STEPS)

    @model_validator(mode="before")
    @classmethod
    def read_single_step_preview(cls, data):
        # Retain saved previews and in-flight calls made with the original tool schema.
        if isinstance(data, dict) and "steps" not in data and {"action", "expected"} <= data.keys():
            data = data.copy()
            data["steps"] = [{"action": data.pop("action"), "expected": data.pop("expected")}]
        return data

    def render(self, index: int) -> str:
        indent = " " * (len(str(index)) + 2)
        feature = f"{self.feature} · " if self.feature else ""
        lines = [
            f"{index}. **{self.title}** · {feature}{self.platform} · "
            f"{self.priority} · {self.case_type}",
            f"{indent}**测试点** {self.test_point}",
            f"{indent}**前提** {self.precondition}",
        ]
        action_number = 0
        for step in self.steps:
            if step.action:
                action_number += 1
                suffix = f" {action_number}" if len(self.steps) > 1 else ""
                lines.append(f"{indent}**操作{suffix}** {step.action}")
            if step.expected:
                lines.append(f"{indent}**建议结果** {step.expected}")
        return "  \n".join(lines)


class ChatPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: Line = Field(max_length=120, description="Short product and module name")
    cases: list[PreviewCase] = Field(min_length=1, max_length=20)
    review_notes: list[DetailLine] = Field(max_length=8)

    @property
    def points(self):
        return [case.test_point for case in self.cases]

    def plan(self, message_id, version):
        plan = {"message_id": str(message_id), "selection_version": version, "points": self.points}
        # Keep pending plans saved before feature grouping byte-for-byte compatible.
        if any(case.feature for case in self.cases):
            plan.update(topic=self.topic, point_features=[case.feature for case in self.cases])
        return plan

    def markdown(self):
        cases = "\n\n".join(c.render(i) for i, c in enumerate(self.cases, 1))
        notes = "\n".join(f"- {note}" for note in self.review_notes)
        return (
            f"**{self.topic} · {len(self.cases)} 条**\n\n{NOTICE}。"
            f"选择集合后可直接生成候选用例，也可先确认测试点。采纳后才会入库。\n\n{cases}"
            + (f"\n\n**待确认**\n\n{notes}" if notes else "")
        )

    def metadata(self):
        return {
            "chat_preview": {"topic": self.topic, "case_count": len(self.cases)},
            "chat_preview_data": self.model_dump(mode="json", exclude_defaults=True),
        }

    def validated_drafts(self, message_id):
        # The provenance is the exact suggestion selected for review. Never cite it
        # as a user requirement, a product spec, or an observed test result.
        rows, refs = [], []
        for i, case in enumerate(self.cases, 1):
            key = f"PREVIEW-{i}"
            refs.append((key, SourceRef(
                label="对话草案 · 未经产品核实", locator=f"conversation_message:{message_id}",
                excerpt=case.render(i),
            )))
            module = self.topic
            if case.feature:
                # The topic and feature are labels, even when they contain A/B or iOS/Android.
                module = self.topic.replace("/", "／")
                feature = case.feature.replace("/", "／")
                path = f"{module}/{feature}"
                if module != feature:
                    module = path if len(path) <= 120 else feature
            rows.append({
                "title": case.title, "module": module, "priority": case.priority,
                "case_type": case.case_type, "tags": [case.platform, "待核实"],
                "preconditions": [case.platform, case.precondition],
                "steps": [
                    {"action": step.action, "expected": step.expected,
                     "evidence_ids": [key] if step.expected else []}
                    for step in case.steps
                ],
            })
        request = build_generation_request(self.topic, max_cases=20)
        return validate_generation_output(
            {"cases": rows, "review_notes": ["通用建议，产品规则待核实", *self.review_notes]},
            replace(request, evidence=tuple(refs)),
        )


def preview_count(content, history):
    """Constrain explicit batch sizes only, never numbers from examples or the assistant."""
    followup = r"(?:请)?继续(?:生成|编写)?[。！!]?|continue[.!]?"
    if re.fullmatch(followup, content.strip(), re.I):
        content = next((row["content"] for row in reversed(history)
                        if row["role"] == "user" and not re.fullmatch(
                            followup, row["content"].strip(), re.I)), "")
    if re.search(r"至少|最多|不少于|不超过|分别|每[个端种]|各|左右|大约|\d\s*[-~至到]", content):
        return None
    matches = re.findall(
        r"(?:用例\s*[,，:：]?\s*(?:共|共计)?\s*(\d{1,2})\s*[条个](?=[\s,，。.!！]|$)"
        r"|(?<![\d.])(\d{1,2})\s*[条个]\s*(?:测试)?用例"
        r"|\b(\d{1,2})\s+(?:test\s+)?cases\b)", content, re.I,
    )
    if len(matches) == 1:
        size = int("".join(matches[0]))
        if 1 <= size <= 20:
            return size
    return None


def preview_tool(bridge, count=None):
    def preview(args):
        if bridge.conversation.collection_id or bridge.project_name:
            return {"error_code": "workbench_destination_changed"}
        try:
            value = ChatPreview.model_validate(args)
            if count and len(value.cases) != count:
                return {
                    "error_code": "requested_case_count_mismatch", "requested_case_count": count,
                    "received_case_count": len(value.cases),
                    "message": "Correct the total and resubmit the complete preview.",
                }
            drafts = value.validated_drafts("pending")
        except ValidationError as error:
            return {"error_code": "invalid_chat_preview",
                    "fields": [list(e["loc"]) for e in error.errors()[:5]]}
        except VoiceGenerationError as error:
            return {"error_code": error.code}
        if duplicate := batch_duplicate_error([c.model_dump() for c in drafts.cases]):
            return duplicate
        if len(set(value.points)) != len(value.cases):
            return {"error_code": "duplicate_chat_preview_point",
                    "message": "Give each case a distinct, specific test point."}
        if len(value.markdown()) > 12000:
            return {"error_code": "shorten_chat_preview"}
        bridge.chat_preview = value
        return {"status": "preview_ready", "case_count": len(value.cases), "saved": False}

    schema = ChatPreview.model_json_schema()
    if count:
        schema["properties"]["cases"].update(minItems=count, maxItems=count)
    return CodexTool(
        "preview_case_drafts",
        "Use for new test designs in unbound chat. Provide the full set of distinct cases "
        "with one test point per case and unresolved questions. The user chooses the "
        "collection and can optionally review test points before generating drafts.",
        schema, preview, effect="plan",
    )


def _preview_message(db, conversation, message_id):
    message = db.scalar(select(ConversationMessage).where(
        ConversationMessage.id == message_id,
        ConversationMessage.conversation_id == conversation.id,
        ConversationMessage.role == "assistant", ConversationMessage.status == "completed",
    ).with_for_update())
    metadata = message.message_metadata if message else {}
    if not metadata.get("chat_preview") or not metadata.get("chat_preview_data"):
        raise HTTPException(404, "chat_preview_not_found")
    return message


def _stored_preview(metadata):
    # Older previews only recorded the original scenario and platform. Keep that
    # compatibility local to saved messages, never accept missing points from tools.
    data = metadata["chat_preview_data"]
    if isinstance(data, dict) and isinstance(data.get("cases"), list):
        data = {**data, "cases": [
            {**case, "test_point": f"{case['platform']} · {case['title']}"}
            if isinstance(case, dict) and "test_point" not in case
            and "platform" in case and "title" in case else case
            for case in data["cases"]
        ]}
    preview = ChatPreview.model_validate(data)
    if len(preview.cases) != metadata["chat_preview"]["case_count"]:
        raise ValueError("invalid_chat_preview")
    return preview


def public_preview_metadata(metadata):
    public = {k: v for k, v in metadata.items() if k != "chat_preview_data"}
    info = public.get("chat_preview", {})
    if (isinstance(info, dict) and info.get("consumed_at") and not info.get("points_confirmed_at")
            and not info.get("direct_generation")):
        # Give historical batches a read-only plan without editing their snapshots.
        with suppress(KeyError, TypeError, ValueError):
            public["chat_preview"] = {**info, "points": _stored_preview(metadata).points}
    return public


def _read_preview(message):
    try:
        preview = _stored_preview(message.message_metadata)
        return preview, preview.validated_drafts(message.id)
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(409, "invalid_chat_preview") from error


def _preview_request(db, account, conversation, preview):
    from casepilot_api.conversation_projects import bind_project

    request = ConversationMessageCreate(content=preview.topic)
    bind_project(db, account.id, conversation, request)
    if conversation.context.get("internal_project"):
        raise HTTPException(409, "chat_preview_project_changed")
    return request


def prepare_preview(db, account, conversation, message_id, destination):
    """Bind the destination and publish the reviewable plan under the conversation lock."""
    from casepilot_api.case_management import create_collection, ensure_collection
    from casepilot_api.schemas import CaseCollectionCreate
    from casepilot_api.submissions import SubmissionTransaction
    from casepilot_api.workbench_selection import SelectionUpdate, update_selection

    message = _preview_message(db, conversation, message_id)
    metadata = message.message_metadata
    info = metadata["chat_preview"]
    choice = destination.model_dump(mode="json")
    if not destination.direct_generation:
        choice.pop("direct_generation")  # Keep legacy destination receipts replayable.
    if info.get("collection_id"):
        if (info["collection_id"] != str(conversation.collection_id)
                or choice != metadata.get("chat_preview_destination")):
            raise HTTPException(409, "collection_confirmation_choice_mismatch")
        return
    selection = selection_state(conversation)
    if (conversation.collection_id or conversation.context.get("internal_project")
            or conversation.context.get("context_build_enabled")
            or (selection and selection["items"])):
        raise HTTPException(409, "workbench_destination_changed")
    preview, _ = _read_preview(message)
    if destination.collection_id:
        collection = ensure_collection(db, account, destination.collection_id)
        if collection.space_id != conversation.space_id:
            raise HTTPException(422, "collection_space_mismatch")
    else:
        collection = create_collection(
            conversation.space_id, CaseCollectionCreate(
                name=destination.new_collection_name, custom_fields=destination.custom_fields,
            ), account, SubmissionTransaction(db),
        )
    if selection:
        update_selection(db, account, conversation, SelectionUpdate(
            base_version=selection["version"], action="clear", active_collection_id=collection.id,
        ))
    else:
        conversation.collection_id = collection.id
    _preview_request(db, account, conversation, preview)
    conversation.context = {
        **conversation.context, "phase": "maintenance", "active_view": "plan",
        "bound_collection_confirmed": True,
        "generation_output_collection_created": destination.collection_id is None,
    }
    version = (selection_state(conversation) or {}).get("version", 0)
    record_step(conversation, "preview_points", count=len(preview.cases),
                preview_plan=preview.plan(message.id, version))
    message.message_metadata = {
        **metadata, "chat_preview_destination": choice,
        "chat_preview": {**info, "collection_id": str(collection.id), "selection_version": version},
    }
    conversation.updated_at = datetime.now(UTC)
    if destination.direct_generation:
        from casepilot_api.schemas import ChatPreviewConfirmation

        confirm_preview(db, account, conversation, message_id, ChatPreviewConfirmation(
            collection_id=collection.id, selection_version=version,
        ), direct=True)


def confirm_preview(db, account, conversation, message_id, confirmation, *, direct=False):
    """Stage only the server-held preview, with the same scope checks in both modes."""
    from casepilot_api.case_management import ensure_collection
    from casepilot_api.codex_workbench_drafts import CodexCaseDrafts
    from casepilot_api.config import get_settings
    from casepilot_api.conversation.messages import _new_assistant_message
    from casepilot_api.workbench_tools import WorkbenchTools

    message = _preview_message(db, conversation, message_id)
    metadata = message.message_metadata
    info = metadata["chat_preview"]
    if (confirmation.collection_id != conversation.collection_id
            or info.get("collection_id") != str(conversation.collection_id)
            or info.get("selection_version") != confirmation.selection_version):
        raise HTTPException(409, "workbench_destination_changed")
    collection = ensure_collection(db, account, confirmation.collection_id)
    if collection.space_id != conversation.space_id:
        raise HTTPException(422, "collection_space_mismatch")
    total = info.get("case_count")
    if type(total) is not int or not 1 <= total <= 20:
        raise HTTPException(409, "invalid_chat_preview")
    all_numbers = list(range(1, total + 1))
    requested = confirmation.point_numbers
    numbers = all_numbers if requested is None else sorted(requested)
    if len(set(numbers)) != len(numbers) or not set(numbers).issubset(all_numbers):
        raise HTTPException(422, "invalid_preview_points")
    if info.get("consumed_at"):
        if numbers != info.get("confirmed_point_numbers", all_numbers):
            raise HTTPException(409, "chat_preview_scope_changed")
        return
    selection = selection_state(conversation) or {}
    if (selection.get("version", 0) != confirmation.selection_version or selection.get("items")
            or conversation.context.get("internal_project")
            or conversation.context.get("context_build_enabled")):
        raise HTTPException(409, "workbench_destination_changed")
    plan = pending_preview_plan(workflow(conversation))
    preview, result = _read_preview(message)
    if plan != preview.plan(message.id, confirmation.selection_version):
        raise HTTPException(409, "chat_preview_plan_changed")
    # First check the complete plan, then slice drafts and their original evidence
    # together. The client never supplies labels, case content or source references.
    if numbers != all_numbers:
        result = replace(
            result,
            cases=[result.cases[n - 1] for n in numbers],
            step_evidence_ids=tuple(result.step_evidence_ids[n - 1] for n in numbers),
        )
    request = _preview_request(db, account, conversation, preview)
    request.direct_generation = direct
    bridge = WorkbenchTools(db, account, conversation, request)
    drafts = CodexCaseDrafts(bridge, get_settings())
    chosen = [preview.cases[n - 1] for n in numbers]
    staged = drafts._stage_result(result, points=[case.test_point for case in chosen],
                                  features=[case.feature for case in chosen])
    if staged.get("status") != "staged":
        raise HTTPException(409, staged.get("error_code", "invalid_chat_preview"))
    action = drafts.persist(approved_preview=True)
    now = datetime.now(UTC)
    message.message_metadata = {
        **metadata,
        "chat_preview": {
            **info, "consumed_at": now.isoformat(),
            **({"direct_generation": True} if direct else {"points_confirmed_at": now.isoformat()}),
            "confirmed_point_numbers": numbers,
        },
    }
    count = action["candidate_count"]
    db.add(_new_assistant_message(
        conversation.id, intent="KNOWLEDGE_QA", confidence=1.0, status="completed",
        target_case_ids=[], metadata={"codex_work": action, "preview_message_id": str(message.id)},
        content=(f"已生成 {count} 条候选用例，采纳后才会入库。" if direct else
                 f"已确认 {count} 个测试点，生成 {count} 条候选用例。采纳后才会入库。"),
    ))
    conversation.updated_at = now
