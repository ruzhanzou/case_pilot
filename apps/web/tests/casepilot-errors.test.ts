import assert from "node:assert/strict";
import test from "node:test";
import { publicErrorMessage } from "../lib/casepilot-api";

test("server failures suggest retry and preserve the safe model timeout detail", () => {
  assert.equal(publicErrorMessage("internal_error"), "服务请求失败，请稍后重试。");
  const detail = "模型响应超时，请稍后重试。本次未执行操作，原草稿已保留。";
  assert.equal(publicErrorMessage(detail), detail);
});
