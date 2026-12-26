"""Codex review-only case proposals using the existing workbench workflow."""

from __future__ import annotations

from dataclasses import replace
from secrets import token_hex

from casepilot_agent.rewrite_review import is_regeneration
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from casepilot_api.codex_case_assets import CodexCaseAssets
from casepilot_api.codex_workbench_runtime import CodexTool, from_workbench_spec
from casepilot_api.workbench_selection import selection_state
from casepilot_api.workbench_tools import (
    AgentSourceIdentity,
    AssetQueryArguments,
    DomainPrepareArguments,
)

FORMAL_CASE_GUIDANCE = """
For a formal edit WITH chat references, call query_assets(scope="selection", limit=100).
For a clear edit within those references, including filters like "only P1", pass the
complete selection's source_batch as sources and selection_version as base_version to
prepare_rewrite with an inline CASE_MODIFY plan in this same turn. These sources verify
the pinned revisions. The server narrows them using the original user instruction.
Do not send only the matching subset, change the selection or ask for adoption checkboxes.
If the request conflicts with the references, clarify. Without references, query and
select exact observed versions before proposing. For deletion inspect and select the
exact requested versions and call prepare_delete.
Reading cases alone does not prepare a review. Do not end with a promise of future work.
After successful preparation report its prepare receipt and stop. Never claim it was applied.
For rewriting or regenerating ALL existing formal cases in the current collection:
1. Call query_assets(scope="current_collection", limit=100). Check has_more and truncation.
2. If source_batch covers the exact requested cases, use that string as sources in
select_assets(action="replace", base_version=selection_version, sources=source_batch).
Skip selection if already exact. Never expand a subset or a conflicting selection.
3. Call prepare_rewrite with the SAME sources string, the latest selection.version and
an inline CASE_MODIFY plan. Stop after successful preparation. Do not copy UUIDs or
read the cases individually. A rejected selection needs corrected inputs, not more details.
Without a complete token, or for deletion, pass all exact selected ref/version pairs.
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


def full_regeneration_requested(payload, lifecycle, collection_id):
    """Narrow the routing prompt only. Never derive targets or permission from counts."""
    count = lifecycle.get("formal_count", 0)
    return (
        0 < count <= 100 and not lifecycle.get("pending_count")
        and lifecycle.get("ai_selected", 0) in {0, count}
        and len(payload.target_case_ids) in {0, count}
        and all(
            target.kind == "case" and target.collection_id in {None, collection_id}
            and not (target.module or target.condition or target.source_operation_id
                     or target.candidate_refs)
            for target in payload.targets
        )
        and len({cid for t in payload.targets for cid in t.case_ids}) in {0, count}
        and not payload.target_candidate_snapshots and not payload.source_operation_id
        and payload.scope == "current" and payload.context_pack_version is None
        and not payload.document_ids and not payload.knowledge_source_ids
        and not payload.source_collection_ids and not payload.use_space_knowledge
        and not payload.reuse_destination and not payload.requested_case_count
        and payload.intent_override in {None, "CASE_MODIFY"}
        and is_regeneration(payload.content)
        and any(word in payload.content.lower() for word in ("全部", "所有", "all "))
    )


class RegenerationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_version: int = Field(ge=0, description="Latest selection.version.")
    sources: str = Field(pattern="^batch-[0-9a-f]{12}$", description="Exact source_batch token.")


def _rewrite_projection(args, result):
    """Routing needs the exact scope. The worker reads and reviews the pinned content."""
    if (result.get("action") or {}).get("change_set_id"):
        return {k: v for k, v in result.items() if k != "operation_plan"}
    if result.get("source_batch"):
        return {
            **result,
            "cases": [
                {"case_key": row["case_key"], "title": row["snapshot"]["title"]}
                for row in result["cases"]
            ],
        }
    if not isinstance(args.get("sources"), str):
        return result
    if result.get("status") == "completed" and (state := result.get("selection")):
        return {
            "status": "completed",
            "selection": {"version": state["version"], "count": len(state["items"])},
        }
    return result


def with_asset_batches(bridge, tools, *, regenerate=False):
    """A short, turn-local name for an exact, fully observed set of formal revisions."""
    batches = {}
    assets = CodexCaseAssets(bridge.db, bridge.account, bridge.conversation)
    requested = {f"asset:{cid}" for cid in bridge.payload.target_case_ids}
    can_rewrite = any(t.name == "prepare_rewrite" for t in tools)

    def wrap(tool):
        if tool.name == "prepare_rewrite" or (
            regenerate and tool.name in {"query_assets", "select_assets"}
        ):
            tool = replace(tool, project_result=_rewrite_projection)
        if tool.name == "query_assets":
            def query(args):
                scope = args.get("scope", "current_collection")
                filtered = any(args.get(k) for k in (
                    "offset", "search", "priorities", "collection_ids",
                ))
                if regenerate and scope == "current_collection" and not filtered:
                    result = bridge.query(
                        AssetQueryArguments.model_validate(args), titles_only=True,
                    )
                else:
                    result = tool.handler(args)
                rows = result.get("cases", [])
                if (scope not in {"current_collection", "selection"} or not rows
                        or (regenerate and scope != "current_collection")
                        or filtered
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
                result = {**result, "source_batch": batch, "selection_version": version}
                if scope == "selection" and pinned and can_rewrite:
                    result["if_rewrite_requested"] = {
                        "tool": "prepare_rewrite",
                        "arguments": {"sources": batch, "base_version": version},
                        "instruction": "Read only so far. For an explicit edit, call this tool "
                        "now with the full plan (CASE_MODIFY), even for a filtered subset. "
                        "The server evaluates the original filters. For queries do not edit.",
                    }
                return result

            description = tool.description + (
                " Full regeneration returns case keys and titles with a revision-pinned "
                "source_batch. Pass that token directly. The rewrite worker reads the full cases."
                if regenerate else
                " A complete unfiltered page may return source_batch for rewrites."
            )
            return replace(tool, handler=query, description=description)
        if tool.name not in {"select_assets", "prepare_rewrite"}:
            return tool

        def expand(args):
            if regenerate and tool.name == "prepare_rewrite":
                # This single goal is fixed. An invented CASE_GENERATE plan would
                # persist an incompatible first step even if preparation failed.
                args = RegenerationArguments.model_validate(args).model_dump()
                args["plan"] = {"steps": ["准备改写审阅"], "plan_actions": ["CASE_MODIFY"]}
            token = args.get("sources")
            if not isinstance(token, str):
                result = tool.handler(args)
                if (tool.name == "prepare_rewrite" and token
                        and result.get("error_code") == "formal_case_exact_selection_required"):
                    # Reject the partial call. Only suggest an already observed
                    # selection; the retry rechecks membership and revisions below.
                    sent = {(row["ref"], row["version"]) for row in token}
                    for (collection, scope, pairs, version), batch in batches.items():
                        if (scope == "selection" and collection == bridge.conversation.collection_id
                                and version == args.get("base_version")
                                and len(sent) == len(token) and sent < set(pairs)):
                            return {
                                **result, "source_batch": batch,
                                "message": "Retry prepare_rewrite with source_batch as sources "
                                "and the same base_version. The original instruction filters the "
                                "pinned selection. Adoption checkboxes are unrelated.",
                            }
                return result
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

        if regenerate and tool.name == "prepare_rewrite":
            return replace(
                tool, handler=expand, input_schema=RegenerationArguments.model_json_schema(),
            )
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
            "Prepare edits for review. Supply the entire pinned selection as sources, preferably "
            "its source_batch, even for a subset. The server applies the user's filters.",
            schema, handler("CASE_MODIFY"), effect="prepare",
        ),
        CodexTool(
            "prepare_delete",
            "Prepare a review for soft deletion of selected formal cases OR discard of selected "
            "drafts. Never deletes cases or collections in this tool call.",
            schema, handler("CASE_DELETE"), effect="prepare",
        ),
    ]
