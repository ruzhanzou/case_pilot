import type { ExecutionRecordDto } from "./casepilot-api";
import { caseFieldValue, caseFilterFields, matchesFilters, type CaseFilters, type FilterCondition } from "./case-filters";

export const executionFilterFields = [
  ...caseFilterFields,
  ["status", "Execution status", "执行状态"], ["assignee_name", "Assignee", "执行人"],
  ["actual_result", "Actual result", "实际结果"], ["defect_ref", "Defect reference", "缺陷链接"],
] as const;
export type ExecutionFilterField = typeof executionFilterFields[number][0];
export type ExecutionFilter = FilterCondition<ExecutionFilterField>;

export function matchesExecutionFilters(
  record: ExecutionRecordDto, conditions: ExecutionFilter[], mode: CaseFilters["mode"],
): boolean {
  return matchesFilters({ conditions, mode }, field =>
    field === "status" || field === "assignee_name" || field === "actual_result" || field === "defect_ref"
      ? record[field] : caseFieldValue(record.test_case, field));
}
