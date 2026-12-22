import { extensionRequest } from "@/extensions/sdk";

export type RelationTab = "all" | "fr" | "other";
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
  collectionIds?: readonly string[],
) {
  if (collectionIds && !collectionIds.length) return Promise.resolve<RelationPage>({ items: [], total: 0 });
  const query = new URLSearchParams({
    tab, q: search.trim(), offset: String(offset), limit: String(pageSize),
  });
  collectionIds?.forEach(id => query.append("collection_ids", id));
  return extensionRequest<RelationPage>(spaceId, ["case-relations", "collections"], { query, signal });
}
