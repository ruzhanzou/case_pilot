export const slug = "case-assets";
export const title = { en: "Case assets", "zh-CN": "用例资产" };

export function collectionPath(collectionId: string) {
  return `/cases/${encodeURIComponent(collectionId)}`;
}

const recentKey = (accountId: string, spaceId: string) => `casepilot.recentCollections.v1:${accountId}:${spaceId}`;

export function recentCollections(accountId: string, spaceId: string): string[] {
  try {
    const input: unknown = JSON.parse(localStorage.getItem(recentKey(accountId, spaceId)) || "[]");
    if (Array.isArray(input)) return input.filter(id => typeof id === "string" &&
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)).slice(0, 3);
  } catch { /* Private browsing can disable storage. */ }
  return [];
}

export function rememberCollection(accountId: string, spaceId: string, id: string) {
  const ids = [id, ...recentCollections(accountId, spaceId).filter(value => value !== id)].slice(0, 3);
  try {
    localStorage.setItem(recentKey(accountId, spaceId), JSON.stringify(ids));
  } catch { /* Opening a collection does not depend on storage. */ }
}
