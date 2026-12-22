export const slug = "case-relations";
export const title = { en: "Case assets", "zh-CN": "用例资产" };

export function collectionPath(collectionId: string) {
  return `/cases/${encodeURIComponent(collectionId)}`;
}
