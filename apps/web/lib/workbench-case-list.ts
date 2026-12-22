import type { TestCaseDto } from "./casepilot-api";
import { emptyCaseFilters, matchesCaseFilters } from "./case-filters";
import type { WorkbenchSelection } from "./workbench-selection";

// An explicit display number should not match digits in a batch UUID or a longer number.
export function draftNumberInQuery(query: string) {
  const match = /^(?:候选|draft)\s*(\d+)$/i.exec(query.normalize("NFKC").trim());
  return match ? Number(match[1]) : null;
}

export function filterWorkbenchCases(cases: TestCaseDto[], query: string, priority: string, filters = emptyCaseFilters,
  pointsByCase?: ReadonlyMap<string, string>, draftNumbers?: ReadonlyMap<string, number>) {
  const requestedNumber = draftNumberInQuery(query);
  const tokens = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  return cases.filter(testCase => {
    if (priority && testCase.priority !== priority) return false;
    const number = testCase.case_key.startsWith("codex-") && draftNumbers?.get(testCase.id);
    const names = number ? [`候选 ${number}`, `Draft ${number}`] : [];
    if (!matchesCaseFilters(number ? { ...testCase, case_key: [testCase.case_key, ...names] } : testCase, filters)) return false;
    if (!tokens.length) return true;
    if (number && requestedNumber !== null) return requestedNumber === number;
    const searchable = [...names, testCase.case_key, testCase.title, testCase.module, testCase.case_type, ...testCase.tags, pointsByCase?.get(testCase.id)]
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
