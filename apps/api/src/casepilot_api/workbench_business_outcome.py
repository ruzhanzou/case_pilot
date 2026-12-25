"""Server evidence, separate from the completion of a conversational answer."""

from typing import Literal

from pydantic import BaseModel, ConfigDict


class BusinessOutcome(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    activity: Literal[
        "not_executed", "context_observed", "read_completed", "workspace_updated",
        "planned", "preparation_verified",
    ]
    plan_coverage: Literal["not_planned", "pending_steps", "steps_verified"] = "not_planned"
    run_id: str
    receipt_ids: list[str]
    # This contract records tool effects, never a model's claim of formal application.
    authority: Literal["server_tool_records"] = "server_tool_records"


def business_outcome(run_id, tool_results, completion=None):
    """Only call with this segment's successful, server-created tool records."""
    records = [item for item in tool_results if item.get("receipt")]
    activity = "not_executed"
    if any(item["receipt"]["effect"] == "prepare" for item in records):
        activity = "preparation_verified"
    elif any(item["tool"] in {"select_assets", "select_collection", "update_selection"}
             for item in records):
        activity = "workspace_updated"
    elif any(item["receipt"]["effect"] == "read" and item["tool"] not in {
        "get_workspace_context", "read_attachment_evidence", "load_workbench_skill",
        "search_internal_knowledge", "load_voice_design_skill",
    } for item in records):
        activity = "read_completed"
    elif any(item["receipt"]["effect"] == "plan" for item in records):
        activity = "planned"
    elif records:
        activity = "context_observed"
    completion = completion or {}
    plan_coverage = "not_planned"
    if completion.get("goal_plan_valid") is True:
        plan_coverage = ("steps_verified" if completion.get("completion_code") == "goal_satisfied"
                         else "pending_steps")
    return BusinessOutcome(activity=activity, plan_coverage=plan_coverage, run_id=str(run_id),
                           receipt_ids=[item["receipt"]["id"] for item in records])


def unexecuted_answer_notice(result, outcome):
    """Do not classify prose or force writes; label an exhausted execution check."""
    if (result.status == "completed" and outcome.activity == "read_completed"
            and outcome.plan_coverage == "not_planned"):
        return "读取记录：已核验本次读取；未执行其他操作，也未据此认定其他目标已完成。\n\n"
    if (result.status == "completed"
            and outcome.activity in {"not_executed", "context_observed", "planned"}
            and any(event.get("error_code") == "agent_execution_unverified"
                    or event.get("type") in {"tool_rejected", "tool_failed"}
                    for event in result.events)):
        return "执行记录：本轮未启动任务或生成差异。以下仅为对话答复，不是执行成功凭据。\n\n"
    return ""


def present_final(result, outcome):
    """Preserve informational prose; execution authority lives in a separate section."""
    return result.final.model_dump(mode="json") if result.final is not None else None


def catalog_query_metadata(result, sections, collection_id, requested_action):
    """Only project this segment's successful inventory reads in an unbound chat.

    Catalog summaries are separate from versioned case matches and carry no
    authority to select sources or complete a scoped domain plan.
    """
    final = result.final
    if (collection_id is not None or requested_action is not None
            or result.status != "completed" or not final or final.effect != "read"
            or final.kind not in {"answer", "action"}):
        return None
    verified = {
        action["receipt_id"] for action in sections["actions"]
        if action["tool"] == "query_space_catalog" and action["state"] == "read_completed"
    }
    if not verified:
        return None
    # A later page or refined search supersedes an earlier page in the same tab.
    pages = {}
    for item in result.tool_results:
        receipt = item.get("receipt")
        if item["tool"] != "query_space_catalog":
            # Do not promote incidental reads on a write attempt, even if rejected.
            if not receipt or receipt["effect"] not in {"read", "plan"}:
                return None
            continue
        if (receipt and receipt["id"] in verified and receipt["effect"] == "read"
                and receipt["tool"] == item["tool"]):
            page = item["result"]
            pages[page["kind"]] = (page, receipt["id"])
    if not pages:
        return None
    return {
        "space_catalog": [page for page, _ in pages.values()],
        "space_catalog_receipt_ids": [ref for _, ref in pages.values()],
    }


def case_query_metadata(result, sections, collection_id, requested_action):
    """Pin a pure lookup to this message's verified reads, never to a prior search."""
    final = result.final
    if (result.status != "completed" or requested_action not in {None, "search"}
            or not final or final.effect != "read"
            or not (final.kind == "action" or requested_action == "search"
                    and final.kind == "answer")):
        return None
    # A lookup made while preparing a change (even a rejected one) is incidental.
    lookup_tools = {
        "query_assets", "query_candidates", "search_case_assets", "get_case_asset",
        "get_workspace_context", "outline_work", "load_workbench_skill",
    }
    if requested_action == "search":
        lookup_tools.add("query_collections")
    if any(item["tool"] not in lookup_tools for item in result.tool_results):
        return None
    # Resolving a collection name is not a case result or an empty case search.
    reads = [read for read in sections["read_results"] if read["kind"] == "cases"]
    if not reads:
        return None
    matches = {}
    partial = False
    for read in reads:
        partial |= read["has_more"] or read["truncated"]
        for row in read["rows"]:
            snapshot = row.get("snapshot") or row
            matches[row["ref"]] = {
                "ref": row["ref"], "version": str(row["version"]), "title": snapshot["title"],
                **({"case_key": row["case_key"]} if row.get("case_key") else {}),
                **{key: snapshot[key] for key in ("module", "priority") if snapshot.get(key)},
            }
    return {
        "result_count": len(matches),
        "case_query": {
            "collection_id": str(collection_id) if collection_id else None,
            "matches": list(matches.values())[:100],
            "partial": partial or len(matches) > 100,
            "receipt_ids": [read["receipt_id"] for read in reads],
        },
    }


def answer_sections(run_id, tool_results, status, *, receipt_namespace=None):
    """Server-only projection. Model prose/claimed receipts cannot create actions.

    Read results remain available with their exact successful current-segment receipt.
    No preparation receipt establishes formal application or the whole goal's completion.
    """
    namespace = receipt_namespace or str(run_id)
    actions = []
    reads = []
    for item in tool_results:
        receipt = item.get("receipt")
        if not receipt or not receipt["id"].startswith(namespace + ":"):
            continue
        data = item["result"]
        effect = receipt["effect"]
        state = "read_completed" if effect == "read" else "plan_recorded"
        if effect == "prepare":
            state = ("workspace_updated" if item["tool"] in {
                "select_assets", "select_collection", "update_selection",
            } else "cancelled" if data.get("status") == "cancelled" else
                     "failed" if data.get("status") == "failed" else
                     "queued" if data.get("status") in {"queued", "running"} else
                     "awaiting_review" if data.get("requires_human_review") is True else
                     "preparation_recorded")
        actions.append({"receipt_id": receipt["id"], "tool": receipt["tool"],
                        "effect": effect, "state": state})
        if effect == "read" and item["tool"] in {
            "query_assets", "query_candidates", "query_uploaded_cases", "query_collections",
            "search_case_assets", "get_case_asset",
        }:
            # This already-authorized, bounded result is business data, not a claim.
            key = "collections" if item["tool"] == "query_collections" else "cases"
            rows = [data["case"]] if item["tool"] == "get_case_asset" else data.get(key)
            if isinstance(rows, list):
                reads.append({"receipt_id": receipt["id"], "kind": key, "rows": rows,
                              "truncated": data.get("truncated") is True,
                              "has_more": data.get("has_more") is True})
    return {"version": 1, "authority": "server_tool_records", "run_id": str(run_id),
            "receipt_namespace": namespace,
            "information_authority": "unverified_dialogue", "actions": actions,
            "read_results": reads}
