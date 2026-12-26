"""Conversation-owned test design and approval. A plan never owns a formal case."""

import re
from collections import defaultdict
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from casepilot_agent.context_scope import valid_rule_ids
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, or_, select

from casepilot_api.candidate_scope import current_candidates
from casepilot_api.models import (
    CollectionCaseMembership,
    ConversationMessage,
    GenerationJob,
    GenerationStatus,
    TestCase,
    WorkspaceCandidate,
    WorkspaceCaseLink,
    WorkspaceTestBrief,
)
from casepilot_api.schemas import TestCaseCreate
from casepilot_api.workbench_scope import project_binding


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(pattern=r"^TP-[A-Za-z0-9_-]{1,64}$")
    module: str = Field(min_length=1, max_length=4000)
    objective: str = Field(min_length=1, max_length=400)
    trigger: str = Field(min_length=1, max_length=2000)
    expected: str = Field(min_length=1, max_length=2000)
    platform: str = Field(default="通用", max_length=100)
    risk: Literal["P0", "P1", "P2", "P3"] = "P1"
    kind: str = Field(default="功能", max_length=40)
    question: str = Field(default="", max_length=400)
    executable: bool = True
    rule_ids: list[str] = Field(default_factory=list)


class DesignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_id: UUID
    version: int = Field(ge=1)
    action: Literal["revise", "confirm"]
    points: list[Point] = Field(default_factory=list, max_length=200)
    selected: list[str] = Field(default_factory=list, max_length=200)


def scope(conv):
    return {"collection": str(conv.collection_id), "project": project_binding(conv).get("id")}


def belongs(brief, conv):
    return brief.design and all(brief.design.get(k) == v for k, v in scope(conv).items())


def design_scope_filter(conv):
    return and_(*(WorkspaceTestBrief.design[k].astext == v for k, v in scope(conv).items()))


def visible_brief_scope(conv):
    # Numbering is conversation-wide. Only the active collection/project can
    # supersede its own design. Native briefs have no design scope.
    return and_(
        WorkspaceTestBrief.conversation_id == conv.id,
        or_(WorkspaceTestBrief.design.is_(None), design_scope_filter(conv)),
    )


