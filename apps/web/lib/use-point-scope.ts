"use client";

import { useState } from "react";
import type { ConversationDto, WorkspaceTestBriefDto } from "./casepilot-api";
import { briefPointKey } from "./candidate-planning";
import { canGeneratePoint } from "./planning-consumption";

// Keep a partial selection on tab changes and reloads. Only opaque keys from
// this immutable plan are stored, never titles, case bodies or AI selections.
function readScope(planId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(planId) ?? "null");
    if (Array.isArray(saved)) return new Set<string>(saved);
  } catch { /* Private browsing can disable session storage. */ }
  return null;
}

export function usePointScope(planId: string, keys: string[], disabled: boolean, defaults?: string[]) {
  const storageKey = "casepilot.planScope.v1:" + planId;
  const [state, setState] = useState(() => ({ storageKey, checked: readScope(storageKey) }));
  if (state.storageKey !== storageKey) setState({ storageKey, checked: readScope(storageKey) });
  const preferred = state.checked ?? (defaults ? new Set(defaults) : null);
  const selected = new Set(keys.filter(key => !preferred || preferred.has(key)));
  function update(next: Set<string>) {
    if (disabled) return;
    setState({ storageKey, checked: next });
    try {
      if (!defaults && next.size === keys.length) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch { /* The selection still applies to the mounted plan. */ }
  }
  return { eligible: new Set(keys), selected, explicit: state.checked !== null, update, disabled };
}

export type PointScope = ReturnType<typeof usePointScope>;

/** All native confirmation controls resolve the same immutable brief and IDs.
 * Unplanned legacy briefs omit the field. An explicit empty scope cannot submit. */
export function useBriefPointScope(workspace: ConversationDto | null | undefined, brief: WorkspaceTestBriefDto | null, disabled: boolean) {
  const scopeId = [workspace?.id, workspace?.collection_id, brief?.id, brief?.version].join(":");
  const planning = brief?.content.planning;
  const points = planning?.test_points;
  const key = (id: string) => briefPointKey(brief!.version, id);
  const eligible = points?.filter(point => canGeneratePoint(planning!, point)) ?? [];
  const pointScope = usePointScope(scopeId, eligible.map(point => key(point.id)), disabled);
  const selectedPointIds = points && eligible.filter(point => pointScope.selected.has(key(point.id))).map(point => point.id);
  return {
    scopeId, pointScope, selectedPointIds,
    emptyScope: selectedPointIds?.length === 0,
    scopeCount: selectedPointIds && selectedPointIds.length !== points?.length ? ` · ${selectedPointIds.length}` : "",
    selectPoints: (ids: string[]) => pointScope.update(new Set(ids.map(key))),
  };
}
