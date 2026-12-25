import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationDto, TestCaseDto, WorkspaceCandidateDto } from "../lib/casepilot-api";
import {
  candidateOrigin, candidateReviewInfo, candidateStage, filterCaseTags, formalCaseOrigin, formalCaseStage, workspaceAdoptions,
} from "../lib/workspace-case-tags";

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

test("source filters distinguish generated, example, Excel and imported drafts across adoption", () => {
  const example = draft({ reference_cases: [{ ref: "asset:saved", version: "r1", label: "LIB-01" }] });
  const rows = [draft(), example, draft({ reference_excel: true }), { ...draft(), ref: "upload-3" }];
  for (const status of ["candidate", "incorporated"]) {
    assert.deepEqual(rows.map(row => candidateReviewInfo({ ...row, status }).source),
      ["generate", "examples", "excel", "import"]);
  }
  assert.equal(candidateReviewInfo({ ...example, status: "incorporated" }).stage, "adopted");
  assert.equal(candidateReviewInfo({ ...example, status: "generating" }).source, undefined);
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
  assert.equal(candidateOrigin({ ...candidate, status: "incorporated" }, conversation), "adapted");
  reuse.decisions[0].action = "reuse";
  assert.equal(candidateStage(candidate, conversation), "reuse");
  assert.equal(candidateOrigin(candidate, conversation), "reuse");
  reuse.user_choices = { P1: "new" };
  assert.equal(candidateStage(candidate, conversation), "generate");
  reuse.user_choices.P1 = "copy";
  assert.equal(candidateStage(candidate, conversation), "reuse");
  candidate.generation_job_id = "different-batch";
  assert.equal(candidateStage(candidate, conversation), "generate");
});

test("adoption retains the draft origin without changing filter counts", () => {
  const rows = [
    { ...draft(), ref: "codex-1", version: 3 },
    { ...draft({ reference_excel: true }), ref: "codex-2" },
    { ...draft({ reference_cases: [{ ref: "asset:original", version: "r1", label: "Example" }] }), ref: "codex-3" },
    { ...draft(), ref: "upload-1" },
  ].map(row => ({ ...row, status: "incorporated" }));
  assert.deepEqual(rows.map(row => candidateOrigin(row)), ["generate", "reuse", "reuse", "import"]);
  assert.deepEqual(filterCaseTags(rows, "adopted", candidateStage).counts,
    { all: 4, generate: 0, adopted: 4, reuse: 0 });
});

test("older adopted Codex drafts use only their own generation batch as a fallback", () => {
  const candidate = { ...draft(), id: "draft", ref: "codex-1", status: "incorporated" };
  const batch = { type: "generation", batch_id: "batch", mode: "reference", candidate_ids: ["draft"] };
  const conversation = { messages: [
    { role: "assistant", metadata: { codex_work: { ...batch, batch_id: "another" } } },
    { role: "user", metadata: { codex_work: { ...batch } } },
    { role: "assistant", metadata: { codex_work: batch } },
  ] } as unknown as ConversationDto;
  assert.equal(candidateOrigin(candidate, conversation), "reuse");
  batch.mode = "reference_excel";
  assert.equal(candidateOrigin(candidate, conversation), "reuse");
  assert.equal(candidateOrigin({ ...candidate, id: "unrelated" }, conversation), "generate");
  assert.equal(candidateOrigin({ ...candidate, generation_job_id: "missing" }, conversation), "generate");
  batch.mode = "generate";
  assert.equal(candidateOrigin(candidate, conversation), "generate");
});

test("only verified planning references identify adaptations without draft history", () => {
  const ref = { label: "修改参考 · Example", excerpt: '{"source_key":"asset:original","action":"modify"}' };
  const item = { current_revision_id: "r1", source_refs: [ref] } as TestCaseDto;
  assert.equal(formalCaseOrigin(item), "adapted");
  assert.equal(formalCaseStage(item, false), "reuse");
  assert.equal(formalCaseStage(item, true), "adopted");
  const candidate = draft({ source_refs: [ref] });
  assert.equal(candidateOrigin(candidate), "adapted");
  assert.equal(candidateOrigin({ ...candidate, ref: "codex-1" }), "generate");
  item.source_refs = [{ ...ref, label: "Requirements" }, { ...ref, excerpt: "{" }];
  assert.equal(formalCaseOrigin(item), undefined);
  assert.equal(formalCaseOrigin(item, { revision: "r1" }), "reuse");
  assert.equal(formalCaseOrigin(item, { revision: "r2" }), undefined);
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
  const candidate = { ...draft(), id: "draft", version: 2, status: "incorporated" };
  const workspace: NonNullable<Parameters<typeof workspaceAdoptions>[0]> = {
    collection_id: "books",
    candidate_history: [candidate],
    messages: [{ role: "assistant", status: "completed", target_case_ids: ["asset"],
      metadata: { action: "candidates_committed", collection_id: "books",
        adopted: [{ candidate_id: "draft", case_id: "asset", revision_id: "r1", version: 2 }] } }],
  };
  const read = () => workspaceAdoptions(workspace, [saved]);
  assert.equal(read().byCandidate.get("draft")?.current, saved);
  assert.equal(read().adoptedDrafts.get("asset"), candidate);
  for (const overrides of [{ id: "another" }, { status: "candidate" }, { version: 3 }]) {
    workspace.candidate_history = [{ ...candidate, ...overrides }];
    assert.equal(read().adoptedDrafts.size, 0);
  }
  workspace.candidate_history = [candidate];
  saved.current_revision_id = "r2";
  assert.equal(read().caseIds.has("asset"), true);
  assert.equal(read().byCandidate.get("draft")?.current, undefined);
  assert.equal(read().adoptedDrafts.size, 0);
  saved.current_revision_id = "r1";
  workspace.collection_id = "shared";
  assert.equal(read().caseIds.size, 0);
  assert.equal(read().byCandidate.size, 0);
  assert.equal(read().adoptedDrafts.size, 0);
  workspace.messages[0].metadata = { action: "candidates_committed" };
  assert.equal(read().caseIds.size, 0);
  saved.collection_ids = ["shared"];
  assert.equal(read().caseIds.has("asset"), true);
  assert.equal(read().byCandidate.size, 0);
  assert.equal(read().adoptedDrafts.size, 0);
});

test("a verified base distinguishes exact reuse from adaptation before and after adoption", () => {
  for (const [action, source] of [["modify", "adapted"], ["reuse", "reuse"]] as const) {
    const candidate = { ...draft({ reference_cases: [{ ref: "asset:one", version: "v1", label: "Base", action }] }), ref: "codex-1" };
    assert.deepEqual(candidateReviewInfo(candidate), { stage: "reuse", origin: source, source });
    assert.deepEqual(candidateReviewInfo({ ...candidate, status: "incorporated" }), { stage: "adopted", origin: source, source });
  }
});

test("individual Excel decisions survive adoption without relabelling template-only history", () => {
  for (const [action, source, stage] of [["new", "generate", "generate"], ["reuse", "reuse", "reuse"], ["modify", "adapted", "reuse"]] as const) {
    const row = { ...draft({ excel_action: action, reference_excel: action !== "new" }), ref: "codex-mixed" };
    assert.deepEqual(candidateReviewInfo(row), { stage, source, origin: source });
    assert.deepEqual(candidateReviewInfo({ ...row, status: "incorporated" }), { stage: "adopted", source, origin: source });
  }
  assert.equal(candidateReviewInfo(draft({ reference_excel: true })).source, "excel");
});
