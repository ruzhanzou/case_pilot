import assert from "node:assert/strict";
import test from "node:test";
import { matchesExecutionSearch, type RunFilters } from "../lib/execution-search";
import type { ExecutionRunSummaryDto } from "../lib/casepilot-api";

const run = {
  description: "登录 Smoke 回归", source_name: "支付 Playlist", collection_name: null,
  creator_name: "张三", assignee_names: ["李四"], contributor_names: ["王五"],
  assignee_ids: ["a"], status: "completed", total_count: 500, not_run_count: 1,
  passed_count: 496, failed_count: 1, blocked_count: 0, skipped_count: 2,
} as ExecutionRunSummaryDto;

test("task search matches partial Chinese, case-insensitive and normalized text", () => {
  for (const query of ["", "  ", "登录", "SMOK", "ＳＭＯＫＥ", "支付", "李四", "王五", "张三", "登录  playlist 李四"]) {
    assert.equal(matchesExecutionSearch(run, query), true, query);
  }
  assert.equal(matchesExecutionSearch(run, "登录 missing"), false);
  assert.equal(matchesExecutionSearch(run, "%"), false);
});

test("run filters intersect search, lifecycle, participant ID and presence of a result", () => {
  const filters: RunFilters = { status: "completed", participant: "a", progress: "partial", result: "failed" };
  assert.equal(matchesExecutionSearch(run, "登录", filters), true);
  assert.equal(matchesExecutionSearch(run, "注册", filters), false);
  assert.equal(matchesExecutionSearch(run, "", { ...filters, status: "active" }), false);
  assert.equal(matchesExecutionSearch(run, "", { ...filters, participant: "b" }), false);
  assert.equal(matchesExecutionSearch(run, "", { ...filters, result: "blocked" }), false);
  assert.equal(matchesExecutionSearch(run, "", { ...filters, result: "skipped" }), true);
});

test("execution progress is independent of run closure and uses exact counts", () => {
  const progressMatches = (total: number, remaining: number, progress: RunFilters["progress"]) =>
    matchesExecutionSearch({ ...run, total_count: total, not_run_count: remaining }, "", {
      status: "all", participant: "all", result: "all", progress,
    });
  assert.equal(progressMatches(500, 1, "finished"), false);
  assert.equal(progressMatches(500, 499, "not_started"), false);
  assert.equal(progressMatches(500, 500, "not_started"), true);
  assert.equal(progressMatches(500, 0, "finished"), true);
  assert.equal(progressMatches(500, 0, "partial"), false);
  assert.equal(progressMatches(0, 0, "finished"), false);
});
