import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { changeCodexThread, CodexThreadError, sendConversationMessage } from "../lib/casepilot-api";

const dom = new JSDOM("<html><body></body></html>", { url: "http://localhost" });
const originalFetch = globalThis.fetch;
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
// jsdom has no native top layer. The Playwright test covers focus and Escape.
Object.assign(dom.window.HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) { this.open = true; },
  close(this: HTMLDialogElement) { this.open = false; },
});
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { I18nProvider } = await import("../lib/i18n");
const { CodexThreadControl, sharedThread } = await import("../components/codex-thread-control");
const thread = { shared: true, version: 0, active: false } as const;

afterEach(() => { globalThis.fetch = originalFetch; });
after(() => dom.window.close());

test("only bound Codex workspaces with the current collection's thread can opt in", () => {
  const workspace = { collection_id: "a", context: { codex_thread: thread } };
  assert.deepEqual(sharedThread(workspace, "a", true), thread);
  assert.equal(sharedThread(workspace, "a", false), undefined);
  assert.equal(sharedThread(workspace, "b", true), undefined);
  assert.equal(sharedThread({ ...workspace, collection_id: null }, "", true), undefined);
  for (const value of [undefined, {}, { ...thread, shared: false }, { ...thread, version: -1 }]) {
    assert.equal(sharedThread({ ...workspace, context: { codex_thread: value } }, "a", true), undefined);
  }
});

test("the header shows the current Thread and defers recovery details until confirmation", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const actions: string[] = [];
  const render = (disabled: boolean, active: boolean, version = 0) => act(async () => {
    root.render(createElement(I18nProvider, null, createElement(CodexThreadControl, {
      thread: { ...thread, active, version }, disabled, onAction: action => { actions.push(action); },
    })));
  });
  const control = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  const dialog = () => container.querySelector<HTMLDialogElement>("dialog[open]");
  const click = (element: HTMLElement) => act(async () => element.click());
  try {
    await render(true, true);
    assert.match(container.textContent!, /Shared Thread #1/i);
    assert.match(container.textContent!, /members/i);
    assert.ok(control("New Thread").disabled && control("Compact Thread").disabled);
    await render(false, false, 7);
    assert.match(container.textContent!, /Shared Thread #8/);
    assert.ok(control("Compact Thread").disabled);
    assert.doesNotMatch(container.textContent!, /20.*turns/i);
    await click(control("New Thread"));
    const content = dialog()!.textContent!;
    assert.match(content, /everyone/i);
    assert.match(content, /history.*test designs.*cases/i);
    assert.match(content, /20.*turns.*5.*attachments/i);
    assert.match(content, /members may see/i);
    await click(dialog()!.querySelector("button")!);
    assert.equal(dialog(), null);
    assert.deepEqual(actions, []);
    await click(control("New Thread"));
    await click(dialog()!.querySelector("button:last-child")!);
    await render(false, true, 9);
    await click(control("Compact Thread"));
    assert.match(dialog()!.textContent!, /everyone.*summary.*details/i);
    // A stale confirmation cannot act on a different Thread.
    await render(false, true, 10);
    assert.equal(dialog(), null);
    await click(control("Compact Thread"));
    await click(dialog()!.querySelector("button:last-child")!);
    assert.deepEqual(actions, ["reset", "compact"]);
  } finally { await act(async () => root.unmount()); }
});

test("reset pins the collection and version, sends include version zero but legacy sends omit it", async () => {
  const calls: { path: string; method?: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ path: new URL(String(url)).pathname, method: init?.method, body: JSON.parse(String(init?.body)) });
    return Response.json({ context: { codex_thread: { ...thread, version: 1 } } });
  };
  await changeCodexThread("conversation", "collection", 0, "reset");
  assert.deepEqual(calls[0], { method: "POST", path: "/api/v1/workspaces/conversation/codex-thread/reset",
    body: { expected_collection_id: "collection", base_version: 0 } });
  const input = { content: "hello", scope: "current", modelId: "auto" } as const;
  await sendConversationMessage("conversation", { ...input, codexThreadVersion: 0 });
  await sendConversationMessage("conversation", { ...input, workbenchAction: "search", codexThreadVersion: 2 });
  await sendConversationMessage("conversation", input);
  assert.equal(calls[1].body.codex_thread_version, 0);
  assert.equal(calls[2].body.codex_thread_version, 2);
  assert.equal("codex_thread_version" in calls[3].body, false);
  await changeCodexThread("conversation", "collection", 2, "compact");
  assert.deepEqual(calls[4], { method: "POST", path: "/api/v1/workspaces/conversation/codex-thread/compact",
    body: { expected_collection_id: "collection", base_version: 2 } });
});

test("thread conflicts and failed compaction remain distinguishable without automatic replay", async () => {
  let requests = 0;
  const codes = ["codex_thread_busy", "codex_thread_version_conflict", "codex_thread_missing",
    "codex_thread_compaction_failed", "codex_thread_incompatible"];
  for (const detail of codes) {
    const status = detail.endsWith("failed") ? 502 : 409;
    globalThis.fetch = async () => { requests++; return Response.json({ detail }, { status }); };
    await assert.rejects(changeCodexThread("conversation", "collection", 3, "compact"),
      e => e instanceof CodexThreadError && e.code === detail);
  }
  assert.equal(requests, codes.length);
});
