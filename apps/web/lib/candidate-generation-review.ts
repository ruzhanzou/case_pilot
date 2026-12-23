import type { ConversationDto, WorkspaceCandidateDto } from "./casepilot-api";
import { codexGeneration } from "./candidate-planning";

type ReviewNote = { code: string; message: string; objectId?: string; severity?: string };
export type CandidateReviewGroup = {
  key: string;
  count: number;
  status: "pending_manual" | "not_assessed";
  notes: ReviewNote[];
};

function generationReview(conversation: Pick<ConversationDto, "generation_reviews">, jobId: string | null) {
  const review = jobId ? conversation.generation_reviews?.[jobId] : undefined;
  return review?.authority === "server_generation_job"
    && review.generation_job_id === jobId
    && review.independent_quality_verified === false
    && ["pending_manual", "not_assessed"].includes(review.status)
    && Array.isArray(review.issues) ? review : undefined;
}

export function aiReviewCandidates(conversation: Pick<ConversationDto, "generation_reviews">, candidates: WorkspaceCandidateDto[]) {
  return candidates.filter(candidate => candidate.status === "candidate"
    && generationReview(conversation, candidate.generation_job_id)?.ai_review_available === true);
}

/** Generation diagnostics do not certify the current candidate or its coverage. */
export function candidateReviewGroups(
  conversation: Pick<ConversationDto, "generation_reviews" | "messages">,
  candidates: WorkspaceCandidateDto[],
): CandidateReviewGroup[] {
  const groups = new Map<string, CandidateReviewGroup>();
  for (const candidate of candidates) {
    const jobId = candidate.generation_job_id;
    const key = jobId ?? "manual";
    if (groups.has(key)) {
      groups.get(key)!.count += 1;
      continue;
    }
    const review = generationReview(conversation, jobId);
    const notes: ReviewNote[] = [];
    if (review) {
      for (const issue of review.issues) {
        if (typeof issue?.message === "string") notes.push({ code: issue.code, message: issue.message, severity: issue.severity, ...(issue.object_id ? { objectId: issue.object_id } : {}) });
      }
    }
    if (jobId) {
      const work = codexGeneration(conversation.messages, jobId);
      for (const list of [work?.review_notes, work?.phase_review?.findings]) {
        if (!Array.isArray(list)) continue;
        for (const message of list) {
          if (typeof message === "string" && message.trim()) notes.push({ code: "codex_review", message });
        }
      }
      // Old API messages retain useful notes, but never gain verified status.
      for (const message of conversation.messages.filter(item => item.related_job_id === jobId)) {
        const issues = message.metadata.generation_quality_issues;
        if (!Array.isArray(issues)) continue;
        for (const issue of issues) {
          if (issue && typeof issue === "object" && "message" in issue && typeof issue.message === "string") {
            notes.push({ code: "code" in issue && typeof issue.code === "string" ? issue.code : "unknown", message: issue.message, ...("severity" in issue && typeof issue.severity === "string" ? { severity: issue.severity } : {}), ...("object_id" in issue && typeof issue.object_id === "string" ? { objectId: issue.object_id } : {}) });
          }
        }
      }
    }
    const merged = new Map<string, ReviewNote>();
    const rank = new Map<string, number>([["error", 3], ["warning", 2], ["unknown", 1], ["info", 0]]);
    for (const note of notes) {
      const identity = JSON.stringify([note.code, note.objectId, note.message]);
      const prior = merged.get(identity);
      if (!prior || (rank.get(note.severity ?? "unknown") ?? 1) > (rank.get(prior.severity ?? "unknown") ?? 1)) merged.set(identity, note);
    }
    groups.set(key, { key, count: 1, status: review?.status ?? "not_assessed", notes: [...merged.values()] });
  }
  return [...groups.values()];
}


/** A revision receipt describes only the saved versions named in its edits. */
export function revisionReviewNotes(conversation: Pick<ConversationDto, "messages">, candidates: WorkspaceCandidateDto[]) {
  const current = new Map(candidates.map(row => [row.id, row]));
  const notes = [];
  for (const message of conversation.messages) {
    const work = message.metadata.codex_work as {
      type?: string; mode?: string; edits?: { id: string; version: number }[]; review_notes?: string[];
    } | undefined;
    if (message.role !== "assistant" || message.status !== "completed" || work?.type !== "generation" ||
        !["rewrite", "regenerate"].includes(work.mode ?? "") || !Array.isArray(work.edits) || !Array.isArray(work.review_notes)) continue;
    const edited = work.edits.flatMap(edit => {
      const row = current.get(edit?.id);
      return row && row.version === edit.version ? [row] : [];
    });
    const messages = [...new Set(work.review_notes.filter(note => typeof note === "string" && note.trim()))];
    if (messages.length && edited.length) notes.push({ key: message.id, edited, messages });
  }
  return notes;
}
