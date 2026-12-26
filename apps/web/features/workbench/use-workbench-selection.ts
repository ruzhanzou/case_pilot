"use client";

import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { type ConversationDto, type ConversationTarget, getConversation, updateWorkbenchSelection } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { intersectRewriteSelection, toggleRewriteSelection } from "@/lib/rewrite-selection";
import { canonicalSelection, createSelectionQueue, legacySelectionTargets } from "@/lib/workbench-selection";
import type { WorkspaceWriter } from "./workspace-types";

type SelectionEdit = { id: string } & (
  { targets: ConversationTarget[] } | { sources: { ref: string; version: string }[] }
);

type SelectionOptions = WorkspaceWriter & {
  spaceId: string;
  conversationId?: string;
  selectedCollectionId: string;
  loading: boolean;
  transitioning: boolean;
};

export function useWorkbenchSelection({
  workspace, setWorkspace, refreshNavigation, setError, spaceId, conversationId, selectedCollectionId, loading, transitioning,
}: SelectionOptions) {
  const { pick } = useI18n();
  const [selectedTargets, setSelectedTargets] = useState<
    { key: string; label: string; target: ConversationTarget }[]
  >([]);
  const acknowledgedSelection = canonicalSelection(workspace?.context.workbench_selection);
  const [selectionSync] = useState(() => createSelectionQueue(
    (version: number, { id, ...selection }: SelectionEdit) => updateWorkbenchSelection(id, {
      base_version: version, action: "replace", ...selection,
    }), result => canonicalSelection(result.context.workbench_selection)?.version ?? 0,
  ));
  const acknowledgedVersion = useSyncExternalStore(
    selectionSync.subscribe, selectionSync.acknowledgedVersion,
    selectionSync.acknowledgedVersion,
  );
  const selectionPending = acknowledgedVersion === null ||
    acknowledgedVersion !== (acknowledgedSelection?.version ?? 0) ||
    loading || !workspace || workspace.collection_id !== selectedCollectionId ||
    workspace.space_id !== spaceId || Boolean(conversationId && workspace.id !== conversationId) ||
    transitioning;

  useLayoutEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) setSelectedTargets([]); });
    return () => {
      active = false;
      selectionSync.resetScope();
    };
  }, [selectionSync, spaceId, conversationId, selectedCollectionId]);

  const restoreCanonicalTargets = useCallback((result: ConversationDto) => {
    const canonical = canonicalSelection(result.context.workbench_selection);
    if (!canonical) return;
    const targets = canonical.targets.map(target => ({ target, key: JSON.stringify(target),
      label: canonical.items.filter(item => target.case_ids?.includes(item.case_id ?? "") || target.candidate_refs?.includes(item.candidate_ref ?? "")).map(item => item.label).join(" · ") || target.module || pick("Selected cases", "已选用例"),
    }));
    setSelectedTargets(targets);
  }, [pick]);

  const restoreSelection = useCallback((result: ConversationDto, recovering = false) => {
    if (!selectionSync.pending) {
      const canonical = canonicalSelection(result.context.workbench_selection);
      if (!canonical || canonical.version >= selectionSync.version) {
        selectionSync.rebase(canonical?.version ?? 0);
        if (canonical) restoreCanonicalTargets(result);
        else {
          const normalizedTargets = legacySelectionTargets(result.context, pick("Selected cases", "已选用例")).map(item => ({
            ...item,
            label: item.target.kind === "case" && /^\d+ cases$/.test(item.label)
              ? pick(item.label, `${item.label.split(" ")[0]} 条用例`) : item.label,
          }));
          const pendingRewrite = recovering && result.operation_plan?.operations.some(operation =>
            operation.status === "awaiting_target" && operation.payload.modification_confirmation);
          setSelectedTargets(local => pendingRewrite
            ? intersectRewriteSelection(normalizedTargets, local, count => pick(`${count} cases`, `${count} 条用例`))
            : normalizedTargets);
        }
      }
    }
  }, [selectionSync, restoreCanonicalTargets, pick]);

  // Selection is committed by the PATCH, even if the operation using it later fails.
  const submitTargetSelection = useCallback(async (edit: SelectionEdit) => {
    const { id } = edit;
    const navigation = refreshNavigation.current;
    const currentScope = () => navigation.active && navigation === refreshNavigation.current;
    try {
      const result = await selectionSync.submit(edit);
      if (!currentScope() || selectionSync.pending) return null;
      setWorkspace(current => current?.id === id ? { ...current, context: {
        ...current.context, workbench_selection: result.context.workbench_selection,
      } } : current);
      restoreCanonicalTargets(result);
      return result;
    } catch (caught) {
      if (!currentScope()) return null;
      setError(caught instanceof Error ? caught.message : pick("Selection changed. Review the latest selection.", "选择范围已变化，请检查最新范围。"));
      const current = await getConversation(id).catch(() => null);
      const saved = canonicalSelection(current?.context.workbench_selection);
      if (currentScope() && current && !selectionSync.pending && (saved?.version ?? 0) >= selectionSync.version) {
        restoreSelection(current, true);
        setWorkspace(previous => previous?.id === id ? { ...previous, context: {
          ...previous.context, workbench_selection: current.context.workbench_selection,
          selected_targets: current.context.selected_targets,
        } } : previous);
      }
      throw caught;
    }
  }, [refreshNavigation, restoreCanonicalTargets, restoreSelection, pick, selectionSync, setError, setWorkspace]);
  const persistTargetSelection = useCallback((next: typeof selectedTargets) => {
    if (!workspace) return;
    void submitTargetSelection({ id: workspace.id, targets: next.map(item => item.target) })
      .catch(() => { /* The failed edit has already been reported and reconciled. */ });
  }, [workspace, submitTargetSelection]);

  const ensureTargetSelectionSaved = async () => { await selectionSync.wait(); };

  const clearTargetSelection = () => {
    setSelectedTargets([]);
    persistTargetSelection([]);
  };

  const toggleTarget = useCallback(
    (target: ConversationTarget, label: string) => {
      const next = toggleRewriteSelection(selectedTargets, target, label,
        count => pick(`${count} cases`, `${count} 条用例`));
      setSelectedTargets(next);
      persistTargetSelection(next);
    },
    [selectedTargets, persistTargetSelection, pick],
  );

  const selectTarget = useCallback(
    (target: ConversationTarget, label: string) => {
      const next = [{ key: JSON.stringify(target), label, target }];
      setSelectedTargets(next);
      persistTargetSelection(next);
    },
    [persistTargetSelection],
  );

  return {
    selectedTargets, setSelectedTargets, acknowledgedSelection, selectionPending, selectionSync,
    restoreSelection, submitTargetSelection, ensureTargetSelectionSaved, clearTargetSelection, toggleTarget, selectTarget,
  };
}
