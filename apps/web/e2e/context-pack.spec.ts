import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import * as XLSX from "xlsx";

test.skip(process.env.CASEPILOT_CHAT_PLAN_FIXTURE !== "1", "Requires the scripted context review fixture");
test.use({ video: "off", viewport: { width: 1480, height: 1000 } });

test("Excel → question → versioned Context Pack → review-only candidates", async ({ page }, info) => {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: `context-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "会议主题提醒" });
  const conversation = await post("/conversations", { collection_id: collection.id });
  const url = "/conversations/" + conversation.id;
  await page.goto("/workbench" + url);
  const composer = page.locator(".principle-composer");
  const textarea = composer.locator("textarea");
  await expect(composer.getByText(/集合资料与当前上下文|引用文件/)).toHaveCount(0);
  const context = page.getByLabel("Context Pack", { exact: true });
  await page.getByRole("button", { name: "Context", exact: true }).click();
  const toggle = context.getByRole("switch", { name: "Context Build" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await context.getByRole("button", { name: /参考 Excel/ }).click();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["用例标题", "前置条件", "操作步骤", "预期结果", "优先级"],
    ["主题提醒样例", "已开启主题提醒，主题为火车换乘", "现场说出火车换乘", "显示一条主题提醒", "P1"],
  ]), "主题提醒");
  const sample = XLSX.write(book, { bookType: "xlsx", type: "buffer" });
  writeFileSync(info.outputPath("examples.xlsx"), sample);
  await composer.locator('input[type="file"]').setInputFiles({
    name: "参考用例.xlsx", buffer: sample, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await expect(context.getByText("已引用 1 份表格")).toBeVisible({ timeout: 45_000 });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await textarea.fill("参考表格的用例格式，准备会议主题提醒用例。已开启提醒并配置「火车换乘」，现场说出该主题只提醒一次。也要测试音箱回放。");
  await context.getByRole("button", { name: "构建上下文", exact: true }).click();
  await expect(context).toContainText("等待补充");
  await expect(page.locator(".principle-chat")).toContainText("context-builder");
  await page.screenshot({ path: info.outputPath("question.png") });
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await textarea.fill("只有外置音箱回放同一句话时不触发提醒。生成两条独立用例。");
  await textarea.press("Enter");
  await expect(context).toContainText("v2 · 待核对");
  await expect(context).toContainText("外置音箱回放");
  const state = async () => (await page.request.get(api + url)).json();
  const preview = await state();
  expect(preview.candidates).toHaveLength(0);
  expect(preview.context.context_pack.review.test_points).toBeUndefined();
  await page.screenshot({ path: info.outputPath("pack.png") });
  await context.getByRole("button", { name: "按 Context 生成", exact: true }).click();
  await expect(page.locator(".draft-choice")).toHaveCount(2);
  await expect(page.locator(".principle-case-area")).toContainText("外置音箱单独回放不触发主题提醒");
  const saved = await state();
  expect(saved.candidates).toHaveLength(2);
  for (const row of saved.candidates) {
    expect(row.snapshot.context_pack_version).toBe(2);
    expect(row.snapshot.source_refs.some((ref: { label: string }) => ref.label === "参考用例.xlsx")).toBe(true);
  }
  expect(await (await page.request.get(api + "/collections/" + collection.id + "/test-cases")).json()).toHaveLength(0);
  writeFileSync(info.outputPath("example.json"), JSON.stringify({
    context_pack: saved.context.context_pack,
    candidates: saved.candidates.map((row: { id: string; snapshot: unknown }) => ({ id: row.id, snapshot: row.snapshot })),
  }, null, 2));
  await page.screenshot({ path: info.outputPath("candidates.png") });
  await page.getByRole("button", { name: "Context", exact: true }).click();
  await expect(context).toContainText("v2 · 已用于生成");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await context.getByRole("button", { name: /需求生成/ }).click();
  await textarea.fill("根据需求生成一条录音回放用例");
  const submitted = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await context.getByRole("button", { name: "直接生成候选" }).click();
  const body = (await submitted).postDataJSON();
  expect(body.workbench_action).toBe("generate");
  expect(body.context_pack_version).toBeUndefined();
  await expect(page.locator(".principle-case-area")).toContainText("录音回放");
});
