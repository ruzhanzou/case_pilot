"""Structured, review-only suggestions for a chat without a destination."""

import re
from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated, Literal

from casepilot_agent.codex_voice_generation import (
    VoiceGenerationError,
    build_generation_request,
    validate_generation_output,
)
from casepilot_agent.contracts import SourceRef
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from sqlalchemy import select

from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.codex_workflow import batch_duplicate_error

Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000,
                                        pattern=r"^[^\x00\r\n]+$")]
NOTICE = "通用测试草案，待核实，未入库"


class PreviewCase(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: Line = Field(max_length=300)
    platform: Line = Field(max_length=80, description="Applicable platform or scope")
    priority: Literal["P0", "P1", "P2"]
    case_type: Line = Field(max_length=40)
    precondition: Line
    action: Line
    expected: Line

    def render(self, index: int) -> str:
        indent = " " * (len(str(index)) + 2)
        return (
            f"{index}. **{self.title}** · {self.platform} · {self.priority} · {self.case_type}  \n"
            f"{indent}**前提** {self.precondition}  \n{indent}**操作** {self.action}  \n"
            f"{indent}**建议结果** {self.expected}"
        )


class ChatPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: Line = Field(max_length=120, description="Short product and module name")
    cases: list[PreviewCase] = Field(min_length=1, max_length=20)
    review_notes: list[Line] = Field(max_length=8)

    def markdown(self):
        cases = "\n\n".join(c.render(i) for i, c in enumerate(self.cases, 1))
        notes = "\n".join(f"- {note}" for note in self.review_notes)
        return (
            f"**{self.topic} · {len(self.cases)} 条**\n\n{NOTICE}。\n\n{cases}"
            + (f"\n\n**待确认**\n\n{notes}" if notes else "")
        )

    def metadata(self):
        return {
            "chat_preview": {"topic": self.topic, "case_count": len(self.cases)},
            "chat_preview_data": self.model_dump(mode="json"),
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
            rows.append({
                "title": case.title, "module": self.topic, "priority": case.priority,
                "case_type": case.case_type, "tags": [case.platform, "待核实"],
                "preconditions": [case.platform, case.precondition],
                "steps": [
                    {"action": case.action, "expected": case.expected, "evidence_ids": [key]},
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
        "and unresolved questions. The user chooses the collection and reviews before adoption.",
        schema, preview, effect="plan",
    )


def prepare_preview(db, account, conversation, message_id, destination):
    """Caller holds the conversation lock. Bind, stage, and issue one receipt atomically."""
    from casepilot_api.case_management import create_collection, ensure_collection
    from casepilot_api.codex_workbench_drafts import CodexCaseDrafts
    from casepilot_api.config import get_settings
    from casepilot_api.conversation_projects import bind_project
    from casepilot_api.conversations import _new_assistant_message
    from casepilot_api.models import ConversationMessage
    from casepilot_api.schemas import CaseCollectionCreate, ConversationMessageCreate
    from casepilot_api.submissions import SubmissionTransaction
    from casepilot_api.workbench_selection import SelectionUpdate, selection_state, update_selection
    from casepilot_api.workbench_tools import WorkbenchTools

    message = db.scalar(select(ConversationMessage).where(
        ConversationMessage.id == message_id,
        ConversationMessage.conversation_id == conversation.id,
        ConversationMessage.role == "assistant", ConversationMessage.status == "completed",
    ).with_for_update())
    metadata = message.message_metadata if message else {}
    info = metadata.get("chat_preview")
    if not info or not metadata.get("chat_preview_data"):
        raise HTTPException(404, "chat_preview_not_found")
    choice = destination.model_dump(mode="json")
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
    try:
        preview = ChatPreview.model_validate(metadata["chat_preview_data"])
        result = preview.validated_drafts(message_id)
    except (ValidationError, VoiceGenerationError) as error:
        raise HTTPException(409, "invalid_chat_preview") from error
    if len(result.cases) != info["case_count"]:
        raise HTTPException(409, "invalid_chat_preview")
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
    request = ConversationMessageCreate(content=preview.topic)
    bind_project(db, account.id, conversation, request)
    if conversation.context.get("internal_project"):
        raise HTTPException(409, "chat_preview_project_changed")
    conversation.context = {
        **conversation.context, "active_view": "plan", "bound_collection_confirmed": True,
        "generation_output_collection_created": destination.collection_id is None,
    }
    db.flush()
    bridge = WorkbenchTools(db, account, conversation, request)
    drafts = CodexCaseDrafts(bridge, get_settings())
    staged = drafts._stage_result(result)
    if staged.get("status") != "staged":
        raise HTTPException(409, staged.get("error_code", "invalid_chat_preview"))
    action = drafts.persist()
    now = datetime.now(UTC)
    message.message_metadata = {
        **metadata, "chat_preview_destination": choice,
        "chat_preview": {
            **info, "collection_id": str(collection.id), "consumed_at": now.isoformat(),
        },
    }
    count = action["candidate_count"]
    db.add(_new_assistant_message(
        conversation.id, intent="KNOWLEDGE_QA", confidence=1.0, status="completed",
        target_case_ids=[], metadata={"codex_work": action, "preview_message_id": str(message.id)},
        content=f"已将 {count} 条通用草案带入工作区，请审阅并核实产品规则。尚未入库。",
    ))
    conversation.updated_at = now
