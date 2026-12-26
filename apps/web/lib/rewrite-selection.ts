import type { ConversationTarget } from './casepilot-api';

export type RewriteSelection = { key: string; label: string; target: ConversationTarget };

export function toggleRewriteSelection(current: RewriteSelection[], target: ConversationTarget, label: string, countLabel = (count: number) => `${count} cases`): RewriteSelection[] {
  const key = JSON.stringify(target);
  if (target.kind !== 'case') return current.some(item => item.key === key)
    ? current.filter(item => item.key !== key) : [...current, { key, label, target }];
  const cases = new Set(current.flatMap(item => item.target.kind === 'case' ? item.target.case_ids ?? [] : []));
  const refs = new Set(current.flatMap(item => item.target.kind === 'case' ? item.target.candidate_refs ?? [] : []));
  const remove = (target.case_ids ?? []).every(id => cases.has(id)) && (target.candidate_refs ?? []).every(ref => refs.has(ref));
  if (!remove) return [...current, { key, label, target }];
  return current.flatMap(item => item.target.kind !== 'case' ? [item] : filterCases(item,
    id => !target.case_ids?.includes(id), ref => !target.candidate_refs?.includes(ref), countLabel));
}

function filterCases(item: RewriteSelection, keepCase: (id: string) => boolean,
  keepRef: (ref: string) => boolean, countLabel: (count: number) => string): RewriteSelection[] {
  const next = { ...item.target,
    case_ids: (item.target.case_ids ?? []).filter(keepCase),
    candidate_refs: (item.target.candidate_refs ?? []).filter(keepRef),
  };
  const count = next.case_ids.length + next.candidate_refs.length;
  if (!count) return [];
  if (count === (item.target.case_ids?.length ?? 0) + (item.target.candidate_refs?.length ?? 0)) return [item];
  return [{ key: JSON.stringify(next), label: countLabel(count), target: next }];
}

// A failed save must neither add unacknowledged cases nor expand a pending rewrite.
export function intersectRewriteSelection(saved: RewriteSelection[], requested: RewriteSelection[],
  countLabel: (count: number) => string): RewriteSelection[] {
  return saved.flatMap(item => {
    if (item.target.kind !== 'case') return requested.some(other => other.key === item.key) ? [item] : [];
    const matching = requested.filter(other => other.target.kind === 'case' &&
      other.target.collection_id === item.target.collection_id);
    return filterCases(item,
      id => matching.some(other => other.target.case_ids?.includes(id)),
      ref => matching.some(other => other.target.candidate_refs?.includes(ref)), countLabel);
  });
}

export function matchesRewriteScope(targets: ConversationTarget[], scope: Record<string, unknown>): boolean {
  if (targets.some(target => target.kind !== 'case' || target.collection_id)) return false;
  const same = (actual: string[], expected: unknown) => {
    const ids = new Set(actual);
    const other = new Set(Array.isArray(expected) ? expected as string[] : []);
    return ids.size === other.size && [...ids].every(id => other.has(id));
  };
  return same(targets.flatMap(target => target.case_ids ?? []), scope.case_ids)
    && same(targets.flatMap(target => target.candidate_refs ?? []), scope.candidate_refs);
}

/** Saved labels are display fallbacks; current asset titles own the live label. */
export function rewriteSelectionLabel(selection: RewriteSelection,
  cases: { id: string; title: string }[], candidates: { id: string; ref: string; snapshot: { title: string } }[]): string {
  const { target, label } = selection;
  if (target.kind !== 'case' || target.collection_id) return label;
  const ids = target.case_ids ?? [], refs = target.candidate_refs ?? [];
  if (ids.length + refs.length !== 1) return label;
  const title = ids.length
    ? cases.find(item => item.id === ids[0])?.title ?? candidates.find(item => item.id === ids[0])?.snapshot.title
    : candidates.find(item => item.ref === refs[0])?.snapshot.title;
  return title ?? label;
}
