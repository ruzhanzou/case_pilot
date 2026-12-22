import assert from "node:assert/strict";
import test from "node:test";
import { mergeCaseEdit } from "../lib/case-edit";
import type { TestCaseDto } from "../lib/casepilot-api";

const original: TestCaseDto = {
  collection_ids: ["auth"], revision_number: 1, created_at: "",
  id: "a", current_revision_id: "v1", case_key: "QA-01", title: "登录",
  tags: ["smoke"], priority: "P1", module: "账号", case_type: "功能",
  preconditions: [], source: "manual", source_refs: [],
  steps: [{ id: "s1", action: "登录", expected: "登录成功" }],
};

test("inspector edits retain independent map changes and current step identities", () => {
  const latest = { ...original, current_revision_id: "v2", priority: "P0" as const,
    steps: [{ id: "s2", action: "登录", expected: "进入首页" }] };
  const input = { ...original, title: "验证码登录", description: "", steps: [{ action: "登录", expected: "登录成功" }] };
  const merged = mergeCaseEdit(original, latest, input);
  assert.equal(merged?.title, "验证码登录");
  assert.equal(merged?.priority, "P0");
  assert.deepEqual(merged?.steps, latest.steps);
  assert.equal(original.steps[0].expected, "登录成功");
});

test("do not silently overwrite a concurrent edit or a different case", () => {
  const latest = { ...original, current_revision_id: "v2", title: "已改名" };
  assert.equal(mergeCaseEdit(original, latest, { ...original, title: "新标题" }), null);
  assert.equal(mergeCaseEdit(original, { ...original, id: "b" }, original), null);
  assert.equal(mergeCaseEdit(original, latest, { ...original, title: latest.title })?.title, latest.title);
});
