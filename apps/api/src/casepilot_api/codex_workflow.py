"""Small, server-owned projections for handoffs between independent Codex turns."""

from __future__ import annotations

import re
import unicodedata
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from casepilot_api.candidate_scope import current_candidates
from casepilot_api.codex_threads import material_fingerprints
from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.models import (
    CollectionCaseMembership,
    TestCase,
    TestCaseRevision,
    WorkspaceCandidate,
)
from casepilot_api.workbench_scope import project_binding
from casepilot_api.workbench_selection import selection_state


def _coverage_in_project(conversation, report):
    # A legacy report without a project stamp has no verifiable origin, even
    # when the current conversation has explicitly switched to "no project".
    project_id = project_binding(conversation).get("id")
    return "project_id" in report and report["project_id"] == project_id


def workflow(conversation):
    flow = (
        (conversation.context or {}).get("codex_flows", {}).get(str(conversation.collection_id), {})
    )
    if (report := flow.get("coverage")) and not _coverage_in_project(conversation, report):
        return {key: value for key, value in flow.items() if key != "coverage"}
    return flow


def pending_preview_plan(flow):
    if not (plan := flow.get("preview_plan")):
        return None
    pending = flow.get("preview_pending")
    if pending is None:
        # Conversations saved before pending state was tracked separately.
        pending = next((e["kind"] for e in reversed(flow.get("events", []))
                        if e["kind"] != "search"), None) == "preview_points"
    return plan if pending else None


def record_step(conversation, kind, *, count=0, **updates):
    context = conversation.context or {}
    flows = dict(context.get("codex_flows", {}))
    key = str(conversation.collection_id)
    flow = dict(flows.get(key, {}))
    event = {"kind": kind, "count": count, "at": datetime.now(UTC).isoformat()}
    flow.update(updates)
    if "preview_plan" in flow:
        # Read-only searches can outlive the bounded event history.
        flow["preview_pending"] = kind == "preview_points" or (
            kind == "search" and bool(pending_preview_plan(flow))
        )
    flow["events"] = [*flow.get("events", []), event][-40:]
    flows[key] = flow
    conversation.context = {**context, "codex_flows": flows}


def compact_flow(coverage, payload):
    """Just enough to resolve 'those gaps', 'the last batch' and 'that Playlist'."""
    flow = workflow(coverage.bridge.conversation)
    action = payload.workbench_action
    if action and action != "fill_gaps":
        return {}
    result = {}
    report = flow.get("coverage")
    if report:
        try:
            coverage.validate(report, payload=payload)
        except HTTPException as error:
            if action or error.detail != "coverage_scope_changed":
                raise
            # Keep the historical report and other handoffs, but omit unusable gap text.
            report = None
    elif action:
        raise HTTPException(409, "coverage_scope_changed")
    if report:
        result["coverage"] = {
            "id": report["id"],
            "gaps": [
                {"id": item["id"], "point": item["point"], "reason": item["reason"]}
                for item in report["points"]
                if item["status"] in {"missing", "partial"}
            ],
        }
    if action:
        return result
    if saved := flow.get("adopted"):
        result["last_adoption"] = {"count": len(saved), "use": "get_workspace_context"}
    if playlist := flow.get("playlist"):
        result["last_playlist"] = {"id": playlist["resource_id"], "name": playlist["name"]}
    if task := flow.get("execute_task"):
        result["last_task"] = {"id": task["resource_id"], "created_only": True}
    return result


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    point: str = Field(min_length=1, max_length=160)
    status: Literal["covered", "partial", "missing", "unknown"]
    reason: str = Field(min_length=1, max_length=280)
    refs: list[str] = Field(max_length=8)


class Coverage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    points: list[Point] = Field(min_length=1, max_length=20)


def _key(case, *, literal=False):
    def norm(text):
        if literal:
            return text or ""
        return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text or "")).casefold()

    return (
        tuple(norm(x) for x in case.get("preconditions", [])),
        tuple((norm(s.get("action")), norm(s.get("expected"))) for s in case["steps"]),
    )


def reference_content(case):
    """Exact executable content, independent of database IDs and evidence annotations."""
    return case["title"], _key(case, literal=True)


# Remove only explicit list labels. Digits in business data (0.5, 10:30,
# order numbers), case, internal whitespace and punctuation can all be test inputs.
_LIST_LABEL = re.compile(
    r"""^(?:
        (?:测试用例|用例|场景|步骤|前置条件|预期结果|case|step|TC)
            \s*(?:编号\s*)?[-#]?\s*\d+\s*[:：、]
        | 第\s*\d+\s*步\s*[:：、]
        | \d{1,2}(?:[、)）]|[.．](?=\s))
        | [（(]\d{1,2}[)）]
    )\s*(?=\S)""",
    re.IGNORECASE | re.VERBOSE,
)


