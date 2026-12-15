"use client";

import { Check, CircleAlert, ListOrdered, LoaderCircle, Sparkles, Wrench } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { AgentEvent } from "@/lib/workbench-agent-activity";
import { agentToolLabels } from "@/lib/workbench-agent-tool-labels";
import { planLabel, toolCalls } from "@/lib/workbench-progress";

export function AgentTimeline({ events, live = false }: { events: AgentEvent[]; live?: boolean }) {
  const { pick } = useI18n();
  const labels = agentToolLabels(pick);
  const calls = toolCalls(events);
  const plan = calls.findLast(item => item.plan && item.type === "tool_completed")?.plan;
  const visible = calls.filter(item => !(item.plan && item.type === "tool_completed"));
  const building = visible.some(call => call.skill_id === "context-builder");
  if (!plan && !visible.length) return null;
  return <section className="agent-timeline" aria-label={pick("Agent steps", "执行步骤")}>
    {building && !plan && <div className="agent-plan">
      <strong><ListOrdered size={15} />{pick("Context plan", "上下文规划")}</strong>
      <ol><li>{pick("Read inputs", "读取资料")}</li><li>{pick("Clarify gaps", "核对缺口")}</li><li>{pick("Summarize requirements", "整理需求")}</li></ol>
    </div>}
    {plan && <div className="agent-plan">
      <strong><ListOrdered size={15} />{pick("Plan", "规划")}</strong>
      <ol>{plan.map((step, i) => <li key={i}>{planLabel(step, pick)}</li>)}</ol>
    </div>}
    {visible.map(call => {
      const skill = call.tool === "load_workbench_skill" || call.tool === "load_voice_design_skill";
      const done = call.type === "tool_completed" || call.type === "tool_replayed";
      const running = live && call.type === "tool_started";
      return <div className="agent-call" key={call.sequence} data-skill={skill}
        data-state={running ? "running" : done ? "done" : "incomplete"}>
        {skill ? <Sparkles size={14} /> : <Wrench size={14} />}
        <span>{call.skill_id ? "Skill · " + call.skill_id : labels[call.tool ?? ""] ?? pick("Tool", "工具")}</span>
        <small>{running ? pick("Running", "调用中") : done
          ? call.type === "tool_replayed" ? pick("Reused", "已复用") : skill ? pick("Loaded", "已加载") : pick("Returned", "已返回")
          : call.type === "tool_rejected" ? pick("Rejected", "需修正") : call.type === "tool_failed" ? pick("Failed", "失败") : pick("Incomplete", "未完成")}</small>
        {running ? <LoaderCircle size={14} className="auth-spinner" /> : done ? <Check size={14} /> : <CircleAlert size={14} />}
      </div>;
    })}
  </section>;
}
