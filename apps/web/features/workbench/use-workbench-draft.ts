"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { getConversation, publicErrorMessage, updateWorkspaceState, type ConversationDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { readLocalDraft, removeLocalDraft, storeLocalDraft, type DraftEdit } from "./local-draft";
import type { RefreshWorkspace, SnapshotClock, WorkspaceWriter } from "./workspace-types";

type ScopeRecovery = RefObject<{ conversationId: string } | null>;
type ReadSnapshot = (load: () => Promise<ConversationDto>, active: () => boolean) => Promise<ConversationDto | null>;

export function acknowledgeDraft(workspace: ConversationDto, text: string, base: number, revision: number, active: boolean) {
  if (!removeLocalDraft(workspace.id, text, base) || active) return;
  // The response outlived this view. Clear only the submitted revision in its original
  // collection, without writing the old panel state or refreshing the new conversation.
  if (workspace.context.draft_text || revision !== base) {
    void updateWorkspaceState(workspace.id, {
      expected_collection_id: workspace.collection_id, draft_text: "", draft_base_revision: revision,
    }).catch(() => { /* Keep the saved draft if its scope or revision changed. */ });
  }
}

export function useWorkbenchDraft(workspace: ConversationDto | null, scopeRecovery: ScopeRecovery, readWorkspaceSnapshot: ReadSnapshot) {
  const [prompt, setPrompt] = useState("");
  // A workspace refresh can advance the remote revision without changing the text in this tab.
  const [promptRevision, setPromptRevision] = useState(0);
  const pendingDraftEdit = useRef<DraftEdit | null>(null);
  const draftWrites = useRef<Promise<void>>(Promise.resolve());
  const lastDraftWrite = useRef<{ workspaceId: string; from: number; to: number } | null>(null);
  const editPrompt = (text: string, base = promptRevision) => {
    if (workspace && !scopeRecovery.current) {
      const edit = { workspaceId: workspace.id, text, base };
      pendingDraftEdit.current = edit;
      storeLocalDraft(edit);
    }
    setPrompt(text);
  };
  const restoredDraftConversationRef = useRef("");

  const restoreDraft = useCallback((result: ConversationDto) => {
    if (restoredDraftConversationRef.current !== result.id) {
      restoredDraftConversationRef.current = result.id;
      const serverText = String(result.context.draft_text ?? "");
      const revision = Number(result.context.draft_revision ?? 0);
      let local = readLocalDraft(result.id);
      if (local?.text === serverText) {
        removeLocalDraft(result.id, local.text, local.base);
        local = null;
      }
      pendingDraftEdit.current = local;
      lastDraftWrite.current = null;
      setPromptRevision(local?.base ?? revision);
      setPrompt(local?.text ?? serverText);
    }
  }, []);

  const clearSentDraft = async (
    id: string, revision: number, presentation: Parameters<typeof updateWorkspaceState>[1],
    isCurrent: () => boolean,
  ) => {
    const saved = await readWorkspaceSnapshot(async () => {
      try {
        return await updateWorkspaceState(id, {
          ...presentation, draft_text: "", draft_base_revision: revision,
        });
      } catch (error) {
        if (!(error instanceof Error) || !["workspace_draft_changed", "workbench_destination_changed"]
          .some(code => error.message === publicErrorMessage(code)) || !isCurrent()) throw error;
        return getConversation(id);
      }
    }, isCurrent);
    if (saved && isCurrent() && !pendingDraftEdit.current) {
      // A conflict leaves the other tab's newer draft intact. Show it after sending ours.
      setPromptRevision(Number(saved.context.draft_revision ?? 0));
      setPrompt(String(saved.context.draft_text ?? ""));
    }
    return saved;
  };

  // Cancel this edit's debounce before waiting for an in-flight save. Rebase
  // only against our own write, never against a remote revision from another tab.
  const beginSubmission = (consume = true) => {
    const submitted = pendingDraftEdit.current;
    if (consume) pendingDraftEdit.current = null;
    return {
      savedRevision: draftWrites.current.then(() => {
        const saved = lastDraftWrite.current;
        return saved && saved.workspaceId === workspace?.id && saved.from === promptRevision ? saved.to : promptRevision;
      }),
      hasNewEdit: () => Boolean(pendingDraftEdit.current),
      restore: (base: number) => {
        if (consume && submitted && !pendingDraftEdit.current) {
          pendingDraftEdit.current = { ...submitted, base };
          storeLocalDraft(pendingDraftEdit.current);
        }
      },
    };
  };

  const discardLocalEdit = () => {
    if (!workspace) return;
    removeLocalDraft(workspace.id, prompt, promptRevision);
    pendingDraftEdit.current = null;
    setPromptRevision(Number(workspace.context.draft_revision ?? 0));
    setPrompt(String(workspace.context.draft_text ?? ""));
  };

  return {
    prompt, setPrompt, promptRevision, editPrompt, restoreDraft, clearSentDraft, beginSubmission, discardLocalEdit,
    autosave: { prompt, pendingDraftEdit, draftWrites, lastDraftWrite, setPromptRevision },
  };
}

