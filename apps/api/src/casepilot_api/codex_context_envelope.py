"""Bound the initial Codex conversation envelope without dropping the current request."""

from __future__ import annotations

import json

MAX_HISTORY_MESSAGES = 8
MAX_HISTORY_JSON_BYTES = 6000


def compact_history(history: list[dict[str, str]]) -> list[dict[str, str]]:
    """Retain a contiguous recent suffix, never abbreviate a retained message here."""
    kept = []
    for message in reversed(history[-MAX_HISTORY_MESSAGES:]):
        if message.get("role") not in {"user", "assistant"}:
            break
        candidate = [message, *kept]
        size = len(json.dumps(
            candidate, ensure_ascii=False, separators=(",", ":"),
        ).encode("utf-8"))
        if size > MAX_HISTORY_JSON_BYTES:
            break
        kept = candidate
    return kept


def compact_schema(node):
    """Omit display-only schema labels, preserving field names and validation."""
    if isinstance(node, list):
        return [compact_schema(item) for item in node]
    if not isinstance(node, dict):
        return node
    return {
        key: compact_schema(value) for key, value in node.items()
        if not (key == "title" and isinstance(value, str))
    }


def model_projection(tool, data):
    """Database guards, audit records and full reference excerpts stay on the host."""
    if data.get("error_code"):
        return {k: v for k, v in data.items() if k != "phase_usage"}
    if tool == "get_workspace_context":
        selection = data.get("selection") or {}
        return {
            "collection_id": data.get("collection_id"),
            "phase": data.get("phase"),
            "selection_version": selection.get("version", 0),
            "selection": [{k: row[k] for k in ("ref", "version", "label") if k in row}
                          for row in selection.get("items", [])],
            "last_adoption": data.get("last_adoption", []),
            **({"lifecycle": data["lifecycle"]} if "lifecycle" in data else {}),
        }
    if tool in {"select_assets", "select_collection"}:
        return {key: data[key] for key in ("version", "active_collection_id",
                "collection", "selection_policy", "status", "items", "selection") if key in data}
    if tool in {"prepare_playlist", "prepare_execute_task"}:
        return {key: data[key] for key in ("id", "status", "kind", "requires_confirmation",
                "execution_started") if key in data}
    if tool in {"query_assets", "query_candidates", "get_case_asset", "query_uploaded_cases"}:
        def compact(row):
            if not isinstance(row, dict) or not isinstance(row.get("snapshot"), dict):
                return row
            snap = row["snapshot"]
            fields = ("ref", "version", "kind", "snapshot_truncated")
            if tool == "query_candidates":
                fields += ("display_number",)
            if tool in {"query_assets", "get_case_asset"}:
                fields += ("case_key",)
            return {**{k: row[k] for k in fields if k in row},
                    "snapshot": {k: snap[k] for k in (
                        "title", "module", "description", "priority", "case_type", "tags",
                        "preconditions", "steps",
                    ) if snap.get(k)}}
        if "case" in data:
            return {**data, "case": compact(data["case"])}
        return {**data, "cases": [compact(row) for row in data.get("cases", [])]}
    return {k: v for k, v in data.items() if k not in {
        "phase_usage", "reference_binding", "checkpoint", "skill_bindings",
    }}
