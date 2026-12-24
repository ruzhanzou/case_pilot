import type { ExecutionRunSummaryDto, ExecutionStatusApi } from "./casepilot-api";

export type RunFilters = {
  status: "all" | "active" | "completed" | "aborted";
  participant: string;
  progress: "all" | "not_started" | "partial" | "finished";
  result: ExecutionStatusApi | "all";
};

export const emptyRunFilters: RunFilters = {
  status: "all", participant: "all", progress: "all", result: "all",
};

export function matchesExecutionSearch(
  run: ExecutionRunSummaryDto, query: string, filters: RunFilters = emptyRunFilters,
): boolean {
  if (filters.status !== "all" && run.status !== filters.status) return false;
  if (filters.participant !== "all" && !run.assignee_ids.includes(filters.participant)) return false;
  if (filters.result !== "all" && !run[`${filters.result}_count`]) return false;
  if (filters.progress !== "all") {
    const progress = run.not_run_count === run.total_count ? "not_started"
      : run.not_run_count > 0 ? "partial" : "finished";
    if (filters.progress !== progress) return false;
  }
  if (!query.trim()) return true;
  const terms = query.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text = [run.description, run.source_name, run.collection_name, run.creator_name,
    ...run.assignee_names, ...run.contributor_names].filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}
