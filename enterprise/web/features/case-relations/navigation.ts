export const slug = "case-relations";
export const title = { en: "Case relationships", "zh-CN": "用例关系" };

export function casePath(collectionId: string, caseId: string) {
  return `/cases/${encodeURIComponent(collectionId)}/${encodeURIComponent(caseId)}`;
}
