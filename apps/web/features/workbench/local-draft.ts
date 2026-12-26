export type DraftEdit = { workspaceId: string; text: string; base: number };

type DraftStorage = Pick<Storage, "getItem" | "removeItem">;

export function readLocalDraft(id: string, storage?: DraftStorage): DraftEdit | null {
  try {
    const store = storage ?? sessionStorage;
    const stored = JSON.parse(store.getItem(`casepilot.draft.v2:${id}`) ?? "null");
    if (stored?.workspaceId === id && typeof stored.text === "string" &&
        Number.isSafeInteger(stored.base) && stored.base >= 0) return stored;
    const legacy = store.getItem(`casepilot.draft.v1:${id}`);
    if (legacy !== null) return { workspaceId: id, text: legacy, base: 0 };
  } catch { /* Fall back to the saved server draft. */ }
  return null;
}

export function storeLocalDraft(edit: DraftEdit) {
  try {
    sessionStorage.setItem(`casepilot.draft.v2:${edit.workspaceId}`, JSON.stringify(edit));
  } catch { /* Keep the unsaved draft in memory. */ }
}

export function removeLocalDraft(id: string, text: string, base: number, storage?: DraftStorage) {
  try {
    const store = storage ?? sessionStorage;
    const key = `casepilot.draft.v2:${id}`;
    const stored = JSON.parse(store.getItem(key) ?? "null");
    if (stored && (stored.workspaceId !== id || stored.text !== text || stored.base !== base)) return false;
    if (stored) store.removeItem(key);
    if (stored || store.getItem(`casepilot.draft.v1:${id}`) === text) {
      store.removeItem(`casepilot.draft.v1:${id}`);
    }
  } catch { /* Browser storage may be unavailable. */ }
  return true;
}
