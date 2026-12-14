"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ChevronDown, Workflow, ArrowUpRight, ListChecks, ClipboardCheck } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { ConversationDto, WorkbenchAction } from "@/lib/casepilot-api";

type Pin = { ref: string; version: string; title: string };
type Receipt = { resource_id: string; label: string; case_count: number };
type Point = { id: string; point: string; reason: string; refs: string[];
  status: "covered" | "partial" | "missing" | "unknown" };
type Flow = {
  events?: { kind: string; at: string; count: number }[];
  matches?: Pin[];
  coverage?: { id: string; selection_version: number; points: Point[]; sources: Pin[]; observed_count: number; partial_search: boolean };
  last_edits?: { title: string; version: number; changed_fields: string[] }[];
  adopted?: { title: string; case_id: string; revision_id: string }[];
  playlist?: Receipt;
  execute_task?: Receipt;
};

export function workspaceFlow(workspace: ConversationDto): Flow {
  const flows = workspace.context.codex_flows as Record<string, Flow> | undefined;
  return flows?.[workspace.collection_id ?? ""] ?? {};
}

export function CodexWorkflow({ expanded, onToggle, instructions, workspace, disabled, selected, drafts, included, onAction, onSelect,
  onCommit, onPlaylist, onTask, pending, onList, selectionVersion, hasExcel }: {
  hasExcel: boolean;
  expanded: boolean; onToggle: () => void;
  instructions: string; workspace: ConversationDto; selectionVersion: number; disabled: boolean; selected: number; drafts: number; included: number;
  onAction: (action: WorkbenchAction, content: string) => void;
  onSelect: (pins: Pin[]) => void; onCommit: () => void; onPlaylist: () => void;
  onTask: (id: string, description: string) => void; pending: boolean; onList: () => void;
}) {
  const { pick } = useI18n();
  const flow = workspaceFlow(workspace);
  const events = flow.events ?? [];
  const report = flow.coverage;
  const last = events.at(-1)?.kind;
  const gaps = report?.points.filter(p => ["partial", "missing"].includes(p.status)) ?? [];
  const stale = report && report.selection_version !== selectionVersion;
  const fields: Record<string, string> = { title: "标题", steps: "步骤", priority: "优先级",
    module: "模块", case_type: "类型", preconditions: "前置条件", tags: "标签" };
  const names = { covered: pick("Covered", "已覆盖"), partial: pick("Partial", "部分覆盖"),
    missing: pick("Missing", "缺失"), unknown: pick("Clarify", "待确认") };
  const stages = [
    [pick("Find", "找用例"), "search"], [pick("Coverage", "查缺口"), "coverage"],
    [pick("Draft", "生成候选"), "fill_gaps", "reference", "reference_excel", "generate"],
    [pick("Revise", "改写"), "rewrite", "regenerate"], [pick("Adopt", "入库"), "adopt"],
    ["Playlist", "playlist"], [pick("Task", "任务"), "execute_task"],
  ];
  const current = last === "prepare_execute_task" ? 6 : last === "prepare_playlist" ? 5 :
    Math.max(0, stages.findIndex(stage => stage.slice(1).includes(last ?? "")));
  const [tab, setTab] = useState<number | null>(null);
  const stage = tab ?? current;
  const reviewRows = workspace.candidates.filter(row => row.included);
  const [text, setText] = useState("");
  const run = (action: WorkbenchAction, prompt: string) => {
    onAction(action, [prompt, instructions.trim()].filter(Boolean).join("\n"));
  };
  const playlist = flow.playlist;
  const task = flow.execute_task;
  const open = (index: number) => { setTab(index); if ([2, 3, 4, 5].includes(index)) onList(); };
  return <section className="codex-flow" aria-label={pick("Case workflow", "用例工作流")}>
    <button className="flow-toggle" type="button" aria-expanded={expanded} onClick={onToggle}>
      <Workflow size={16} />{pick("Case workflow", "用例工作流")}
      <small>{events.length ? stages[stage][0] : pick("Quick actions", "快捷操作")}</small>
      <ChevronDown size={16} />
    </button>
    {expanded && <>
      <nav>{stages.map(([title, ...kinds], index) => {
        const done = events.some(event => kinds.includes(event.kind));
        return <button key={title} type="button" aria-pressed={stage === index} onClick={() => open(index)}>
          <i>{done ? <Check size={12} /> : index + 1}</i>{title}
        </button>;
      })}</nav>
      {stage < 4 && <small>{pick("Use the message below as instructions.", "可在下方输入要求，再选择操作。")}</small>}
      <div className="flow-controls">
        {(stage === 0 || stage === 2) && <button disabled={disabled || !instructions.trim()}
          onClick={() => run("generate", pick("Draft cases for this requirement", "根据以下需求生成待审用例"))}>{pick("From requirements", "需求生成")}</button>}
        {stage === 0 && <>
          <button disabled={disabled} onClick={() => run("search", pick("Find related existing cases", "查找相关的已有用例"))}>{pick("Search library", "检索已有用例")}</button>
          <button disabled={disabled} onClick={() => run("coverage", pick("Analyze coverage", "分析需求覆盖缺口"))}>{pick("Analyze coverage", "分析覆盖缺口")}</button>
        </>}
        {stage === 1 && <button disabled={disabled} onClick={() => run("coverage", pick("Analyze coverage", "分析需求覆盖缺口"))}>
          {report ? pick("Reanalyze", "重新分析") : pick("Analyze coverage", "分析覆盖缺口")}</button>}
        {(stage === 1 || stage === 2) && <button disabled={disabled || stale || !gaps.length} onClick={() =>
          run("fill_gaps", pick("Generate only for uncovered points", "只为报告中的缺口补充生成用例"))}>
          {pick("Fill gaps", "补充生成")} · {gaps.length}</button>}
        {hasExcel && (stage === 0 || stage === 2) && <button disabled={disabled}
          onClick={() => run("reference_excel", pick("Draft new cases from Excel examples", "参考 Excel 中的用例生成新候选，保留原始示例"))}>
          {pick("From Excel", "Excel 参考生成")}</button>}
        {(stage === 0 || stage === 2 || stage === 3) && <button disabled={disabled || !selected}
          onClick={() => run("reference", pick("Generate new drafts from selected examples", "参考选中用例生成新的候选，保留原用例"))}>
          {pick("Use as reference", "参考生成")} · {selected}</button>}
        {(stage === 2 || stage === 3) && workspace.candidates.length > 0 && <>
          <button className="primary-action" disabled={disabled || !drafts} onClick={() => run("rewrite", pick("Refine selected drafts in place", "原位改写选中候选，明确操作和可验证的预期"))}>{pick("Rewrite", "改写所选")} · {drafts}</button>
          <button disabled={disabled || !drafts} onClick={() => run("regenerate", pick("Regenerate selected drafts in place", "按原需求重新生成选中候选的步骤，原位替换草稿"))}>{pick("Regenerate", "重新生成")}</button>
          <button onClick={() => open(4)}>{pick("Review", "核对入库")}</button>
        </>}
        {stage === 4 && workspace.candidates.length > 0 && <button disabled={disabled || !included} onClick={onCommit}>{pick("Confirm adoption", "确认入库")} · {included}</button>}
        {(stage === 4 || stage === 5) && !!flow.adopted?.length && <button disabled={disabled || pending}
          onClick={onPlaylist}>{pick("Create Playlist from last adoption", "用上次入库用例创建 Playlist")} · {flow.adopted.length}</button>}
        {stage === 5 && <Link href="/playlists">{pick("Manage Playlists", "管理 Playlist")} ↗</Link>}
        {playlist && (stage === 5 || stage === 6) && !pending && <>
          <input aria-label={pick("Task description", "任务描述")} placeholder={playlist.label} value={text} onChange={e => setText(e.target.value)} />
          <button disabled={disabled} onClick={() => onTask(playlist.resource_id, text.trim() || playlist.label)}>{pick("Preview task", "预览执行任务")}</button>
        </>}
      </div>
      {stage === 0 && !!flow.matches?.length && <details open><summary>{pick("Matches", "检索结果")} · {flow.matches.length}</summary>
        {flow.matches.map(row => <div key={row.ref}><span>{row.title}</span>
          <button disabled={disabled} onClick={() => onSelect([row])}>{pick("Select only", "只选此条")}</button></div>)}
        <button disabled={disabled} onClick={() => onSelect(flow.matches ?? [])}>{pick("Select these results", "选中以上结果")}</button></details>}
      {stage === 0 && flow.matches?.length === 0 && <small>{pick("No matches in scope", "当前范围内没有匹配用例")}</small>}
      {(stage === 1 || stage === 2) && stale && <small>{pick("Selection changed. Reanalyze coverage first.", "选择范围已变化，请先重新分析覆盖缺口。")}</small>}
      {stage === 1 && report && <details open><summary>{pick("Compared", "已比对")} {report.observed_count} {pick("cases", "条用例")}
        {report.partial_search && pick(" · Limited results", " · 检索结果不完整，结论仅适用于已读用例")}</summary>
        {report.points.map(point => <div key={point.id}><b data-status={point.status}>{names[point.status]}</b>
          <span>{point.point} · {point.reason}<small>{report.sources.filter(row => point.refs.includes(row.ref)).map(row => row.title).join(" / ")}</small></span></div>)}</details>}
      {stage === 2 && !gaps.length && !workspace.candidates.length && <small>{pick("Analyze gaps or select reference cases first.", "先分析缺口，或从列表选择用例作为参考。")}</small>}
      {stage === 3 && !drafts && <small>{pick("Select drafts in the list below.", "在列表勾选改写目标，可连续修改同一份候选。")}</small>}
      {stage === 3 && flow.last_edits?.map((item, index) => <small key={index}>{item.title} · v{item.version} · {item.changed_fields.map(k => pick(k, fields[k] ?? k)).join(" / ")}</small>)}
      {stage === 4 && (reviewRows.length ? <details open>
        <summary>{pick("Review selected versions before saving", "核对将要入库的版本与预期")}</summary>
        {reviewRows.map(({id, version, snapshot}) => <div key={id}>
          <span><strong>{snapshot.title}</strong> · v{version} · {snapshot.priority}
            {snapshot.preconditions.length > 0 && <small>{snapshot.preconditions.join(" / ")}</small>}
            {snapshot.steps.map((step, i) => <small key={i}>{i + 1}. {step.action} → {step.expected}</small>)}
          </span></div>)}
      </details> : <small>{flow.adopted?.map(row => row.title).join(" / ") ||
        pick("No drafts included", "暂无勾选入库的候选")}</small>)}
      {stage === 5 && !flow.adopted?.length && !playlist && <small>{pick("Choose official cases in the list, then create a Playlist.", "在列表勾选正式用例，点击创建 Playlist。")}</small>}
      {stage === 6 && !playlist && !task && <small>{pick("Create a Playlist first.", "先确认创建 Playlist，再预览执行任务。")}</small>}
      {events.length > 1 && <details className="flow-log">
        <summary>{pick("Activity", "操作记录")} · {events.length}</summary>
        {events.slice().reverse().map(event => {
          const kind = event.kind.replace(/^prepare_/, "");
          const action = stages.find(([, ...kinds]) => kinds.includes(kind))?.[0];
          const label = event.kind === "regenerate" ? pick("Regenerated", "重新生成") :
            event.kind === "reference" ? pick("From reference", "参考生成") :
            event.kind === "fill_gaps" ? pick("Filled gaps", "补充生成") : action;
          return <div key={event.at}><time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
            <span>{event.kind.startsWith("prepare_") && pick("Preview ", "预览")}{label} · {event.count}</span></div>;
        })}
      </details>}
    </>}
    {(playlist || task) && <div className="flow-receipts">
      {playlist && <a href={`/playlists/${encodeURIComponent(playlist.resource_id)}`}><ListChecks size={18} /><span>Playlist · {playlist.case_count}<strong>{playlist.label}</strong></span><ArrowUpRight size={15} /></a>}
      {task && <a href={`/executions/tasks/${encodeURIComponent(task.resource_id)}`}><ClipboardCheck size={18} /><span>{pick("Task created", "已创建任务")} · {task.case_count}<strong>{task.label}</strong></span><ArrowUpRight size={15} /></a>}
    </div>}
  </section>;
}
