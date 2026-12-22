import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessageDto, WorkspaceCandidateDto } from "../lib/casepilot-api";
import { adoptionReceipt } from "../lib/candidate-adoption";

const request = { conversationId: "thread", collectionId: "library", versions: { first: 2, second: 1 } };
const first = { candidate_id: "first", version: 2, case_id: "saved-a", revision_id: "v2" };
const second = { candidate_id: "second", version: 1, case_id: "saved-b", revision_id: "v1" };
const receipt = (adopted = [second, first]): ConversationMessageDto => ({
  id: "message", content: "", intent: "CASE_GENERATE", intent_confidence: 1,
  related_job_id: null, citations: [], created_at: "",
  role: "assistant", status: "completed", target_case_ids: adopted.map(row => row.case_id),
  metadata: { action: "candidates_committed", collection_id: "library", adopted },
});
const snapshot = { id: "thread", collection_id: "library", messages: [receipt()], candidates: [] };

test("reconcile one exact approval by draft IDs and versions regardless of response order", () => {
  assert.equal(adoptionReceipt(request, snapshot), snapshot.messages[0]);
  assert.equal(adoptionReceipt(request, { ...snapshot, id: "other" }), undefined);
  assert.equal(adoptionReceipt(request, { ...snapshot, collection_id: "other" }), undefined);
  assert.equal(adoptionReceipt(request, { ...snapshot, candidates: [{ id: "second" } as WorkspaceCandidateDto] }), undefined);
});

test("never combine partial receipts, or accept stale, unrelated or incomplete evidence", () => {
  const wrongCollection = receipt();
  wrongCollection.metadata.collection_id = "other";
  for (const messages of [
    [], [receipt([first]), receipt([second])], [wrongCollection],
    [receipt([first, first])], [receipt([first, { ...second, version: 3 }])],
    [receipt([first, { ...second, revision_id: "" }])], [{ ...receipt(), target_case_ids: ["wrong", "saved-a"] }],
    [{ ...receipt(), role: "user" as const }], [{ ...receipt(), status: "failed" as const }],
  ]) assert.equal(adoptionReceipt(request, { ...snapshot, messages }), undefined);
});
