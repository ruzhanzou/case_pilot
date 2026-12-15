import type { CaseChangeSetDto, ConversationTarget } from "./casepilot-api";

/** Both chat and the result pane submit this exact review selection. */
export function reviewableChangeRefs(changeSet: CaseChangeSetDto): string[] {
  if (changeSet.status !== "ready") return [];
  return changeSet.items.filter(item => !["applied", "rejected"].includes(item.status) && item.quality?.passed !== false).map(item => item.ref);
}
export function selectedReviewFields(changeSet: CaseChangeSetDto, selection: Record<string, string[]>): Record<string, string[]> {
  const refs = new Set(reviewableChangeRefs(changeSet));
  return Object.fromEntries(changeSet.items.filter(item => refs.has(item.ref)).map(item => [item.ref,
    (selection[item.ref] ?? []).filter(field => item.field_diff.some(diff => diff.field === field)),
  ]));
}

/** A completed review can also contain rejected items. Only badge saved targets. */
export function appliedToTargets(changeSet: CaseChangeSetDto, targets: ConversationTarget[]): boolean {
  if (changeSet.status !== "applied" || !targets.length) return false;
  const saved = new Set(changeSet.items
    .filter(item => item.status === "applied" && item.operation !== "delete")
    .map(item => item.target_type === "formal" ? `formal:${item.test_case_id ?? item.ref}` : `candidate:${item.ref}`));
  return targets.every(({ kind, case_ids = [], candidate_refs = [] }) =>
    kind === "case" && case_ids.length + candidate_refs.length > 0 &&
    case_ids.every(id => saved.has(`formal:${id}`)) &&
    candidate_refs.every(ref => saved.has(`candidate:${ref}`)));
}
