import assert from "node:assert/strict";
import test from "node:test";
import { parseAgentActivity } from "../lib/workbench-agent-activity";
import { parseAgentStreamEvent } from "../lib/workbench-agent-stream";
import { toolCalls } from "../lib/workbench-progress";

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
