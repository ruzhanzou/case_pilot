import assert from "node:assert/strict";
import test from "node:test";
import { withImportDefaults } from "@/lib/test-case-excel";
import extensions from "../register";
import { loadCaseRelations } from "../features/case-relations/client";
import { casePath } from "../features/case-relations/navigation";

test("batch FR number fills only missing cells without changing the original preview", () => {
  const field = extensions.caseImportFields.find(item => item.key === "fr_number");
  assert.ok(field?.headers.includes("FR number"));
  const row = {
    title: "Login", steps: [{ action: "Submit", expected: "OK" }],
    module: "", case_type: "功能", tags: [], priority: "P1" as const, preconditions: [], source: "Excel",
    import_fields: { automation_info: "  suite\n" },
  };
  const defaults = { fr_number: "  FR-777 " };
  assert.deepEqual(withImportDefaults(row, defaults).import_fields, { ...row.import_fields, fr_number: "FR-777" });
  const filled = { ...row, import_fields: { ...row.import_fields, fr_number: "000032" } };
  assert.deepEqual(withImportDefaults(filled, defaults), filled);
  assert.deepEqual(withImportDefaults(row, { fr_number: "  " }), row);
});

test("case relationships have one sidebar entry and link to the selected collection and case", () => {
  const routes = extensions.routes.filter(route => route.slug === "case-relations");
  assert.equal(routes.length, 1);
  assert.ok(routes[0].icon);
  assert.equal(routes[0].title["zh-CN"], "用例关系");
  assert.equal(casePath("collection/1", "id?2"), "/cases/collection%2F1/id%3F2");
});

test("case relationship requests scope both tabs, encode searches and forward cancellation", async t => {
  const controller = new AbortController();
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new URL(url);
    paths.push(request.pathname + request.search);
    assert.equal(init.signal, controller.signal);
    assert.equal(init.credentials, "include");
    return Response.json({ items: [], total: 0 });
  });
  await loadCaseRelations("space-a", "fr", " FR 1&2 ", 30, controller.signal);
  await loadCaseRelations("space-b", "other", "", 0, controller.signal);
  assert.deepEqual(paths, [
    "/api/v1/spaces/space-a/extensions/case-relations?tab=fr&q=FR+1%262&offset=30&limit=30",
    "/api/v1/spaces/space-b/extensions/case-relations?tab=other&q=&offset=0&limit=30",
  ]);
});
