import assert from "node:assert/strict";
import test from "node:test";
import extensions from "../register";
import { loadTasks } from "../features/execution-tasks/client";

test("the task button and its destination are both registered", () => {
  assert.equal(extensions.workbenchActions.filter(item => item.id === "execution-tasks").length, 1);
  assert.equal(extensions.routes.filter(item => item.slug === "excutiontask").length, 1);
});

test("task requests respect the active space, optional collection and cancellation", async t => {
  const controller = new AbortController();
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new URL(url);
    paths.push(request.pathname + request.search);
    assert.equal(init.signal, controller.signal);
    return Response.json([]);
  });
  await loadTasks("space-a", "one", controller.signal);
  await loadTasks("space-b", undefined, controller.signal);
  assert.deepEqual(paths, [
    "/api/v1/spaces/space-a/extensions/execution-tasks?collection_id=one",
    "/api/v1/spaces/space-b/extensions/execution-tasks",
  ]);
});
