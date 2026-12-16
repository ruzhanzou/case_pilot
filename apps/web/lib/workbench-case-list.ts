import type { TestCaseDto } from "./casepilot-api";
import { emptyCaseFilters, matchesCaseFilters } from "./case-filters";
import type { WorkbenchSelection } from "./workbench-selection";

export function filterWorkbenchCases(cases: TestCaseDto[], query: string, priority: string, filters = emptyCaseFilters,
  pointsByCase?: ReadonlyMap<string, string>) {
  const tokens = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  return cases.filter(testCase => {
    if (priority && testCase.priority !== priority) return false;
    if (!matchesCaseFilters(testCase, filters)) return false;
    if (!tokens.length) return true;
    const searchable = [testCase.case_key, testCase.title, testCase.module, testCase.case_type, ...testCase.tags, pointsByCase?.get(testCase.id)]
      .join(" ").normalize("NFKC").toLowerCase();
    return tokens.every(token => searchable.includes(token));
  });
}

/** Only acknowledged formal cases in this collection at their exact revision. */
export function workbenchPlaylistCases(selection: WorkbenchSelection | null, collectionId: string, cases: TestCaseDto[]) {
  if (!selection || selection.active_collection_id !== collectionId || !selection.items.length) return [];
  const byId = new Map(cases.map(item => [item.id, item]));
  const rows: TestCaseDto[] = [];
  for (const item of selection.items) {
    const row = item.case_id && byId.get(item.case_id);
    if (item.kind !== "asset" || !row || !row.collection_ids.includes(collectionId) ||
        row.current_revision_id !== item.version) return [];
    rows.push(row);
  }
  return rows;
}