def latest_brief(db, conv, *, lock=False):
    query = (
        select(WorkspaceTestBrief)
        .where(visible_brief_scope(conv))
        .order_by(WorkspaceTestBrief.version.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )
    return db.scalar(query.with_for_update() if lock else query)


def _content(points):
    features = {}
    rows = []
    for item in points:
        key = item["module"]
        features.setdefault(key, f"F-{len(features) + 1:02}")
        rows.append(
            {
                **item,
                "feature_point_ids": [features[key]],
                "requirement_id": "R-01",
                "title": item["objective"],
            }
        )
    return {
        "planning": {
            "feature_points": [
                {"id": fid, "name": module, "module": module} for module, fid in features.items()
            ],
            "test_points": rows,
        }
    }


def _create(db, conv, data, points, binding):
    latest = db.scalar(
        select(func.max(WorkspaceTestBrief.version)).where(
            WorkspaceTestBrief.conversation_id == conv.id
        )
    )
    brief = WorkspaceTestBrief(
        conversation_id=conv.id,
        version=(latest or 0) + 1,
        created_by=conv.account_id,
        design={**data, **scope(conv)},
        content=_content(points),
        reference_binding=binding,
        status="draft",
    )
    db.add(brief)
    db.flush()
    return brief


def _points(brief):
    return (brief.content.get("planning") or {}).get("test_points") or []


def mark_design_review(conv, brief):
    from casepilot_api.codex_workflow import record_step

    # Retain the source coverage report, but make the new design the active plan.
    record_step(conv, "test_design", count=len(_points(brief)))
    conv.context = {**conv.context, "active_view": "plan", "phase": "design_review"}


def _input(point):
    # Designs saved before structured Context have no rule binding.
    return {k: point.get(k, []) if k == "rule_ids" else point[k] for k in Point.model_fields}


def _context_summary(lines):
    """Keep the final action or assertion visible when a design field overflows."""
    summary = "\n".join(lines)
    if len(summary) <= 2000:
        return summary
    last = lines[-1]
    if len(last) >= 1997:
        return last[:2000]
    return summary[: 1997 - len(last)] + "\n…\n" + last


def _design(snapshots, report, historical=False, *, from_context=False):
    points, specs = {}, []
    identities = {}
    for snapshot in snapshots:
        steps = snapshot["steps"]
        module = snapshot.get("test_feature") or snapshot.get("module") or "通用"
        platform = snapshot.get("platform") or "通用"
        # Phased generation assigns IDs before the case writer can reorder the examples.
        # Two points with the same objective can still have distinct triggers.
        targets = {
            k: report[k]["objective"] for k in snapshot.get("test_point_ids", []) if k in report
        }
        actions = [step["action"] for step in steps if step.get("action", "").strip()]
        outcomes = [step["expected"] for step in steps if step.get("expected", "").strip()]
        # Context examples often start with the same setup across distinct scenarios.
        trigger = _context_summary(actions) if from_context else actions[0]
        expected = _context_summary(outcomes) if from_context else outcomes[-1]
        ids = []
        if not targets:
            objective = snapshot.get("test_point")
            if not objective or objective.strip() == snapshot.get("title"):
                objective = f"{module[:100]} · {trigger.strip()[:100]} → {expected.strip()[:150]}"
            key = (module, objective, frozenset(snapshot.get("rule_ids", [])),
                   len(points) if historical else None)
            prefix = "TP-extra-" if report else "TP-"
            pid = identities.setdefault(key, f"{prefix}{len(points) + 1:02}")
            targets[pid] = objective
        for pid, objective in targets.items():
            ids.append(pid)
            if pid not in points:
                points[pid] = Point(
                    id=pid,
                    module=module,
                    objective=objective[:400],
                    platform=(
                        snapshot.get("platform")
                        or " / ".join(
                            dict.fromkeys(
                                re.findall(r"Android|iOS|Windows|Linux|macOS|Web", objective)
                            )
                        )
                        or platform
                    )[:100],
                    trigger=trigger[:2000],
                    expected=expected[:2000],
                    risk=snapshot["priority"],
                    kind=snapshot["case_type"],
                    rule_ids=report.get(pid, snapshot).get("rule_ids", []),
                ).model_dump()
        specs.append({"ids": ids, "spec": snapshot})
    return list(points.values()), specs


def propose(db, conv, job, snapshots, mode, receipt, *, approved_preview=False,
            direct_generation=False, redesign=None):
    """Both generation modes retain the validated design and its evidence."""
    plan = (job.output_payload.get("codex_phase_review") or {}).get("test_points", {})
    review = (job.input_payload.get("context_pack") or {}).get("review", {})
    platforms = {
        item["text"] for item in review.get("details", []) if item["field"] == "platform"
    }
    if len(platforms) == 1:
        platform = platforms.pop()
        # Point titles need not repeat the platform already pinned in the confirmed Context.
        snapshots = [
            {**row, "platform": platform[:100]} if row.get("platform") in (None, "", "通用")
            else row for row in snapshots
        ]
    points, specifications = _design(snapshots, plan, from_context=bool(review))
    if "verified_rule_ids" in review and any(
        not valid_rule_ids(p["rule_ids"], review["verified_rule_ids"]) for p in points
    ):
        raise HTTPException(422, "missing_or_invalid_rule_ids")
    provenance = {}
    # A local redesign inherits other points, which cannot be selected implicitly.
    if direct_generation and not redesign:
        provenance["direct_generation"] = True
        receipt = {**receipt, "direct_generation": True}
    if redesign:
        parent = latest_brief(db, conv, lock=True)
        if (
            not parent
            or not belongs(parent, conv)
            or parent.version != redesign.version
            or redesign.point_id not in {p["id"] for p in _points(parent)}
        ):
            raise HTTPException(409, "test_brief_version_changed")
        # Only fresh examples are eligible for this round of generation. Retain
        # unaffected point IDs and resolve their evidence via the parent design.
        renamed = {point["id"]: f"TP-{uuid4().hex[:10]}" for point in points}
        renamed[points[0]["id"]] = redesign.point_id
        for row in specifications:
            row["ids"] = [renamed[k] for k in row["ids"]]
        for point in points:
            point["id"] = renamed[point["id"]]
        unchanged = [_input(p) for p in _points(parent) if p["id"] != redesign.point_id]
        provenance = {
            "parent": parent.version,
            "inherited": [p["id"] for p in unchanged],
            "local_scope": list(renamed.values()),
        }
        points = [*unchanged, *points]
    brief = _create(
        db,
        conv,
        {
            **provenance,
            "origin": "preview" if approved_preview else mode,
            "batch": str(job.id),
            "input": {**job.input_payload, "design_project": scope(conv)["project"]},
            "output": job.output_payload,
            "examples": specifications,
            "receipt": receipt,
            "context_version": job.input_payload.get("context_pack_version"),
        },
        points,
        job.input_payload["reference_binding"],
    )
    if redesign:
        _inherit(db, parent, brief, provenance["inherited"])
    if approved_preview or provenance.get("direct_generation"):
        return _materialize(db, conv, brief, [p["id"] for p in points])
    mark_design_review(conv, brief)
    return {
        "type": "test_design",
        "status": "awaiting_confirmation",
        "version": brief.version,
        "point_count": len(points),
        "context_pack_version": brief.design.get("context_version"),
    }


def _materialize(db, conv, brief, selected):
    from casepilot_api.codex_workflow import record_step

    data = brief.design
    approved = set(selected)
    points = {p["id"]: p for p in _points(brief)}
    if (
        not approved
        or len(approved) != len(selected)
        or not approved <= points.keys()
        or any(not points[k]["executable"] or points[k]["question"] for k in approved)
    ):
        raise HTTPException(422, "planning_selection_invalid")
    # A multi-point example cannot silently include an unapproved scenario.
    examples = [row for row in data["examples"] if set(row["ids"]) <= approved]
    if {key for row in examples for key in row["ids"]} != approved:
        raise HTTPException(422, "design_joint_scope")
    brief.status = "confirmed"
    # A fixed generation scope does not imply a human reviewed the test points.
    if not data.get("direct_generation"):
        brief.confirmed_by, brief.confirmed_at = conv.account_id, datetime.now(UTC)
    brief.design = {**data, "selected": selected}
    job = GenerationJob(
        id=UUID(data["batch"]),
        space_id=conv.space_id,
        account_id=conv.account_id,
        collection_id=conv.collection_id,
        operation="generate",
        status=GenerationStatus.COMPLETED,
        stage="completed",
        input_payload={
            **data["input"],
            "confirmed_test_brief_version": brief.version,
            "confirmed_point_ids": selected,
        },
        output_payload={**data["output"], "case_count": len(examples)},
    )
    db.add(job)
    db.flush()
    last = db.scalar(
        current_candidates(conv).with_only_columns(func.max(WorkspaceCandidate.position))
    )
    start = 0 if last is None else last + 1
    candidates = []
    for i, example in enumerate(examples):
        ids = example["ids"]
        snap = {
            **example["spec"],
            "test_point_ids": ids,
            "design_version": brief.version,
            "test_point": " · ".join(points[k]["objective"] for k in ids),
        }
        # Human edits rebuild the example. Resolve its rule bindings from the approved
        # points, including the edition in which those IDs have meaning.
        rules = list(dict.fromkeys(rid for key in ids for rid in points[key].get("rule_ids", [])))
        if rules:
            snap.update(rule_ids=rules, context_pack_version=data["context_version"])
        TestCaseCreate.model_validate(snap)
        candidate = WorkspaceCandidate(
            conversation_id=conv.id,
            generation_job_id=job.id,
            ref=f"codex-{job.id.hex}-{i + 1}",
            version=1,
            position=start + i,
            created_by=conv.account_id,
            status="candidate",
            included=True,
            snapshot=snap,
        )
        candidates.append(candidate)
        db.add(candidate)
    db.flush()
    conv.context = {**conv.context, "phase": "candidate_review", "active_view": "plan"}
    record_step(
        conv, data["receipt"]["mode"], count=len(candidates), batch_id=str(job.id), last_edits=[]
    )
    receipt = dict(data["receipt"])
    if phase := receipt.get("phase_review"):
        # A local redesign or human edit may change IDs and objectives after the
        # model's review. Keep that raw review in the job, and label only approved points.
        receipt["phase_review"] = {
            **phase,
            "design_version": brief.version,
            "test_points": {
                key: {"objective": point["objective"],
                      **({"rule_ids": point["rule_ids"]} if point.get("rule_ids") else {})}
                for key, point in points.items() if key in approved
            },
        }
    return {
        **receipt,
        "design_version": brief.version,
        "point_ids": selected,
        "candidate_ids": [str(row.id) for row in candidates],
        "candidate_count": len(candidates),
        "batch_id": str(job.id),
    }


def _revise(db, conv, previous, items):
    if not items or len({p.id for p in items}) != len(items):
        raise HTTPException(422, "planning_selection_invalid")
    data = previous.design
    originals = {point["id"]: _input(point) for point in _points(previous)}
    allowed = (data["input"].get("context_pack") or {}).get("review", {}).get("verified_rule_ids")
    points = []
    for item in items:
        point = item.model_dump()
        original = originals.get(item.id, {})
        if "rule_ids" not in item.model_fields_set and original:
            point["rule_ids"] = original["rule_ids"]
        if (point != original and (point["rule_ids"] or original.get("rule_ids"))
                and not valid_rule_ids(point["rule_ids"], allowed or [])):
            raise HTTPException(422, "missing_or_invalid_rule_ids")
        points.append(point)
    same = {p["id"] for p in points if originals.get(p["id"]) == p}
    examples = [row for row in data["examples"] if set(row["ids"]) <= same]
    reusable = {k for row in examples for k in row["ids"]}
    for point in items:
        if point.id in reusable or (
            point.id in same and data.get("local_scope") and point.id not in data["local_scope"]
        ):
            continue
        # Edited requirements are new human evidence. Never attach an old source
        # excerpt to a changed assertion or silently retain an obsolete procedure.
        examples.append(
            {
                "ids": [point.id],
                "spec": {
                    "module": point.module,
                    "test_feature": point.module,
                    "test_point": point.objective,
                    "title": f"{point.module} · {point.objective}"[:300],
                    "priority": point.risk,
                    "case_type": point.kind,
                    "tags": [point.platform],
                    "preconditions": [],
                    "steps": [{"action": point.trigger, "expected": point.expected}],
                    "source_refs": [
                        {
                            "label": "人工审阅测试设计",
                            "locator": f"design:{previous.id}:{point.id}",
                            "excerpt": point.objective,
                        }
                    ],
                    "step_evidence_ids": [["REQ-1"]],
                },
            }
        )
    order = {p.id: i for i, p in enumerate(items)}
    examples.sort(key=lambda row: order[row["ids"][0]])
    updated = _create(
        db,
        conv,
        {
            **data,
            "batch": str(uuid4()),
            "examples": examples,
            "parent": previous.version,
            "selected": [],
            "mapping": {},
            "inherited": sorted(same),
            "local_scope": [
                p["id"]
                for p in points
                if p["id"] not in same or p["id"] in (data.get("local_scope") or originals)
            ],
        },
        points,
        previous.reference_binding,
    )
    _inherit(db, previous, updated, same)
    mark_design_review(conv, updated)
    return updated


def _inherit(db, previous, updated, same):
    for link in db.scalars(
        select(WorkspaceCaseLink).where(
            WorkspaceCaseLink.brief_id == previous.id, WorkspaceCaseLink.test_point_id.in_(same)
        )
    ):
        db.add(
            WorkspaceCaseLink(
                brief_id=updated.id,
                test_point_id=link.test_point_id,
                test_case_id=link.test_case_id,
                revision_id=link.revision_id,
                origin=link.origin,
            )
        )


def apply_design(db, conv, account, request):
    from casepilot_api.conversation.messages import _new_assistant_message
    from casepilot_api.design_evidence import validate_job

    brief = latest_brief(db, conv, lock=True)
    if (
        not brief
        or not belongs(brief, conv)
        or brief.version != request.version
        or conv.collection_id != request.collection_id
        or brief.design["origin"] == "legacy"
    ):
        raise HTTPException(409, "test_brief_version_changed")
    if request.action == "revise":
        updated = _revise(db, conv, brief, request.points)
        db.add(
            _new_assistant_message(
                conv.id,
                intent="KNOWLEDGE_QA",
                confidence=1.0,
                status="completed",
                target_case_ids=[],
                metadata={
                    "codex_work": {
                        "type": "test_design",
                        "version": updated.version,
                        "point_count": len(request.points),
                        "status": "awaiting_confirmation",
                    }
                },
                content=(
                    f"测试设计已更新至 V{updated.version}，"
                    f"共 {len(request.points)} 个测试点，等待确认。"
                ),
            )
        )
    else:
        if brief.status == "confirmed" and request.selected == brief.design["selected"]:
            return
        if brief.status != "draft" or request.points:
            raise HTTPException(409, "test_brief_version_changed")
        selected = set(request.selected)
        validate_job(
            db,
            account,
            conv,
            brief.design["input"],
            [row["spec"] for row in brief.design["examples"] if set(row["ids"]) <= selected],
        )
        action = _materialize(db, conv, brief, request.selected)
        count = action["candidate_count"]
        db.add(
            _new_assistant_message(
                conv.id,
                intent="KNOWLEDGE_QA",
                confidence=1.0,
                status="completed",
                target_case_ids=[],
                metadata={"codex_work": action},
                content=(
                    f"已确认测试设计 V{brief.version} 中的 {len(request.selected)} 个测试点，"
                    f"生成 {count} 条候选，尚未加入集合。"
                ),
            )
        )
    conv.updated_at = datetime.now(UTC)
    db.flush()


def recover_preview(db, conv):
    """Backfill only unambiguous, fully receipted historical previews, without editing them."""
    from casepilot_api.chat_preview import _stored_preview

    messages = list(
        db.scalars(
            select(ConversationMessage)
            .where(ConversationMessage.conversation_id == conv.id)
            .order_by(ConversationMessage.created_at)
        )
    )
    by_id = {str(m.id): m for m in messages}
    recovered = 0
    for msg in messages:
        meta = msg.message_metadata or {}
        source = by_id.get(meta.get("preview_message_id"))
        receipt = meta.get("codex_work") or {}
        if not source or receipt.get("type") != "generation" or not receipt.get("candidate_ids"):
            continue
        preview = _stored_preview(source.message_metadata)
        ids = receipt["candidate_ids"]
        rows = [db.get(WorkspaceCandidate, UUID(key)) for key in ids]
        if not all(row and row.conversation_id == conv.id for row in rows):
            raise ValueError("missing preview candidates")
        job = db.get(GenerationJob, rows[0].generation_job_id)
        if not job or job.collection_id != conv.collection_id:
            continue
        if db.scalar(
            select(WorkspaceTestBrief.id).where(
                WorkspaceTestBrief.conversation_id == conv.id,
                WorkspaceTestBrief.design["batch"].astext == str(job.id),
            )
        ):
            continue
        info = source.message_metadata["chat_preview"]
        numbers = info.get("confirmed_point_numbers") or list(range(1, len(preview.cases) + 1))
        if (
            len(numbers) != len(rows)
            or job.account_id != conv.account_id
            or job.input_payload.get("conversation_id") != str(conv.id)
            or not info.get("consumed_at")
        ):
            raise ValueError("unverified preview")
        snapshots = []
        for i, (row, n) in enumerate(zip(rows, numbers, strict=True)):
            case = preview.cases[n - 1]
            if (
                row.generation_job_id != job.id
                or row.ref != f"codex-{job.id.hex}-{i + 1}"
                or row.version != 1
                or row.snapshot["title"] != case.title
                or not any(
                    ref.get("locator") == f"conversation_message:{source.id}"
                    for ref in row.snapshot["source_refs"]
                )
            ):
                raise ValueError("preview provenance changed")
            snapshots.append(
                {**row.snapshot, "platform": case.platform, "test_point": case.test_point}
            )
        points, examples = _design(snapshots, {}, historical=True)
        brief = _create(
            db,
            conv,
            {
                "origin": "legacy",
                "batch": str(job.id),
                "source_message": str(source.id),
                "receipt_message": str(msg.id),
                "selected": [p["id"] for p in points],
                "mapping": {r.ref: ex["ids"] for r, ex in zip(rows, examples, strict=True)},
            },
            points,
            job.input_payload.get("reference_binding") or {},
        )
        brief.status = "confirmed"
        brief.confirmed_at = msg.created_at
        recovered += 1
        db.flush()
    return recovered


def coverage(db, conv, briefs, candidates, links):
    designs = []
    index = {}
    valid = defaultdict(list)
    for item in links:
        valid[item["brief_version"], item["test_point_id"]].append(item)
    known = defaultdict(set)
    for bid, point in db.execute(
        select(WorkspaceCaseLink.brief_id, WorkspaceCaseLink.test_point_id).where(
            WorkspaceCaseLink.brief_id.in_([b.id for b in briefs])
        )
    ):
        known[bid].add(point)
    batches = defaultdict(list)
    for row in candidates:
        if row.status in ("candidate", "incorporated"):
            batches[str(row.generation_job_id)].append(row)
    native = defaultdict(list)
    if batches:
        for job in db.scalars(
            select(GenerationJob).where(
                GenerationJob.id.in_([UUID(i) for i in batches if i != "None"]),
                GenerationJob.collection_id == conv.collection_id,
            )
        ):
            native[job.input_payload.get("confirmed_test_brief_version")].extend(
                batches[str(job.id)]
            )
    for brief in briefs:
        data = brief.design or {}
        if data and not belongs(brief, conv):
            continue
        if not _points(brief):
            continue
        batch = batches[data["batch"]] if data else native[brief.version]
        grouped = defaultdict(list)
        for row in batch:
            for pid in data.get("mapping", {}).get(row.ref, row.snapshot.get("test_point_ids", [])):
                grouped[pid].append(
                    {
                        "id": str(row.id),
                        "title": row.snapshot["title"],
                        "version": row.version,
                        "included": row.included,
                        "status": row.status,
                        "adoption": row.adoption,
                        "history": [
                            {
                                "version": old["version"],
                                "title": old["snapshot"].get("title"),
                                "priority": old["snapshot"].get("priority"),
                            }
                            for old in (row.revisions or [])
                        ],
                    }
                )
        inherited = index.get(data.get("parent"), {})
        points = []
        total = covered = 0
        for item in _points(brief):
            pid = item["id"]
            prior = inherited.get(pid) if pid in data.get("inherited", []) else None
            if prior:
                grouped[pid] = [*prior["candidates"], *grouped[pid]]
            live = valid[brief.version, pid]
            status = (
                "covered"
                if any(not link["stale"] for link in live)
                else "review"
                if live
                else "invalid"
                if pid in known[brief.id]
                else "pending"
                if grouped[pid]
                else "missing"
            )
            if item.get("executable", True) and not item.get("question"):
                total += 1
                covered += int(status == "covered")
            points.append(
                {
                    **(
                        _input(item)
                        if data
                        else {
                            "id": pid,
                            "objective": item.get("objective") or item.get("title"),
                            "module": item.get("module") or "通用",
                        }
                    ),
                    "status": status,
                    "version_source": prior["version_source"] if prior else brief.version,
                    "context_source": prior["context_source"]
                    if prior
                    else data.get("context_version"),
                    "source": (
                        prior["source"]
                        if prior
                        else "Context V" + str(data["context_version"])
                        if data.get("context_version")
                        else data.get("origin", "native")
                    ),
                    "candidates": grouped[pid],
                    "formal": live,
                }
            )
        index[brief.version] = {point["id"]: point for point in points}
        designs.append(
            {
                "version": brief.version,
                "origin": data.get("origin", "native"),
                "status": brief.status,
                "context_version": data.get("context_version"),
                "selected": data.get("selected", []),
                "local_scope": data.get("local_scope"),
                "points": points,
                "covered": covered,
                "total": total,
            }
        )
    return designs


def observation(db, conv):
    from casepilot_api.codex_context_build import _row
    from casepilot_api.workbench_selection import selection_state

    rows = list(db.scalars(current_candidates(conv).order_by(WorkspaceCandidate.position)))
    members = list(
        db.execute(
            select(TestCase.id, TestCase.current_revision_id)
            .join(CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id)
            .where(
                CollectionCaseMembership.collection_id == conv.collection_id,
                TestCase.space_id == conv.space_id,
                TestCase.deleted_at.is_(None),
            )
        )
    )
    design = latest_brief(db, conv)
    context = _row(db, conv) if conv.context.get("context_build_enabled") else None
    from casepilot_api.codex_workflow import workflow

    flow = workflow(conv)
    return {
        "latest_operation": (flow.get("events") or [None])[-1],
        "last_adopted_count": len(flow.get("adopted", [])),
        "ai_selected": len((selection_state(conv) or {}).get("items", [])),
        "checked_for_adoption": sum(1 for row in rows if row.included),
        "pending_count": len(rows),
        "formal_count": len(members),
        "design_version": design.version
        if design and (not design.design or belongs(design, conv))
        else None,
        "context_version": context.version if context and context.published_at else None,
        "candidates": [
            {
                "ref": r.ref,
                "version": r.version,
                "checked": r.included,
                "batch": str(r.generation_job_id),
            }
            for r in rows[:50]
        ],
        "formal": [{"id": str(mid), "revision": str(rid)} for mid, rid in members[:50]],
    }
