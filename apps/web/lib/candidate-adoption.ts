import type { ConversationDto, ConversationMessageDto } from "./casepilot-api";

export const maxCandidateAdoption = 2000;

export function candidateCommitPayload(rows: { id: string; version: number }[]) {
  return {
    candidate_ids: rows.map(row => row.id),
    candidate_versions: Object.fromEntries(rows.map(row => [row.id, row.version])),
  };
}

export type CandidateAdoption = {
  conversationId: string;
  collectionId: string;
  versions: Record<string, number>;
};

/** Never expand an incomplete historical receipt to the whole collection. */
export function adoptedCases(message: ConversationMessageDto, collectionId: string) {
  const { action, collection_id, adopted } = message.metadata;
  if (message.role !== "assistant" || message.status !== "completed" || action !== "candidates_committed" ||
      collection_id !== collectionId || !Array.isArray(adopted) || !adopted.length ||
      adopted.length !== message.target_case_ids?.length) return [];
  const rows: { id: string; title: string; current_revision_id: string; candidateId: string; version: number }[] = [];
  const seen = new Set<string>();
  for (const [index, row] of adopted.entries()) {
    if (!row || typeof row.case_id !== "string" || !row.case_id || row.case_id !== message.target_case_ids[index] ||
        seen.has(row.case_id) || typeof row.revision_id !== "string" || !row.revision_id ||
        typeof row.candidate_id !== "string" || !row.candidate_id || !Number.isInteger(row.version)) return [];
    seen.add(row.case_id);
    rows.push({ id: row.case_id, current_revision_id: row.revision_id, title: typeof row.title === "string" ? row.title : row.case_id,
      candidateId: row.candidate_id, version: row.version });
  }
  return rows;
}

/** A receipt for a subset, another version or a different collection is not proof
 * that this approval succeeded. Never infer success from disappearing drafts. */
export function adoptionReceipt(
  request: CandidateAdoption,
  current: Pick<ConversationDto, "id" | "collection_id" | "messages" | "candidates">,
) {
  const ids = Object.keys(request.versions);
  if (!ids.length || current.id !== request.conversationId || current.collection_id !== request.collectionId ||
      current.candidates.some(item => Object.hasOwn(request.versions, item.id))) return;
  return current.messages.findLast(message => {
    const rows = adoptedCases(message, request.collectionId);
    const remaining = new Set(ids);
    return rows.length === ids.length && rows.every(row =>
      remaining.delete(row.candidateId) && row.version === request.versions[row.candidateId]);
  });
}
