import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../extensions/registry";
import { extensionRequest } from "../extensions/sdk";
import { casePilotPath, parseCasePilotRoute } from "../lib/casepilot-route";

const component = () => null;
const taskPage = { slug: "excutiontask", title: { en: "Tasks", "zh-CN": "任务" }, component };

test("unregistered pages keep the workbench fallback, built-in execution links win", () => {
  const empty = createRegistry({});
  assert.deepEqual(empty.workbenchActions, []);
  assert.deepEqual(parseCasePilotRoute(["excutiontask"], empty.pages), { page: "workbench" });
  const { pages } = createRegistry({ routes: [taskPage] });
  assert.deepEqual(parseCasePilotRoute(["executions", "tasks", "123"], pages), {
    page: "execution", runId: "123",
  });
});

test("extension bookmarks preserve segments and reject malformed or traversing paths", () => {
  const { pages } = createRegistry({ routes: [taskPage] });
  for (const segments of [[], ["集 合 / A", "run?#%"]]) {
    const route = { page: "extension" as const, slug: taskPage.slug, segments };
    const path = casePilotPath(route);
    assert.deepEqual(parseCasePilotRoute(path.slice(1).split("/"), pages), route);
  }
  for (const value of ["%", "%2E%2e", "."]) {
    assert.deepEqual(parseCasePilotRoute([taskPage.slug, value], pages), { page: "workbench" });
  }
  assert.throws(() => casePilotPath({ page: "extension", slug: taskPage.slug, segments: [".."] }));
});

test("registration fails on collisions and invalid routes before rendering any actions", () => {
  for (const slug of [
    "workbench", "cases", "knowledge", "playlists", "executions", "case-projects",
    "api", "_next", "", "../settings", "cases?query", "/tasks", "https://example.org",
  ]) {
    assert.throws(() => createRegistry({ routes: [{ ...taskPage, slug }] }), /route/);
  }
  assert.throws(() => createRegistry({ routes: [taskPage, taskPage] }), /duplicate/);
  const action = { id: "tasks", component };
  assert.throws(() => createRegistry({ workbenchActions: [action, action] }), /duplicate/);
  assert.throws(() => createRegistry({ workbenchActions: [{ ...action, id: " " }] }), /ID/);
});

test("optional spreadsheet fields are isolated from built-in values", () => {
  const field = { key: "ticket", headers: ["Ticket No"], question: taskPage.title, hint: taskPage.title };
  assert.deepEqual(createRegistry({}).caseImportFields, []);
  assert.deepEqual(createRegistry({ caseImportFields: [field] }).caseImportFields, [field]);
  for (const invalid of [{ ...field, key: "title" }, { ...field, headers: [] }, field]) {
    assert.throws(() => createRegistry({ caseImportFields: [field, invalid] }), /import field/);
  }
});

test("scoped API requests use the core session, encoding, errors and 204 handling", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, "/api/v1/spaces/s1/extensions/tasks/a%20b%3F");
    assert.equal(new URL(url).search, "?filter=x%26y");
    assert.equal(init.credentials, "include");
    assert.equal(init.method, "POST");
    assert.equal(init.body, "{}");
    return Response.json({ id: 1 });
  });
  const request = () => extensionRequest("s1", ["tasks", "a b?"], {
    query: new URLSearchParams({ filter: "x&y" }), method: "POST", body: "{}",
  });
  assert.deepEqual(await request(), { id: 1 });
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 204 }));
  assert.equal(await request(), undefined);
  fetch.mock.mockImplementationOnce(async () => Response.json({ detail: "任务不可用" }, { status: 403 }));
  await assert.rejects(request(), /任务不可用/);
  for (const value of ["", ".", "..", "../auth", "a\\b", "http://example.org"]) {
    assert.throws(() => extensionRequest("s1", [value]), /segment/);
    assert.throws(() => extensionRequest(value, ["tasks"]), /segment/);
  }
  assert.equal(fetch.mock.callCount(), 3);
});
