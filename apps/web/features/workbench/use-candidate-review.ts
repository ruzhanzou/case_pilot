"use client";

import { useCallback, useEffect, useState } from "react";
import { canSaveCandidate } from "@/components/candidate-editor-fields";
import { adoptionReceipt, maxCandidateAdoption, type CandidateAdoption } from "@/lib/candidate-adoption";
import {
  CandidateConflict, commitWorkspaceCandidates, setWorkspaceDraftInclusion, updateWorkspaceCandidate, updateWorkspaceState,
  type ConversationDto, type TestCaseDto, type WorkspaceCandidateDto,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import type { RefreshWorkspace, WorkspaceWriter } from "./workspace-types";

export function candidateToCase(candidate: WorkspaceCandidateDto, fallbackSource: string): TestCaseDto {
  const snapshot = candidate.snapshot;
  return {
    id: candidate.id,
    case_key: candidate.ref,
    collection_ids: [],
    current_revision_id: `candidate-${candidate.id}-v${candidate.version}`,
    revision_number: candidate.version,
    title: snapshot.title,
    module: snapshot.module,
    priority: snapshot.priority,
    case_type: snapshot.case_type,
    tags: snapshot.tags,
    preconditions: snapshot.preconditions,
    steps: snapshot.steps.map((step, index) => ({
      id: `candidate-${candidate.id}-step-${index}`,
      action: step.action,
      expected: step.expected,
    })),
    source: snapshot.source_refs[0]?.label ?? fallbackSource,
    source_refs: snapshot.source_refs,
    created_at: candidate.updated_at,
  };
}

type ReviewOptions = WorkspaceWriter & {
  conversationRunning: boolean;
  candidateHasUnsavedChanges: boolean;
  refreshWorkspace: RefreshWorkspace;
  ensureTargetSelectionSaved: () => Promise<void>;
  resetTargets: () => void;
  onCasesChanged: () => Promise<void>;
  onAdopted: (workspace: ConversationDto | null) => void;
  onSaved: (id: string) => void;
  setSelectedCaseId: (id: string) => void;
  setNotice: (text: string) => void;
  setBusy: (busy: boolean) => void;
  continueTaskQueue: (current: ConversationDto | null) => Promise<ConversationDto | null>;
};

export function useCandidateReview({
  workspace, setWorkspace, refreshNavigation, setError, conversationRunning, candidateHasUnsavedChanges,
  refreshWorkspace, ensureTargetSelectionSaved, resetTargets, onCasesChanged, onAdopted, onSaved,
  setSelectedCaseId, setNotice, setBusy, continueTaskQueue,
}: ReviewOptions) {
  const { pick } = useI18n();
  const candidates = workspace?.candidates ?? [];
  const [adoptionCheck, setAdoptionCheck] = useState<{
    request: CandidateAdoption; status: "checking" | "unknown" | "verified";
  } | null>(null);
  const currentCheck = adoptionCheck && adoptionCheck.request.conversationId === workspace?.id &&
    adoptionCheck.request.collectionId === workspace?.collection_id ? adoptionCheck : null;
  const adoptionPending = Boolean(currentCheck && currentCheck.status !== "verified");
  const [candidateSaving, setCandidateSaving] = useState(false);
  const [candidateSaveMessage, setCandidateSaveMessage] = useState("");
  useEffect(() => {
    if (!candidateHasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [candidateHasUnsavedChanges]);

  const setCandidateInclusion = async (
    target: WorkspaceCandidateDto | WorkspaceCandidateDto[],
    included: boolean,
  ) => {
    if (!workspace || conversationRunning || candidateSaving || adoptionPending) return;
    const rows = Array.isArray(target) ? target : [target];
    if (!rows.length || (Array.isArray(target) && !workspace.collection_id)) return;
    const versions = new Map(rows.map(row => [row.id, row.version]));
    const navigation = refreshNavigation.current;
    const updateSelection = (value: boolean) => {
      const apply = (row: WorkspaceCandidateDto) =>
        row.status === "candidate" && versions.get(row.id) === row.version ? { ...row, included: value } : row;
      setWorkspace(current => current?.id === workspace.id && current.collection_id === workspace.collection_id ? {
        ...current,
        candidates: current.candidates.map(apply),
        candidate_history: current.candidate_history?.map(apply),
      } : current);
    };
    setBusy(true);
    setError("");
    try {
      if (Array.isArray(target)) {
        await setWorkspaceDraftInclusion(workspace.id, workspace.collection_id!, target, included);
        if (navigation.active) updateSelection(included);
      } else {
        updateSelection(included);
        await updateWorkspaceCandidate(target.id, { baseVersion: target.version, included });
      }
    } catch (caught) {
      if (!navigation.active) return;
      if (!Array.isArray(target)) updateSelection(target.included);
      setError(caught instanceof Error ? caught.message : pick("Failed to save candidate status", "候选状态保存失败"));
    } finally {
      if (navigation.active) setBusy(false);
    }
  };

  const persistCandidate = async (draft: WorkspaceCandidateDto) => {
    if (!canSaveCandidate(draft)) {
      throw new Error(pick("Add a title, an action and a checkpoint.", "请填写标题、至少一项操作和一项校验点。"));
    }
    const navigation = refreshNavigation.current;
    setCandidateSaving(true);
    setCandidateSaveMessage("");
    try {
      const saved = await updateWorkspaceCandidate(draft.id, {
        baseVersion: draft.version,
        snapshot: draft.snapshot as unknown as Record<string, unknown>,
      });
      if (!navigation.active) return;
      const replace = (row: WorkspaceCandidateDto) => row.id === saved.id && row.version <= saved.version ? saved : row;
      setWorkspace(current => current && {
        ...current, candidates: current.candidates.map(replace),
        candidate_history: current.candidate_history?.map(replace),
      });
      onSaved(saved.id);
      setCandidateSaveMessage(pick("Changes saved", "修改已保存"));
      // Refresh selection versions after a successful save. A failed read
      // must not turn a successful PATCH into a second write on retry.
      await refreshWorkspace().catch(() => {
        if (navigation.active) setNotice(pick("Saved. Refresh to sync the latest selection.", "已保存，请刷新以同步最新选区。"));
      });
      if (navigation.active) setSelectedCaseId(saved.id);
    } finally {
      if (navigation.active) setCandidateSaving(false);
    }
  };

  const checkAdoption = useCallback(async (request: CandidateAdoption, cause?: unknown) => {
    const navigation = refreshNavigation.current;
    setAdoptionCheck({ request, status: "checking" });
    setError("");
    // This path only reads. The server may have committed just before the
    // connection dropped. Never resubmit an approval to find out.
    const latest = await refreshWorkspace().catch(() => null);
    if (!navigation.active) return;
    if (!latest) {
      setAdoptionCheck({ request, status: "unknown" });
      return;
    }
    const receipt = adoptionReceipt(request, latest);
    if (!receipt) {
      setAdoptionCheck(null);
      setError(cause instanceof Error && !(cause instanceof TypeError || cause instanceof SyntaxError)
        ? cause.message : pick("No matching receipt found. Check the refreshed drafts and collection before proceeding.",
          "未查到本次入库回执，已刷新候选。请先核对候选和正式集合。"));
      return;
    }
    setAdoptionCheck({ request, status: "verified" });
    setSelectedCaseId(receipt.target_case_ids[0]);
    onAdopted(latest);
    await onCasesChanged().catch(() => {
      if (navigation.active) setError(pick("Adoption verified. Refresh to see the latest collection.",
        "已核实入库，请刷新以查看最新集合。"));
    });
  }, [refreshNavigation, refreshWorkspace, onCasesChanged, onAdopted, setSelectedCaseId, setError, pick]);

  useEffect(() => {
    if (currentCheck?.status !== "unknown" || conversationRunning || candidateHasUnsavedChanges) return;
    const reconcile = () => void checkAdoption(currentCheck.request);
    window.addEventListener("online", reconcile, { once: true });
    return () => window.removeEventListener("online", reconcile);
  }, [checkAdoption, currentCheck, conversationRunning, candidateHasUnsavedChanges]);

  const commitCandidates = async (candidateIds?: string[]) => {
    if (!workspace?.collection_id || candidateIds?.length === 0 || conversationRunning || adoptionPending) return;
    if (candidateHasUnsavedChanges) {
      setError(pick("Save the draft before adoption.", "请先保存候选修改，再确认入库。"));
      return;
    }
    const ids = candidateIds ?? candidates.filter(candidate => candidate.included).map(candidate => candidate.id);
    if (ids.length > maxCandidateAdoption) {
      setError(pick(`Select at most ${maxCandidateAdoption} candidates per adoption.`, `每次最多采纳 ${maxCandidateAdoption} 条候选，请缩小范围。`));
      return;
    }
    const included = new Set(ids);
    const versions = Object.fromEntries(candidates.filter(item => included.has(item.id) && item.included)
      .map(item => [item.id, item.version]));
    if (!ids.length || Object.keys(versions).length !== ids.length) return;
    const request = { conversationId: workspace.id, collectionId: workspace.collection_id, versions };
    const navigation = refreshNavigation.current;
    setError("");
    setAdoptionCheck(null);
    setBusy(true);
    let committedCount: number | undefined;
    let submitted = false;
    try {
      await ensureTargetSelectionSaved();
      if (!navigation.active) return;
      submitted = true;
      const committed = await commitWorkspaceCandidates(workspace.id, request.collectionId, ids, versions);
      if (!navigation.active) return;
      committedCount = committed.length;
      await onCasesChanged();
      if (!navigation.active) return;
      setSelectedCaseId(committed[0]?.id ?? "");
      resetTargets();
      await updateWorkspaceState(workspace.id, {
        selected_case_id: committed[0]?.id ?? "",
        selected_targets: [],
        expected_collection_id: workspace.collection_id,
      });
      if (!navigation.active) return;
      setNotice(pick(`${committed.length} candidates adopted as existing or new cases`, `已采纳 ${committed.length} 条候选（复用已有或新建正式用例）`));
      const refreshed = await refreshWorkspace();
      if (!navigation.active) return;
      onAdopted(refreshed);
      await continueTaskQueue(refreshed);
    } catch (caught) {
      if (!navigation.active) return;
      if (committedCount !== undefined) {
        await refreshWorkspace().catch(() => undefined);
        if (!navigation.active) return;
        setNotice(pick(`${committedCount} candidates adopted. Refresh if the latest view is missing.`,
          `已采纳 ${committedCount} 条候选；如未显示最新结果，请刷新。`));
      } else if (submitted) {
        if (caught instanceof CandidateConflict) {
          const scope = new Set(caught.ids);
          const affected = candidates.filter(c => included.has(c.id) && scope.has(c.id));
          const titles = affected.slice(0, 5).map(c => c.snapshot.title).join("、");
          const more = affected.length > 5 ? pick(' and ' + (affected.length - 5) + ' more', ' 等 ' + affected.length + ' 条') : '';
          await checkAdoption(request, new Error([caught.message, titles + more].join(" ")));
        } else await checkAdoption(request, caught);
      } else {
        setError(caught instanceof Error ? caught.message : pick("Failed to add candidates", "候选纳入失败"));
      }
    } finally {
      if (navigation.active) setBusy(false);
    }
  };

  return {
    candidateSaving, candidateSaveMessage, setCandidateSaveMessage, setCandidateInclusion, persistCandidate,
    adoptionPending, currentCheck, setAdoptionCheck, checkAdoption, commitCandidates,
  };
}
