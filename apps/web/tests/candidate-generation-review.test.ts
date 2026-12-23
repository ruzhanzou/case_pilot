import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CandidateReviewNotice } from "../components/candidate-review-notice";
import { I18nProvider } from "../lib/i18n";
import { aiReviewCandidates, candidateReviewGroups } from "../lib/candidate-generation-review";
import type { ConversationDto, WorkspaceCandidateDto } from "../lib/casepilot-api";

const candidates = [
  { id: "candidate", generation_job_id: "job", snapshot: { generation_review: { status: "certified" } } },
] as unknown as WorkspaceCandidateDto[];
const conversation = {
  messages: [],
  generation_reviews: { job: {
    authority: "server_generation_job", generation_job_id: "job", status: "pending_manual",
    independent_quality_verified: false, structural_passed: true, grounding_status: "unverified",
    issues: [{ code: "planning_source_unverified", message: "Unverified <script>source</script>", severity: "warning", object_id: "point" }],
  } },
} as unknown as ConversationDto;

test("optional AI review requires a supported generation and a current candidate, independently of adoption", () => {
  const review = { ...conversation.generation_reviews!.job, ai_review_available: true };
  const current = { ...candidates[0], status: "candidate", included: false };
  const available = { generation_reviews: { job: review } };
  assert.deepEqual(aiReviewCandidates(available, [
    ...["generating", "incorporated", "archived", "discarded"].map(status => ({ ...current, status })),
    { ...current, generation_job_id: null }, { ...current, generation_job_id: "codex" }, current,
  ]), [current]);
  assert.deepEqual(aiReviewCandidates(conversation, [current]), []);
  assert.deepEqual(aiReviewCandidates({ generation_reviews: { job: { ...review, generation_job_id: "different" } } }, [current]), []);
});

test("server generation notes remain unverified even if a candidate claims certification", () => {
  const groups = candidateReviewGroups(conversation, candidates);
  assert.equal(groups[0].status, "pending_manual");
  assert.match(groups[0].notes[0].message, /Unverified/);
  const html = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(CandidateReviewNotice, { conversation, candidates })));
  assert.match(html, /Business content needs independent review/);
  assert.match(html, /does not certify business expectations or coverage/);
  assert.match(html, /Pending manual review/);
  assert.match(html, /&lt;script&gt;source&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("legacy useful notes survive without becoming a quality certificate", () => {
  const legacy = { ...conversation, generation_reviews: undefined, messages: [
    { related_job_id: "job", metadata: { generation_quality_issues: [{ message: "Prior warning" }] } },
    { related_job_id: "other", metadata: { generation_quality_issues: [{ message: "Other job" }] } },
  ] } as unknown as ConversationDto;
  const group = candidateReviewGroups(legacy, candidates)[0];
  assert.equal(group.status, "not_assessed");
  assert.deepEqual(group.notes, [{ code: "unknown", message: "Prior warning" }]);
  const forged = { ...conversation, generation_reviews: { job: {
    ...conversation.generation_reviews!.job, independent_quality_verified: true,
  } } } as unknown as ConversationDto;
  assert.equal(candidateReviewGroups(forged, candidates)[0].status, "not_assessed");
});

test("notes follow exact job identity and group multiple candidates without duplication", () => {
  const changed = { ...conversation, generation_reviews: { job: {
    ...conversation.generation_reviews!.job, generation_job_id: "foreign",
  } } } as ConversationDto;
  assert.equal(candidateReviewGroups(changed, candidates)[0].status, "not_assessed");
  const grouped = candidateReviewGroups(conversation, [...candidates, ...candidates]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].count, 2);
  assert.equal(grouped[0].notes.length, 1);
});

