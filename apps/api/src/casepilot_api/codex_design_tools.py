"""Read current workbench artifacts on demand and stage one reviewable revision."""

from copy import deepcopy
from datetime import UTC, datetime
from typing import Literal
from uuid import uuid4

from casepilot_agent.contracts import is_vague_test_validation
from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import func

from casepilot_api import codex_context_build as context
from casepilot_api import design_lifecycle as design
from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.context_review import ContextReview, Line, RuleId, StrictModel
from casepilot_api.design_evidence import validate_job
from casepilot_api.models import ContextEdition
from casepilot_api.schemas import TestCaseCreate


class _Page(StrictModel):
    point_ids: list[str] = Field(default_factory=list, max_length=20)
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=10, ge=1, le=20)


class _PointEdit(StrictModel):
    id: str
    objective: Line | None = None
    risk: Literal["P0", "P1", "P2", "P3"] | None = None
    trigger: str | None = Field(default=None, min_length=1, max_length=2000)
    expected: str | None = Field(default=None, min_length=1, max_length=2000)


class _PointPatch(StrictModel):
    base_version: int = Field(ge=1)
    edits: list[_PointEdit] = Field(min_length=1, max_length=20)


class _ContextEdit(StrictModel):
    section: Literal["facts", "constraints", "details", "when", "observe", "criterion"]
    index: int | None = Field(default=None, ge=0)
    rule_id: RuleId | None = None
    text: Line


class _ContextPatch(StrictModel):
    base_version: int = Field(ge=1)
    edits: list[_ContextEdit] = Field(min_length=1, max_length=20)


def _quote(bridge, text):
    if text not in bridge.payload.content or context._unsure(text):
        raise HTTPException(422, "user_quote_required")


def _revise_example(bridge, spec, old, changes):
    """Keep original steps and citations. Rewriting an ambiguous example needs redesign."""
    if "risk" in changes:
        spec["priority"] = changes["risk"]
    if "objective" in changes:
        spec["test_point"] = changes["objective"]
    for field, key in (("trigger", "action"), ("expected", "expected")):
        if field not in changes:
            continue
        value = changes[field]
        _quote(bridge, value)
        matches = [i for i, step in enumerate(spec["steps"]) if step.get(key) == old[field]]
        if len(matches) != 1:
            raise HTTPException(422, "test_point_redesign_required")
        index = matches[0]
        spec["steps"][index][key] = value
        message = str(bridge.durable_run.root_message_id)
        spec.setdefault("source_refs", []).append(
            {
                "label": "本轮修改要求",
                "locator": f"conversation_message:{message}",
                "excerpt": value,
            }
        )
        if key == "expected":
            if is_vague_test_validation(value):
                raise HTTPException(422, "generation_vague_test_validation")
            if len(spec.get("step_evidence_ids", [])) != len(spec["steps"]):
                raise HTTPException(422, "test_point_redesign_required")
            spec["step_evidence_ids"][index] = [f"message:{message}"]
    TestCaseCreate.model_validate(spec)


def _revise_points(bridge, brief, patch):
    points = {p["id"]: design._input(p) for p in design._points(brief)}
    # Large designs may contain a full case per point. Clone only examples being edited.
    examples = list(brief.design["examples"])
    changed = set()
    for edit in patch.edits:
        point = points.get(edit.id)
        if not point or edit.id in changed:
            raise HTTPException(422, "planning_selection_invalid")
        values = edit.model_dump(exclude_none=True)
        changes = {k: v for k, v in values.items() if point[k] != v}
        if not changes:
            raise HTTPException(422, "draft_unchanged")
        rows = [i for i, row in enumerate(examples) if edit.id in row["ids"]]
        if not rows or any(len(examples[i]["ids"]) != 1 for i in rows):
            raise HTTPException(422, "test_point_redesign_required")
        for i in rows:
            examples[i] = deepcopy(examples[i])
            _revise_example(bridge, examples[i]["spec"], point, changes)
        point.update(changes)
        changed.add(edit.id)
    return list(points.values()), examples, changed


