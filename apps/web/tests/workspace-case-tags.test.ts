import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationDto, TestCaseDto, WorkspaceCandidateDto } from "../lib/casepilot-api";
import { candidateStage, filterCaseTags, formalCaseStage, workspaceAdoptions } from "../lib/workspace-case-tags";

function draft(overrides: Partial<WorkspaceCandidateDto["snapshot"]> = {}) {
  return { status: "candidate", ref: "TC-1", generation_job_id: "batch", snapshot: { source_refs: [], ...overrides } } as WorkspaceCandidateDto;
}

test("Generate, Adopted and Reuse are exclusive and independent of inclusion", () => {
  const rows = ["candidate", "incorporated", "generating", "discarded", "archived", "excluded", "candidate"]
    .map((status, i) => ({ ...draft(), status, id: String(i), ref: i === 6 ? "upload-1" : "TC-" + i, included: true }));
  const reference = { ...draft({ reference_excel: true }), id: "excel", included: false };
  rows.push(reference);
  rows[1].snapshot.reference_excel = true;
  const { counts, matches } = filterCaseTags(rows, "reuse", candidateStage);
  assert.deepEqual(counts, { all: 8, generate: 1, adopted: 1, reuse: 1 });
  assert.deepEqual(matches, [reference]);
  assert.deepEqual(filterCaseTags(rows, "generate", candidateStage).matches, [rows[0]]);
  assert.deepEqual(filterCaseTags(rows, "adopted", candidateStage).matches, [rows[1]]);
  assert.deepEqual(filterCaseTags(rows, "all", candidateStage).matches, rows);
});

test("a reference must belong to this draft or the planning version it used", () => {
  const candidate = draft({ test_point_ids: ["P1"] });
  const conversation = {
    messages: [{ related_job_id: "batch", metadata: { brief_version: 1 } }],
    test_briefs: [1, 2].map(version => ({ version, content: { planning: {
      test_points: [{ id: "P1" }], reuse: { decisions: [{ point_id: "P1", action: version === 1 ? "modify" : "new" }] },
    } } })),
  } as unknown as ConversationDto;
  const reuse = conversation.test_briefs[0].content.planning!.reuse!;
  assert.equal(candidateStage(candidate, conversation), "reuse");
  reuse.decisions[0].action = "reuse";
  assert.equal(candidateStage(candidate, conversation), "reuse");
  reuse.user_choices = { P1: "new" };
  assert.equal(candidateStage(candidate, conversation), "generate");
  reuse.user_choices.P1 = "copy";
  assert.equal(candidateStage(candidate, conversation), "reuse");
  candidate.generation_job_id = "different-batch";
  assert.equal(candidateStage(candidate, conversation), "generate");
});

test("case examples, structured planning references and selected assets identify reuse", () => {
  const reference = { label: "复用 · Example", excerpt: '{"source_key":"asset:original","action":"reuse"}' };
  const candidate = draft({ source_refs: [reference] });
  assert.equal(candidateStage(candidate), "reuse");
  candidate.ref = "codex-1";
  assert.equal(candidateStage(candidate), "generate");
  candidate.snapshot.reference_cases = [{ ref: "asset:original", version: "r1", label: "Example" }];
  assert.equal(candidateStage(candidate), "reuse");
  const item = { source_refs: [reference] } as TestCaseDto;
  assert.equal(formalCaseStage(item, false), "reuse");
  assert.equal(formalCaseStage(item, true), "adopted");
  item.source_refs = [{ ...reference, label: "An uploaded requirement" }];
  assert.equal(formalCaseStage(item, false), undefined);
  assert.equal(formalCaseStage(item, false, { revision: "r1" }), "reuse");
  assert.equal(formalCaseStage(item, true, { revision: "r1" }), "adopted");
});

test("only a matching receipt and formal revision allow selecting an adopted snapshot", () => {
  const saved = { id: "asset", collection_ids: ["books", "shared"], current_revision_id: "r1" } as TestCaseDto;
  const workspace: NonNullable<Parameters<typeof workspaceAdoptions>[0]> = {
    collection_id: "books",
    messages: [{ role: "assistant", status: "completed", target_case_ids: ["asset"],
      metadata: { action: "candidates_committed", collection_id: "books",
        adopted: [{ candidate_id: "draft", case_id: "asset", revision_id: "r1", version: 2 }] } }],
  };
  const read = () => workspaceAdoptions(workspace, [saved]);
  assert.equal(read().byCandidate.get("draft")?.current, saved);
  saved.current_revision_id = "r2";
  assert.equal(read().caseIds.has("asset"), true);
  assert.equal(read().byCandidate.get("draft")?.current, undefined);
  workspace.collection_id = "shared";
  assert.equal(read().caseIds.size, 0);
  assert.equal(read().byCandidate.size, 0);
  workspace.messages[0].metadata = { action: "candidates_committed" };
  assert.equal(read().caseIds.size, 0);
  saved.collection_ids = ["shared"];
  assert.equal(read().caseIds.has("asset"), true);
  assert.equal(read().byCandidate.size, 0);
});
