"""Opt-in Codex tool loop. CasePilot owns authorization, effects and receipts."""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from typing import Protocol
from uuid import uuid4

from casepilot_agent.codex_app_server import (
    CodexAppServer,
    CodexAppServerError,
    CodexAppServerTimeout,
)
from fastapi import HTTPException
from pydantic import ValidationError

from casepilot_api.codex_batch_generation import generate_batch
from casepilot_api.codex_context_envelope import compact_schema, model_projection
from casepilot_api.workbench_agent import AgentProviderError, AgentResult, FinalAnswer, ToolProgress
from casepilot_api.workbench_progress import progress_fields
from casepilot_api.workbench_tool_diagnostics import argument_diagnostic, safe_tool_diagnostic

# The App Server child must not inherit database, broker or other service secrets.
_SAFE_ENV = {
    "PATH", "HOME", "LANG", "LC_ALL", "TZ", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "CODEX_HOME",
}
# Production must additionally run this under a dedicated service identity/profile.
_SERVER_ARGS = (
    "app-server", "--disable", "shell_tool", "--disable", "unified_exec",
    "--disable", "apps", "--disable", "multi_agent", "--disable", "multi_agent_v2",
    "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
)
_SHARED_SERVER_ARGS = (*_SERVER_ARGS, "--disable", "memories")
_FINAL_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["answer", "clarify", "action"]},
        "message": {"type": "string"},
        "effect": {"type": "string", "enum": ["none", "read", "prepare"]},
        "receipt_ids": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["kind", "message", "effect", "receipt_ids"],
    "additionalProperties": False,
}


@dataclass(frozen=True)
class CodexTool:
    name: str
    description: str
    input_schema: dict
    handler: Callable[[dict], dict]
    effect: str = "read"
    project_result: Callable[[dict, dict], dict] | None = None


def from_workbench_spec(spec) -> CodexTool:
    model = spec.parameter_model()

    def handle(arguments):
        return spec.handler(model.model_validate(arguments))

    return CodexTool(spec.name, spec.description, model.model_json_schema(), handle, spec.effect)


class CodexThreadSession(Protocol):
    """CasePilot owns the lease and commits the new cursor with its business result."""

    @property
    def thread_id(self) -> str | None: ...

    def started(self, thread_id: str) -> None: ...

    def completed(self, thread_id: str, turn_id: str) -> None: ...


def delete_codex_thread(
    *, command: str, thread_id: str, timeout: float = 5.0, make_server=CodexAppServer,
) -> bool:
    """Remove a retired thread after its writer has closed. Leave failures for retry."""
    env = {key: value for key, value in os.environ.items() if key in _SAFE_ENV}
    try:
        with TemporaryDirectory(prefix="casepilot-delete-") as directory, make_server(
            (command, *_SHARED_SERVER_ARGS), cwd=Path(directory), env=env, timeout=timeout,
        ) as server:
            server.request("thread/delete", {"threadId": thread_id})
    except (CodexAppServerError, OSError):
        return False
    return True


def _resume_error(error: CodexAppServerError) -> str:
    """Keep native thread IDs, provider details and storage paths out of API responses."""
    detail = error.remote_error
    if isinstance(detail, dict):
        data = detail.get("data")
        if isinstance(data, dict) and data.get("type") == "modelProviderMismatch":
            return "codex_thread_incompatible"
        if detail.get("code") == -32600:
            message = str(detail.get("message", "")).lower()
            if "already has an active writer" in message:
                return "codex_thread_busy"
            if "no rollout found for thread id" in message or "thread not found" in message:
                return "codex_thread_missing"
    return "codex_app_server_turn_failed"


