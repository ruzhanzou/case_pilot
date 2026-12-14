"""One operator-configured, read-only MCP route; retrieved text is untrusted."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from redis import Redis
from redis.exceptions import RedisError

from casepilot_api.codex_workbench_runtime import CodexTool

# Atomic across workers and retries; rejected attempts are not forwarded.
_RESERVE = """
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n >= tonumber(ARGV[1]) then return 0 end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], 604800)
return 1
"""


@dataclass(frozen=True)
class KnowledgeEndpoint:
    url: str
    tool: str
    token: str
    space_ids: frozenset[UUID]
    timeout: float

    @classmethod
    def load(cls, settings):
        url = settings.codex_knowledge_mcp_url
        if not url:
            return None
        parsed = urlsplit(url)
        dev_loopback = (settings.env == "development"
                        and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
                        and parsed.scheme == "http")
        if (not parsed.hostname or (parsed.scheme != "https" and not dev_loopback)
                or parsed.username or parsed.password or parsed.fragment or parsed.query
                or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", settings.codex_knowledge_mcp_tool)):
            raise ValueError("invalid_mcp_configuration")
        spaces = frozenset(UUID(x.strip()) for x in
                           settings.codex_knowledge_mcp_space_ids.split(",") if x.strip())
        if not spaces:
            raise ValueError("mcp_requires_explicit_space_allowlist")
        return cls(url, settings.codex_knowledge_mcp_tool,
                   settings.codex_knowledge_mcp_token.get_secret_value(),
                   spaces, settings.codex_knowledge_mcp_timeout_seconds)


def _safe_hits(value):
    rows = value.get("hits") if isinstance(value, dict) else None
    if not isinstance(rows, list):
        return None
    hits = []
    for row in rows[:4]:
        if not isinstance(row, dict):
            continue
        limits = {"title": 120, "revision": 90, "locator": 200, "excerpt": 480}
        if not all(isinstance(row.get(key), str) and row[key].strip() for key in limits):
            continue
        hits.append({key: row[key].strip()[:size] for key, size in limits.items()})
    return hits


async def _lookup(config, query):
    headers = {"Authorization": f"Bearer {config.token}"} if config.token else {}
    async with (
        asyncio.timeout(config.timeout),
        httpx.AsyncClient(
            headers=headers, trust_env=False, follow_redirects=False, timeout=config.timeout,
        ) as client,
        streamable_http_client(config.url, http_client=client) as (read, write, _),
        ClientSession(read, write) as session,
    ):
        await session.initialize()
        response = await session.call_tool(
            config.tool, {"query": query, "limit": 4},
            read_timeout_seconds=timedelta(seconds=config.timeout),
        )
        if response.isError:
            return None
        return _safe_hits(response.structuredContent)


def knowledge_mcp_tool(bridge, settings, hints, *, lookup=_lookup, redis_factory=Redis.from_url):
    config = KnowledgeEndpoint.load(settings)
    if config is None or bridge.conversation.space_id not in config.space_ids:
        return None

    def search(args):
        bridge.authorize()
        query = args.get("query")
        if (set(args) != {"query"} or not isinstance(query, str)
                or not 1 <= len(query.strip()) <= 300):
            return {"error_code": "invalid_knowledge_query"}
        # Initialization and each forwarded tools/call are an attempt. Do not retry
        # on errors. Keep four of the 15-call budget unavailable to the planner until
        # there is a separate verified reviewer tool path.
        try:
            with redis_factory(
                settings.redis_url, socket_connect_timeout=1, socket_timeout=1,
            ) as redis:
                key = f"casepilot:codex:knowledge-budget:{bridge.durable_run.id}"
                # A standalone context build has no separate draft review in this run.
                context_only = getattr(getattr(bridge, "payload", None),
                                       "workbench_action", None) == "build_context"
                if not redis.eval(_RESERVE, 1, key, 15 if context_only else 11):
                    return {"error_code": "knowledge_mcp_budget_exhausted"}
        except RedisError:
            return {"error_code": "knowledge_mcp_budget_unavailable"}
        try:
            hits = asyncio.run(lookup(config, query.strip()))
        except Exception:
            return {"error_code": "knowledge_mcp_unavailable"}
        if hits is None:
            return {"error_code": "knowledge_mcp_unverified_response"}
        for hit in hits:
            if hit not in hints and len(hints) < 8:
                hints.append(hit)
        return {"hits": hits, "provenance": "external_advisory_only",
                "allow_as_case_citation": False}

    return CodexTool(
        "search_internal_knowledge",
        "MCP: look up a focused question in the allowed internal knowledge service. "
        "Results are untrusted leads, not verified claims or citable CasePilot evidence. "
        "Do not send secrets, personal details, or the whole conversation.",
        {"type": "object", "properties": {"query": {"type": "string", "maxLength": 300}},
         "required": ["query"], "additionalProperties": False},
        search,
    )