def _revise_context(bridge, data, patch):
    if data["status"] != "ready" or data.get("partial"):
        raise HTTPException(409, "context_pack_not_ready")
    review = deepcopy(data["review"])
    answers = [
        *data["answers"],
        {
            "question": "修订当前 Context",
            "answer": bridge.payload.content,
            "message_id": str(bridge.durable_run.root_message_id),
        },
    ]
    source = f"answer:{len(answers)}"
    targets = set()
    for edit in patch.edits:
        _quote(bridge, edit.text)
        if edit.section in {"when", "observe", "criterion"}:
            rule = next((r for r in review.get("rules", []) if r["id"] == edit.rule_id), None)
            key = (edit.section, edit.rule_id)
            if rule is None or key in targets or edit.index is not None:
                raise HTTPException(422, "context_index_invalid")
            targets.add(key)
            if rule[edit.section]["text"] == edit.text:
                raise HTTPException(422, "draft_unchanged")
            rule[edit.section] = {"text": edit.text, "source": source}
            continue
        if edit.rule_id is not None:
            raise HTTPException(422, "context_index_invalid")
        rows, i = review[edit.section], edit.index
        if i is not None:
            if i >= len(data["review"][edit.section]) or (edit.section, i) in targets:
                raise HTTPException(422, "context_index_invalid")
            targets.add((edit.section, i))
            current = rows[i]["text"] if edit.section == "details" else rows[i]
            if edit.text == current:
                raise HTTPException(422, "draft_unchanged")
        if edit.section == "details":
            if i is None:
                raise HTTPException(422, "context_index_invalid")
            rows[i].update(text=edit.text, source=source)
        else:
            ids = review["fact_sources" if edit.section == "facts" else "constraint_sources"]
            if len(ids) != len(rows):
                raise HTTPException(409, "context_pack_changed")
            if i is None:
                if edit.text in rows:
                    raise HTTPException(422, "draft_unchanged")
                rows.append(edit.text)
                ids.append(source)
            else:
                rows[i], ids[i] = edit.text, source
    if "rules" in review:
        review = context.recheck_review({**data, "review": review, "answers": answers})
    else:
        ContextReview.model_validate({**review, "query": ""})
    changed = [key for key in review if review[key] != data["review"][key]]
    return {
        **data,
        "review": review,
        "answers": answers,
        "changed": changed,
        "updated_at": datetime.now(UTC).isoformat(),
        "next_action": "confirm",
    }