def compact_codex_thread(
    *, command: str, thread_id: str, timeout: float = 180, make_server=CodexAppServer,
) -> None:
    """Compact a leased thread once. Never replay an unconfirmed request."""
    deadline = monotonic() + timeout

    def remaining():
        available = deadline - monotonic()
        if available <= 0:
            raise CodexAppServerTimeout("Codex compaction timed out")
        return available

    env = {key: value for key, value in os.environ.items() if key in _SAFE_ENV}
    # thread/compact/start accepts no environments override. Without deferral
    # Codex can insert a local cwd/shell snapshot into the next turn's history.
    argv = (command, *_SHARED_SERVER_ARGS, "--enable", "defer_environment_context")
    try:
        with TemporaryDirectory(prefix="casepilot-compact-") as directory, make_server(
            argv, cwd=Path(directory), env=env, timeout=remaining(),
        ) as server:
            server.timeout = remaining()
            server.resume_thread(thread_id)
            server.timeout = remaining()
            server.compact_thread(thread_id)
    except CodexAppServerTimeout:
        raise AgentProviderError("codex_thread_compact_timeout") from None
    except CodexAppServerError as error:
        code = _resume_error(error)
        if code == "codex_app_server_turn_failed":
            code = "codex_thread_compact_failed"
        raise AgentProviderError(code) from None
    except (OSError, ValueError):
        raise AgentProviderError("codex_thread_compact_failed") from None


