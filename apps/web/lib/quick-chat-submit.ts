import {
  createConversation, getConversation, getExecutionRun, getPlaylist, preparePlaylistTask, prepareWorkspacePlaylist,
  updateWorkbenchSelection, type ConversationDto,
} from "./casepilot-api";
import { quickAction, quickCaseItem, quickDraftItems, quickPlaylistName, quickPlaylistSignature, type QuickHandoff, type QuickItem } from "./quick-chat";
import { canonicalSelection } from "./workbench-selection";

type Prepared = {
  conversation: ConversationDto;
  proposed?: boolean;
  content?: string;
  selectionVersion?: number;
  targetCaseIds?: string[];
  intentOverride?: "CASE_MODIFY";
};

// Re-resolve on Send. The chat panel itself has no access to submission or proposal APIs.
export async function submitQuickDraft(
  draft: QuickHandoff, text: string, current: () => boolean, pick: (en: string, zh: string) => string,
): Promise<Prepared | undefined> {
  const { spaceId, kind } = draft;
  const action = quickAction(text);
  const mismatch = pick("Check the referenced cases and their versions, then retry.", "请核对引用的用例编号、数量和版本后重试。");
  let selected = draft.items;
  if (kind === "tasks" && action === "playlist") {
    if (!/阻塞|blocked/i.test(text)) {
      throw new Error(pick("Find the matching cases in Case assets first.", "请先在用例资产中查出要加入清单的正式用例。"));
    }
    const blocked = new Map<string, QuickItem>();
    for (const task of selected) {
      if (!current()) return;
      const run = await getExecutionRun(task.id);
      if (run.space_id && run.space_id !== spaceId) throw new Error(mismatch);
      for (const record of run.records) {
        if (record.status !== "blocked") continue;
        const row = quickCaseItem(record.test_case, run.collection_id ?? undefined);
        if (blocked.has(row.id) && blocked.get(row.id)?.revisionId !== row.revisionId) throw new Error(mismatch);
        blocked.set(row.id, row);
      }
    }
    selected = [...blocked.values()];
  }
  const formal = selected.every(item => item.kind === "cases");
  const targets = formal ? quickDraftItems(text, selected) : selected;
  if (!targets?.length) throw new Error(mismatch);
  let collectionId: string | undefined;
  if (formal) {
    const common = targets[0].collectionIds?.filter(id => targets.every(item => item.collectionIds?.includes(id)));
    collectionId = draft.collectionId ?? common?.[0];
    if (!collectionId || !common?.includes(collectionId) || targets.some(item => !item.revisionId)) {
      throw new Error(pick("Choose current cases in a single collection.", "请在同一集合中重新查询并引用当前版本的正式用例。"));
    }
  }
  if (action === "task" && kind === "playlists") {
    if (targets.length !== 1) throw new Error(pick("Reference one playlist.", "请只引用一份 Playlist。"));
    const playlist = await getPlaylist(targets[0].id);
    if (playlist.space_id !== spaceId || playlist.name !== targets[0].title || playlist.unavailable_case_ids.length ||
        quickPlaylistSignature(playlist) !== targets[0].playlistSignature) {
      throw new Error(pick("The playlist changed. Search again.", "清单已变化，请重新查询。"));
    }
  }
  if (!current()) return;
  let conversation = await createConversation({ spaceId, collectionId, title: text.slice(0, 60) });
  if (!current()) return;
  if (conversation.space_id !== spaceId || (conversation.collection_id ?? undefined) !== collectionId) throw new Error(mismatch);
  const content = formal ? text : text + "\n" + targets.map(item => item.title + " · " + item.detail).join("\n");
  if (kind === "playlists" && action === "task") {
    await preparePlaylistTask(conversation.id, targets[0].id, text);
    return { conversation: await getConversation(conversation.id), proposed: true };
  }
  if (!formal) {
    return { conversation, content };
  }
  conversation = await updateWorkbenchSelection(conversation.id, {
    action: "replace", base_version: canonicalSelection(conversation.context.workbench_selection)?.version ?? 0,
    sources: targets.map(item => ({ ref: "asset:" + item.id, version: item.revisionId! })),
  });
  if (!current()) return;
  const selection = canonicalSelection(conversation.context.workbench_selection);
  if (!selection || selection.active_collection_id !== collectionId || selection.items.length !== targets.length ||
      !targets.every(row => selection.items.some(item => item.case_id === row.id && item.version === row.revisionId))) {
    throw new Error(mismatch);
  }
  if (action === "playlist" && collectionId) {
    await prepareWorkspacePlaylist(conversation.id, {
      collection_id: collectionId, selection_version: selection.version, request_id: draft.id,
      name: quickPlaylistName(text) || pick(`Regression · ${targets[0].title}`, `回归 · ${targets[0].title}`).slice(0, 80),
      cases: targets.map(item => ({ case_id: item.id, revision_id: item.revisionId! })),
    });
    return { conversation: await getConversation(conversation.id), proposed: true };
  }
  // Only normalize an exact shorthand after the server has acknowledged its targets.
  // Rich instructions (titles, steps, exclusions) must reach the existing workflow verbatim.
  const priority = text.trim().match(
    /^(?:请)?(?:只|仅)?(?:把|将)\s*(这\s*\d+\s*条(?:用例)?|[A-Z0-9]+(?:[-_][A-Z0-9]+)+)\s*(?:的?优先级)?\s*(?:改为|调整为|改成|设为)\s*(P[012])[。.!！]?$/i,
  );
  const precise = priority && (priority[1].startsWith("这") ||
    (targets.length === 1 && targets[0].caseKey?.toUpperCase() === priority[1].toUpperCase()));
  return {
    conversation, content: precise ? `把所选正式用例的优先级改为 ${priority[2].toUpperCase()}` : content,
    selectionVersion: selection.version, targetCaseIds: targets.map(item => item.id),
    intentOverride: action === "priority" || action === "edit" ? "CASE_MODIFY" : undefined,
  };
}
