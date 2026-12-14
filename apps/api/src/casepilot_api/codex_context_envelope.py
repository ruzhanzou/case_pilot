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
