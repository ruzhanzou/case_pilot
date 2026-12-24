import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from casepilot_agent.codex_app_server import CodexAppServer, CodexAppServerError

_SERVER = """\
import json
import sys
import time

mode = sys.argv[1]

def receive():
    return json.loads(sys.stdin.readline())

def emit(message):
    print(json.dumps(message), flush=True)

def reply(request, result):
    emit({"id": request["id"], "result": result})

def note(method, **params):
    emit({"method": method, "params": params})

hello = receive()
assert hello["method"] == "initialize"
assert hello["params"]["capabilities"]["experimentalApi"] is True
reply(hello, {"userAgent": "fixture"})
assert receive()["method"] == "initialized"

start = receive()
assert start["params"]["approvalPolicy"] == "never"
assert start["params"]["sandbox"] == "read-only"
if start["method"] == "thread/resume":
    assert start["params"]["threadId"] == "thread-1"
    assert start["params"]["excludeTurns"] is True
    assert "dynamicTools" not in start["params"]
    assert "environments" not in start["params"]
elif start["method"] == "thread/start" and mode == "success":
    assert start["params"]["dynamicTools"][0]["name"] == "search_cases"
    assert start["params"]["ephemeral"] is True
    assert start["params"]["environments"] == []
reply(start, {"thread": {"id":"thread-1"}})

turn = receive()
if mode.startswith("compact"):
    assert turn["method"] == "thread/compact/start"
    assert turn["params"] == {"threadId":"thread-1"}
    state = {"id":"compact-1", "items":[], "status":"inProgress"}
    note("turn/started", threadId="other", turn={**state, "id":"foreign"})
    note("turn/started", threadId="thread-1", turn=state)
    item = {"type":"contextCompaction", "id":"compaction"}
    progress = {"threadId":"thread-1", "turnId":"compact-1"}
    note("item/started", **progress, item=item)
    reply(turn, {})
    if mode == "compact_timeout":
        time.sleep(10)
        raise SystemExit
    if mode == "compact_eof":
        raise SystemExit
    emit({"id":"approval","method":"item/commandExecution/requestApproval","params":progress})
    assert receive()["result"]["decision"] == "decline"
    emit({"id":"tool", "method":"item/tool/call", "params":progress})
    assert not receive()["result"]["success"]
    note("error", threadId="other", turnId="compact-1", willRetry=False)
    note("error", threadId="thread-1", turnId="other", willRetry=False)
    note("error", **progress, willRetry=mode != "compact_fatal",
         error={"message":"private provider error"})
    note("item/completed", threadId="other", turnId="compact-1", item=item)
    note("item/completed", threadId="thread-1", turnId="other", item=item)
    if mode != "compact_no_item":
        note("item/completed", **progress, item=item)
    if mode != "compact_no_terminal":
        state["status"] = "failed" if mode == "compact_failed" else "completed"
        note("turn/completed", threadId="thread-1", turn=state)
    raise SystemExit
assert turn["method"] == "turn/start"
if mode == "resume":
    assert turn["params"]["environments"] == []
assert turn["params"]["input"][0]["text"] == "查询"
assert turn["params"]["input"][0]["text_elements"] == []
state = {"id":"turn-1","items":[],"status":"inProgress"}
note("turn/started", threadId="thread-1", turn=state)
reply(turn, {"turn":state})
if mode == "timeout":
    time.sleep(10)
    raise SystemExit
if mode == "badjson":
    print("not a JSON envelope", flush=True)
    raise SystemExit
if mode == "failure":
    state.update(status="failed",error={"message":"model error"})
    note("turn/completed",threadId="thread-1",turn=state)
    raise SystemExit
if mode == "success":
    assert turn["params"]["outputSchema"] == {"type":"object"}
    assert turn["params"]["input"][1] == {
        "type":"skill","name":"context-builder","path":"/synthetic/SKILL.md",
    }
    def call_tool(request_id, thread_id, query="电视", call_id="call-1"):
        emit({
            "id": request_id, "method":"item/tool/call",
            "params":{"threadId":thread_id,"turnId":"turn-1","callId":call_id,
                      "tool":"search_cases","arguments":{"query":query}},
        })
        return receive()
    # An unbound request cannot invoke CasePilot.
    denied = call_tool("rpc-foreign","thread-foreign")
    assert not denied["result"]["success"]
    allowed = call_tool("rpc-valid","thread-1")
    assert allowed["id"] == "rpc-valid"
    assert allowed["result"]["success"]
    content = allowed["result"]["contentItems"][0]
    assert content["type"] == "inputText"
    assert json.loads(content["text"]) == {"ids":["case-A"]}
    cached = call_tool("rpc-retry","thread-1")
    assert cached["result"] == allowed["result"]
    conflict = call_tool("rpc-conflict","thread-1",query="公交")
    assert not conflict["result"]["success"]
    failed = call_tool("rpc-failed","thread-1",call_id="failed-call",query="fixture failure")
    assert not failed["result"]["success"]
    assert "internal fixture data" not in str(failed)
    emit({"id":"approval","method":"item/commandExecution/requestApproval","params":{}})
    assert receive()["result"]["decision"] == "decline"
    emit({"id":"unknown","method":"unsupported/method","params":{}})
    assert receive()["error"]["code"] == -32601
    note("item/completed",threadId="thread-foreign",turnId="turn-1",
         item={"id":"foreign","type":"agentMessage","text":"must not leak"})
    note("item/completed",threadId="thread-1",turnId="turn-foreign",
         item={"id":"foreign2","type":"agentMessage","text":"must not leak"})
    note("item/completed",threadId="thread-1",turnId="turn-1",
         item={"id":"comment","type":"agentMessage","phase":"commentary","text":"working"})
    note("item/agentMessage/delta",threadId="thread-1",turnId="turn-1",
         itemId="answer",delta="done")
note("item/completed",threadId="thread-1",turnId="turn-1",
     item={"id":"answer","type":"agentMessage","text":"done","phase":"final_answer"})
state.update(status="completed")
note("turn/completed",threadId="thread-1",turn=state)
"""


class CodexAppServerTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.script = Path(self.temp.name) / "fixture.py"
        self.script.write_text(_SERVER)

    def server(self, mode: str, timeout: float = 3) -> CodexAppServer:
        return CodexAppServer((sys.executable, str(self.script), mode), timeout=timeout)

    def test_turn_stream_correlates_tools_events_and_final_item(self):
        seen = []
        calls = []

        def invoke(params):
            calls.append(params)
            if params["arguments"]["query"] == "fixture failure":
                raise ValueError("internal fixture data")
            return {"ids": ["case-A"]}

        with self.server("success") as server:
            thread_id = server.start_thread(
                dynamic_tools=[{"type": "function", "name": "search_cases"}],
                ephemeral=True,
                disable_environment=True,
            )
            result = server.run_turn(
                thread_id,
                "查询",
                on_tool=invoke,
                on_event=lambda method, params: seen.append((method, params)),
                output_schema={"type": "object"},
                skills=[("context-builder", "/synthetic/SKILL.md")],
            )
        self.assertEqual(
            (result.thread_id, result.turn_id, result.text), ("thread-1", "turn-1", "done")
        )
        self.assertEqual([item["id"] for item in result.items], ["comment", "answer"])
        self.assertEqual(len(calls), 2)
        self.assertEqual([call["callId"] for call in calls], ["call-1", "failed-call"])
        self.assertEqual(calls[0]["arguments"], {"query": "电视"})
        self.assertIn("item/agentMessage/delta", [method for method, _ in seen])
        self.assertEqual(seen[-1][0], "turn/completed")
        self.assertTrue(all(p["threadId"] == thread_id for _, p in seen))

    def test_resume(self):
        with self.server("resume") as server:
            thread_id = server.resume_thread("thread-1")
            result = server.run_turn(thread_id, "查询", disable_environment=True)
        self.assertEqual(result.text, "done")

    def test_manual_compaction_waits_through_native_retries_and_denies_tools(self):
        with self.server("compact") as server:
            thread_id = server.resume_thread("thread-1")
            self.assertIsNone(server.compact_thread(thread_id))

    def test_compaction_needs_a_matching_completed_item_and_successful_terminal(self):
        for mode in ("compact_failed", "compact_no_item", "compact_no_terminal",
                     "compact_fatal", "compact_eof"):
            with self.subTest(mode=mode), self.server(mode) as server:
                thread_id = server.resume_thread("thread-1")
                with self.assertRaises(CodexAppServerError) as raised:
                    server.compact_thread(thread_id)
                self.assertNotIn("private", str(raised.exception))
                with self.assertRaisesRegex(CodexAppServerError, "not open"):
                    server.request("thread/start")

    def test_only_compaction_acknowledgement_times_out(self):
        with self.server("compact_timeout", timeout=0.5) as server:
            thread_id = server.resume_thread("thread-1")
            with self.assertRaisesRegex(CodexAppServerError, "timed out"):
                server.compact_thread(thread_id)

    def test_failed_turn_is_not_success(self):
        with self.server("failure") as server:
            thread_id = server.start_thread()
            with self.assertRaisesRegex(CodexAppServerError, "did not complete") as caught:
                server.run_turn(thread_id, "查询")
            self.assertEqual(caught.exception.remote_error["error"], {"message": "model error"})

    def test_timeout_closes_server(self):
        with self.server("timeout", timeout=0.5) as server:
            thread_id = server.start_thread()
            with self.assertRaisesRegex(CodexAppServerError, "timed out"):
                server.run_turn(thread_id, "查询")
            with self.assertRaisesRegex(CodexAppServerError, "not open"):
                server.request("thread/start")

    def test_malformed_message_is_not_success(self):
        with self.server("badjson") as server:
            thread_id = server.start_thread()
            with self.assertRaisesRegex(CodexAppServerError, "Invalid Codex JSONL"):
                server.run_turn(thread_id, "查询")
