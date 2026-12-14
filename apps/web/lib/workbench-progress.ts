import type { AgentEvent } from "./workbench-agent-activity";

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

// A replay or rejection may have no corresponding start in this event window.
export function toolCalls(events: AgentEvent[]) {
  const calls: AgentEvent[] = [];
  for (const event of events) {
    if (!event.tool || !event.type.startsWith("tool_")) continue;
    const open = calls.findIndex(row => row.type === "tool_started" && row.tool === event.tool);
    if (open < 0 || event.type === "tool_started") calls.push(event);
    else calls[open] = { ...calls[open], ...event, sequence: calls[open].sequence };
  }
  return calls;
}
