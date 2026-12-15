import type { TestCaseDto } from "./casepilot-api";

type AutomationFields = Pick<TestCaseDto, "automation_type" | "automation_cases" | "import_fields">;

/** Imported text indicates automation but does not create a script binding. */
export function caseAutomationStatus(item: AutomationFields) {
  if (item.automation_cases?.length) return "bound";
  if (item.automation_type === "automated" || item.import_fields?.automation_info?.trim()) {
    return "automated";
  }
  return null;
}
