import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";

test.skip(process.env.CASEPILOT_CODEX_WORKFLOW_ACCEPTANCE !== "1", "Requires the Codex workflow stack");
test.use({ video: "off", viewport: { width: 1440, height: 920 } });
const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";

for (const bound of [true, false]) {
  test(`mixed attachments with preview and send · ${bound ? "workspace" : "landing"}`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
    const post = async (path: string, data: object) => {
      const response = await page.request.post(api + path, { data });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    };
    const user = await post("/auth/register", {
      email: `files-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
    });
    const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "附件回归" });
    const conversation = await post("/conversations", { collection_id: collection.id });
    await page.goto(bound ? "/workbench/conversations/" + conversation.id : "/workbench");
    const form = page.locator(bound ? ".principle-composer" : ".new-conversation__composer");
    await expect(form.locator("textarea")).toBeEnabled();
    const video = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const data = new Promise<Blob>(resolve => { recorder.ondataavailable = e => resolve(e.data); });
      recorder.start();
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = i % 2 === 0 ? "#f1f5f9" : "#f8fafc";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await new Promise(resolve => setTimeout(resolve, 80));
      }
      recorder.stop();
      stream.getTracks().forEach(track => track.stop());
      return Array.from(new Uint8Array(await (await data).arrayBuffer()));
    });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["模块", "状态"], ["登录", "已覆盖"]]), "目录");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["标题", "预期结果"], ["回放录音", "不显示提醒"]]), "详细用例");
    const uploaded = page.waitForResponse(r => r.url().endsWith("/attachments") && r.request().method() === "POST");
    await form.locator('input[type="file"]').setInputFiles([
      { name: "范围.txt", mimeType: "text/plain", buffer: Buffer.from("仅覆盖会议中提醒") },
      { name: "验收用例.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }) },
      { name: "录屏.webm", mimeType: "video/webm", buffer: Buffer.from(video) },
      { name: "登录.png", mimeType: "image/png", buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") },
    ]);
    const result = await uploaded;
    expect(result.status(), await result.text()).toBe(202);
    const send = form.locator("button[type=submit]");
    await expect(send).toBeEnabled({ timeout: 45_000 });
    await form.getByLabel("预览 登录.png").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await form.locator("textarea").press("Enter");
    const sent = page.getByLabel("对话附件", { exact: true });
    await expect(sent.locator(".attachment-open")).toHaveCount(4);
    await sent.getByLabel("预览 范围.txt").click();
    const preview = page.getByLabel("文件预览", { exact: true });
    await expect(preview).toContainText("仅覆盖会议中提醒");
    if (!bound) await dialog.getByLabel("关闭预览").click();
    await sent.getByLabel("预览 录屏.webm").click();
    const player = preview.locator("video");
    await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThan(0);
    await player.evaluate(async (el: HTMLVideoElement) => { el.muted = true; await el.play(); });
    await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
    if (!bound) await dialog.getByLabel("关闭预览").click();
    await sent.getByLabel("预览 验收用例.xlsx").click();
    await expect(preview.getByRole("cell", { name: "已覆盖" })).toBeVisible();
    await preview.getByRole("button", { name: "详细用例" }).click();
    await expect(preview.getByRole("cell", { name: "不显示提醒" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("files.png") });
    if (!bound) return;
    await page.reload();
    await sent.getByLabel("预览 登录.png").click();
    await dialog.getByLabel("关闭预览").click();
    await expect(form.locator(".workbench-reference-files")).toHaveCount(0);
    await page.getByRole("button", { name: "Context", exact: true }).click();
    const context = page.getByLabel("Context Pack", { exact: true });
    await context.getByText(/^引用文件 · 2/).click();
    await context.getByLabel("移除 范围.txt").click();
    await expect(context.getByLabel("移除 范围.txt")).toHaveCount(0);
    await expect(sent.getByLabel("预览 范围.txt")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".workbench-mobile-nav").getByText("对话", { exact: true }).click();
    await expect(form).toBeVisible();
    await sent.getByLabel("预览 验收用例.xlsx").click();
    await expect(preview.getByRole("cell", { name: "已覆盖" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("mobile.png") });
    await page.locator(".workbench-mobile-nav").getByText("对话", { exact: true }).click();
    await form.locator("textarea").fill("请阅读工作表");
    await expect(send).toBeEnabled();
  });
}

test("model choice, Enter and visible planning + Skill", async ({ page }, info) => {
  test.skip(process.env.CASEPILOT_CHAT_PLAN_FIXTURE !== "1", "Requires scripted plan responses");
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const post = async (path: string, data: object) => (await page.request.post(api + path, { data })).json();
  const user = await post("/auth/register", {
    email: `plan-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "提醒回归" });
  const conversation = await post("/conversations", { collection_id: collection.id });
  await page.goto("/workbench/conversations/" + conversation.id);
  const form = page.locator(".principle-composer");
  const model = form.getByLabel("生成模型");
  await model.selectOption("gpt-5.3-codex");
  const input = form.locator("textarea");
  await form.locator('input[type="file"]').setInputFiles({
    name: "需求说明.txt", mimeType: "text/plain", buffer: Buffer.from("检索会议提醒场景"),
  });
  await expect(form.getByLabel("预览 需求说明.txt")).toBeVisible();
  await input.fill("规划验证");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("规划验证\n");
  await input.pressSequentially("先检索，再审阅");
  // Local previews appear before the upload completes and Enter becomes available.
  await expect(form.getByRole("button", { name: "发送", exact: true })).toBeEnabled();
  const request = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await input.press("Enter");
  const body = (await request).postDataJSON();
  expect(body.model_id).toBe("gpt-5.3-codex");
  expect(body.document_ids).toHaveLength(1);
  const live = page.locator(".live-agent-progress");
  await expect(live.locator(".agent-plan")).toContainText("查找用例");
  await expect(live.locator('[data-skill="true"]')).toContainText("inspect_reuse");
  await page.screenshot({ path: info.outputPath("plan.png") });
  await expect(page.locator(".workbench-agent-activity")).toBeVisible();
  await page.reload();
  await expect(model).toHaveValue("gpt-5.3-codex");
  await expect(page.getByLabel("对话附件", { exact: true })).toContainText("需求说明.txt");
  await expect(page.locator(".agent-plan")).toContainText("审阅");
  await expect(page.locator('[data-skill="true"]')).toContainText("已加载");
  await page.screenshot({ path: info.outputPath("history.png") });
  await page.getByRole("button", { name: "工具", exact: true }).click();
  await expect(page.getByRole("button", { name: /检索已有用例/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "用例操作" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("workflow.png") });
});
