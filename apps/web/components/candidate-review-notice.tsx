"use client";

import type { ConversationDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { aiReviewCandidates, candidateReviewGroups, revisionReviewNotes } from "@/lib/candidate-generation-review";
import { CandidateAIReview, type CandidateAIReviewProps } from "@/components/candidate-ai-review";
import { useI18n } from "@/lib/i18n";

/** Adoption notes keep their own scope, independent of the optional AI review. */
export function CandidateReviewNotice({ conversation, candidates, aiReview, expanded = false }: {
  expanded?: boolean;
  conversation: Pick<ConversationDto, "generation_reviews" | "messages">;
  candidates: WorkspaceCandidateDto[];
  aiReview?: CandidateAIReviewProps;
}) {
  const { pick } = useI18n();
  const groups = candidateReviewGroups(conversation, candidates);
  const targets = aiReview ? aiReviewCandidates(conversation, aiReview.candidates) : [];
  if (!groups.length && !targets.length) return null;
  const revisions = revisionReviewNotes(conversation, candidates);
  const noteCount = groups.reduce((count, group) => count + group.notes.length, 0)
    + revisions.reduce((count, revision) => count + revision.messages.length, 0);
  return <aside role="note" className="task-generation-notes" data-testid="candidate-review-notice">
    {groups.length > 0 && <details open={expanded || groups.some(group => group.notes.some(note => note.severity === "error"))}>
    <summary>{pick("Business content needs independent review", "请复核业务预期和覆盖范围")} · {targets.length > 0 && aiReview?.scope === "all"
      ? pick(`${candidates.length} selected`, `已勾选 ${candidates.length} 条`)
      : pick(`${candidates.length} candidates`, `${candidates.length} 条候选`)}
      {noteCount > 0 && pick(` · Review notes (${noteCount})`, ` · ${noteCount} 条待核对说明`)}</summary>
    <p>{pick("Accepting saves cases; it does not certify business expectations or coverage. Review the content and sources before accepting.", "采纳仅保存用例，不代表业务预期或覆盖已认证。请先审阅内容与原始依据。")}</p>
    {revisions.map(revision => <details key={revision.key} open>
      <summary>{pick("Current revision notes", "本轮修改待核对")} · {revision.messages.length}</summary>
      <p>{revision.edited.map(row => `${row.snapshot.title} · V${row.version}`).join("、")}</p>
      <ul>{revision.messages.map(message => <li key={message}>{message}</li>)}</ul>
    </details>)}
    {groups.map(group => <div key={group.key}>
      <p>{group.count} {pick("candidate(s)", "条候选")} · {group.status === "pending_manual"
        ? pick("Pending manual review", "待人工评审")
        : pick("Review status unavailable; treat as unreviewed", "缺少可核实的复核记录，按未评审内容处理")}</p>
      {group.notes.length > 0 && <details open>
        <summary>{pick("Notes recorded at generation", "生成时记录的说明")} · {group.notes.length}</summary>
        <p>{pick("Editing or accepting does not clear these notes or verify the edited case.", "编辑或采纳不会自动清除这些记录，也不代表编辑后的内容已获验证。")}</p>
        <ul>{group.notes.map((note, index) => <li key={`${note.code}:${index}`}>{note.severity === "error" && <strong>{pick("Recorded error", "记录的错误")} · </strong>}{note.objectId && <span>{pick("Linked item", "关联项")} {note.objectId} · </span>}{note.message}</li>)}</ul>
      </details>}
    </div>)}
    </details>}
    {aiReview && targets.length > 0 && <CandidateAIReview key={[aiReview.conversationId, ...targets.map(row => row.id)].join(":")} {...aiReview} candidates={targets} />}
  </aside>;
}
