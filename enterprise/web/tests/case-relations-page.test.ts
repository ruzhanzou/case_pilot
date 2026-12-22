import assert from "node:assert/strict";
import test from "node:test";
import { withImportDefaults } from "@/lib/test-case-excel";
import extensions from "../register";
import { loadCollectionRelations } from "../features/case-relations/client";
import { collectionPath, recentCollections, rememberCollection } from "../features/case-relations/navigation";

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

test("the collection index occupies the library home without a separate navigation icon", () => {
  const routes = extensions.routes.filter(route => route.slug === "case-assets");
  assert.equal(routes.length, 1);
  assert.equal("libraryHome" in routes[0] && routes[0].libraryHome, true);
  const legacy = extensions.routes.find(route => route.slug === "case-relations");
  assert.ok(legacy && !("libraryHome" in legacy) && !("icon" in legacy));
  assert.equal("icon" in routes[0], false);
  assert.deepEqual(extensions.collectionFields.map(field => field.key), ["fr_number"]);
  assert.equal(routes[0].title["zh-CN"], "用例资产");
  assert.equal(collectionPath("collection/1"), "/cases/collection%2F1");
});

test("recent collections only store IDs per account and space, bounded to three, in visit order", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
    for (const id of ids) rememberCollection("me", "space", id);
    rememberCollection("me", "space", ids[1]);
    assert.deepEqual(recentCollections("me", "space"), [ids[1], ids[3], ids[2]]);
    assert.deepEqual(recentCollections("me", "other"), []);
    assert.deepEqual(recentCollections("colleague", "space"), []);
    values.forEach((_, key) => values.set(key, "bad data"));
    assert.deepEqual(recentCollections("me", "space"), []);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("case relationship requests scope all tabs and recent IDs, encode searches and forward cancellation", async t => {
  const controller = new AbortController();
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new URL(url);
    paths.push(request.pathname + request.search);
    assert.equal(init.signal, controller.signal);
    assert.equal(init.credentials, "include");
    return Response.json({ items: [], total: 0 });
  });
  await loadCollectionRelations("space-a", "fr", " FR 1&2 ", 30, controller.signal);
  await loadCollectionRelations("space-b", "other", "", 0, controller.signal);
  await loadCollectionRelations("space-b", "all", "Case 123", 0, controller.signal);
  await loadCollectionRelations("space-b", "all", "", 0, controller.signal, ["id1", "id2"]);
  await loadCollectionRelations("space-b", "all", "", 0, controller.signal, []);
  assert.deepEqual(paths, [
    "/api/v1/spaces/space-a/extensions/case-relations/collections?tab=fr&q=FR+1%262&offset=30&limit=30",
    "/api/v1/spaces/space-b/extensions/case-relations/collections?tab=other&q=&offset=0&limit=30",
    "/api/v1/spaces/space-b/extensions/case-relations/collections?tab=all&q=Case+123&offset=0&limit=30",
    "/api/v1/spaces/space-b/extensions/case-relations/collections?tab=all&q=&offset=0&limit=30&collection_ids=id1&collection_ids=id2",
  ]);
});
