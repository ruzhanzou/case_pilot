"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ChevronDown, Workflow, ArrowUpRight, ListChecks, ClipboardCheck } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { usePointScope, WorkspacePlanTree } from "@/components/workspace-plan-tree";
import type { ContextMode, ConversationDto, WorkbenchAction } from "@/lib/casepilot-api";

type Pin = { ref: string; version: string; title: string };
type Receipt = { resource_id: string; label: string; case_count: number };
type Point = { id: string; point: string; reason: string; refs: string[];
  status: "covered" | "partial" | "missing" | "unknown" };
type Flow = {
  events?: { kind: string; at: string; count: number }[];
  matches?: Pin[];
  preview_pending?: boolean;
  preview_plan?: { message_id: string; selection_version: number; points: string[]; topic?: string; point_features?: string[] };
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

export function currentPreviewPlan(flow: Flow | null) {
  if (!flow?.preview_plan) return undefined;
  const pending = flow.preview_pending ?? (flow.events?.findLast(event => event.kind !== "search")?.kind === "preview_points");
  return pending ? flow.preview_plan : undefined;
}

export function PreviewPointPlan({ plan, warning, disabled, onConfirm }: {
  plan: NonNullable<Flow["preview_plan"]>; warning: string; disabled: boolean; onConfirm: (numbers?: number[]) => void;
}) {
  const { pick } = useI18n();
  const label = pick("Test points", "测试点");
  const points = plan.points.map((label, index) => {
    const name = plan.point_features?.[index];
    return { key: String(index + 1), label, feature: name ? { key: name, name } : undefined };
  });
  const planId = `preview:${plan.message_id}:${plan.selection_version}`;
  const scope = usePointScope(planId, points.map(point => point.key), disabled || !!warning);
  const count = scope.selected.size;
  return <section className="workspace-test-plan coverage-plan" aria-label={label}>
    <header>
      <h3>{label} · {plan.points.length}</h3>
      <span>{pick("Chat suggestions · Verify product rules", "对话建议 · 产品规则待核实")}</span>
      <button type="button" disabled={scope.disabled || !count}
        onClick={() => onConfirm(count === points.length ? undefined : [...scope.selected].map(Number))}>
        {pick("Confirm and generate drafts", "确认并生成草稿")} · {count}
      </button>
    </header>
    {warning && <p role="status">{warning}</p>}
    {count < points.length && !warning && <p>{pick("Confirm once. Unselected points stay in the original chat only.",
      "本批只能确认一次，未选的测试点仅保留在原对话中。")}</p>}
    <WorkspacePlanTree key={planId} planId={planId} scope={scope} title={plan.topic || pick("Chat suggestions", "对话草案")} points={points} />
  </section>;
}

type Report = NonNullable<Flow["coverage"]>;

function useCoverage(report: Flow["coverage"], selectionVersion: number) {
  const { pick } = useI18n();
  const names = { covered: pick("Covered", "已覆盖"), partial: pick("Partial", "部分覆盖"),
    missing: pick("Missing", "缺失"), unknown: pick("Clarify", "待确认") };
  const count = report?.points.filter(p => p.status === "partial" || p.status === "missing").length ?? 0;
  const stale = report && report.selection_version !== selectionVersion;
  const warning = stale ? pick("Selection changed. Reanalyze coverage first.", "选择范围已变化，请先重新分析覆盖缺口。") : "";
  const instruction = pick("Generate only for uncovered points", "只为报告中的缺口补充生成用例");
  return { names, count, warning, instruction };
}

export function CoveragePlan({ report, selectionVersion, disabled, onGenerate }: {
  report: Report; selectionVersion: number; disabled: boolean; onGenerate: (instruction: string) => void;
}) {
  const { pick } = useI18n();
  const { names, count, warning, instruction } = useCoverage(report, selectionVersion);
  const label = pick("Test points", "测试点");
  return <section className="workspace-test-plan coverage-plan" aria-label={label}>
    <header>
      <h3>{label} · {report.points.length}</h3>
      <span>{pick(`Compared with ${report.observed_count} cases`, `已比对 ${report.observed_count} 条用例`)}</span>
      {count > 0 && <button type="button" disabled={disabled || !!warning} onClick={() => onGenerate(instruction)}>
        {pick("Confirm and generate drafts", "确认并生成草稿")} · {count}
      </button>}
    </header>
    {warning && <p role="status">{warning}</p>}
    {report.partial_search && <p>{pick("Limited results. Only the cases read were compared.", "检索结果不完整，结论仅适用于已读用例。")}</p>}
    <WorkspacePlanTree key={report.id} planId={"report:" + report.id} title={pick("Coverage", "覆盖分析")} grouping="status"
      points={report.points.map(point => ({
        key: point.id, label: point.point, detail: point.reason, status: point.status,
        feature: { key: point.status, name: names[point.status] },
        cases: (report.sources ?? []).filter(source => point.refs?.includes(source.ref)).map(source => ({
          key: source.ref, label: source.title, state: "source",
        })),
      }))} />
  </section>;
}

export function CodexWorkflow({ contextControl, readyMode, quickAction, requestedCaseCount, onCaseCount, expanded, onToggle, instructions, workspace, disabled, selected, included, onAction,
  onCommit, onPlaylist, onTask, pending, onList, onMatches, selectionVersion, hasExcel }: {
  contextControl?: ReactNode; readyMode?: ContextMode; hasExcel: boolean;
  quickAction?: "generate";
  requestedCaseCount?: number; onCaseCount?: (count?: number) => void;
  expanded: boolean; onToggle: () => void;
  instructions: string; workspace: ConversationDto; selectionVersion: number; disabled: boolean; selected: number; included: number;
  onAction: (action: WorkbenchAction, content: string) => void;
  onCommit: () => void; onPlaylist: () => void;
  onTask: (id: string, description: string) => void; pending: boolean; onList: () => void; onMatches: () => void;
}) {
  const { pick } = useI18n();
  const flow = workspaceFlow(workspace);
  const events = flow.events ?? [];
  const report = flow.coverage;
  const last = events.at(-1)?.kind;
  const { names, count, warning, instruction } = useCoverage(report, selectionVersion);
  const fields: Record<string, string> = { title: "标题", steps: "步骤", priority: "优先级",
    module: "模块", case_type: "类型", preconditions: "前置条件", tags: "标签" };
  // These are independent actions. Derive the active group from the last saved receipt.
  const groups = [
    { id: "draft", label: pick("Generate & find", "生成与找用例"), actions: ["search"] },
    { id: "coverage", label: pick("Coverage", "查缺口"), actions: ["coverage"] },
    { id: "review", label: pick("Review", "审阅"), actions: ["fill_gaps", "reference", "reference_excel", "generate", "rewrite", "regenerate"] },
    { id: "execute", label: pick("Execution", "执行"), actions: ["adopt", "playlist", "execute_task"] },
  ];
  const current = groups.find(group => group.actions.includes(last?.replace(/^prepare_/, "") ?? "")) ?? groups[0];
  const [tab, setTab] = useState("");
  const group = groups.find(item => item.id === tab) ?? current;
  const showCountPicker = expanded && group.id === "draft";
  const [confirming, setConfirming] = useState(false);
  const reviewRows = workspace.candidates.filter(row => row.included);
  const [text, setText] = useState("");
  const run = (action: WorkbenchAction, prompt: string) => {
    onAction(action, [prompt, instructions.trim()].filter(Boolean).join("\n"));
  };
  const playlist = flow.playlist;
  const task = flow.execute_task;
  const open = (id: string) => {
    setTab(id);
    setConfirming(false);
    if (id === "review") onList();
  };
  return <section className="codex-flow" aria-label={pick("Case workflow", "用例工作流")}>
    <div className="flow-heading">
      <button className="flow-toggle" type="button" aria-expanded={expanded} onClick={onToggle}>
        <Workflow size={16} />{pick("Case workflow", "用例工作流")}<ChevronDown size={14} />
      </button>
      {!expanded && quickAction === "generate" && <button type="button" className="flow-pack" disabled={disabled}
        onClick={() => run("generate", pick("Draft cases using the attached requirements", "依据附件和以下需求生成待审用例"))}>
        {pick("From files", "用附件生成")}
      </button>}
      {contextControl}
    </div>
    {expanded && <nav>{groups.map(item => <button key={item.id} type="button" aria-pressed={item === group}
      onClick={() => open(item.id)}>{item.label}</button>)}</nav>}
    {onCaseCount && (showCountPicker || requestedCaseCount !== undefined) && <div className="flow-draft-count">
      {showCountPicker ? <label>
        {pick("New drafts", "本次新增")}
        <select disabled={disabled} value={requestedCaseCount ?? ""}
          onChange={event => onCaseCount(event.target.value ? Number(event.target.value) : undefined)}>
          <option value="">{pick("Auto", "自动")}</option>
          {Array.from({ length: 20 }, (_, i) =>
            <option key={i} value={i + 1}>{pick(String(i + 1), `${i + 1} 条`)}</option>)}
        </select>
      </label> : <span>{pick(`Next workflow run · ${requestedCaseCount} new drafts`, `下次工作流生成 · 新增 ${requestedCaseCount} 条候选`)}</span>}
      {showCountPicker && <small>{pick("Drafts only", "仅生成候选")}</small>}
      {requestedCaseCount !== undefined && <button type="button" disabled={disabled} onClick={() => onCaseCount()}
        aria-label={pick("Clear new draft count", "清空本次新增数量")}>{pick("Clear", "清空")}</button>}
    </div>}
    {expanded && <>
      <div className="flow-controls">
        {group.id === "draft" && <button disabled={disabled || (!instructions.trim() && readyMode !== "requirement")}
          onClick={() => run("generate", pick("Draft cases for this requirement", "根据以下需求生成待审用例"))}>{readyMode === "requirement" && !instructions.trim() ? pick("Generate from Context", "按 Context 生成") : pick("From requirements", "需求生成")}</button>}
        {group.id === "draft" && <>
          <button disabled={disabled} onClick={() => run("search", pick("Find related existing cases", "查找相关的已有用例"))}>{pick("Search library", "检索已有用例")}</button>
          <button disabled={disabled} onClick={() => run("coverage", pick("Analyze coverage", "分析需求覆盖缺口"))}>{pick("Analyze coverage", "分析覆盖缺口")}</button>
        </>}
        {group.id === "coverage" && <button disabled={disabled} onClick={() => run("coverage", pick("Analyze coverage", "分析需求覆盖缺口"))}>
          {report ? pick("Reanalyze", "重新分析") : pick("Analyze coverage", "分析覆盖缺口")}</button>}
        {group.id === "coverage" && <button disabled={disabled || !!warning || !count} onClick={() => run("fill_gaps", instruction)}>
          {pick("Fill gaps", "补充生成")} · {count}</button>}
        {hasExcel && group.id === "draft" && <button disabled={disabled}
          onClick={() => run("reference_excel", pick("Draft new cases from Excel examples", "参考 Excel 中的用例生成新候选，保留原始示例"))}>
          {pick("From Excel", "Excel 参考生成")}</button>}
        {selected > 0 && (group.id === "draft" || group.id === "review") && <button disabled={disabled}
          onClick={() => run("reference", pick("Generate new drafts from selected examples", "参考选中用例生成新的候选，保留原用例"))}>
          {pick("Use as reference", "参考生成")} · {selected}</button>}
        {group.id === "review" && !confirming && workspace.candidates.length > 0 && <>
          <button onClick={() => { setConfirming(true); onList(); }}>{pick("Review", "核对入库")}</button>
        </>}
        {group.id === "review" && confirming && workspace.candidates.length > 0 && <button disabled={disabled || !included} onClick={onCommit}>{pick("Confirm adoption", "确认入库")} · {included}</button>}
        {group.id === "execute" && !!flow.adopted?.length && <button disabled={disabled || pending}
          onClick={onPlaylist}>{pick("Create Playlist from last adoption", "用上次入库用例创建 Playlist")} · {flow.adopted.length}</button>}
        {group.id === "execute" && <Link href="/playlists">{pick("Manage Playlists", "管理 Playlist")} ↗</Link>}
        {playlist && group.id === "execute" && !pending && <>
          <input aria-label={pick("Task description", "任务描述")} placeholder={playlist.label} value={text} onChange={e => setText(e.target.value)} />
          <button disabled={disabled} onClick={() => onTask(playlist.resource_id, text.trim() || playlist.label)}>{pick("Preview task", "预览执行任务")}</button>
        </>}
      </div>
      {group.id === "draft" && !!flow.matches?.length && <button type="button" onClick={onMatches}>
        {pick("View matches in workspace", "在工作区查看检索结果")} · {flow.matches.length}
      </button>}
      {group.id === "draft" && flow.matches?.length === 0 && <small>{pick("No matches in scope", "当前范围内没有匹配用例")}</small>}
      {group.id === "coverage" && warning && <small>{warning}</small>}
      {group.id === "coverage" && report && <details open><summary>{pick("Compared", "已比对")} {report.observed_count} {pick("cases", "条用例")}
        {report.partial_search && pick(" · Limited results", " · 检索结果不完整，结论仅适用于已读用例")}</summary>
        {report.points.map(point => <div key={point.id}><b data-status={point.status}>{names[point.status]}</b>
          <span>{point.point} · {point.reason}<small>{report.sources.filter(row => point.refs.includes(row.ref)).map(row => row.title).join(" / ")}</small></span></div>)}</details>}
      {group.id === "review" && !workspace.candidates.length && <small>{pick("Generate drafts first.", "生成候选后即可审阅。")}</small>}
      {group.id === "review" && !confirming && workspace.candidates.length > 0 && <small>{pick("Describe the draft and your changes in chat.", "直接在对话中说明要修改的候选和内容。")}</small>}
      {group.id === "review" && !confirming && flow.last_edits?.map((item, index) => <small key={index}>{item.title} · v{item.version} · {item.changed_fields.map(k => pick(k, fields[k] ?? k)).join(" / ")}</small>)}
      {group.id === "review" && confirming && (reviewRows.length ? <details open>
        <summary>{pick("Review selected versions before saving", "核对将要入库的版本与预期")}</summary>
        {reviewRows.map(({id, version, snapshot}) => <div key={id}>
          <span><strong>{snapshot.title}</strong> · v{version} · {snapshot.priority}
            {snapshot.preconditions.length > 0 && <small>{snapshot.preconditions.join(" / ")}</small>}
            {snapshot.steps.map((step, i) => <small key={i}>{i + 1}. {step.action} → {step.expected}</small>)}
          </span></div>)}
      </details> : <small>{flow.adopted?.map(row => row.title).join(" / ") ||
        pick("No drafts included", "暂无勾选入库的候选")}</small>)}
      {group.id === "execute" && !flow.adopted?.length && !playlist && <small>{pick("Choose official cases in the list, then create a Playlist.", "在列表勾选正式用例，点击创建 Playlist。")}</small>}
      {group.id === "execute" && !!flow.adopted?.length && !playlist && !task && <small>{pick("Create a Playlist first.", "先确认创建 Playlist，再预览执行任务。")}</small>}
      {events.length > 1 && <details className="flow-log">
        <summary>{pick("Activity", "操作记录")} · {events.length}</summary>
        {events.slice().reverse().map(event => {
          const kind = event.kind.replace(/^prepare_/, "");
          const action = groups.find(item => item.actions.includes(kind))?.label ?? kind;
          const label = event.kind === "preview_points" ? pick("Test points", "测试点") :
            event.kind === "regenerate" ? pick("Regenerated", "重新生成") :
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
