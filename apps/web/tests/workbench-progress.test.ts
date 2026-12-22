import assert from "node:assert/strict";
import test from "node:test";
import { parseAgentActivity } from "../lib/workbench-agent-activity";
import { parseAgentStreamEvent } from "../lib/workbench-agent-stream";
import { agentDuration, modelProgress, toolCalls } from "../lib/workbench-progress";

const english = (en: string) => en;
const chinese = (_en: string, zh: string) => zh;

test("history only uses a valid duration from the saved agent turn", () => {
  const saved = { status: "completed", events: [{ sequence: 1, type: "model_started", elapsed_ms: 975 }] };
  for (const elapsed_ms of [undefined, null, "500", -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseAgentActivity({ ...saved, elapsed_ms })?.elapsed_ms, undefined);
  }
  for (const elapsed_ms of [0, 1, 1234, 60000]) {
    assert.equal(parseAgentActivity({ ...saved, elapsed_ms })?.elapsed_ms, elapsed_ms);
  }
  assert.equal(agentDuration(450, chinese), "不到 1 秒");
  assert.equal(agentDuration(59999, english), "59s");
  assert.equal(agentDuration(60000, chinese), "1 分");
  assert.equal(agentDuration(62500, english), "1m 2s");
});

test("model activity follows public starts and results, without inferring success from a failed call", () => {
  const failure = [
    { sequence: 1, type: "run_started" },
    { sequence: 2, type: "tool_failed", tool: "query_assets" },
  ];
  assert.equal(modelProgress(failure, true, english), "");
  const events = [...failure, { sequence: 3, type: "model_started" }];
  assert.equal(modelProgress(events, true, english), "Analyzing your request");
  assert.equal(modelProgress(events, false, english), "1 model turn");
  events.push({ sequence: 4, type: "tool_replayed", tool: "query_assets" }, { sequence: 5, type: "model_started" });
  assert.equal(modelProgress(events, true, english), "Analyzing the returned results · Turn 2");
  assert.equal(modelProgress([...events, { sequence: 6, type: "final_correction" }], false, chinese),
    "模型处理 2 轮 · 核对回复与工具结果");
});

test("stream and history expose the same allowed plan and skill names", () => {
  const events = [
    { sequence: 1, type: "tool_completed", tool: "outline_work", plan: ["search", "review"] },
    { sequence: 2, type: "tool_started", tool: "load_workbench_skill", skill_id: "inspect_reuse" },
  ];
  const raw = events.map(item => ({ ...item, instructions: "private", arguments: { secret: true } }));
  assert.deepEqual(raw.map(item => parseAgentStreamEvent(JSON.stringify(item))), events);
  assert.deepEqual(parseAgentActivity({ status: "completed", events: raw })?.events, events);
  for (const event of events) {
    const unsafe = { ...event, plan: ["untrusted step"], skill_id: "arbitrary" };
    const parsed = parseAgentStreamEvent(JSON.stringify(unsafe));
    assert.equal(parsed?.skill_id, undefined);
    assert.equal(parsed?.plan, undefined);
  }
});

test("tool state comes from actual results, preserving repeat calls and failures", () => {
  const calls = toolCalls([
    { sequence: 1, type: "tool_started", tool: "load_workbench_skill", skill_id: "generate_cases" },
    { sequence: 2, type: "tool_completed", tool: "load_workbench_skill" },
    { sequence: 3, type: "tool_started", tool: "query_assets" },
    { sequence: 4, type: "tool_failed", tool: "query_assets" },
    { sequence: 5, type: "tool_started", tool: "query_assets" },
  ]);
  assert.deepEqual(calls.map(item => item.type), ["tool_completed", "tool_failed", "tool_started"]);
  assert.equal(calls[0].skill_id, "generate_cases");
});

test("SSE and history accept only the same public tool events and query counts", () => {
  const rows = [
    { sequence: 1, type: "tool_started", tool: "query_assets", returned_count: 5 },
    { sequence: 2, type: "tool_completed", tool: "query_assets", returned_count: 0, has_more: false },
    { sequence: 3, type: "tool_completed", tool: "query_candidates", returned_count: 4, truncated: true },
    { sequence: 4, type: "tool_completed", tool: "query_collections", returned_count: 10_001 },
    { sequence: 5, type: "tool_completed", tool: "search_internal_knowledge", returned_count: 100 },
    { sequence: 6, type: "tool_started", tool: "private_tool", skill_id: "private_skill" },
    { sequence: 7, type: "tool_completed", tool: "constructor" },
    { sequence: 8, type: "model_started", tool: "query_assets", returned_count: 4 },
    { sequence: 9, type: "reasoning_delta" },
    { sequence: 10, type: "tool_private" },
  ].map(row => ({ ...row, arguments: { token: "private" }, diagnostic: { query: "private" }, text: "private", delta: "private" }));
  const expected = [
    { sequence: 1, type: "tool_started", tool: "query_assets" },
    { sequence: 2, type: "tool_completed", tool: "query_assets", returned_count: 0, has_more: false },
    { sequence: 3, type: "tool_completed", tool: "query_candidates", returned_count: 4, truncated: true },
    { sequence: 4, type: "tool_completed", tool: "query_collections" },
    { sequence: 5, type: "tool_completed", tool: "search_internal_knowledge" },
    { sequence: 6, type: "tool_started" },
    { sequence: 7, type: "tool_completed" },
    { sequence: 8, type: "model_started" },
  ];
  assert.deepEqual(rows.map(row => parseAgentStreamEvent(JSON.stringify(row))).filter(Boolean), expected);
  assert.deepEqual(parseAgentActivity({ events: rows, status: "completed" })?.events, expected);
});

test("an interrupted tool is not completed by a different segment or by a replay", () => {
  const calls = toolCalls([
    { sequence: 1, type: "tool_started", tool: "query_candidates" },
    { sequence: 2, type: "run_cancelled" },
    { sequence: 3, type: "run_started" },
    { sequence: 4, type: "tool_completed", tool: "query_candidates" },
    { sequence: 5, type: "tool_started", tool: "query_assets" },
    { sequence: 6, type: "tool_replayed", tool: "query_assets" },
  ]);
  assert.deepEqual(calls.map(item => item.sequence), [1, 4, 5, 6]);
  assert.equal(calls[0].type, "tool_started");
});
