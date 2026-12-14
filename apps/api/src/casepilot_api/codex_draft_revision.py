"""Versioned in-place changes for selected private drafts. Never edits formal cases."""

from __future__ import annotations

from copy import deepcopy
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from casepilot_api.codex_evidence import assert_codex_evidence_spans
from casepilot_api.codex_image_evidence import assert_image_evidence
from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.codex_workflow import record_step
from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.models import GenerationJob, WorkspaceCandidate
from casepilot_api.schemas import TestCaseCreate
from casepilot_api.workbench_selection import refresh_selection_after_candidate_edit


class DraftStep(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: str = Field(max_length=4000)
    expected: str = Field(max_length=4000)
    evidence_ids: list[str] = Field(default_factory=list, max_length=8)


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    ref: str
    version: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    module: str | None = None
    case_type: str | None = None
    priority: str | None = None
    preconditions: list[str] | None = None
    tags: list[str] | None = None
    steps: list[DraftStep] | None = Field(default=None, min_length=1, max_length=100)


class Revisions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["rewrite", "regenerate"]
    edits: list[Edit] = Field(min_length=1, max_length=20)
    review_notes: list[str] = Field(default_factory=list, max_length=8)


class DraftRevision:
    def __init__(self, bridge, drafts, payload):
        self.bridge = bridge
        self.drafts = drafts
        self.pending = []
        self.observed = set()
        self.request = None
        self.initial = self._targets(payload)

    def _targets(self, payload):
        return {f"candidate:{t.ref}": t.version for t in payload.target_candidate_snapshots}

    def tool(self):
        return CodexTool(
            "revise_case_drafts",
            "Rewrite or regenerate selected private drafts IN PLACE. First query_candidates "
            "and select exact refs. Omit unchanged fields. Supply all steps when changing steps. "
            "Keep unchanged steps verbatim. Cite REQ-1 for new user-provided assertions or "
            "issued evidence_ids. Put uncertainties in review_notes. Never creates formal cases.",
            Revisions.model_json_schema(),
            self.stage,
            effect="prepare",
        )

    def stage(self, args):
        request = Revisions.model_validate(args)
        expected = self.bridge.payload.workbench_action
        if expected and expected != request.mode:
            return {"error_code": "workbench_action_mismatch"}
        targets = self._targets(self.bridge.current_payload())
        changes = {edit.ref: edit.version for edit in request.edits}
        if (
            len(changes) != len(request.edits)
            or changes != targets
            or (self.initial and changes != self.initial)
            or not set(changes.items()) <= self.observed
        ):
            return {"error_code": "query_and_select_exact_candidates"}
        prepared = []
        for edit in request.edits:
            row = self.bridge.db.scalar(
                select(WorkspaceCandidate)
                .where(
                    WorkspaceCandidate.conversation_id == self.bridge.conversation.id,
                    WorkspaceCandidate.ref == edit.ref.removeprefix("candidate:"),
                    WorkspaceCandidate.version == edit.version,
                    WorkspaceCandidate.status == "candidate",
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if row is None:
                return {"error_code": "candidate_version_conflict"}
            job = (
                self.bridge.db.get(GenerationJob, row.generation_job_id)
                if row.generation_job_id
                else None
            )
            if (
                not job
                or job.input_payload.get("runtime") != "codex_app_server"
                or job.collection_id != self.bridge.conversation.collection_id
                or job.account_id != self.bridge.account.id
                or job.input_payload.get("conversation_id") != str(row.conversation_id)
            ):
                return {"error_code": "codex_draft_required"}
            if request.mode == "regenerate" and not edit.steps:
                return {"error_code": "regeneration_needs_steps"}
            snapshot, cited = self._patch(row.snapshot, edit)
            if snapshot == row.snapshot:
                return {"error_code": "draft_unchanged"}
            prepared.append((row, job, snapshot, cited))
        self.request, self.pending = request, prepared
        self.scope = self.drafts._scope()
        return {"status": "staged", "candidate_count": len(prepared), "requires_human_review": True}

    def _patch(self, original, edit):
        snapshot = deepcopy(original)
        snapshot.update(edit.model_dump(exclude_none=True, exclude={"ref", "version", "steps"}))
        cited = set()
        if edit.steps:
            old_ids = original.get("step_evidence_ids", [])
            old = {
                (s["action"], s["expected"]): ids
                for s, ids in zip(original["steps"], old_ids, strict=False)
            }
            steps, evidence = [], []
            sources = list(original.get("source_refs", []))
            for step in edit.steps:
                if not step.action and not step.expected:
                    raise HTTPException(422, "generation_blank_step")
                steps.append(step.model_dump(exclude={"evidence_ids"}))
                previous = old.get((step.action, step.expected))
                if previous is not None:
                    evidence.append(previous)
                    continue
                ids = list(dict.fromkeys(step.evidence_ids))
                if bool(ids) != bool(step.expected):
                    raise HTTPException(422, "generation_expected_evidence_mismatch")
                resolved = []
                for key in ids:
                    if key == "REQ-1":
                        message = str(self.bridge.durable_run.root_message_id)
                        source = {
                            "label": "本轮修改要求",
                            "locator": f"conversation_message:{message}",
                            "excerpt": self.bridge.payload.content[:1200],
                        }
                        resolved.append(f"message:{message}")
                    elif key in self.drafts.evidence.refs:
                        source = self.drafts.evidence.refs[key].model_dump(mode="json")
                        resolved.append(key)
                        cited.add(key)
                    else:
                        raise HTTPException(422, "generation_unknown_evidence")
                    if source not in sources:
                        sources.append(source)
                evidence.append(resolved)
            snapshot.update(steps=steps, step_evidence_ids=evidence, source_refs=sources)
        TestCaseCreate.model_validate(snapshot)
        return snapshot, cited

    def persist(self):
        if not self.pending:
            return None
        bridge = self.bridge
        db, conv = bridge.db, bridge.conversation
        bridge.current_payload()
        if self.scope != self.drafts._scope():
            raise HTTPException(409, "codex_draft_scope_changed")
        assert_reference_binding(db, bridge.account, conv, bridge.reference_binding)
        edits = []
        for row, job, snapshot, cited in self.pending:
            original = job.input_payload
            assert_reference_binding(db, bridge.account, conv, original["reference_binding"])
            spans = {
                **original.get("codex_evidence_spans", {}),
                **{
                    k: self.drafts.evidence.spans[k]
                    for k in cited
                    if k in self.drafts.evidence.spans
                },
            }
            images = {
                **original.get("codex_image_evidence", {}),
                **{
                    k: self.drafts.images.manifests[k]
                    for k in cited
                    if k in self.drafts.images.manifests
                },
            }
            assert_codex_evidence_spans(db, conv.space_id, spans, lock=True)
            assert_image_evidence(db, conv.space_id, self.drafts.settings, images)
            if cited and original["reference_binding"] != bridge.reference_binding:
                raise HTTPException(409, "reference_context_changed")
            job.input_payload = {
                **original,
                "codex_evidence_spans": spans,
                "codex_image_evidence": images,
            }
            changes = [
                k
                for k in (
                    "title",
                    "module",
                    "case_type",
                    "priority",
                    "tags",
                    "preconditions",
                    "steps",
                )
                if row.snapshot.get(k) != snapshot.get(k)
            ]
            edits.append(
                {
                    "id": str(row.id),
                    "title": snapshot["title"],
                    "version": row.version + 1,
                    "changed_fields": changes,
                }
            )
            row.snapshot = {**snapshot, "last_edit": self.request.mode}
            row.version += 1
            refresh_selection_after_candidate_edit(conv, row)
        record_step(conv, self.request.mode, count=len(edits), last_edits=edits)
        db.flush()
        return {
            "type": "generation",
            "mode": self.request.mode,
            "status": "awaiting_review",
            "candidate_count": len(edits),
            "candidate_ids": [e["id"] for e in edits],
            "edits": edits,
            "requires_human_review": True,
            "independent_reviewed": False,
            "review_notes": [n[:500] for n in self.request.review_notes],
        }
