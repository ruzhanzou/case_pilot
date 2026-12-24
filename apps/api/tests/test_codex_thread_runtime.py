"""The shared chat thread carries model history, never CasePilot write authority."""

from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from casepilot_agent.codex_app_server import CodexAppServerError, CodexTurnResult

from casepilot_api import codex_workbench_runtime as runtime

_ANSWER = '{"kind":"answer","message":"ok","effect":"none","receipt_ids":["previous:1"]}'


def run(server, session=None, **options):
    def make_server(cmd, **kwargs):
        if session is not None:
            assert "memories" in cmd
        return nullcontext(server)

    return runtime.run_codex_workbench(
        command="codex",
        model="demo",
        timeout=2,
        messages=[{"role": "user", "content": "Next question"}],
        instructions="Current instructions",
        tools=[runtime.CodexTool("read_probe", "Read", {"type": "object"}, lambda _: {})],
        tool_limit=1,
        thread_session=session,
        make_server=make_server,
        **options,
    )


def test_shared_thread_is_recorded_before_first_turn_and_repair_is_the_last_commit():
    session = Mock(thread_id=None)
    server = Mock()
    server.start_thread.return_value = "thread"
    attempts = []

    def answer(thread_id, text, *, on_tool, disable_environment, **kwargs):
        session.started.assert_called_once_with("thread")
        session.completed.assert_not_called()
        assert disable_environment
        attempts.append(text)
        if len(attempts) == 1:
            return CodexTurnResult(thread_id, "first", "malformed", ())
        assert on_tool({}) == {"error_code": "tool_not_allowed"}
        return CodexTurnResult(thread_id, "repair", _ANSWER, ())

    server.run_turn.side_effect = answer
    result = run(server, session)
    assert result.status == "completed"
    start = server.start_thread.call_args.kwargs
    assert not start["ephemeral"] and start["disable_environment"]
    assert start["dynamic_tools"][0]["name"] == "read_probe"
    assert not result.final.receipt_ids
    session.completed.assert_called_once_with("thread", "repair")
    server.resume_thread.assert_not_called()


def test_resume_uses_only_new_inputs_and_current_model_calls_for_usage():
    session = Mock(thread_id="thread")
    server = Mock()
    server.resume_thread.return_value = "thread"

    def answer(thread_id, text, *, on_event, on_tool, disable_environment, **kwargs):
        assert disable_environment and "Next question" in text
        assert on_tool({"tool": "obsolete"}) == {"error_code": "tool_not_allowed"}
        for total in (1010, 1010, 1020):
            on_event(
                "thread/tokenUsage/updated",
                {
                    "tokenUsage": {
                        "total": {"inputTokens": total, "totalTokens": total * 2},
                        "last": {"inputTokens": 10, "totalTokens": 20},
                    }
                },
            )
        return CodexTurnResult(thread_id, "latest", _ANSWER, ())

    server.run_turn.side_effect = answer
    result = run(server, session)
    assert result.status == "completed"
    assert result.completion_diagnostic["codex_reported_usage"] == {
        "inputTokens": 20,
        "totalTokens": 40,
    }
    server.start_thread.assert_not_called()
    session.started.assert_not_called()
    server.resume_thread.assert_called_once_with(
        "thread",
        developer_instructions="Current instructions",
        model="demo",
    )
    session.completed.assert_called_once_with("thread", "latest")
    assert not result.final.receipt_ids


@pytest.mark.parametrize(
    ("remote", "code"),
    [
        ({"code": -32600, "message": "private already has an active writer"}, "codex_thread_busy"),
        (
            {"code": -32600, "message": "no rollout found for thread id private"},
            "codex_thread_missing",
        ),
        ({"data": {"type": "modelProviderMismatch"}}, "codex_thread_incompatible"),
        ({"message": "private"}, "codex_app_server_turn_failed"),
    ],
)
def test_resume_failure_never_replays_or_discloses_server_state(remote, code):
    session = Mock(thread_id="private")
    server = Mock()
    server.resume_thread.side_effect = CodexAppServerError("private", remote_error=remote)
    result = run(server, session)
    assert result.status == "failed" and result.error_code == code
    assert "private" not in str(result)
    session.completed.assert_not_called()
    server.start_thread.assert_not_called()
    server.run_turn.assert_not_called()


