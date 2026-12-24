"use client";

import { AlertTriangle, CheckCircle2, Circle, Search, SkipForward, XCircle } from "lucide-react";
import type { ExecutionRunSummaryDto, ExecutionStatusApi } from "@/lib/casepilot-api";
import { executionProgress, runCounts, type ExecutionCounts } from "@/lib/execution-progress";
import { emptyRunFilters, type RunFilters } from "@/lib/execution-search";
import { useI18n } from "@/lib/i18n";

export const executionOptions: {
  value: ExecutionStatusApi;
  en: string;
  zh: string;
  icon: typeof Circle;
}[] = [
  { value: "not_run", en: "Not run", zh: "未执行", icon: Circle },
  { value: "passed", en: "Passed", zh: "通过", icon: CheckCircle2 },
  { value: "failed", en: "Failed", zh: "不通过", icon: XCircle },
  { value: "skipped", en: "Skipped", zh: "跳过", icon: SkipForward },
  { value: "blocked", en: "Blocked", zh: "堵塞", icon: AlertTriangle },
];

type Result = RunFilters["result"];

export function ExecutionResults({ counts, selected, onSelect }: {
  counts: ExecutionCounts;
  selected?: Result;
  onSelect?: (status: Result) => void;
}) {
  const { pick } = useI18n();
  return (
    <div className="execution-results" role={onSelect ? "group" : undefined}
      aria-label={onSelect ? pick("Filter by execution status", "按执行状态筛选") : undefined}>
      {executionOptions.map(({ value, en, zh }) => {
        const content = <span key={value} className="execution-result-count" data-status={value}>
          <i aria-hidden="true" />{pick(en, zh)} <b>{counts[`${value}_count`]}</b>
        </span>;
        return onSelect ? (
          <button type="button" key={value} aria-pressed={selected === value}
            onClick={() => onSelect(selected === value ? "all" : value)}>
            {content}
          </button>
        ) : content;
      })}
    </div>
  );
}

export function ExecutionRunFilters({ runs, matches, labels, filters, onChange, query, onSearch }: {
  runs: ExecutionRunSummaryDto[];
  matches: ExecutionRunSummaryDto[];
  labels: Record<string, string>;
  filters: RunFilters;
  onChange: (filters: RunFilters) => void;
  query: string;
  onSearch: (query: string) => void;
}) {
  const { pick } = useI18n();
  const totals = runCounts(matches);
  const progress = executionProgress(totals);
  const participantCount = new Set(matches.flatMap(run => run.assignee_ids)).size;
  const participants = new Map<string, string>();
  for (const run of runs) {
    run.assignee_ids.forEach((id, index) => participants.set(id, run.assignee_names[index]));
  }
  const filtered = Boolean(query.trim()) || filters.status !== "all" || filters.participant !== "all"
    || filters.progress !== "all" || filters.result !== "all";
  return (
    <>
      <div className="execution-run-states" role="group" aria-label={pick("Filter by run status", "按任务状态筛选")}>
        {(["all", "active", "completed", "aborted"] as const).map(status => (
          <button type="button" key={status} aria-pressed={filters.status === status}
            onClick={() => onChange({ ...filters, status })}>
            {status === "all" ? pick("All runs", "全部任务") : labels[status]}
            <span>{status === "all" ? runs.length : runs.filter(run => run.status === status).length}</span>
          </button>
        ))}
      </div>
      <div className="execution-run-filters">
        <label className="execution-task-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" value={query} onChange={event => onSearch(event.target.value)}
            aria-label={pick("Search tasks", "搜索任务")}
            placeholder={pick("Search description, source, or member", "搜索任务描述、来源或成员")} />
        </label>
        <select aria-label={pick("Filter by participant", "按参与成员筛选")} value={filters.participant}
          onChange={event => onChange({ ...filters, participant: event.target.value })}>
          <option value="all">{pick("All participants", "全部参与成员")}</option>
          {Array.from(participants, ([id, name]) => <option key={id} value={id}>{name}</option>)}
          {filters.participant !== "all" && !participants.has(filters.participant) &&
            <option value={filters.participant}>{pick("Former participant", "原参与成员")}</option>}
        </select>
        <select aria-label={pick("Filter by progress", "按执行进度筛选")} value={filters.progress}
          onChange={event => onChange({ ...filters, progress: event.target.value as RunFilters["progress"] })}>
          <option value="all">{pick("All progress", "全部执行进度")}</option>
          <option value="not_started">{pick("Not started", "尚未执行")}</option>
          <option value="partial">{pick("Partially executed", "部分执行")}</option>
          <option value="finished">{pick("Fully executed", "全部已执行")}</option>
        </select>
        <select aria-label={pick("Filter by result", "按执行结果筛选")} value={filters.result}
          onChange={event => onChange({ ...filters, result: event.target.value as Result })}>
          <option value="all">{pick("All results", "全部执行结果")}</option>
          {executionOptions.map(({ value, en, zh }) => (
            <option key={value} value={value}>{pick(`Includes “${en}”`, `含「${zh}」`)}</option>
          ))}
        </select>
        <button type="button" className="management-button" disabled={!filtered && !query}
          onClick={() => { onSearch(""); onChange(emptyRunFilters); }}>
          {pick("Clear filters", "清空筛选")}
        </button>
      </div>
      <div className="execution-run-summary" role="group" aria-label={pick("Run progress summary", "任务进度汇总")}>
        <div role="status">
          <strong>{filtered ? pick("Filtered progress", "筛选范围进度") : pick("Overall progress", "整体进度")}</strong>
          <b>{progress.label}</b>
          <span>{pick(`${progress.done} / ${progress.total} executed`, `已执行 ${progress.done} / ${progress.total}`)}</span>
          <span>{pick(`${matches.length} of ${runs.length} runs · ${participantCount} participants`,
            `${matches.length} / ${runs.length} 个任务 · ${participantCount} 名参与成员`)}</span>
        </div>
        <span className="execution-progress__track" aria-hidden="true"><i style={{ width: `${progress.percent}%` }} /></span>
        <ExecutionResults counts={totals} />
      </div>
    </>
  );
}
