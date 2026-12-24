"""Versioned in-place changes for selected private drafts. Never edits formal cases."""

from __future__ import annotations

import re
from collections import defaultdict, deque
from copy import deepcopy
from typing import Literal

from casepilot_agent.contracts import StepUpdate, is_vague_test_validation
from casepilot_agent.rewrite_guards import permits_step_removal
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select, tuple_

from casepilot_api.codex_evidence import assert_codex_evidence_spans
from casepilot_api.codex_image_evidence import assert_image_evidence
from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.codex_workflow import record_step
from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.models import GenerationJob, WorkspaceCandidate
from casepilot_api.schemas import TestCaseCreate
from casepilot_api.workbench_selection import refresh_selection_after_candidate_edit


def _merge_keeps_checks(instruction, before, after):
    # “合为一步” authorizes combining actions, not dropping or replacing a check.
    normalized = re.sub(r"合[为成]\s*[一1]\s*步", "合并为一步", instruction)
    if not any(
        re.search(r"合并|\bmerge\b", clause, re.I)
        and permits_step_removal(clause)
        and not re.search(r"(?:无需|不用|不需要|不必|别).*合并", clause)
        for clause in re.split(r"[，,。；;\n]", normalized)
    ):
        return False

    def checks(steps):
        return [s["expected"].strip() for s in steps if s["expected"].strip()]

    return len(after) < len(before) and checks(before) == checks(after)


