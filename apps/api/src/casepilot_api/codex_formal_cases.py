"""Codex review-only case proposals using the existing workbench workflow."""

from __future__ import annotations

from dataclasses import replace
from secrets import token_hex

from pydantic import Field, ValidationError

from casepilot_api.codex_case_assets import CodexCaseAssets
from casepilot_api.codex_workbench_runtime import CodexTool, from_workbench_spec
from casepilot_api.workbench_selection import selection_state
from casepilot_api.workbench_tools import AgentSourceIdentity, DomainPrepareArguments

FORMAL_CASE_GUIDANCE = """
For a formal test-case edit or deletion, inspect the exact selected cases and revisions,
then call prepare_rewrite or prepare_delete. If the selection is not the requested scope,
query for the requested formal cases and select those observed versions before proposing.
For rewriting or regenerating ALL existing formal cases in the current collection:
1. Call query_assets(scope="current_collection", limit=100). Check has_more and truncation.
2. If source_batch covers the exact requested cases, use that string as sources in
select_assets(action="replace", base_version=selection_version, sources=source_batch).
Skip selection if already exact. Never expand a subset or a conflicting selection.
3. Call prepare_rewrite with the SAME sources string, the latest selection.version and
an inline CASE_MODIFY plan. Stop after successful preparation. Do not copy UUIDs or
read the cases individually. A rejected selection needs corrected inputs, not more details.
For subsets, multiple pages or deletion pass explicit ref/version pairs instead.
Never fall back to all cases or treat selection as approval. Include the complete
typed goal plan, either inline or via plan_work. An inline plan maps parallel arrays of
strings. For a single action: {"steps":["准备审阅"],"plan_actions":["CASE_MODIFY"]} (or
"CASE_DELETE" for deletion). Do not use tool names or objects inside plan_actions.
These tools only prepare existing review
artifacts; edits and deletions require the separate human confirmation in the workspace.
To discard private drafts, query_candidates and select their exact observed versions,
then prepare_delete for those drafts only. Never mix drafts with formal cases.
For vague requests, ask a clarifying question instead of proposing a broader scope.
"""


def with_asset_batches(bridge, tools):
    """A short, turn-local name for an exact, fully observed set of formal revisions."""
    batches = {}
    assets = CodexCaseAssets(bridge.db, bridge.account, bridge.conversation)
    requested = {f"asset:{cid}" for cid in bridge.payload.target_case_ids}

    def wrap(tool):
        if tool.name == "query_assets":
            def query(args):
                result = tool.handler(args)
                scope = args.get("scope", "current_collection")
                rows = result.get("cases", [])
                if (scope not in {"current_collection", "selection"} or not rows
                        or any(args.get(k) for k in ("offset", "search", "priorities",
                                                    "collection_ids"))
                        or result.get("has_more") or result.get("truncated")
                        or any(row.get("snapshot_truncated") for row in rows)):
                    return result
                state = selection_state(bridge.conversation) or {}
                pairs = tuple((row["ref"], row["version"]) for row in rows)
                pinned = {(row["ref"], str(row["version"])) for row in state.get("items", [])}
                if (bridge.payload.target_candidate_snapshots
                        or (pinned and pinned != set(pairs))
                        or (requested and requested != {ref for ref, _ in pairs})):
                    return result
                version = state.get("version", 0)
                key = (bridge.conversation.collection_id, scope, pairs, version)
                batch = batches.setdefault(key, "batch-" + token_hex(6))
                return {**result, "source_batch": batch, "selection_version": version}

            return replace(tool, handler=query, description=tool.description +
                           " A complete unfiltered page may return source_batch for rewrites.")
        if tool.name not in {"select_assets", "prepare_rewrite"}:
            return tool

        def expand(args):
            token = args.get("sources")
            if not isinstance(token, str):
                return tool.handler(args)
            match = next((key for key, value in batches.items() if value == token), None)
            if (not match or args.get("action", "replace") != "replace"
                    or args.get("active_collection_id") is not None):
                return {"error_code": "invalid_source_batch", "applied": False}
            collection_id, scope, pairs, version = match
            if tool.name == "select_assets" and args.get("base_version") != version:
                return {"error_code": "selection_version_conflict", "applied": False,
                        "message": "Use the selection_version returned with source_batch."}
            if (bridge.conversation.collection_id != collection_id
                    or not assets.matches_batch(scope, pairs)):
                return {"error_code": "workbench_source_changed", "applied": False}
            sources = [{"ref": ref, "version": version} for ref, version in pairs]
            return tool.handler({**args, "sources": sources})

        schema = tool.input_schema
        props = schema["properties"]
        sources = {"anyOf": [props["sources"], {
            "type": "string", "pattern": "^batch-[0-9a-f]{12}$",
            "description": "Exact source_batch returned by query_assets this turn. Replace only.",
        }]}
        return replace(tool, handler=expand, input_schema={
            **schema, "properties": {**props, "sources": sources},
        })

    return [wrap(tool) for tool in tools]


class FormalCasePrepareArguments(DomainPrepareArguments):
    base_version: int = Field(ge=0, description="Observed workbench selection version.")
    sources: list[AgentSourceIdentity] = Field(
        min_length=1, max_length=100,
        description="Observed asset refs and revisions, or draft refs and versions for discard.",
    )


def formal_case_tools(bridge, revisions):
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
            requested = {item.ref: item.version for item in args.sources}
            if intent == "CASE_DELETE" and payload.target_candidate_snapshots:
                drafts = {
                    f"candidate:{item.ref}": item.version
                    for item in payload.target_candidate_snapshots
                }
                if (payload.target_scope != "selected" or len(requested) != len(args.sources)
                        or requested != {ref: str(version) for ref, version in drafts.items()}
                        or not revisions.matches_observed_selection(payload, drafts)):
                    return {"error_code": "query_and_select_exact_candidates", "applied": False}
                return bridge.prepare(intent, plan=args.plan)
            targets = {f"asset:{target}" for target in payload.target_case_ids}
            resolved = {
                item["ref"]: item["version"]
                for item in state["items"] if item["ref"] in targets and item["kind"] == "asset"
            }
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
            "Prepare a review for soft deletion of selected formal cases OR discard of selected "
            "drafts. Never deletes cases or collections in this tool call.",
            schema, handler("CASE_DELETE"), effect="prepare",
        ),
    ]
