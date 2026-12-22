import { extensionRequest } from "@/extensions/sdk";

export type RelationTab = "fr" | "other";
export const pageSize = 30;

export type CollectionRelation = {
  id: string;
  name: string;
  case_count: number;
  created_at: string;
  updated_at: string;
  fr_numbers: string[];
};

export type RelationPage = { items: CollectionRelation[]; total: number };

export function loadCollectionRelations(
  spaceId: string, tab: RelationTab, search: string, offset: number, signal: AbortSignal,
) {
  const query = new URLSearchParams({
    tab, q: search.trim(), offset: String(offset), limit: String(pageSize),
  });
  return extensionRequest<RelationPage>(spaceId, ["case-relations", "collections"], { query, signal });
}