def _batch_execution_key(case):
    def content(text):
        return _LIST_LABEL.sub("", text.strip())

    # Preconditions describe a set of facts. Each action and its checks must
    # remain in execution order, even when a check occupies its own row.
    return (
        tuple(sorted(content(text) for text in case.get("preconditions", []))),
        tuple(
            (field, content(step[field]))
            for step in case["steps"]
            for field in ("action", "expected")
            if step.get(field)
        ),
    )


def batch_duplicate_error(snapshots):
    """Reject only equivalent executions. Leave near matches for human review."""
    first = {}
    pairs = []
    for position, case in enumerate(snapshots, 1):
        original = first.setdefault(_batch_execution_key(case), position)
        if original != position:
            pairs.append([original, position])
            if len(pairs) == 5:
                break
    if not pairs:
        return None
    positions = "、".join(f"第{a}条与第{b}条" for a, b in pairs)
    return {
        "error_code": "existing_coverage_duplicate",
        "matches": [snapshots[index - 1]["title"] for _, index in pairs],
        "duplicate_pairs": pairs,
        "retry_hint": (
            "Replace duplicates with distinct supported scenarios and resubmit the full batch. "
            "If evidence is insufficient, ask for clarification. Keep any user-specified count."
        ),
        "message": (
            f"{positions}的前置条件、操作和预期相同，整批未保存。"
            "只改标题或编号不会增加覆盖。请补充不同的入口、边界值或预期后重试，"
            "也可以减少本次新增数量。"
        ),
    }


def duplicate_titles(bridge, snapshots, *, check_drafts=False):
    """Compare the validated batch with existing cases in the current scope."""
    seen = {_key(case) for case in snapshots}
    duplicates = []
    if check_drafts:
        # A changed title alone is not a new test. Preserve literal inputs such as
        # case-sensitive values and whitespace boundaries when comparing drafts.
        exact = {_key(case, literal=True) for case in snapshots}
        data = WorkspaceCandidate.snapshot
        drafts = current_candidates(bridge.conversation).with_only_columns(
            data["title"].astext, data["preconditions"], data["steps"],
        ).execution_options(yield_per=250)
        for title, conditions, steps in bridge.db.execute(drafts):
            case = {"preconditions": conditions or [], "steps": steps}
            if steps and _key(case, literal=True) in exact:
                duplicates.append(title)
                if len(duplicates) >= 5:
                    return duplicates[:5]
    query = (
        select(TestCaseRevision.title, TestCaseRevision.preconditions, TestCaseRevision.steps)
        .join(TestCase, TestCase.current_revision_id == TestCaseRevision.id)
        .join(CollectionCaseMembership, CollectionCaseMembership.test_case_id == TestCase.id)
        .where(
            CollectionCaseMembership.collection_id == bridge.conversation.collection_id,
            TestCase.space_id == bridge.conversation.space_id,
            TestCase.deleted_at.is_(None),
            func.jsonb_array_length(TestCaseRevision.steps).in_({len(k[1]) for k in seen}),
            func.jsonb_array_length(TestCaseRevision.preconditions).in_({len(k[0]) for k in seen}),
        )
        .execution_options(yield_per=250)
    )
    for title, conditions, steps in bridge.db.execute(query):
        if _key({"preconditions": conditions, "steps": steps}) in seen:
            duplicates.append(title)
            if len(duplicates) >= 5:
                break
    return duplicates[:5]


