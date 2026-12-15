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
