import assert from "node:assert/strict";
import test from "node:test";
import { executionProgress, recordCounts, runCounts } from "../lib/execution-progress";

test("aggregate progress weights cases, including skipped and blocked results", () => {
  const totals = runCounts([
    { total_count: 4, not_run_count: 3, passed_count: 1, failed_count: 0, skipped_count: 0, blocked_count: 0 },
    { total_count: 3, not_run_count: 0, passed_count: 0, failed_count: 1, skipped_count: 1, blocked_count: 1 },
  ]);
  assert.deepEqual(totals, {
    total_count: 7, not_run_count: 3, passed_count: 1, failed_count: 1, skipped_count: 1, blocked_count: 1,
  });
  assert.deepEqual(recordCounts([
    { status: "not_run" }, { status: "passed" }, { status: "not_run" }, { status: "skipped" },
    { status: "blocked" }, { status: "failed" }, { status: "not_run" },
  ]), totals);
  assert.equal(executionProgress(totals).label, "57%");
  assert.equal(executionProgress(totals).done, 4);
});

test("only fully executed non-empty scopes show 100%, even near rounding boundaries", () => {
  assert.equal(executionProgress(runCounts([])).label, "0%");
  assert.equal(executionProgress(recordCounts([])).done, 0);
  const percent = (remaining: number) =>
    executionProgress({ total_count: 500, not_run_count: remaining }).label;
  assert.equal(percent(500), "0%");
  assert.equal(percent(499), "<1%");
  assert.equal(percent(1), ">99%");
  assert.equal(percent(0), "100%");
});