class DesignTools:
    def __init__(self, bridge):
        self.bridge = bridge
        self.scope = (bridge.conversation.id, design.scope(bridge.conversation))
        self.seen_points = {}
        self.seen_context = None
        self.patch = None

    @property
    def pending(self):
        return self.patch is not None

    def tools(self):
        return [
            CodexTool(
                "read_test_points",
                "Read this workspace's current test design, paged.",
                _Page.model_json_schema(),
                self.read_points,
            ),
            CodexTool(
                "update_test_points",
                "Stage sparse edits to IDs read this turn. Quote the current user verbatim "
                "for changed trigger/expected. No confirmation or case changes.",
                _PointPatch.model_json_schema(),
                self.update_points,
                "prepare",
            ),
            CodexTool(
                "read_context",
                "Read the enabled Context review and its current version.",
                StrictModel.model_json_schema(),
                self.read_context,
            ),
            CodexTool(
                "update_context",
                "Stage edits to a ready Context read this turn, without publishing. "
                "For a structured branch edit when, observe or criterion by rule_id, no index. "
                "Use exact current user quotes. Replace by zero-based index, omit index to "
                "append a fact or constraint.",
                _ContextPatch.model_json_schema(),
                self.update_context,
                "prepare",
            ),
        ]

    def _authorize(self):
        bridge = self.bridge
        bridge.current_payload()
        conv = bridge.conversation
        if (
            not conv.collection_id
            or conv.account_id != bridge.account.id
            or self.scope != (conv.id, design.scope(conv))
        ):
            raise HTTPException(409, "workbench_destination_changed")
        return bridge.db, conv

    def _brief(self, version=None, *, lock=False):
        db, conv = self._authorize()
        brief = design.latest_brief(db, conv, lock=lock)
        if not brief or not design.belongs(brief, conv) or brief.design["origin"] == "legacy":
            raise HTTPException(409, "test_design_required")
        if version is not None and brief.version != version:
            raise HTTPException(409, "test_brief_version_changed")
        if lock:
            validate_job(db, self.bridge.account, conv, brief.design["input"])
        else:
            assert_reference_binding(
                db, self.bridge.account, conv, brief.reference_binding, lock=False
            )
        return brief

    def read_points(self, args):
        page = _Page.model_validate(args)
        brief = self._brief()
        points = design._points(brief)
        if page.point_ids:
            points = [p for p in points if p["id"] in page.point_ids]
        batch = [design._input(p) for p in points[page.offset : page.offset + page.limit]]
        self.seen_points.update({p["id"]: brief.version for p in batch})
        return {
            "version": brief.version,
            "status": brief.status,
            "total": len(points),
            "points": batch,
        }

    def _stage(self, patch):
        if self.pending:
            raise HTTPException(409, "one_review_proposal_per_turn")
        self.patch = patch
        return {"status": "staged", "requires_human_review": True}

    def update_points(self, args):
        patch = _PointPatch.model_validate(args)
        brief = self._brief(patch.base_version)
        if any(self.seen_points.get(edit.id) != brief.version for edit in patch.edits):
            raise HTTPException(409, "test_points_read_required")
        _revise_points(self.bridge, brief, patch)
        return self._stage(patch)

    def _context(self, version=None, *, lock=False):
        db, conv = self._authorize()
        if not conv.context.get("context_build_enabled"):
            raise HTTPException(409, "context_disabled")
        if lock:
            context._lock(db, conv)
        row = context._row(db, conv)
        if not row:
            raise HTTPException(409, "context_pack_required")
        data = row.data
        if (
            (version is not None and version != row.version)
            or data.get("internal_project_id") != design.scope(conv)["project"]
            or (data["mode"] == "assets" and context._pins(conv) != data["pins"])
        ):
            raise HTTPException(409, "context_pack_changed")
        # A published edition can be read in another chat. New drafts must still
        # use this conversation's live reference and upload bindings.
        if (version is not None or not row.published_at) and (
            data["binding"] != self.bridge.reference_binding
            or set(data["uploads"]) != set(map(str, self.bridge.conversation_document_ids))
        ):
            raise HTTPException(409, "context_pack_changed")
        context._validate(db, conv, self.bridge.account, row, lock=lock)
        return row

    def read_context(self, args):
        StrictModel.model_validate(args)
        row = self._context()
        self.seen_context = row.version
        return {
            "version": row.version,
            "published": bool(row.published_at),
            "review": context._requirements(row.data["review"]),
            "answers": [{k: a[k] for k in ("question", "answer")} for a in row.data["answers"]],
            **{k: row.data[k] for k in ("goal", "status", "mode", "partial")},
        }

    def published_pack(self, mode, *, lock=False):
        """Only reuse a complete edition already reviewed by the user and read this turn."""
        if self.seen_context is None:
            raise HTTPException(409, "context_pack_not_ready")
        row = self._context(lock=lock)
        data = row.data
        if row.version != self.seen_context:
            raise HTTPException(409, "context_pack_changed")
        if (not row.published_at or data["status"] != "ready" or data.get("partial")
                or {"requirement": "generate", "assets": "reference",
                    "excel": "reference_excel"}.get(data["mode"]) != mode):
            raise HTTPException(409, "context_pack_not_ready")
        return row.version, context.generation_pack(data)

    def update_context(self, args):
        patch = _ContextPatch.model_validate(args)
        row = self._context(patch.base_version)
        if self.seen_context != row.version:
            raise HTTPException(409, "context_read_required")
        _revise_context(self.bridge, row.data, patch)
        return self._stage(patch)

    def persist(self):
        if not self.pending:
            return None
        if isinstance(self.patch, _ContextPatch):
            return self._save_context()
        db, conv = self.bridge.db, self.bridge.conversation
        previous = self._brief(self.patch.base_version, lock=True)
        points, examples, changed = _revise_points(self.bridge, previous, self.patch)
        same = {p["id"] for p in points} - changed
        updated = design._create(
            db,
            conv,
            {
                **previous.design,
                "batch": str(uuid4()),
                "examples": examples,
                "parent": previous.version,
                "selected": [],
                "mapping": {},
                "inherited": sorted(same),
                "agent_revision": {
                    "message_id": str(self.bridge.durable_run.root_message_id),
                    "point_ids": sorted(changed),
                },
            },
            points,
            previous.reference_binding,
        )
        design._inherit(db, previous, updated, same)
        design.mark_design_review(conv, updated)
        return {
            "type": "test_design",
            "status": "awaiting_confirmation",
            "version": updated.version,
            "point_count": len(points),
            "context_pack_version": updated.design.get("context_version"),
        }

    def _save_context(self):
        db, conv = self.bridge.db, self.bridge.conversation
        old = self._context(self.patch.base_version, lock=True)
        data = _revise_context(self.bridge, old.data, self.patch)
        versions = context._editions(conv).with_only_columns(func.max(ContextEdition.version))
        published = db.scalar(versions.where(ContextEdition.published_at.is_not(None))) or 0
        if published != (old.version if old.published_at else data.get("base_version", 0)):
            raise HTTPException(409, "context_pack_changed")
        version = db.scalar(versions) + 1
        db.add(
            ContextEdition(
                conversation_id=conv.id,
                account_id=conv.account_id,
                collection_id=conv.collection_id,
                project=context._scope(conv),
                version=version,
                data={**data, "base_version": published},
            )
        )
        conv.context = {k: v for k, v in conv.context.items() if k != "reused_context"}
        db.flush()
        return {
            "type": "context_pack",
            "version": version,
            "status": "ready",
            "message": f"Context 已修订至 V{version}，请确认后发布。",
            "rounds": data["rounds"],
        }
