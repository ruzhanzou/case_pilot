"""Codex review-only formal case proposals using the existing workbench workflow."""

from __future__ import annotations

from pydantic import Field, ValidationError

from casepilot_api.codex_workbench_runtime import CodexTool, from_workbench_spec
from casepilot_api.workbench_selection import selection_state
from casepilot_api.workbench_tools import AgentSourceIdentity, DomainPrepareArguments

FORMAL_CASE_GUIDANCE = """
For a formal test-case edit or deletion, inspect the exact selected cases and revisions,
then call prepare_rewrite or prepare_delete. If the selection is not the requested scope,
query for the requested formal cases and select those observed versions before proposing.
Never fall back to all cases or treat selection as approval. Pass the exact selection
version and each targeted formal case's observed ref and revision. Include the complete
typed goal plan, either inline or via plan_work. An inline plan maps parallel arrays of
strings. For a single action: {"steps":["准备审阅"],"plan_actions":["CASE_MODIFY"]} (or
"CASE_DELETE" for deletion). Do not use tool names or objects inside plan_actions.
These tools only prepare existing review
artifacts; edits and deletions require the separate human confirmation in the workspace.
For vague requests, ask a clarifying question instead of proposing a broader scope.
"""


class FormalCasePrepareArguments(DomainPrepareArguments):
    base_version: int = Field(ge=0, description="Observed workbench selection version.")
    sources: list[AgentSourceIdentity] = Field(
        min_length=1, max_length=100,
        description="Exact observed asset refs and revisions within the formal selection.",
    )


def formal_case_tools(bridge):
    def handler(intent):
        def prepare(raw):
            try:
                args = FormalCasePrepareArguments.model_validate(raw)
            except ValidationError:
                return {
                    "error_code": "formal_case_arguments_invalid", "applied": False,
                    "message": "Use an observed integer base_version and sources as objects of "
                    "ref and version only. If setting plan inline, use parallel arrays of "
                    "strings; not action objects or tool names.",
                    "single_action_plan_example": {
                        "steps": ["Prepare this exact case review"], "plan_actions": [intent],
                    },
                }
            payload = bridge.current_payload()
            state = selection_state(bridge.conversation)
            if state is None or state["version"] != args.base_version:
                return {"error_code": "workbench_selection_version_conflict", "applied": False}
            targets = {f"asset:{target}" for target in payload.target_case_ids}
            resolved = {
                item["ref"]: item["version"]
                for item in state["items"] if item["ref"] in targets and item["kind"] == "asset"
            }
            requested = {item.ref: item.version for item in args.sources}
            if (not targets or payload.target_scope != "selected"
                    or payload.target_candidate_snapshots or len(requested) != len(args.sources)
                    or targets != set(resolved) or resolved != requested):
                return {"error_code": "formal_case_exact_selection_required", "applied": False}
            return bridge.prepare(intent, plan=args.plan)
        return prepare

    plan = next(spec for spec in bridge.specs() if spec.name == "plan_work")
    schema = FormalCasePrepareArguments.model_json_schema()
    return [
        from_workbench_spec(plan),
        CodexTool(
            "prepare_rewrite",
            "Prepare review-only changes to exactly selected formal test cases, not application. "
            "Original user instruction drives the existing rewrite worker.",
            schema, handler("CASE_MODIFY"), effect="prepare",
        ),
        CodexTool(
            "prepare_delete",
            "Prepare soft deletion review for exactly selected formal test cases, not application. "
            "Never deletes cases or collections in this tool call.",
            schema, handler("CASE_DELETE"), effect="prepare",
        ),
    ]
