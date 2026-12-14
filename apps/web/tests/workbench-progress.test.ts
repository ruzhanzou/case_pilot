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