type AutosaveOptions = WorkspaceWriter & {
  scopeRecovery: ScopeRecovery;
  scopeTransition: boolean;
  knownWorkspaceId: RefObject<string>;
  snapshotClock: RefObject<SnapshotClock>;
  acceptSnapshot: (result: ConversationDto, ticket: number, clock: SnapshotClock, active: () => boolean) => Promise<ConversationDto | null>;
  refreshWorkspace: RefreshWorkspace;
  draft: ReturnType<typeof useWorkbenchDraft>["autosave"];
};

export function useDraftAutosave({
  workspace, setWorkspace, scopeRecovery, scopeTransition, refreshNavigation, knownWorkspaceId,
  snapshotClock, acceptSnapshot, refreshWorkspace, setError, draft,
}: AutosaveOptions) {
  const { pick } = useI18n();
  const { pendingDraftEdit, prompt, draftWrites, lastDraftWrite, setPromptRevision } = draft;
  useEffect(() => {
    const edit = pendingDraftEdit.current;
    if (!workspace || !edit || scopeTransition || edit.workspaceId !== workspace.id || edit.text !== prompt ||
        edit.base !== Number(workspace.context.draft_revision ?? 0) || prompt === String(workspace.context.draft_text ?? "")) {
      return;
    }
    const timer = setTimeout(() => {
      draftWrites.current = draftWrites.current.then(async () => {
        if (pendingDraftEdit.current !== edit || scopeRecovery.current || knownWorkspaceId.current !== edit.workspaceId) return;
        const navigation = refreshNavigation.current;
        const clock = snapshotClock.current;
        const ticket = clock.issue();
        const current = () => navigation.active && refreshNavigation.current === navigation;
        try {
          const saved = await updateWorkspaceState(edit.workspaceId, {
            draft_text: edit.text, draft_base_revision: edit.base, expected_collection_id: workspace.collection_id,
          });
          if (!current()) return;
          if (saved.collection_id !== workspace.collection_id) {
            await acceptSnapshot(saved, ticket, clock, current);
            return;
          }
          const revision = Number(saved.context.draft_revision ?? 0);
          const ownRevision = edit.base + 1;
          const pending = pendingDraftEdit.current;
          if (revision !== ownRevision || saved.context.draft_text !== edit.text) {
            if (pending?.workspaceId === edit.workspaceId) setError(publicErrorMessage("workspace_draft_changed"));
          } else {
            lastDraftWrite.current = { workspaceId: edit.workspaceId, from: edit.base, to: revision };
            setPromptRevision(revision);
            if (pending === edit) {
              pendingDraftEdit.current = null;
              removeLocalDraft(saved.id, edit.text, edit.base);
            } else if (pending?.workspaceId === saved.id && pending.base === edit.base) {
              pending.base = revision;
              storeLocalDraft(pending);
            }
          }
          setWorkspace(current => current?.id === saved.id && revision >= Number(current.context.draft_revision ?? 0)
            ? { ...current, context: { ...current.context, draft_text: saved.context.draft_text, draft_revision: revision } }
            : current);
        } catch (caught) {
          if (!current()) return;
          if (caught instanceof Error && caught.message === publicErrorMessage("workbench_destination_changed")) {
            await refreshWorkspace().catch(() => undefined);
          } else if (pendingDraftEdit.current === edit) {
            setError(caught instanceof Error ? caught.message : pick("Draft could not be saved", "草稿暂未保存"));
          }
        }
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [acceptSnapshot, pick, prompt, refreshWorkspace, scopeRecovery, scopeTransition, workspace,
    draftWrites, knownWorkspaceId, lastDraftWrite, pendingDraftEdit, refreshNavigation, setError,
    setPromptRevision, setWorkspace, snapshotClock]);
}