class CoverageSession:
    """Track only data observed in this request, without auto-selecting search hits."""

    def __init__(self, bridge):
        self.bridge = bridge
        self.observed = {}
        self.read = False
        self.partial = False
        self.report = None
        self.collection = None

    def observe(self, item):
        if not item.get("receipt") or item["tool"] not in {
            "query_assets",
            "search_case_assets",
            "get_case_asset",
        }:
            return
        collection = self.bridge.conversation.collection_id
        if collection != self.collection:
            self.collection = collection
            self.observed.clear()
            self.partial = False
            self.report = None
        self.read = True
        data = item["result"]
        self.partial |= bool(
            data.get("truncated")
            or data.get("has_more")
            or data.get("status") == "detail_truncated"
        )
        for row in [data["case"]] if "case" in data else data["cases"]:
            snap = row.get("snapshot") or row
            if self.observed.get(row["ref"], {}).get("details") and not snap.get("steps"):
                continue
            self.observed[row["ref"]] = {
                "ref": row["ref"],
                "version": row["version"],
                "title": snap["title"],
                "details": bool(snap.get("steps") and not row.get("snapshot_truncated")),
            }

    def tool(self):
        return CodexTool(
            "analyze_coverage",
            "After searching formal cases compare required behavior with observed steps. "
            "Record points and reasons, using exact asset refs for matches. Read details "
            "before marking covered/partial. For partial describe only the remaining gap. "
            "Missing can have empty refs. Unknown means product clarification is needed.",
            Coverage.model_json_schema(),
            self.analyze,
        )

    def analyze(self, args):
        data = Coverage.model_validate(args)
        payload = self.bridge.current_payload()
        conv = self.bridge.conversation
        if not self.read or self.collection != conv.collection_id:
            return {"error_code": "query_assets_before_coverage"}
        points = []
        for i, point in enumerate(data.points, 1):
            if any(ref not in self.observed for ref in point.refs):
                return {"error_code": "coverage_requires_observed_refs"}
            if point.status in {"covered", "partial"} and (
                not point.refs or any(not self.observed[r]["details"] for r in point.refs)
            ):
                return {"error_code": "read_case_details_before_comparison"}
            points.append({"id": f"G{i}", **point.model_dump()})
        # A missing point also depends on the cases considered, even when it has no matches.
        pins = list(self.observed.values())
        if len(pins) > 100:
            return {"error_code": "coverage_scope_too_large"}
        self.report = {
            "id": str(uuid4()),
            "points": points,
            "sources": pins,
            "message_id": str(self.bridge.durable_run.root_message_id),
            "material_versions": sorted(material_fingerprints(
                self.bridge.reference_binding, payload.document_ids,
            )),
            "observed_count": len(self.observed),
            "partial_search": self.partial or any(not pin["details"] for pin in pins),
            "collection_id": str(conv.collection_id),
            "project_id": project_binding(conv).get("id"),
            "selection_version": (selection_state(conv) or {}).get("version", 0),
        }
        self.validate(self.report, payload=payload)
        return {
            "report_id": self.report["id"],
            "partial_search": self.report["partial_search"],
            "gaps": [p["id"] for p in points if p["status"] in {"missing", "partial"}],
        }

    def validate(self, report, *, payload=None):
        conv = self.bridge.conversation
        if (not _coverage_in_project(conv, report)
                or report["collection_id"] != str(conv.collection_id)
                or report["selection_version"] != (selection_state(conv) or {}).get("version", 0)):
            raise HTTPException(409, "coverage_scope_changed")
        if payload is None:
            payload = self.bridge.current_payload()
        # An additional file is compatible. An expired, detached or changed dependency is not.
        versions = report.get("material_versions")
        if versions is None or not set(versions) <= material_fingerprints(
            self.bridge.reference_binding, payload.document_ids,
        ):
            raise HTTPException(409, "coverage_scope_changed")
        if report["sources"]:
            expected = {
                UUID(pin["ref"].removeprefix("asset:")): UUID(pin["version"])
                for pin in report["sources"]
            }
            current = dict(
                self.bridge.db.execute(
                    select(TestCase.id, TestCase.current_revision_id).where(
                        TestCase.id.in_(expected.keys()),
                        TestCase.space_id == conv.space_id,
                        TestCase.deleted_at.is_(None),
                    )
                ).all()
            )
            if current != expected:
                raise HTTPException(409, "coverage_scope_changed")

    def persist(self):
        if self.report:
            self.validate(self.report)
            record_step(
                self.bridge.conversation,
                "coverage",
                count=len(self.report["points"]),
                coverage=self.report,
            )
        return self.report


def adopted_pins(conversation):
    """Only an adoption that just cleared its own selection may provide empty-scope pins."""
    flow = workflow(conversation)
    state = selection_state(conversation)
    if not state or state["items"] or state["version"] != flow.get("adopted_selection_version"):
        return {}
    return {row["case_id"]: row["revision_id"] for row in flow.get("adopted", [])}


def adoption_replay(db, conversation, payload):
    """A repeated, identical approval returns the pinned revisions, never a new write."""
    from casepilot_api.case_management import case_to_view

    saved = workflow(conversation).get("adopted", [])
    if not saved or len(payload.candidate_ids) != len(saved):
        return None
    ids = {UUID(row["candidate_id"]): row["version"] for row in saved}
    if set(payload.candidate_ids) != set(ids) or ids != payload.candidate_versions:
        return None
    result = []
    for row in saved:
        case = db.get(TestCase, UUID(row["case_id"]))
        if not case or case.space_id != conversation.space_id or case.deleted_at is not None:
            raise HTTPException(409, "candidate_source_job_changed")
        result.append(case_to_view(db, case, UUID(row["revision_id"])))
    return result
