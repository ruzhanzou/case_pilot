"use client";

import { ReferenceSnapshot } from "@/components/reference-snapshot";
import type { CaseChangeSetDto } from "@/lib/casepilot-api";
import { reviewableChangeRefs, selectedReviewFields } from "@/lib/workbench-review";
import { useI18n } from "@/lib/i18n";

/** Exact current proposal, not a natural-language approval or inferred scope. */
export function ConversationReview({ changeSet, selection, busy, onApply, onInspect }: {
  changeSet: CaseChangeSetDto; selection: Record<string, string[]>; busy: boolean;
  onApply: () => Promise<void>; onInspect: () => void;
}) {
  const { pick } = useI18n();
  const fields = selectedReviewFields(changeSet, selection);
  const refs = reviewableChangeRefs(changeSet);
  const selected = Object.entries(fields).filter(([, values]) => values.length);
  if (!refs.length) return null;
  return <details className="conversation-review">
    <summary>{pick("Review this proposal in chat", "在对话中审阅这版变更")} · {selected.length}/{refs.length}</summary>
    <p>{changeSet.instruction}</p>
    <ReferenceSnapshot binding={changeSet.reference_binding} />
    <small>{pick("Only checked fields are saved. Cases with no fields selected stay pending.", "与结果面板共享勾选状态。只保存勾选字段，整条未勾选的用例保留待审。")}</small>
    <div className="conversation-review__items">{changeSet.items.filter(item => refs.includes(item.ref)).map(item => <details key={item.ref}>
      <summary>{String(item.base_snapshot.case_key ?? item.proposed_snapshot.case_key ?? "")} · {String(item.proposed_snapshot.title ?? item.base_snapshot.title ?? item.ref)} · V{item.proposal_version ?? 1}</summary>
      {item.field_diff.filter(diff => fields[item.ref]?.includes(diff.field)).map(diff => <div key={diff.field} className="conversation-review__diff"><strong>{diff.field}</strong><del>{typeof diff.before === "string" ? diff.before : JSON.stringify(diff.before)}</del><ins>{typeof diff.after === "string" ? diff.after : JSON.stringify(diff.after)}</ins></div>)}
      {!fields[item.ref]?.length && <p>{pick("This case will stay pending.", "本条未勾选，保留待审。")}</p>}
    </details>)}</div>
    <div className="conversation-review__actions"><button type="button" onClick={onInspect}>{pick("Adjust field selection", "调整字段选择")}</button><button type="button" disabled={busy || !selected.length} onClick={() => void onApply()}>{pick(`Confirm these ${selected.length} review decisions`, `确认这 ${selected.length} 条审阅决定`)}</button></div>
  </details>;
}