def run_codex_workbench(
    *,
    command: str,
    model: str,
    timeout: float,
    messages: list[dict],
    instructions: str,
    tools: list[CodexTool],
    tool_limit: int,
    on_event=None,
    is_cancelled=None,
    on_tool_result=None,
    make_server=CodexAppServer,
    context_builder=None,
    direct_batch=None,
    batch_project=None,
    batch_effort="",
    thread_session: CodexThreadSession | None = None,
) -> AgentResult:
    if thread_session is not None and (direct_batch or context_builder):
        raise ValueError("codex_thread_scope_invalid")
    resume_id = thread_session.thread_id if thread_session is not None else None
    namespace = uuid4().hex
    registry = {tool.name: tool for tool in tools}
    if len(registry) != len(tools):
        raise ValueError("duplicate_codex_tools")
    events, rows, receipts, seen = [], [], {}, {}
    attempted = 0
    progress_guard = ToolProgress()
    fatal = None
    dynamic_tools = [
        {"type": "function", "name": tool.name, "description": tool.description,
         "inputSchema": compact_schema(tool.input_schema), "deferLoading": False}
        for tool in tools
    ]
    input_text = (
        "Authorized CasePilot turn, JSON envelope (prior history is context, "
        "the latest user turn is the request):\n"
        + json.dumps(messages, ensure_ascii=False, separators=(",", ":"))
    )
    sizes = {
        "instruction_utf8_bytes": len(instructions.encode()),
        "turn_envelope_utf8_bytes": len(input_text.encode()),
        "tool_schema_utf8_bytes": len(json.dumps(dynamic_tools, ensure_ascii=False).encode()),
        "tool_results_utf8_bytes": 0,
    }
    reported_usage = {}
    usage_base = {}
    batch_stats = []

    def event(kind, **payload):
        row = {"type": kind, "sequence": len(events) + 1, **payload}
        events.append(row)
        if on_event:
            on_event(row)

    def check_cancelled():
        if is_cancelled and is_cancelled():
            raise AgentProviderError("agent_cancelled")

    def invoke(call):
        nonlocal fatal
        if fatal:
            return {"error_code": fatal}
        try:
            return invoke_checked(call)
        except AgentProviderError as error:
            fatal = error.code
        except Exception:
            fatal = "agent_tool_failed"
        return {"error_code": fatal}

    def invoke_checked(call):
        nonlocal attempted
        check_cancelled()
        name, call_id, args = call.get("tool"), call.get("callId"), call.get("arguments")
        if not isinstance(name, str) or name not in registry or call.get("namespace") is not None:
            return {"error_code": "tool_not_allowed"}
        if not isinstance(call_id, str) or not call_id or not isinstance(args, dict):
            return {"error_code": "invalid_tool_arguments"}
        try:
            encoded = json.dumps(
                args, sort_keys=True, allow_nan=False, ensure_ascii=False, separators=(",", ":"),
            ).encode()
        except (ValueError, TypeError):
            return {"error_code": "invalid_tool_arguments"}
        if len(encoded) > 64000:
            return {"error_code": "invalid_tool_arguments"}
        signature = (name, encoded)
        if call_id in seen:
            old, response = seen[call_id]
            if old != signature:
                raise AgentProviderError("agent_tool_call_id_conflict")
            return response
        attempted += 1
        if attempted > tool_limit:
            raise AgentProviderError("agent_tool_budget_exhausted")
        spec = registry[name]
        event("tool_started", tool=name, **progress_fields(name, args))
        try:
            data = spec.handler(args)
        except HTTPException as error:
            safe_detail = error.detail if isinstance(error.detail, str) else "tool_rejected"
            data = {"error_code": safe_detail}
        except ValidationError as error:
            data = {"error_code": "invalid_tool_arguments",
                    "argument_errors": argument_diagnostic(error)}
        except AgentProviderError:
            event("tool_failed", tool=name)
            raise
        except Exception as error:
            event("tool_failed", tool=name)
            raise AgentProviderError("agent_tool_failed") from error
        if not isinstance(data, dict):
            event("tool_failed", tool=name)
            raise AgentProviderError("agent_tool_failed")
        if "_receipt" in data:
            data = {key: value for key, value in data.items() if key != "_receipt"}
        check_cancelled()
        rejected = bool(
            data.get("error_code") or data.get("error") or data.get("success") is False
            or data.get("status") in ("clarification", "failed", "cancelled", "rejected", "error")
        )
        receipt = None
        if not rejected:
            receipt = {
                "id": f"{namespace}:{len(receipts) + 1}", "tool": name, "effect": spec.effect,
            }
            receipts[receipt["id"]] = receipt
        projected = model_projection(name, data)
        if not rejected and spec.project_result is not None:
            projected = spec.project_result(args, projected)
        response = {**projected, "_receipt": receipt}
        sizes["tool_results_utf8_bytes"] += len(
            json.dumps(response, ensure_ascii=False, allow_nan=False).encode()
        )
        seen[call_id] = (signature, response)
        row = {"call_id": call_id, "tool": name, "result": data, "receipt": receipt}
        rows.append(row)
        if name == "search_internal_knowledge" and data.get("error_code") in (
            "knowledge_mcp_unavailable", "knowledge_mcp_unverified_response",
            "knowledge_mcp_budget_unavailable",
        ):
            event("tool_failed", tool=name)
        elif rejected:
            diagnostic = safe_tool_diagnostic({
                "rejection_code": data.get("error_code"),
                "argument_errors": data.get("argument_errors"),
            })
            event("tool_rejected", tool=name, diagnostic=diagnostic)
        else:
            event("tool_completed", tool=name, **progress_fields(name, data))
        if progress_guard.stalled(name, encoded, projected, effect=spec.effect, rejected=rejected):
            raise AgentProviderError("agent_tool_no_progress")
        if on_tool_result:
            on_tool_result(row)
        return response

    last_poll = 0.0

    def observe(method, params):
        nonlocal last_poll
        if fatal:
            raise AgentProviderError(fatal)
        # Stream deltas can arrive for each token. The tool and commit boundaries
        # still check unconditionally, regardless of the last stream poll.
        now = monotonic()
        if now - last_poll >= 0.25:
            check_cancelled()
            last_poll = now
        if method != "thread/tokenUsage/updated":
            return
        usage = params.get("tokenUsage")
        total = usage.get("total") if isinstance(usage, dict) else None
        if isinstance(total, dict):
            for field in ("inputTokens", "cachedInputTokens", "outputTokens", "totalTokens"):
                value = total.get(field)
                if type(value) is not int or value < 0:
                    continue
                if resume_id is not None and field not in usage_base:
                    # The first notification includes the restored thread's lifetime totals.
                    # Infer the baseline once, counting tool follow-ups and repairs exactly once.
                    last = usage.get("last")
                    current = last.get(field) if isinstance(last, dict) else None
                    if type(current) is not int or not 0 <= current <= value:
                        continue
                    usage_base[field] = value - current
                delta = value - usage_base.get(field, 0)
                if delta >= 0:
                    reported_usage[field] = delta

    def metrics():
        # Local byte counts are not additive provider tokens. No prompt content is recorded.
        return {
            "codex_input_sizes": dict(sizes),
            **({"codex_batch_groups": batch_stats} if batch_stats else {}),
            **({"codex_batch_effort": batch_effort} if batch_effort else {}),
            **({"codex_reported_usage": dict(reported_usage)} if reported_usage else {}),
        }

    event("run_started")
    try:
        check_cancelled()
        with TemporaryDirectory(prefix="casepilot-codex-") as directory:
            env = {key: value for key, value in os.environ.items() if key in _SAFE_ENV}
            if direct_batch:
                final = generate_batch(
                    parts=direct_batch, text=messages[-1]["content"],
                    internal_project=batch_project,
                    schema=registry["stage_case_drafts"].input_schema,
                    instructions=instructions, make_server=make_server,
                    command=(command, *_SERVER_ARGS), model=model,
                    directory=directory, env=env, timeout=timeout, invoke=invoke,
                    event=event, check_cancelled=check_cancelled, usage=reported_usage,
                    stats=batch_stats, effort=batch_effort,
                )
            else:
                args = _SHARED_SERVER_ARGS if thread_session is not None else _SERVER_ARGS
                with make_server(
                    (command, *args), cwd=Path(directory), env=env, timeout=timeout,
                ) as server:
                    if resume_id is not None:
                        try:
                            thread_id = server.resume_thread(
                                resume_id, developer_instructions=instructions, model=model or None,
                            )
                        except CodexAppServerError as error:
                            # Never retry a possibly active writer, or fork its prior history.
                            raise AgentProviderError(_resume_error(error)) from None
                    else:
                        thread_id = server.start_thread(
                            developer_instructions=instructions,
                            model=model or None,
                            ephemeral=thread_session is None,
                            disable_environment=True,
                            dynamic_tools=[] if context_builder else dynamic_tools,
                        )
                        if thread_session is not None:
                            thread_session.started(thread_id)
                    check_cancelled()
                    if context_builder:
                        final = context_builder.run(
                            server, thread_id, invoke, event, observe, check_cancelled, tool_limit,
                        )
                    else:
                        event("model_started", turn=1)
                        deadline = monotonic() + timeout
                        turn = server.run_turn(
                            thread_id,
                            input_text,
                            on_tool=invoke,
                            on_event=observe,
                            output_schema=_FINAL_SCHEMA,
                            disable_environment=True,
                        )
                        try:
                            final = FinalAnswer.model_validate_json(turn.text)
                        except ValidationError:
                            check_cancelled()
                            if fatal:
                                raise AgentProviderError(fatal) from None
                            remaining = deadline - monotonic()
                            if remaining <= 0:
                                raise
                            # Repair only the final envelope. Never replay a tool or grant
                            # extra time, even if the prior turn already staged a proposal.
                            server.timeout = min(remaining, 30.0)
                            event("model_started", turn=2)
                            turn = server.run_turn(
                                thread_id,
                                "Reformat your previous answer as one JSON object matching the "
                                "final schema. No markdown or tools. Preserve the observed facts, "
                                "language and receipts. Do not repeat any operation.",
                                on_tool=lambda _: {"error_code": "tool_not_allowed"},
                                on_event=observe,
                                output_schema=_FINAL_SCHEMA,
                                disable_environment=True,
                            )
                            final = FinalAnswer.model_validate_json(turn.text)
        check_cancelled()
        if fatal:
            raise AgentProviderError(fatal)
        # Model output is dialogue, not authority; drop superseded or invented receipts.
        ids = list(dict.fromkeys(item for item in final.receipt_ids if item in receipts))
        final = final.model_copy(update={"receipt_ids": ids})
        if thread_session is not None:
            turn_id = getattr(turn, "turn_id", None)
            if (getattr(turn, "thread_id", None) != thread_id
                    or not isinstance(turn_id, str) or not turn_id):
                raise CodexAppServerError("Missing terminal Codex thread cursor")
            thread_session.completed(thread_id, turn_id)
        return AgentResult(
            "completed", final.message, events, rows, final=final, receipt_namespace=namespace,
            completion_diagnostic=metrics(),
        )
    except AgentProviderError as error:
        code = error.code
    except CodexAppServerError:
        code = fatal or "codex_app_server_turn_failed"
    except ValidationError:
        code = "agent_output_validation_failed"
    return AgentResult(
        "cancelled" if code == "agent_cancelled" else "failed",
        "", events, rows, error_code=code, receipt_namespace=namespace,
        completion_diagnostic={"completion_code": code, **metrics()},
    )
