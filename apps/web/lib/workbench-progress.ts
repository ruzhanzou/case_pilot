import type { AgentEvent } from "./workbench-agent-activity";
import { agentToolLabels } from "./workbench-agent-tool-labels";

const steps = {
  search: ["Find cases", "查找用例"], coverage: ["Check coverage", "分析覆盖"],
  fill_gaps: ["Fill gaps", "补齐缺口"], reference: ["Use references", "参考生成"],
  read_files: ["Read files", "读取文件"], generate: ["Draft cases", "生成候选"],
  review: ["Review", "审阅"], rewrite: ["Rewrite", "改写"], regenerate: ["Regenerate", "重新生成"],
  adopt: ["Adopt", "入库"], playlist: ["Playlist", "创建 Playlist"], execute_task: ["Task", "创建任务"],
} as const;
const skills = ["inspect_reuse", "plan_test_points", "generate_cases", "rewrite_cases",
  "context-builder", "test-point-designer", "test-case-generator", "test-case-reviewer", "context-maintainer"];

export type PlanStep = keyof typeof steps;
export function planLabel(step: PlanStep, pick: (en: string, zh: string) => string) {
  const [en, zh] = steps[step];
  return pick(en, zh);
}

export function progressFields(raw: Record<string, unknown>) {
  const result: { skill_id?: string; plan?: PlanStep[] } = {};
  if (raw.tool === "outline_work" && Array.isArray(raw.plan) && raw.plan.length > 0 &&
      raw.plan.length <= 8 && raw.plan.every(step => typeof step === "string" && Object.hasOwn(steps, step))) {
    result.plan = raw.plan;
  }
  if ((raw.tool === "load_workbench_skill" || raw.tool === "load_voice_design_skill") &&
      typeof raw.skill_id === "string" && skills.includes(raw.skill_id)) {
    result.skill_id = raw.skill_id;
  }
  return result;
}

export const agentTerminalEvents = new Set(["run_completed", "run_awaiting_input", "run_failed", "run_cancelled"]);
const eventTypes = new Set(["run_started", "model_started", "tool_started", "tool_completed", "tool_rejected",
  "tool_failed", "tool_replayed", "plan_continuation", "final_correction", ...agentTerminalEvents]);
const publicTools = new Set(Object.keys(agentToolLabels(en => en)));
const queryTools = new Set(["query_assets", "query_candidates", "query_uploaded_cases", "query_collections"]);

export function callKind(tool: string | undefined) {
  if (tool === "load_workbench_skill" || tool === "load_voice_design_skill") return "Skill";
  if (tool === "search_internal_knowledge") return "MCP";
  return "Tool";
}

// Use the same public projection on replay and SSE. Never display model text,
// arguments, diagnostic payloads or extension identifiers as activity.
export function publicAgentEvent(value: unknown): AgentEvent | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const { type, sequence, tool, returned_count } = raw;
  if (typeof type !== "string" || !eventTypes.has(type) || typeof sequence !== "number" ||
      !Number.isSafeInteger(sequence) || sequence < 1 || sequence > 1000) return null;
  const event: AgentEvent = { type, sequence };
  if (type.startsWith("tool_") && typeof tool === "string" && publicTools.has(tool)) {
    event.tool = tool;
    if (type === "tool_started" || type === "tool_completed") Object.assign(event, progressFields(raw));
    if (type === "tool_completed" && queryTools.has(tool) && typeof returned_count === "number" &&
        Number.isSafeInteger(returned_count) && returned_count >= 0 && returned_count <= 10_000) {
      event.returned_count = returned_count;
      if (typeof raw.truncated === "boolean") event.truncated = raw.truncated;
      if (typeof raw.has_more === "boolean") event.has_more = raw.has_more;
    }
  }
  return event;
}

// Tool calls execute serially. A replay is a new event, not a result for an
// interrupted call. Never pair events across the start of a different segment.
export function toolCalls(events: AgentEvent[]) {
  const calls: AgentEvent[] = [];
  let open = -1;
  for (const event of events) {
    if (event.type.startsWith("run_")) open = -1;
    if (!event.type.startsWith("tool_")) continue;
    if (open >= 0 && event.tool && calls[open].tool === event.tool &&
        event.type !== "tool_started" && event.type !== "tool_replayed") {
      calls[open] = { ...calls[open], ...event, sequence: calls[open].sequence };
    } else {
      calls.push(event);
    }
    open = event.type === "tool_started" ? calls.length - 1 : -1;
  }
  return calls;
}
