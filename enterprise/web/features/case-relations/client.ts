import { extensionRequest } from "@/extensions/sdk";

export type RelationTab = "fr" | "other";
export const pageSize = 30;

export type CaseRelation = {
  id: string;
  case_key: string;
  title: string;
  priority: string;
  collections: { id: string; name: string }[];
  fr_numbers: string[];
  automation_info: string;
};

export type RelationPage = { items: CaseRelation[]; total: number };

export function loadCaseRelations(
  spaceId: string, tab: RelationTab, search: string, offset: number, signal: AbortSignal,
) {
  const query = new URLSearchParams({
    tab, q: search.trim(), offset: String(offset), limit: String(pageSize),
  });
  return extensionRequest<RelationPage>(spaceId, ["case-relations"], { query, signal });
}
