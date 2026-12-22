import assert from "node:assert/strict";
import test from "node:test";
import { collectionFieldChanges } from "../lib/collection-fields";
import {
  confirmConversationOperationCollection, confirmWorkbenchCollectionProposal,
  createCollection, updateCollection,
} from "../lib/casepilot-api";

const fields = [{ key: "ticket" }];

test("only registered, nonblank collection fields are submitted on creation", () => {
  assert.equal(collectionFieldChanges([], { ticket: "001" }), undefined);
  assert.equal(collectionFieldChanges(fields, { ticket: "  " }), undefined);
  assert.deepEqual(collectionFieldChanges(fields, { ticket: " 001 ", extra: "x" }), { ticket: "001" });
});

test("edits omit untouched fields and preserve other extensions when clearing a value", () => {
  const original = { ticket: "001", extra: "keep" };
  assert.equal(collectionFieldChanges(fields, {}, original), undefined);
  assert.equal(collectionFieldChanges(fields, { ticket: " 001 " }, original), undefined);
  assert.deepEqual(collectionFieldChanges(fields, { ticket: " " }, original), { extra: "keep" });
  assert.deepEqual(collectionFieldChanges(fields, { ticket: "" }, { ticket: "001" }), {});
  assert.equal(original.ticket, "001");
});

test("collection requests carry field changes only for explicit writes", async t => {
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({});
  });
  const customFields = { ticket: "001" };
  await createCollection("space", { name: "Login", description: "", custom_fields: customFields });
  await updateCollection("collection", { custom_fields: {} });
  await updateCollection("collection", { name: "Rename", custom_fields: undefined });
  await confirmConversationOperationCollection("op", { createCollectionName: "New", createCollectionFields: customFields });
  await confirmConversationOperationCollection("op", { collectionId: "existing", createCollectionFields: customFields });
  await confirmWorkbenchCollectionProposal("conversation", "proposal", { name: "Create", custom_fields: customFields });
  assert.deepEqual(bodies, [
    { name: "Login", description: "", custom_fields: customFields },
    { custom_fields: {} },
    { name: "Rename" },
    { create_collection_name: "New", create_collection_fields: customFields },
    { collection_id: "existing" },
    { name: "Create", custom_fields: customFields },
  ]);
});
