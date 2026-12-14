"""Non-mutating preflight from the host that will run CasePilot's API and Codex."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from alembic.config import Config
from alembic.script import ScriptDirectory
from casepilot_agent.codex_app_server import CodexAppServer
from casepilot_agent.codex_voice_generation import VoiceSkillBundle
from casepilot_api.codex_knowledge_mcp import KnowledgeEndpoint, _lookup
from casepilot_api.codex_workbench_runtime import _SAFE_ENV, _SERVER_ARGS
from casepilot_api.config import get_settings
from redis import Redis
from sqlalchemy import create_engine, text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-smoke", action="store_true", help="Send one synthetic model turn")
    parser.add_argument("--mcp-space", type=UUID, help="Workspace of a synthetic MCP probe")
    parser.add_argument("--mcp-marker", help="Synthetic marker that must be in an authorized hit")
    args = parser.parse_args()
    if bool(args.mcp_space) != bool(args.mcp_marker):
        parser.error("--mcp-space and --mcp-marker must be provided together")
    if args.mcp_marker and not 4 <= len(args.mcp_marker.strip()) <= 80:
        parser.error("--mcp-marker must have 4 to 80 characters")
    settings = get_settings()
    results = {}

    def check(name: str, action: Callable[[], bool]):
        try:
            results[name] = "verified" if action() else "not_verified"
        except Exception:  # noqa: BLE001 - never emit private connection details
            # Do not log endpoints, tokens or exception message/response bodies.
            results[name] = "not_verified"

    def codex(model_turn=False):
        env = {key: value for key, value in os.environ.items() if key in _SAFE_ENV}
        with TemporaryDirectory(prefix="casepilot-preflight-") as directory, CodexAppServer(
            (settings.codex_app_server_command, *_SERVER_ARGS), cwd=Path(directory),
            env=env, timeout=30,
        ) as server:
            if not model_turn:
                return True  # Context manager already negotiated initialize.
            thread = server.start_thread(
                model=settings.codex_app_server_model or None, ephemeral=True,
                disable_environment=True, developer_instructions=(
                    "Return exactly the requested synthetic token with no formatting. Use no tools."
                ),
            )
            return server.run_turn(thread, "Return exactly CASEPILOT_OK").text.strip() == "CASEPILOT_OK"

    def schema():
        config = Config(str(Path(__file__).resolve().parents[2] / "apps/api/alembic.ini"))
        config.set_main_option(
            "script_location", str(Path(__file__).resolve().parents[2] / "apps/api/migrations"),
        )
        expected = set(ScriptDirectory.from_config(config).get_heads())
        engine = create_engine(settings.database_url, connect_args={"connect_timeout": 3})
        try:
            with engine.connect() as conn:
                return set(conn.scalars(text("SELECT version_num FROM alembic_version"))) == expected
        finally:
            engine.dispose()

    def broker():
        with Redis.from_url(settings.redis_url, socket_connect_timeout=2, socket_timeout=2) as redis:
            return redis.ping() is True

    def mcp():
        config = KnowledgeEndpoint.load(settings)
        if config is None or args.mcp_space not in config.space_ids:
            return False
        marker = args.mcp_marker.strip().casefold()
        hits = asyncio.run(_lookup(config, args.mcp_marker.strip()))
        return any(marker in hit["title"].casefold() or marker in hit["excerpt"].casefold()
                   for hit in hits or ())

    check("codex_runtime_selected", lambda: settings.workbench_agent_enabled
          and settings.workbench_agent_runtime == "codex_app_server")
    check("app_server_initialize", codex)
    check("postgres_migration", schema)
    check("redis_ping", broker)
    if settings.codex_voice_phases_enabled:
        check("configured_skill_bundle", lambda: bool(
            VoiceSkillBundle.load(settings.codex_voice_skill_root).fingerprint,
        ))
    else:
        results["configured_skill_bundle"] = "phased_generation_disabled"
    if args.model_smoke:
        check("synthetic_model_reply", lambda: codex(model_turn=True))
    else:
        results["synthetic_model_reply"] = "not_run"
    if args.mcp_marker:
        check("synthetic_mcp_marker", mcp)
    else:
        results["synthetic_mcp_marker"] = "not_run"
    print(json.dumps(results, ensure_ascii=False))
    return int("not_verified" in results.values())


if __name__ == "__main__":
    raise SystemExit(main())
