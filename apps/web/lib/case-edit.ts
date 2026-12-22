import type { TestCaseDto, TestCaseInput } from "./casepilot-api";

// The inspector can stay open while a map edit creates another revision.
// Merge independent edits against the revision originally shown in the form.
// The API still checks the latest base_revision_id atomically on write.
export function mergeCaseEdit(base: TestCaseDto, latest: TestCaseDto, input: TestCaseInput): TestCaseInput | null {
  if (base.id !== latest.id) return null;
  if (base.current_revision_id === latest.current_revision_id) return input;
  const merged = { ...input, source_refs: latest.source_refs, case_key: latest.case_key };
  const fields = ["title", "description", "module", "priority", "case_type", "tags", "source", "preconditions", "steps"] as const;
  const valueOf = (row: TestCaseInput, field: typeof fields[number]) => JSON.stringify(
    field === "steps" ? row.steps.map(({ action, expected }) => [action, expected]) : row[field] ?? "",
  );
  for (const field of fields) {
    const previous = valueOf(base, field);
    const current = valueOf(latest, field);
    const edit = valueOf(input, field);
    if (edit === previous || edit === current) {
      Object.assign(merged, { [field]: latest[field] });
    } else if (previous !== current) {
      return null;
    }
  }
  return merged;
}
