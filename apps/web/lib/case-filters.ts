export const caseFilterFields = [
  ["title", "Title", "标题"], ["case_key", "Case ID", "用例编号"],
  ["module", "Module", "模块"], ["priority", "Priority", "优先级"],
  ["tags", "Tags", "标签"], ["case_type", "Case type", "用例类型"],
  ["preconditions", "Preconditions", "前置条件"],
  ["action", "Step", "操作步骤"], ["expected", "Expected result", "预期结果"],
] as const;

type CaseField = typeof caseFilterFields[number][0];
export type FilterCondition<Field extends string = CaseField> = {
  id: number;
  field: Field;
  operator: "contains" | "not_contains" | "equals" | "not_equals";
  value: string;
};
export type CaseFilters<Field extends string = CaseField> = {
  conditions: FilterCondition<Field>[];
  mode: "and" | "or";
};
export const emptyCaseFilters: CaseFilters = { conditions: [], mode: "and" };

const normalize = (value: unknown) => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase();

export function matchesFilters<Field extends string>(
  { conditions, mode }: CaseFilters<Field>, read: (field: Field) => unknown,
): boolean {
  let active = false;
  for (const { field, value, operator } of conditions) {
    const query = normalize(value);
    if (!query) continue;
    active = true;
    const raw = read(field);
    const found = (Array.isArray(raw) ? raw : [raw]).some(item =>
      operator === "equals" || operator === "not_equals"
        ? normalize(item) === query : normalize(item).includes(query));
    const match = operator === "not_contains" || operator === "not_equals" ? !found : found;
    if (mode === "and" && !match) return false;
    if (mode === "or" && match) return true;
  }
  return !active || mode === "and";
}

export function caseFieldValue(row: Record<string, unknown>, field: CaseField) {
  if (field === "action" || field === "expected") {
    return Array.isArray(row.steps) ? row.steps.map(step => step?.[field]) : [];
  }
  return row[field];
}

export function matchesCaseFilters(row: Record<string, unknown>, filters: CaseFilters) {
  return matchesFilters(filters, field => caseFieldValue(row, field));
}