class DraftStep(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: str = Field(max_length=4000)
    expected: str = Field(max_length=4000)
    evidence_ids: list[str] = Field(default_factory=list, max_length=8)


class DraftStepUpdate(StepUpdate):
    model_config = ConfigDict(str_strip_whitespace=True)
    step_index: int = Field(
        ge=0, lt=100, strict=True, description="Zero-based index in the observed draft version."
    )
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
    step_updates: list[DraftStepUpdate] | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_step_updates(self):
        if self.step_updates:
            if self.steps:
                raise ValueError("choose_steps_or_step_updates")
            if len({u.step_index for u in self.step_updates}) != len(self.step_updates):
                raise ValueError("duplicate_step_index")
            if any(u.action is None and u.expected is None for u in self.step_updates):
                raise ValueError("empty_step_update")
        return self


class Revisions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["rewrite", "regenerate"]
    edits: list[Edit] = Field(min_length=1, max_length=20)
    review_notes: list[str] = Field(default_factory=list, max_length=8)


def _matching_step_indices(steps, replacements):
    """Match each old assertion at most once, preferring unchanged rows in place."""
    occurrences = defaultdict(deque)
    matched = [None] * len(replacements)
    for index, step in enumerate(steps):
        key = step["action"], step["expected"]
        if index < len(replacements) and key == (
            replacements[index]["action"], replacements[index]["expected"]
        ):
            matched[index] = index
        else:
            occurrences[key].append(index)
    for index, step in enumerate(replacements):
        candidates = occurrences[step["action"], step["expected"]]
        if matched[index] is None and candidates:
            matched[index] = candidates.popleft()
    used = set(matched)
    for index, (step, prior) in enumerate(zip(replacements, matched, strict=True)):
        if (
            prior is None
            and index not in used
            and index < len(steps)
            and step["expected"] == steps[index]["expected"]
        ):
            matched[index] = index  # Only the action changed at this position.
    return matched


def aligned_step_evidence(original, replacements):
    """Keep known citations on unchanged checks. Manual checks start uncited."""
    steps = original.get("steps", [])
    old_ids = original.get("step_evidence_ids")
    if not isinstance(old_ids, list) or len(old_ids) != len(steps):
        return [[] for _ in replacements]
    return [
        list(old_ids[prior]) if prior is not None and isinstance(old_ids[prior], list) else []
        for prior in _matching_step_indices(steps, replacements)
    ]


class DraftRevision:
    def __init__(self, bridge, drafts, payload):
        self.bridge = bridge
        self.drafts = drafts
        self.pending = []
        self.observed = set()
        self.request = None
        self.initial = self._targets(payload)

    def _targets(self, payload):
        if payload.target_case_ids or any(t.case_ids or t.kind != "case" for t in payload.targets):
            # A mixed request cannot be fulfilled by silently editing only its drafts.
            return None
        return {f"candidate:{t.ref}": t.version for t in payload.target_candidate_snapshots}

    def tool(self):
        return CodexTool(
            "revise_case_drafts",
            "Rewrite or regenerate selected private drafts IN PLACE. First query_candidates "
            "and select exact refs. Omit unchanged fields. For local edits use step_updates "
            "(zero-based step_index, only changed action or expected). Use full steps only "
            "for insertions, removals, reordering or regeneration. Preserve other assertions. "
            "For changed nonempty expectations cite REQ-1 for new user-provided facts or "
            "issued evidence_ids. Put uncertainties in review_notes. Never creates formal cases.",
            Revisions.model_json_schema(),
            self.stage,
            effect="prepare",
        )

    def matches_observed_selection(self, payload, changes):
        targets = self._targets(payload)
        return (
            self.initial is not None
            and changes == targets
            and (not self.initial or changes == self.initial)
            and set(changes.items()) <= self.observed
        )

    def stage(self, args):
        request = Revisions.model_validate(args)
        expected = self.bridge.payload.workbench_action
        if expected and expected != request.mode:
            return {"error_code": "workbench_action_mismatch"}
        changes = {edit.ref: edit.version for edit in request.edits}
        if (
            len(changes) != len(request.edits)
            or not self.matches_observed_selection(self.bridge.current_payload(), changes)
        ):
            return {"error_code": "query_and_select_exact_candidates"}
        # Lock the whole requested batch in stable order, then report edits in user order.
        keys = [(e.ref.removeprefix("candidate:"), e.version) for e in request.edits]
        rows = {
            f"candidate:{row.ref}": row
            for row in self.bridge.db.scalars(
                select(WorkspaceCandidate)
                .where(
                    WorkspaceCandidate.conversation_id == self.bridge.conversation.id,
                    tuple_(WorkspaceCandidate.ref, WorkspaceCandidate.version).in_(keys),
                    WorkspaceCandidate.status == "candidate",
                )
                .order_by(WorkspaceCandidate.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        }
        if rows.keys() != changes.keys():
            return {"error_code": "candidate_version_conflict"}
        jobs = {
            job.id: job
            for job in self.bridge.db.scalars(
                select(GenerationJob)
                .where(GenerationJob.id.in_({r.generation_job_id for r in rows.values()}))
                .execution_options(populate_existing=True)
            )
        }
        prepared = []
        for edit in request.edits:
            row = rows[edit.ref]
            job = jobs.get(row.generation_job_id)
            if (
                not job
                or job.input_payload.get("runtime") != "codex_app_server"
                or job.space_id != self.bridge.conversation.space_id
                or job.collection_id != self.bridge.conversation.collection_id
                or job.account_id != self.bridge.account.id
                or job.input_payload.get("conversation_id") != str(row.conversation_id)
            ):
                return {"error_code": "codex_draft_required"}
            if request.mode == "regenerate" and not edit.steps:
                return {"error_code": "regeneration_needs_steps"}
            snapshot, cited = self._patch(row.snapshot, edit)
            if (
                request.mode == "rewrite"
                and any(
                    sum(bool(s[field].strip()) for s in snapshot["steps"])
                    < sum(bool(s[field].strip()) for s in row.snapshot["steps"])
                    for field in ("action", "expected")
                )
                and not permits_step_removal(self.bridge.payload.content)
                and not _merge_keeps_checks(
                    self.bridge.payload.content, row.snapshot["steps"], snapshot["steps"],
                )
            ):
                return {"error_code": "preserve_draft_actions_and_checks"}
            if snapshot == row.snapshot:
                return {"error_code": "draft_unchanged"}
            prepared.append((row, job, snapshot, cited))
        self.request, self.pending = request, prepared
        self.scope = self.drafts._scope()
        return {"status": "staged", "candidate_count": len(prepared), "requires_human_review": True}

    def _patch(self, original, edit):
        snapshot = deepcopy(original)
        snapshot.update(
            edit.model_dump(exclude_none=True, exclude={"ref", "version", "steps", "step_updates"})
        )
        cited = set()
        if edit.steps or edit.step_updates:
            sources = snapshot.setdefault("source_refs", [])
            steps, evidence = [], []
            for step, previous, ids in self._step_rows(snapshot, edit):
                if not step["action"].strip() and not step["expected"].strip():
                    raise HTTPException(422, "generation_blank_step")
                steps.append(step)
                if previous is not None:
                    evidence.append(previous)
                    continue
                if is_vague_test_validation(step["expected"]):
                    raise HTTPException(422, "generation_vague_test_validation")
                if bool(ids) != bool(step["expected"].strip()):
                    raise HTTPException(422, "generation_expected_evidence_mismatch")
                resolved = []
                for key in dict.fromkeys(ids):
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
            snapshot.update(steps=steps, step_evidence_ids=evidence)
        TestCaseCreate.model_validate(snapshot)
        return snapshot, cited

    def _step_rows(self, snapshot, edit):
        """Yield updated rows, inherited assertion citations and proposed new citations."""
        steps = snapshot["steps"]
        old_ids = snapshot.get("step_evidence_ids", [])
        if edit.step_updates:
            updates = {u.step_index: u for u in edit.step_updates}
            if max(updates) >= len(steps):
                raise HTTPException(422, "draft_step_index_out_of_range")
            if len(old_ids) != len(steps):
                raise HTTPException(409, "draft_step_evidence_misaligned")
            for index, step in enumerate(steps):
                update = updates.get(index)
                if not update:
                    yield step, old_ids[index], []
                    continue
                changes = update.model_dump(include={"action", "expected"}, exclude_none=True)
                revised = {**step, **changes}
                previous = old_ids[index] if step["expected"] == revised["expected"] else None
                yield revised, previous, update.evidence_ids
            return

        replacements = [step.model_dump(exclude={"evidence_ids"}) for step in edit.steps]
        matched = _matching_step_indices(steps, replacements)
        if len(old_ids) == len(steps) and _merge_keeps_checks(
            self.bridge.payload.content, steps, replacements,
        ):
            # Folding a setup action into a check can change both its text and
            # position. Only an unambiguous, unchanged assertion can identify it.
            by_check = defaultdict(list)
            for index, step in enumerate(steps):
                if step["expected"].strip():
                    by_check[step["expected"].strip()].append(index)
            for index, step in enumerate(replacements):
                prior = by_check[step["expected"].strip()]
                if matched[index] is None and len(prior) == 1:
                    matched[index] = prior[0]
        for step, revised, prior in zip(edit.steps, replacements, matched, strict=True):
            previous = None
            if prior is not None:
                revised = {**steps[prior], **revised}
                if len(old_ids) == len(steps):
                    previous = old_ids[prior]
            yield revised, previous, step.evidence_ids

    def persist(self):
        if not self.pending:
            return None
        bridge = self.bridge
        db, conv = bridge.db, bridge.conversation
        targets = self._targets(bridge.current_payload())
        if self.scope != self.drafts._scope() or targets != {
            edit.ref: edit.version for edit in self.request.edits
        }:
            raise HTTPException(409, "codex_draft_scope_changed")
        assert_reference_binding(db, bridge.account, conv, bridge.reference_binding)
        # Candidates generated together share a single evidence manifest.
        citations_by_job = defaultdict(set)
        for _, job, _, cited in self.pending:
            citations_by_job[job].update(cited)
        for job, cited in citations_by_job.items():
            original = job.input_payload
            from casepilot_api.design_evidence import validate_job

            validate_job(db, bridge.account, conv, original,
                         [r.snapshot for r, j, _, _ in self.pending if j == job])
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
                new_sources = {
                    row["source_id"] for key, row in {**spans, **images}.items()
                    if key in cited and row.get("source_id")
                }
                binding = original["reference_binding"]
                allowed = {r["source_id"] for r in binding["sources"]}
                if not new_sources or not new_sources <= allowed:
                    raise HTTPException(409, "reference_context_changed")
                assert_reference_binding(
                    db, bridge.account, conv, binding, dependencies=new_sources,
                )
            job.input_payload = {
                **original,
                "codex_evidence_spans": spans,
                "codex_image_evidence": images,
            }
        edits = []
        for row, _, snapshot, _ in self.pending:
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
            row.revisions = [*(row.revisions or []),
                             {"version": row.version, "snapshot": row.snapshot}]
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
