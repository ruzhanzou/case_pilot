import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { readLocalDraft, removeLocalDraft } from "../features/workbench/local-draft";
import { clampPanelWidth, panelWidthAfterMove } from "../features/workbench/panel-width";

test("a late response preserves a new edit even when the text is identical", () => {
  const storage = new JSDOM("", { url: "https://example.org" }).window.sessionStorage;
  const next = { workspaceId: "a", text: "new", base: 7 };
  storage.setItem("casepilot.draft.v2:a", JSON.stringify(next));
  assert.equal(removeLocalDraft("a", "new", 6, storage), false);
  assert.deepEqual(readLocalDraft("a", storage), next);
  assert.equal(removeLocalDraft("a", "new", 7, storage), true);
  assert.equal(readLocalDraft("a", storage), null);
});

test("draft recovery enforces conversation and revision, keeping legacy text usable", () => {
  const storage = new JSDOM("", { url: "https://example.org" }).window.sessionStorage;
  for (const edit of [{ workspaceId: "b", base: 1 }, { workspaceId: "a", base: -1 }]) {
    storage.setItem("casepilot.draft.v2:a", JSON.stringify({ ...edit, text: "invalid" }));
    assert.equal(readLocalDraft("a", storage), null);
  }
  storage.setItem("casepilot.draft.v1:a", "legacy");
  assert.deepEqual(readLocalDraft("a", storage), { workspaceId: "a", text: "legacy", base: 0 });
});

test("panel resizing follows the handle direction and clamps invalid restored widths", () => {
  assert.equal(panelWidthAfterMove("chat", 360, 16), 376);
  assert.equal(panelWidthAfterMove("inspector", 300, 16), 284);
  assert.equal(panelWidthAfterMove("inspector", 300, 40), 280);
  assert.equal(panelWidthAfterMove("chat", 700, 60), 720);
  assert.equal(clampPanelWidth("chat", NaN), 360);
  assert.equal(clampPanelWidth("inspector", Infinity), 300);
});
