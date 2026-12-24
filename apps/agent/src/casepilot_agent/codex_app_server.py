"""Single-owner stdio client for the Codex App Server JSONL protocol.

Keep one client for each independently serialized sequence of turns. CasePilot,
not this transport, owns thread-to-workspace authorization and write receipts.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import os
import selectors
import subprocess
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from os import PathLike
from pathlib import Path
from typing import Any

JsonObject = dict[str, Any]
ToolHandler = Callable[[JsonObject], Any]
EventHandler = Callable[[str, JsonObject], None]
_MAX_LINE = 16 * 1024 * 1024
_MAX_TOOL_RESPONSE = 256 * 1024
_MAX_TOOL_RECEIPTS = 128


class CodexAppServerError(RuntimeError):
    """A transport, protocol, or terminal turn failure."""

    def __init__(self, message: str, *, remote_error: Any = None) -> None:
        super().__init__(message)
        self.remote_error = remote_error


class CodexAppServerTimeout(CodexAppServerError):
    """The transport deadline elapsed without a confirmed result."""


@dataclass(frozen=True, slots=True)
class CodexTurnResult:
    thread_id: str
    turn_id: str
    text: str
    items: tuple[JsonObject, ...]


@dataclass(slots=True)
class _ActiveTurn:
    thread_id: str
    on_tool: ToolHandler | None
    on_event: EventHandler | None
    deadline: float
    turn_id: str | None = None
    terminal: JsonObject | None = None
    items: dict[str, JsonObject] = field(default_factory=dict)
    tool_receipts: dict[str, tuple[str, JsonObject]] = field(default_factory=dict)


class CodexAppServer:
    """Spawn a private local server; never approve model command/file requests."""

    def __init__(
        self,
        command: Sequence[str] = ("codex", "app-server"),
        *,
        cwd: str | PathLike[str] | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float = 180,
    ) -> None:
        if isinstance(command, str) or not command:
            raise ValueError("command must be a nonempty argv sequence")
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        self.command = tuple(command)
        self.cwd = os.fspath(cwd) if cwd is not None else None
        self.env = dict(env) if env is not None else None
        self.timeout = timeout
        self._process: subprocess.Popen[bytes] | None = None
        self._selector: selectors.BaseSelector | None = None
        self._write_selector: selectors.BaseSelector | None = None
        self._input = bytearray()
        self._ids = itertools.count(1)
        self._active: _ActiveTurn | None = None

    def __enter__(self) -> CodexAppServer:
        if self._process is not None:
            raise CodexAppServerError("Codex client is already open")
        self._input.clear()
        try:
            self._process = subprocess.Popen(
                self.command,
                cwd=self.cwd,
                env=self.env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
            )
            assert self._process.stdout is not None and self._process.stdin is not None
            self._selector = selectors.DefaultSelector()
            self._selector.register(self._process.stdout, selectors.EVENT_READ)
            self._write_selector = selectors.DefaultSelector()
            os.set_blocking(self._process.stdin.fileno(), False)
            self._write_selector.register(self._process.stdin, selectors.EVENT_WRITE)
            self.request(
                "initialize",
                {
                    "clientInfo": {"name": "casepilot", "title": "CasePilot", "version": "1.0.0"},
                    "capabilities": {"experimentalApi": True, "requestAttestation": False},
                },
            )
            self._send({"method": "initialized"})
        except OSError as exc:
            self.close()
            raise CodexAppServerError("Could not start Codex App Server") from exc
        except BaseException:
            self.close()
            raise
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def close(self) -> None:
        selector, self._selector = self._selector, None
        if selector is not None:
            selector.close()
        write_selector, self._write_selector = self._write_selector, None
        if write_selector is not None:
            write_selector.close()
        process, self._process = self._process, None
        if process is None:
            return
        if process.stdin is not None:
            process.stdin.close()
        try:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=2)
        finally:
            if process.stdout is not None:
                process.stdout.close()

    def request(self, method: str, params: JsonObject | None = None) -> JsonObject:
        """Issue one RPC, handling interleaved server notifications/requests."""
        return self._request(method, params or {}, time.monotonic() + self.timeout)

    def start_thread(
        self,
        *,
        dynamic_tools: Sequence[JsonObject] = (),
        ephemeral: bool = False,
        disable_environment: bool = False,
        developer_instructions: str | None = None,
        model: str | None = None,
        config: JsonObject | None = None,
    ) -> str:
        params = self._thread_params(developer_instructions, model, config)
        if ephemeral:
            params["ephemeral"] = True
        if disable_environment:
            params["environments"] = []
        if dynamic_tools:
            params["dynamicTools"] = list(dynamic_tools)
        return self._thread_id(self.request("thread/start", params))

    def resume_thread(
        self,
        thread_id: str,
        *,
        developer_instructions: str | None = None,
        model: str | None = None,
        config: JsonObject | None = None,
    ) -> str:
        params = self._thread_params(developer_instructions, model, config)
        params.update(threadId=thread_id, excludeTurns=True)
        actual = self._thread_id(self.request("thread/resume", params))
        if actual != thread_id:
            raise CodexAppServerError("Codex resumed a different thread")
        return actual

    def compact_thread(self, thread_id: str) -> None:
        """Wait for the native compaction item and its successful terminal turn."""
        if self._active is not None:
            raise CodexAppServerError("A Codex turn is already active")

        def observe(method: str, params: JsonObject) -> None:
            if method == "error" and params.get("willRetry") is not True:
                raise CodexAppServerError("Codex compaction stream failed")

        deadline = time.monotonic() + self.timeout
        active = _ActiveTurn(thread_id, None, observe, deadline)
        self._active = active
        try:
            # The RPC only acknowledges the request. Events may precede the
            # acknowledgement, and turn/completed can omit the completed items.
            self._request("thread/compact/start", {"threadId": thread_id}, deadline)
            while active.terminal is None:
                self._incoming(self._read(deadline))
            if (
                not active.turn_id
                or active.terminal.get("status") != "completed"
                or active.terminal.get("error") is not None
                or not any(
                    item.get("type") == "contextCompaction" for item in active.items.values()
                )
            ):
                raise CodexAppServerError("Codex compaction did not complete")
        except BaseException:
            self.close()
            raise
        finally:
            self._active = None

    def run_turn(
        self,
        thread_id: str,
        text: str,
        *,
        on_tool: ToolHandler | None = None,
        on_event: EventHandler | None = None,
        output_schema: JsonObject | None = None,
        skills: Sequence[tuple[str, str]] = (),
        local_images: Sequence[Path] = (),
        disable_environment: bool = False,
    ) -> CodexTurnResult:
        """Wait for a terminal turn, invoking authorized tool callbacks synchronously."""
        if self._active is not None:
            raise CodexAppServerError("A Codex turn is already active")
        deadline = time.monotonic() + self.timeout
        active = _ActiveTurn(thread_id, on_tool, on_event, deadline)
        self._active = active
        try:
            inputs = [{"type": "text", "text": text, "text_elements": []}]
            inputs.extend({"type": "skill", "name": name, "path": path} for name, path in skills)
            inputs.extend({"type": "localImage", "path": str(path)} for path in local_images)
            params: JsonObject = {"threadId": thread_id, "input": inputs}
            if disable_environment:
                # thread/resume does not accept thread/start's environment override.
                params["environments"] = []
            if output_schema is not None:
                params["outputSchema"] = output_schema
            started = self._request("turn/start", params, deadline).get("turn")
            if not isinstance(started, dict) or not isinstance(started.get("id"), str):
                raise CodexAppServerError("Codex did not return a turn ID")
            if active.turn_id is not None and started["id"] != active.turn_id:
                raise CodexAppServerError("Codex returned mismatched turn IDs")
            active.turn_id = started["id"]
            if started.get("status") in {"completed", "failed", "interrupted"}:
                active.terminal = started
            while active.terminal is None:
                self._incoming(self._read(deadline))
            terminal = active.terminal
            if terminal.get("status") != "completed":
                raise CodexAppServerError("Codex turn did not complete", remote_error=terminal)
            for item in terminal.get("items") or []:
                self._remember_item(active, item)
            items = tuple(active.items.values())
            messages = [
                item
                for item in items
                if item.get("type") == "agentMessage" and isinstance(item.get("text"), str)
            ]
            final = [item for item in messages if item.get("phase") == "final_answer"]
            selected = final or [item for item in messages if item.get("phase") != "commentary"]
            return CodexTurnResult(
                thread_id, active.turn_id, selected[-1]["text"] if selected else "", items
            )
        except BaseException:
            # Transport timeout/callback interruption cannot be mistaken for a full result.
            # Stop this server so a tardy callback cannot mutate workspace state.
            self.close()
            raise
        finally:
            self._active = None

    def _thread_params(
        self, developer_instructions: str | None, model: str | None, config: JsonObject | None
    ) -> JsonObject:
        params: JsonObject = {"approvalPolicy": "never", "sandbox": "read-only"}
        for key, value in (
            ("cwd", self.cwd),
            ("developerInstructions", developer_instructions),
            ("model", model),
            ("config", config),
        ):
            if value is not None:
                params[key] = value
        return params

    @staticmethod
    def _thread_id(result: JsonObject) -> str:
        thread = result.get("thread")
        if isinstance(thread, dict) and isinstance(thread.get("id"), str) and thread["id"]:
            return thread["id"]
        raise CodexAppServerError("Codex did not return a thread ID")

    def _request(self, method: str, params: JsonObject, deadline: float) -> JsonObject:
        request_id = next(self._ids)
        self._send({"id": request_id, "method": method, "params": params}, deadline)
        while True:
            message = self._read(deadline)
            if message.get("id") == request_id and "method" not in message:
                if "error" in message:
                    raise CodexAppServerError(
                        f"Codex RPC failed: {method}", remote_error=message["error"]
                    )
                result = message.get("result")
                if isinstance(result, dict):
                    return result
                raise CodexAppServerError(f"Invalid Codex RPC result: {method}")
            self._incoming(message)

    @staticmethod
    def _remember_item(active: _ActiveTurn, item: Any) -> None:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            active.items[item["id"]] = item

    def _incoming(self, message: JsonObject) -> None:
        method = message.get("method")
        if not isinstance(method, str):
            return
        params = message.get("params")
        if not isinstance(params, dict):
            params = {}
        if "id" in message:
            self._server_request(method, message["id"], params)
            return
        active = self._active
        if active is None or params.get("threadId") != active.thread_id:
            return
        if method == "turn/started" and active.turn_id is None:
            turn = params.get("turn")
            if isinstance(turn, dict) and isinstance(turn.get("id"), str):
                active.turn_id = turn["id"]
        if method in {"turn/started", "turn/completed"}:
            turn = params.get("turn")
            if not isinstance(turn, dict) or turn.get("id") != active.turn_id:
                return
            if method == "turn/completed":
                active.terminal = turn
        elif method == "item/completed" and params.get("turnId") == active.turn_id:
            self._remember_item(active, params.get("item"))
        if active.on_event is not None and params.get("turnId") in (None, active.turn_id):
            active.on_event(method, params)

    def _server_request(self, method: str, request_id: Any, params: JsonObject) -> None:
        active = self._active
        if method == "item/tool/call":
            if (
                active is not None
                and active.turn_id is not None
                and params.get("threadId") == active.thread_id
                and params.get("turnId") == active.turn_id
                and active.on_tool is not None
            ):
                result = self._dispatch_tool(active, params)
            else:
                result = self._tool_result("CasePilot tool is unavailable for this turn.", False)
        elif method in {
            "item/commandExecution/requestApproval",
            "item/fileChange/requestApproval",
        }:
            result = {"decision": "decline"}
        else:
            self._send(
                {"id": request_id, "error": {"code": -32601, "message": "Request not allowed"}}
            )
            return
        self._send({"id": request_id, "result": result}, active.deadline if active else None)

    def _dispatch_tool(self, active: _ActiveTurn, params: JsonObject) -> JsonObject:
        call_id = params.get("callId")
        if not isinstance(call_id, str) or not call_id:
            return self._tool_result("CasePilot tool call has no ID.", False)
        fingerprint = hashlib.sha256(
            json.dumps(params, sort_keys=True, ensure_ascii=True).encode()
        ).hexdigest()
        previous = active.tool_receipts.get(call_id)
        if previous is not None:
            if previous[0] != fingerprint:
                return self._tool_result("CasePilot tool call ID payload mismatch.", False)
            return previous[1]
        if len(active.tool_receipts) >= _MAX_TOOL_RECEIPTS:
            return self._tool_result("CasePilot turn tool-call limit reached.", False)
        try:
            assert active.on_tool is not None
            output = active.on_tool(params)
            body = json.dumps(output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            if len(body.encode()) > _MAX_TOOL_RESPONSE:
                raise ValueError("tool output too large")
            result = self._tool_result(body, True)
        except Exception:
            # Do not pass stack traces, credentials, or raw backend errors to the model.
            result = self._tool_result("CasePilot tool failed.", False)
        active.tool_receipts[call_id] = (fingerprint, result)
        return result

    @staticmethod
    def _tool_result(text: str, success: bool) -> JsonObject:
        return {"contentItems": [{"type": "inputText", "text": text}], "success": success}

    def _send(self, message: JsonObject, deadline: float | None = None) -> None:
        if self._process is None or self._process.stdin is None or self._write_selector is None:
            raise CodexAppServerError("Codex client is not open")
        wire = json.dumps(message, ensure_ascii=False, allow_nan=False).encode() + b"\n"
        if len(wire) > _MAX_LINE:
            raise CodexAppServerError("Codex client message exceeds size limit")
        try:
            deadline = deadline if deadline is not None else time.monotonic() + self.timeout
            pending = memoryview(wire)
            while pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not self._write_selector.select(remaining):
                    raise CodexAppServerTimeout("Codex App Server timed out during write")
                try:
                    written = os.write(self._process.stdin.fileno(), pending)
                except BlockingIOError:
                    continue
                if not written:
                    raise BrokenPipeError("no bytes written")
                pending = pending[written:]
        except OSError as exc:
            raise CodexAppServerError("Could not write to Codex App Server") from exc

    def _read(self, deadline: float) -> JsonObject:
        if self._process is None or self._process.stdout is None or self._selector is None:
            raise CodexAppServerError("Codex client is not open")
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CodexAppServerTimeout("Codex App Server timed out")
            boundary = self._input.find(b"\n")
            if boundary >= 0:
                if boundary > _MAX_LINE:
                    raise CodexAppServerError("Codex server message exceeds size limit")
                line = bytes(self._input[:boundary])
                del self._input[: boundary + 1]
                if not line.strip():
                    continue
                try:
                    message = json.loads(line)
                except (UnicodeError, ValueError) as exc:
                    raise CodexAppServerError("Invalid Codex JSONL message") from exc
                if not isinstance(message, dict):
                    raise CodexAppServerError("Codex returned a non-object JSONL message")
                return message
            if len(self._input) > _MAX_LINE:
                raise CodexAppServerError("Codex server message exceeds size limit")
            if not self._selector.select(remaining):
                raise CodexAppServerTimeout("Codex App Server timed out")
            chunk = os.read(self._process.stdout.fileno(), 65536)
            if not chunk:
                raise CodexAppServerError("Codex App Server closed unexpectedly")
            self._input.extend(chunk)
