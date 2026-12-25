import assert from "node:assert/strict";
import test from "node:test";
import type { CaseChangeSetDto } from "../lib/casepilot-api";
import { appliedToTargets, needsReviewDecision, reviewableChangeRefs, selectedReviewDecision, selectedReviewFields } from "../lib/workbench-review";
const change: CaseChangeSetDto = { id: "proposal", conversation_id: "chat", generation_job_id: null, instruction: "Change title only", scope: "selected", status: "ready", created_at: "", applied_at: null, items: [
  { ref: "a", target_type: "formal", base_revision_id: "r1", base_snapshot: { title: "Old" }, proposed_snapshot: { title: "New" }, field_diff: [{ field: "title", before: "Old", after: "New" }], reason: "Requested", status: "ready" },
  { ref: "b", target_type: "formal", base_snapshot: {}, proposed_snapshot: {}, field_diff: [], reason: "Incomplete", status: "ready", quality: { passed: false } },
  { ref: "c", target_type: "formal", base_snapshot: {}, proposed_snapshot: {}, field_diff: [], reason: "Already saved", status: "applied" },
] };
test("only a failed comparison needs a decision when there are no changed fields", () => {
  const unchanged = { ...change.items[0], ref: "unchanged", field_diff: [] };
  assert.equal(needsReviewDecision(unchanged), false);
  assert.equal(needsReviewDecision(change.items[1]), true);
  assert.deepEqual(reviewableChangeRefs({ ...change, items: [...change.items, unchanged] }), ["a"]);
});
test("review selection uses exact eligible proposal fields", () => {
  assert.deepEqual(reviewableChangeRefs(change), ["a"]);
  assert.deepEqual(selectedReviewFields(change, { a: ["title", "steps"], b: ["title"], outside: ["title"] }), { a: ["title"] });
  assert.equal(change.items[0].base_revision_id, "r1");
});
test("empty selections have no fields and are omitted from the bulk review scope", () => {
  assert.deepEqual(selectedReviewFields(change, {}), { a: [] });
  assert.deepEqual(selectedReviewDecision(change, { a: [], b: ["title"] }), { fields: {}, refs: [] });
  const more = { ...change, items: [...change.items, { ...change.items[0], ref: "d" }] };
  assert.deepEqual(selectedReviewDecision(more, { a: [], d: ["title", "steps"] }),
    { fields: { d: ["title"] }, refs: ["d"] });
});
test("a scoped review applies only checked current fields and never widens an empty scope", () => {
  const changed = { ...change, items: [
    ...change.items,
    { ...change.items[0], ref: "d", field_diff: [...change.items[0].field_diff, { field: "priority", before: "P1", after: "P0" }] },
  ] };
  const selection = { a: ["title"], b: ["title"], c: ["title"], d: ["priority", "obsolete"] };
  assert.deepEqual(selectedReviewDecision(changed, selection, ["d"]),
    { fields: { d: ["priority"] }, refs: ["d"] });
  assert.deepEqual(selectedReviewDecision(changed, selection, ["b", "c", "d", "missing"]),
    { fields: { d: ["priority"] }, refs: ["d"] });
  assert.deepEqual(selectedReviewDecision(changed, selection, []), { fields: {}, refs: [] });
  assert.deepEqual(selectedReviewDecision(changed, { ...selection, d: [] }, ["d"]), { fields: {}, refs: [] });
});
test("historical, failed and conflicted proposal states cannot be submitted", () => {
  for (const status of ["applied", "rejected", "generating", "failed", "superseded", "conflict"] as const) {
    assert.deepEqual(reviewableChangeRefs({ ...change, status }), []);
    assert.deepEqual(selectedReviewFields({ ...change, status }, { a: ["title"] }), {});
  }
});

test("review badges follow only applied targets after the review closes", () => {
  const items = [
    { ...change.items[0], status: "applied", test_case_id: "saved" },
    { ...change.items[1], status: "rejected", test_case_id: "discarded" },
    { ...change.items[2], target_type: "candidate" as const },
  ];
  const result = { ...change, items, status: "applied" as const };
  const selected = { kind: "case" as const, case_ids: ["saved"] };
  assert.equal(appliedToTargets(result, [selected]), true);
  assert.equal(appliedToTargets(result, [{ kind: "case", candidate_refs: ["c"] }]), true);
  assert.equal(appliedToTargets(result, [{ kind: "case", case_ids: ["c"] }]), false);
  assert.equal(appliedToTargets(result, [{ kind: "case", case_ids: ["saved", "discarded"] }]), false);
  assert.equal(appliedToTargets(result, [{ kind: "case", case_ids: ["other"] }]), false);
  assert.equal(appliedToTargets(result, [{ kind: "module", module: "All" }]), false);
  assert.equal(appliedToTargets(result, []), false);
  assert.equal(appliedToTargets({ ...result, status: "ready" }, [selected]), false);
  assert.equal(appliedToTargets({ ...result, status: "rejected" }, [selected]), false);
  assert.equal(appliedToTargets({ ...result, items: [{ ...items[0], operation: "delete" }] }, [selected]), false);
});
