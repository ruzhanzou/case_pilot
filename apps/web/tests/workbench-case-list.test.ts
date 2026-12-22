import test from "node:test";
import assert from "node:assert/strict";
import { extensionSelection } from "../extensions/scope";
import type { TestCaseDto } from "../lib/casepilot-api";
import type { WorkbenchSelection } from "../lib/workbench-selection";
import { filterWorkbenchCases, workbenchPlaylistCases } from "../lib/workbench-case-list";

const cases = [
  { id: "a", case_key: "VA-10", collection_ids: ["voice"], current_revision_id: "r1", title: "外部音箱回放",
    priority: "P0", module: "Voice AI", case_type: "功能", tags: ["control"] },
  { id: "b", case_key: "VA-11", collection_ids: ["voice"], current_revision_id: "r2", title: "现场对照",
    priority: "P1", module: "Voice AI", case_type: "功能", tags: [] },
] as TestCaseDto[];
const selection: WorkbenchSelection = {
  schema_version: 1, version: 3, active_collection_id: "voice", targets: [{ kind: "case", case_ids: ["b", "a"] }],
  items: [
    { ref: "asset:b", kind: "asset", version: "r2", label: "现场对照", case_id: "b" },
    { ref: "asset:a", kind: "asset", version: "r1", label: "外部音箱回放", case_id: "a" },
  ],
};

test("searches mixed case identifiers, tags and CJK text without mutating case order", () => {
  assert.deepEqual(filterWorkbenchCases(cases, "ＶＡ-１０ 回放 CONTROL", ""), [cases[0]]);
  assert.deepEqual(filterWorkbenchCases(cases, "voice", "P1"), [cases[1]]);
  assert.deepEqual(filterWorkbenchCases(cases, "not found", ""), []);
  assert.deepEqual(cases.map(item => item.id), ["a", "b"]);
});

test("playlist reads acknowledged versions in selection order, never partial or mixed candidates", () => {
  assert.deepEqual(workbenchPlaylistCases(selection, "voice", cases), [cases[1], cases[0]]);
  assert.deepEqual(workbenchPlaylistCases(selection, "other", cases), []);
  assert.deepEqual(workbenchPlaylistCases(selection, "voice", [{ ...cases[0], current_revision_id: "r3" }, cases[1]]), []);
  assert.deepEqual(workbenchPlaylistCases(selection, "voice", [cases[0]]), []);
  const mixed = { ...selection, items: [...selection.items, { ref: "candidate:x", kind: "candidate", version: "1", label: "Draft" }] };
  assert.deepEqual(workbenchPlaylistCases(mixed, "voice", cases), []);
});

test("extension actions only receive the complete confirmed selection in server order", () => {
  const scope = (state: WorkbenchSelection, pending = false, collection = "voice") =>
    extensionSelection(state, workbenchPlaylistCases(state, collection, cases), collection, pending);
  const unavailable = { selectionPending: false, selectionVersion: null, selectedCaseIds: [] };
  assert.deepEqual(scope(selection), {
    selectionPending: false, selectionVersion: 3, selectedCaseIds: ["b", "a"],
  });
  assert.deepEqual(extensionSelection(selection, cases, "voice", false), unavailable);
  assert.deepEqual(scope(selection, true), { ...unavailable, selectionPending: true });
  assert.deepEqual(scope(selection, false, "other"), unavailable);
  assert.deepEqual(scope({ ...selection, items: [selection.items[0], { ...selection.items[1], version: "stale" }] }), unavailable);
  assert.deepEqual(scope({ ...selection, items: [selection.items[0], { ...selection.items[1], kind: "candidate" }] }), unavailable);
  assert.deepEqual(scope({ ...selection, version: 4, items: [], targets: [] }), {
    ...unavailable, selectionVersion: 4,
  });
});

test("case conditions combine with search and priority while preserving the order of matches", () => {
  const rows: TestCaseDto[] = cases.map((row, index) => ({
    ...row,
    preconditions: ["设备就绪"],
    steps: [{ id: "step", action: "开始播放", expected: index ? "静音" : "正常播放" }],
  }));
  const conditions = [
    { id: 1, field: "expected", operator: "contains", value: "播放" },
    { id: 2, field: "tags", operator: "equals", value: "ＣＯＮＴＲＯＬ" },
    { id: 3, field: "action", operator: "not_contains", value: "暂停" },
    { id: 4, field: "preconditions", operator: "equals", value: "设备就绪" },
    { id: 5, field: "title", operator: "not_equals", value: "  " },
  ] as const;
  assert.deepEqual(filterWorkbenchCases(rows, "voice", "", { conditions: [...conditions], mode: "and" }), [rows[0]]);
  assert.deepEqual(filterWorkbenchCases(rows, "", "P1", { conditions: [...conditions], mode: "and" }), []);
  assert.deepEqual(filterWorkbenchCases(rows, "", "P1", { conditions: [...conditions], mode: "or" }), [rows[1]]);
  assert.deepEqual(filterWorkbenchCases(rows, "", "", { conditions: [conditions[4]], mode: "or" }), rows);
});

test("draft searches use the visible number independently of hidden batch IDs", () => {
  const rows = cases.map((row, i) => ({ ...row, case_key: `codex-batch-2-${i}` }));
  const numbers = new Map([["a", 2], ["b", 20]]);
  for (const search of ["候选 2", "Draft 2", "候选２"]) {
    assert.deepEqual(filterWorkbenchCases(rows, search, "", undefined, undefined, numbers), [rows[0]]);
  }
  assert.deepEqual(filterWorkbenchCases(rows, "", "", {
    conditions: [{ id: 1, field: "case_key", operator: "equals", value: "候选 20" }], mode: "and",
  }, undefined, numbers), [rows[1]]);
});
