"use client";

import { Check, CircleAlert, ListOrdered, LoaderCircle, Plug, Sparkles, Wrench } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { AgentEvent } from "@/lib/workbench-agent-activity";
import { agentToolLabels } from "@/lib/workbench-agent-tool-labels";
import { callKind, planLabel, toolCalls } from "@/lib/workbench-progress";

export function AgentTimeline({ events, live = false }: { events: AgentEvent[]; live?: boolean }) {
  const { pick } = useI18n();
  const labels = agentToolLabels(pick);
  const calls = toolCalls(events);
  const plan = calls.findLast(item => item.plan && item.type === "tool_completed");
  const visible = calls.filter(item => item !== plan);
  if (!calls.length) return null;
  return <section className="agent-timeline" aria-label={pick("Agent steps", "执行步骤")}>
    {plan?.plan && <div className="agent-plan" title={plan.tool}>
      <strong><ListOrdered size={15} />{pick("Plan", "规划")}</strong>
      <ol>{plan.plan.map((step, i) => <li key={i}>{planLabel(step, pick)}</li>)}</ol>
    </div>}
    {!!visible.length && <ol className="agent-calls">{(live ? visible.slice(-3) : visible).map(call => {
      const kind = callKind(call.tool);
      const skill = kind === "Skill";
      const Icon = skill ? Sparkles : kind === "MCP" ? Plug : Wrench;
      const done = call.type === "tool_completed" || call.type === "tool_replayed";
      const running = live && call.type === "tool_started" && call === calls.at(-1);
      const name = call.skill_id || labels[call.tool ?? ""] || pick("Tool call", "工具调用");
      const status = running ? pick("Running", "调用中") : done
        ? call.type === "tool_replayed" ? pick("Reused", "已复用") : skill ? pick("Loaded", "已加载")
          : call.returned_count !== undefined ? pick(`${call.returned_count} returned`, `返回 ${call.returned_count} 条`)
          : pick("Returned", "已返回")
        : call.type === "tool_rejected" ? pick("Rejected", "需修正")
        : call.type === "tool_failed" ? pick("Failed", "失败") : pick("Incomplete", "未完成");
      return <li className="agent-call" key={call.sequence} data-kind={kind} data-skill={skill}
        data-state={running ? "running" : done ? "done" : "incomplete"}>
        <Icon size={14} aria-hidden="true" />
        <span className="agent-call-name" title={call.tool}>
          <span className="agent-call-kind">{kind}</span>
          <span>{name}</span>
          {(call.has_more || call.truncated) && <span>{pick(" (partial)", "（部分结果）")}</span>}
        </span>
        <small>{status}</small>
        {running ? <LoaderCircle size={13} className="auth-spinner" /> : done ? <Check size={13} /> : <CircleAlert size={13} />}
      </li>;
    })}</ol>}
  </section>;
}
