import assert from "node:assert/strict";
import test from "node:test";
import { publishContext, reuseContext } from "../lib/casepilot-api";

test("Context writes pin both collection and project, including unbound projects", async () => {
  const original = globalThis.fetch;
  const requests: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    const { pathname, search } = new URL(String(url));
    requests.push([pathname + search, init?.body && JSON.parse(String(init.body))]);
    return Response.json({ id: "chat" });
  };
  try {
    const unbound = { expected_collection_id: "A", expected_project_id: null };
    const bound = { expected_collection_id: "B", expected_project_id: "example" };
    await publishContext("chat", 1, unbound);
    await reuseContext("chat", 2, 0, bound);
    assert.deepEqual(requests, [
      ["/api/v1/workspaces/chat/context/1/publish", unbound],
      ["/api/v1/workspaces/chat/context/2/reuse?current_version=0", bound],
    ]);
  } finally {
    globalThis.fetch = original;
  }
});
