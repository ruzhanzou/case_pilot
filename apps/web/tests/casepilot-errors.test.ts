import assert from "node:assert/strict";
import test from "node:test";
import { publicErrorMessage } from "../lib/casepilot-api";

test("stale approval and rewrite errors explain how to continue without raw codes", () => {
  for (const code of ["workbench_run_source_changed", "base_revision_not_found"]) {
    const message = publicErrorMessage(code);
    assert.doesNotMatch(message, /请求参数|_/);
    assert.match(message, /版本|更新/);
    assert.match(message, /重新|刷新/);
  }
});

test("server failures suggest retry and preserve the safe model timeout detail", () => {
  assert.equal(publicErrorMessage("internal_error"), "服务请求失败，请稍后重试。");
  const detail = "模型响应超时，请稍后重试。本次未执行操作，原草稿已保留。";
  assert.equal(publicErrorMessage(detail), detail);
});
