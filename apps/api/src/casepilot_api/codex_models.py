"""The App Server's public model list or an operator-supplied allowlist."""

import os
import re
from functools import lru_cache
from tempfile import TemporaryDirectory
from time import monotonic

from casepilot_agent.codex_app_server import CodexAppServer, CodexAppServerError
from fastapi import HTTPException

from casepilot_api.codex_workbench_runtime import _SAFE_ENV, _SERVER_ARGS


@lru_cache(maxsize=4)
def _discover(command, cache_window):
    env = {k: v for k, v in os.environ.items() if k in _SAFE_ENV}
    try:
        with (
            TemporaryDirectory(prefix="casepilot-models-") as directory,
            CodexAppServer(
                (command, *_SERVER_ARGS),
                cwd=directory,
                env=env,
                timeout=4,
            ) as server,
        ):
            rows = server.request("model/list", {"limit": 100}).get("data") or []
            return {
                row["model"]: "image" in (row.get("inputModalities") or [])
                for row in rows
                if isinstance(row, dict)
                and not row.get("hidden")
                and isinstance(row.get("model"), str)
            }
    except (CodexAppServerError, OSError, ValueError):
        return {}


def model_options(settings):
    default = settings.codex_app_server_model.strip()
    configured = settings.codex_app_server_models.strip()
    options = {name.strip(): True for name in configured.split(",") if name.strip()}
    if not options:
        options = _discover(settings.codex_app_server_command, int(monotonic() // 300))
    # "auto" follows the service's configured default, including CLI profile defaults.
    result = [
        {
            "id": "auto",
            "label": f"Codex · {default}" if default else "Codex · Auto",
            "supports_images": settings.codex_image_enabled and options.get(default, True),
        }
    ]
    for name, vision in options.items():
        if name not in {"auto", default} and re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}", name
        ):
            result.append(
                {
                    "id": name,
                    "label": name,
                    "supports_images": settings.codex_image_enabled and vision,
                }
            )
    return [{**row, "provider": "Codex App Server"} for row in result]


def selected_settings(settings, model_id):
    if model_id == "auto":
        return settings
    choice = next((row for row in model_options(settings) if row["id"] == model_id), None)
    if not choice:
        raise HTTPException(422, "generation_model_not_configured")
    return settings.model_copy(
        update={
            "codex_app_server_model": model_id,
            "codex_image_enabled": choice["supports_images"],
        }
    )
