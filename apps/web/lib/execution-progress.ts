import type { ExecutionRecordDto, ExecutionRunSummaryDto, ExecutionStatusApi } from "./casepilot-api";

export type ExecutionCounts = Pick<ExecutionRunSummaryDto, "total_count" | `${ExecutionStatusApi}_count`>;
const emptyCounts: ExecutionCounts = {
  total_count: 0, not_run_count: 0, passed_count: 0, failed_count: 0, skipped_count: 0, blocked_count: 0,
};

export function runCounts(runs: ExecutionCounts[]) {
  const counts = { ...emptyCounts };
  for (const key of Object.keys(counts) as (keyof ExecutionCounts)[]) {
    for (const run of runs) counts[key] += run[key];
  }
  return counts;
}

export function recordCounts(records: Pick<ExecutionRecordDto, "status">[]) {
  const counts = { ...emptyCounts, total_count: records.length };
  for (const record of records) counts[`${record.status}_count`]++;
  return counts;
}

export function executionProgress({ total_count: total, not_run_count }: Pick<ExecutionCounts, "total_count" | "not_run_count">) {
  const done = total - not_run_count;
  const percent = total ? (done / total) * 100 : 0;
  const label = percent > 0 && percent < 1 ? "<1%"
    : percent > 99 && percent < 100 ? ">99%" : `${Math.round(percent)}%`;
  return { done, total, percent, label };
}