test("new not-assessed records do not hide legacy notes; exact duplicates merge", () => {
  const value = { ...conversation, generation_reviews: { job: {
    ...conversation.generation_reviews!.job, status: "not_assessed", issues: [],
  } }, messages: [{ related_job_id: "job", metadata: { generation_quality_issues: [
    { code: "old", message: "Still useful", object_id: "p1" },
    { code: "old", message: "Still useful", object_id: "p1" },
    { code: "old", message: "Still useful", object_id: "p2" },
  ] } }] } as unknown as ConversationDto;
  const groups = candidateReviewGroups(value, candidates);
  assert.equal(groups[0].status, "not_assessed");
  assert.equal(groups[0].notes.length, 2);
  assert.deepEqual(groups[0].notes.map(item => item.objectId), ["p1", "p2"]);
});

test("conversation inline adoption also presents unverified notes before its action", async () => {
  const { ConversationCandidates } = await import("../components/conversation-candidates");
  const item = { ...candidates[0], id: "c", version: 1, snapshot: {
    id: "c", title: "Review this case", module: "Synthetic", priority: "P1",
    preconditions: [], steps: [],
  } } as unknown as WorkspaceCandidateDto;
  const html = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(ConversationCandidates, { conversation, candidates: [item], busy: false,
      onCommit: () => {}, onInspect: () => {} })));
  assert.match(html, /does not certify business expectations or coverage/);
  assert.ok(html.indexOf("candidate-review-notice") < html.indexOf("Accept these 1 candidates"));
});

test("historical errors cannot be weakened by an otherwise equal current warning", () => {
  const value = { ...conversation, messages: [{ related_job_id: "job", metadata: {
    generation_quality_issues: [{ ...conversation.generation_reviews!.job.issues[0], severity: "error" }],
  } }] } as unknown as ConversationDto;
  const group = candidateReviewGroups(value, candidates)[0];
  assert.equal(group.notes.length, 1);
  assert.equal(group.notes[0].severity, "error");
  const malformed = { ...value, generation_reviews: { job: {
    ...value.generation_reviews!.job, issues: value.generation_reviews!.job.issues.map(note => ({ ...note, severity: "constructor" })),
  } } } as ConversationDto;
  assert.equal(candidateReviewGroups(malformed, candidates)[0].notes[0].severity, "error");
});

test("Codex notes belong to the generating batch and never certify an edited draft", () => {
  const work = {
    type: "generation", batch_id: "job", review_notes: ["Check boundaries"],
    phase_review: { findings: ["Check boundaries", "Review expected text"] },
  };
  const history = { messages: [
    { role: "user", metadata: { codex_work: { ...work, review_notes: ["User input"] } } },
    { role: "assistant", metadata: { codex_work: { ...work, batch_id: "other", review_notes: ["Wrong batch"] } } },
    { role: "assistant", metadata: { codex_work: work } },
  ] } as unknown as ConversationDto;
  const [group] = candidateReviewGroups(history, candidates);
  assert.equal(group.status, "not_assessed");
  assert.deepEqual(group.notes.map(note => note.message), ["Check boundaries", "Review expected text"]);
});


test("revision notes follow the exact saved versions alongside generation notes", () => {
  const draft = { ...candidates[0], version: 2, snapshot: { ...candidates[0].snapshot, title: "锁定规则" } };
  const receipt = (id: string, version: number, note: string) => ({
    id: note, role: "assistant", status: "completed", metadata: { codex_work: {
      type: "generation", mode: "rewrite", edits: [{ id, version }], review_notes: [note, note],
    } },
  });
  const history = { ...conversation, messages: [
    receipt(draft.id, 1, "旧版说明"), receipt("other", 2, "其他候选"), receipt(draft.id, 2, "核对时间阈值"),
  ] } as unknown as ConversationDto;
  const html = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(CandidateReviewNotice, { conversation: history, candidates: [draft], expanded: true })));
  assert.match(html, /Unverified/);
  assert.match(html, /锁定规则 · V2/);
  assert.equal(html.split("核对时间阈值").length, 2);
  assert.doesNotMatch(html, /旧版说明|其他候选/);
});
