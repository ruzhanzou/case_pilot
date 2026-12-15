import assert from "node:assert/strict";
import test from "node:test";
import { caseAutomationStatus } from "../lib/case-automation";

test("manual cases and blank Excel values leave the row unmarked", () => {
  assert.equal(caseAutomationStatus({}), null);
  assert.equal(caseAutomationStatus({
    automation_type: "manual", automation_cases: [], import_fields: { automation_info: " \t\n " },
  }), null);
});

test("an automation type or original Excel text is distinct from a script binding", () => {
  assert.equal(caseAutomationStatus({ automation_type: "automated" }), "automated");
  const import_fields = { automation_info: "  suite\n  login()  " };
  assert.equal(caseAutomationStatus({ automation_type: "manual", import_fields }), "automated");
  assert.equal(import_fields.automation_info, "  suite\n  login()  ");
  assert.equal(caseAutomationStatus({ import_fields, automation_cases: [{
    creator: "QA", git: "repo", branch: "main", commit: "abc", case_name: "login",
    create_time: "2026-01-01T12:00:00Z", update_time: "2026-01-02T12:00:00Z",
  }] }), "bound");
});
