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

// The API treats a submitted ref with zero fields as an explicit rejection.
// A bulk save must therefore omit unchecked cases entirely.
export function selectedReviewDecision(changeSet: CaseChangeSetDto, selection: Record<string, string[]>) {
  const fields = Object.fromEntries(Object.entries(selectedReviewFields(changeSet, selection))
    .filter(([, values]) => values.length > 0));
  return { fields, refs: Object.keys(fields) };
}

const selectionKey = (change: CaseChangeSetDto) => `casepilot.review.v1:${change.conversation_id}:${change.id}`;
type ReviewSelection = Record<string, string[]>;

export function rememberReviewSelection(change: CaseChangeSetDto, selection: ReviewSelection) {
  try {
    // Store only the chosen field names and revision identifiers, never case content.
    const rows = Object.fromEntries(change.items.map(item => [item.ref, {
      version: item.proposal_version ?? 1,
      base: item.base_revision_id ?? item.base_version,
      fields: selection[item.ref] ?? [],
    }]));
    sessionStorage.setItem(selectionKey(change), JSON.stringify(rows));
  } catch { /* The in-memory selection still works when tab storage is unavailable. */ }
}

export function restoreReviewSelection(change: CaseChangeSetDto): ReviewSelection {
  let stored: Record<string, { version: number; base?: string | number; fields: string[] }> | null = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(selectionKey(change)) ?? "null");
  } catch { /* Ignore unreadable tab storage. */ }
  return Object.fromEntries(change.items.map(item => {
    const row = stored?.[item.ref];
    const saved = row?.version === (item.proposal_version ?? 1) &&
      row?.base === (item.base_revision_id ?? item.base_version) && Array.isArray(row?.fields);
    const eligible = !["applied", "rejected"].includes(item.status) && item.quality?.passed !== false;
    const fields = eligible ? item.field_diff.map(diff => diff.field) : [];
    return [item.ref, saved ? fields.filter(field => row.fields.includes(field)) : fields];
  }));
}