def test_cancelled_thread_never_publishes_a_terminal_turn():
    session = Mock(thread_id="thread")
    server = Mock()
    server.resume_thread.return_value = "thread"
    server.run_turn.return_value = CodexTurnResult("thread", "turn", _ANSWER, ())
    result = run(server, session, is_cancelled=lambda: server.run_turn.called)
    assert result.status == "cancelled"
    session.completed.assert_not_called()


def test_unconfirmed_transport_result_cannot_become_a_shared_checkpoint():
    session = Mock(thread_id="thread")
    server = Mock()
    server.resume_thread.return_value = "thread"
    server.run_turn.return_value = SimpleNamespace(text=_ANSWER)
    result = run(server, session)
    assert result.status == "failed"
    session.completed.assert_not_called()


def test_plain_workbench_stays_ephemeral():
    server = Mock()
    server.start_thread.return_value = "volatile"
    server.run_turn.return_value = CodexTurnResult("volatile", "only", _ANSWER, ())
    assert run(server).status == "completed"
    assert server.start_thread.call_args.kwargs["ephemeral"]
    server.resume_thread.assert_not_called()


def test_cleanup_only_reports_confirmed_deletion():
    server = Mock()
    server.request.side_effect = [{}, CodexAppServerError("private")]

    def delete():
        return runtime.delete_codex_thread(
            command="codex",
            thread_id="retired",
            make_server=lambda *_a, **_kw: nullcontext(server),
        )

    assert delete()
    server.request.assert_called_once_with("thread/delete", {"threadId": "retired"})
    assert not delete()


def test_manual_compaction_resumes_only_the_existing_thread_and_sanitizes_env(monkeypatch):
    server = Mock()
    server.resume_thread.return_value = "thread"
    monkeypatch.setenv("PRIVATE_APP_DATABASE", "private")

    def make_server(cmd, **options):
        assert cmd[:-2] == ("codex", *runtime._SHARED_SERVER_ARGS)
        assert cmd[-2:] == ("--enable", "defer_environment_context")
        assert "memories" in cmd and "shell_tool" in cmd and "unified_exec" in cmd
        assert "PRIVATE_APP_DATABASE" not in options["env"]
        assert not list(options["cwd"].iterdir())
        return nullcontext(server)

    assert runtime.compact_codex_thread(
        command="codex", thread_id="thread", timeout=1, make_server=make_server,
    ) is None
    server.resume_thread.assert_called_once_with("thread")
    server.compact_thread.assert_called_once_with("thread")
    server.start_thread.assert_not_called()
    server.run_turn.assert_not_called()


@pytest.mark.parametrize(("failure", "expected"), [
    ("resume", "codex_thread_missing"),
    ("busy", "codex_thread_busy"),
    ("compact", "codex_thread_compact_failed"),
    ("io", "codex_thread_compact_failed"),
    ("timeout", "codex_thread_compact_timeout"),
])
def test_manual_compaction_errors_are_safe_and_never_replay(failure, expected):
    server = Mock()
    server.resume_thread.return_value = "private"
    if failure in {"resume", "busy"}:
        msg = "thread not found" if failure == "resume" else "already has an active writer"
        server.resume_thread.side_effect = CodexAppServerError(
            "private", remote_error={"code": -32600, "message": f"private {msg}"},
        )
    elif failure == "timeout":
        from casepilot_agent.codex_app_server import CodexAppServerTimeout

        server.compact_thread.side_effect = CodexAppServerTimeout("private")
    elif failure == "io":
        server.compact_thread.side_effect = OSError("private")
    else:
        server.compact_thread.side_effect = CodexAppServerError("private")
    with pytest.raises(runtime.AgentProviderError) as raised:
        runtime.compact_codex_thread(
            command="codex", thread_id="private",
            make_server=lambda *_a, **_kw: nullcontext(server),
        )
    assert raised.value.code == expected and "private" not in str(raised.value)
    server.start_thread.assert_not_called()
    server.resume_thread.assert_called_once()
    assert server.compact_thread.call_count == (0 if failure in {"resume", "busy"} else 1)
