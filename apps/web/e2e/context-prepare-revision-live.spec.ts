import { expect, test } from "@playwright/test";
import type { WorkspaceCandidateDto } from "../lib/casepilot-api";

test.skip(process.env.CASEPILOT_CONTEXT_LIVE !== "1", "Requires an isolated real Codex App Server");
test.use({ trace: "off", video: "off", viewport: { width: 3840, height: 2160 } });

test("Context Prepare keeps login scenarios and selected revisions separate on a 4K screen", async ({ page }, info) => {
  test.setTimeout(1_200_000);
  const origin = process.env.CASEPILOT_E2E_API_URL;
  if (!origin || !process.env.CASEPILOT_E2E_BASE_URL) throw new Error("Set both live service URLs");
  const api = origin.replace(/\/$/, "") + "/api/v1";
  const get = async (path: string) => {
    const response = await page.request.get(api + path);
    expect(response.ok(), path).toBeTruthy();
    return response.json();
  };
  const submit = async (suffix: string, click: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(suffix), { timeout: 330_000 }),
      click(),
    ]);
    expect(response.ok(), suffix + " " + response.status()).toBeTruthy();
    return response.json();
  };
  const account = {
    email: "login-" + crypto.randomUUID() + "@casepilot.test",
    password: crypto.randomUUID() + "Qa!", display_name: "登录验收",
  };
  const registration = await page.request.post(api + "/auth/register", { data: account });
  expect(registration.ok()).toBeTruthy();
  await page.context().clearCookies();
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench");
  await page.locator('input[autocomplete="username"]').fill(account.email);
  await page.locator('input[type="password"]').fill(account.password);
  await submit("/auth/login", () => page.locator('form button[type="submit"]').click());

  const prepare = page.getByRole("switch", { name: "先梳理需求" });
  await prepare.click();
  await expect(prepare).toBeChecked();
  await expect(page.getByLabel("梳理深度")).toHaveValue("standard");
  const start = page.getByLabel("写给 CasePilot");
  await start.fill("为豆包 Android 手机号登录生成两条测试用例。只测以下两种情况，各一条。" +
    "都从未登录页开始，离线面板提供虚拟账号和模拟验证码，不发短信。先选择手机号登录并勾选协议，" +
    "输入有效号码并点击继续，进入验证码页。提交有效模拟码后进入对话首页，提交错误模拟码则提示" +
    "「验证码错误」并留在验证码页，仍未登录。不测其他规则。");
  const first = await submit("/messages", () => start.press("Enter"));
  expect(first.action.type).toBe("collection_confirmation");
  const state = () => get("/conversations/" + first.conversation_id);
  expect(await state()).toMatchObject({ collection_id: null, candidates: [] });
  const picker = page.locator(".conversation-collection-picker");
  await picker.getByLabel("新集合名称").fill("Android 登录验收");
  const prepared = await submit("/confirm-collection", () => picker.locator('button[type="submit"]').click());
  expect(prepared.action, prepared.assistant_message?.content).toMatchObject({
    type: "context_pack", status: "ready", version: 1,
  });
  const pack = page.getByRole("region", { name: "Context Pack", exact: true });
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const turn = await submit("/messages", () => pack.getByRole("button", { name: "确认需求并生成测试点" }).click());
  expect(turn.action).toMatchObject({ type: "test_design", point_count: 2 });
  const planned = await state();
  expect(planned.candidates).toHaveLength(0);
  const [design] = planned.context.designs;
  expect(design.context_version).toBe(1);
  await page.screenshot({ path: info.outputPath("login-design.png") });
  await submit("/design", () => page.getByRole("button", { name: /^生成候选用例/ }).click());
  const rows = page.locator(".task-result-cases summary[data-review-item]");
  await expect(rows).toHaveCount(2);
  const drafts: WorkspaceCandidateDto[] = (await state()).candidates;
  expect(drafts).toHaveLength(2);
  for (const { snapshot } of drafts) {
    expect(snapshot.context_pack_version).toBe(1);
    expect(design.points).toContainEqual(expect.objectContaining({
      id: snapshot.test_point_ids?.[0],
      trigger: snapshot.steps.map(s => s.action).filter(Boolean).join("\n"),
    }));
  }
  const target = drafts.find(d => d.snapshot.steps.some(s => s.expected.includes("验证码错误")))!;
  const other = drafts.find(d => d.id !== target.id)!;
  expect(other.snapshot.steps.some(s => s.expected.includes("对话首页"))).toBeTruthy();
  await page.getByRole("button", { name: "对话修改 " + target.ref, exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  const title = "错误验证码提交后仍停留在验证页";
  const priority = target.snapshot.priority === "P0" ? "P1" : "P0";
  const changes = ["只把标题改成「" + title + "」", "只把优先级改为 " + priority];
  for (const [index, change] of changes.entries()) {
    await prompt.fill("原位修改已选的这一条候选，" + change + "，其他字段保持不变。");
    const edit = await submit("/messages", () => prompt.press("Enter"));
    expect(edit.action).toMatchObject({ mode: "rewrite", candidate_ids: [target.id] });
    const current = await state();
    expect(current.candidates).toHaveLength(2);
    expect(current.candidates).toContainEqual(other);
    const updated = current.candidates.find((c: WorkspaceCandidateDto) => c.id === target.id);
    expect(updated).toMatchObject({ ref: target.ref, version: index + 2 });
    expect(updated.snapshot).toEqual({
      ...target.snapshot, title, last_edit: "rewrite", ...(index ? { priority } : {}),
    });
    await page.reload();
    const row = rows.filter({ hasText: title });
    await expect(row.getByRole("button", { name: /加入对话/ })).toHaveAttribute("aria-pressed", "true");
    expect((await state()).candidates).toEqual(current.candidates);
  }
  expect(await get("/collections/" + planned.collection_id + "/test-cases")).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(3840);
  await page.screenshot({ path: info.outputPath("login-revised.png") });
});
