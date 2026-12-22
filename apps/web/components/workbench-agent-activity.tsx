"use client";

import { useState } from "react";
import { ChevronRight, CircleAlert } from "lucide-react";
import { AgentTimeline } from "./agent-timeline";
import { type AgentActivity, parseAgentActivity, verifiedAgentEffect } from "@/lib/workbench-agent-activity";
import { agentToolLabels } from "@/lib/workbench-agent-tool-labels";
import { agentDuration, callKind, toolCalls } from "@/lib/workbench-progress";
import { useI18n } from "@/lib/i18n";
import "./workbench-activity.css";

export function WorkbenchAgentActivity({ value }: { value: unknown }) {
  const { pick } = useI18n();
  const activity = parseAgentActivity(value);
  if (!activity) return null;
  const status = activity.durable_run?.status ?? activity.domain_status ?? activity.status;
  const interrupted = ["failed", "cancelled", "invalidated", "budget_exhausted"].includes(status);
  const calls = toolCalls(activity.events);
  const business = activity.business_outcome;
  const steps = activity.durable_run?.plan.steps;
  const actions = activity.answer_sections?.actions ?? [];
  const hasModelActivity = activity.events.some(event =>
    ["model_started", "plan_continuation", "final_correction"].includes(event.type));
  if (!hasModelActivity && !calls.length && !steps?.length && !actions.length && !activity.receipts.length) {
    if (!interrupted && business?.activity !== "not_executed") return null;
    return <div className="workbench-agent-activity workbench-activity" role="status">
      {interrupted && <><CircleAlert size={14} aria-hidden="true" />{pick("Task stopped", "任务已停止")}</>}
      {business?.activity === "not_executed" && (interrupted
        ? pick(" · No business operation executed", " · 未执行业务操作")
        : pick("No business operation executed", "未执行业务操作"))}
    </div>;
  }
  const effect = verifiedAgentEffect(activity);
  const counts = { Skill: 0, MCP: 0, Tool: 0 };
  // Receipts are a fallback for saved turns without call events. They never
  // count a call twice or imply that prepared changes were accepted.
  for (const item of calls.length ? calls : activity.receipts) counts[callKind(item.tool)]++;
  const heading = interrupted ? pick("Incomplete", "未完成")
    : status === "paused" ? pick("Paused", "已暂停")
    : ["awaiting_input", "waiting_approval"].includes(status) ? pick("Awaiting input", "等待确认")
    : ["queued", "running", "active", "waiting_job"].includes(status) ? pick("In progress", "处理中")
    : pick("Activity", "处理过程");
  const businessLabel = business ? {
    not_executed: pick("No business operation executed", "未执行业务操作"),
    context_observed: pick("Context read only", "仅读取上下文"),
    read_completed: pick("Read results verified", "已核验读取结果"),
    workspace_updated: pick("Workspace selection updated", "工作区选择已更新"),
    planned: pick("Plan recorded. Execution pending verification.", "已记录计划，执行情况待核实。"),
    preparation_verified: pick("Preparation verified. Review before applying.", "已核验准备操作，应用前仍需审阅。"),
  }[business.activity] : null;
  return <details className="workbench-agent-activity workbench-activity" data-interrupted={interrupted}>
    <summary>
      <ChevronRight size={14} aria-hidden="true" />
      <span className="agent-heading">{heading}</span>
      {activity.elapsed_ms !== undefined && <span className="agent-total" title={pick("Agent turn duration", "本轮处理耗时")}>
        {agentDuration(activity.elapsed_ms, pick)}
      </span>}
      {Object.entries(counts).map(([kind, count]) => count > 0 && <span className="agent-total" key={kind}>{kind} {count}</span>)}
    </summary>
    <AgentTimeline events={activity.events} />
    {steps?.length ? <ol className="agent-saved-steps">{steps.map((step, index) => <li key={index}>
      <span>{step.description}</span>
      <small>{step.status === "completed" ? pick("Completed", "已完成")
        : step.status === "failed" ? pick("Failed", "失败")
        : step.status === "skipped" ? pick("Skipped", "已跳过")
        : step.status === "cancelled" ? pick("Stopped", "已停止")
        : index === activity.durable_run?.cursor ? pick("Current step", "当前步骤")
        : pick("Pending", "待执行")}</small>
    </li>)}</ol> : null}
    {businessLabel && <p>{businessLabel}</p>}
    {!businessLabel && effect === "prepare" && <p>{pick("Prepared changes still require review.", "准备的变更仍需审阅确认。")}</p>}
    {interrupted && <p>{pick("The task stopped. Check any pending changes before applying.", "任务已停止，请先检查待确认的变更。")}</p>}
    <ExecutionEvidence activity={activity} />
  </details>;
}

function ExecutionEvidence({ activity }: { activity: AgentActivity }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const sections = activity.answer_sections;
  const names = agentToolLabels(pick);
  const states: Record<string, string> = {
    read_completed: pick("Read completed", "已完成读取"), plan_recorded: pick("Plan recorded", "已记录计划"),
    workspace_updated: pick("Workspace updated", "工作区已更新"), queued: pick("Queued", "已排队"),
    awaiting_review: pick("Awaiting review", "待人工确认"),
    preparation_recorded: pick("Preparation recorded", "已记录准备操作"),
    failed: pick("Failed", "失败"), cancelled: pick("Cancelled", "已取消"),
  };
  if (!sections?.actions.length && !activity.receipts.length) return null;
  return <section className="agent-summary" aria-label={pick("Verified execution summary", "已核验执行摘要")}>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={13} />
      {pick("Execution evidence", "执行证据")} · {sections?.actions.length || activity.receipts.length}
    </button>
    {expanded && <>
      <ul>{(sections?.actions.length ? sections.actions : activity.receipts).map((action, index) => <li key={index}>
        <span>{Object.hasOwn(names, action.tool) ? names[action.tool] : pick("Tool operation", "工具操作")}</span>
        {"state" in action && <small>{states[action.state]}</small>}
      </li>)}</ul>
      {!sections && <p>{pick("This turn has no verified results. Check the task and review records.", "本轮未提供核验结果，请以任务和审阅记录为准。")}</p>}
      {sections?.read_results.map((read, index) => <ReadResult key={index} read={read} />)}
    </>}
  </section>;
}

function ReadResult({ read }: { read: NonNullable<AgentActivity["answer_sections"]>["read_results"][number] }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return <div className="agent-read-result">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={13} />{pick(`Observed read result (${read.rows.length})`, `实际读取结果（${read.rows.length}）`)}
    </button>
    {expanded && <ul>{read.rows.map((row, index) => {
      const data = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const snapshot = data.snapshot && typeof data.snapshot === "object" ? data.snapshot as Record<string, unknown> : data;
      const title = snapshot.title ?? snapshot.name;
      return <li key={index}>
        <strong>{typeof title === "string" ? title : pick("Observed item", "读取条目")}</strong>
        <p>{[snapshot.module, snapshot.priority].filter(v => typeof v === "string").join(" · ")}</p>
        {Array.isArray(snapshot.steps) && <ol>{snapshot.steps.map((raw, stepIndex) => {
          const step = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
          return <li key={stepIndex}>{typeof step.action === "string" && step.action}
            {typeof step.expected === "string" && <p>{step.expected}</p>}</li>;
        })}</ol>}
      </li>;
    })}</ul>}
    {(read.truncated || read.has_more) && <p>{pick("More results are available.", "还有其他结果。")}</p>}
  </div>;
}
