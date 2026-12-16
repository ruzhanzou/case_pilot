import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

for (const mode of ["new", "workspace"] as const) {
  test(`${mode} chat can preview and explicitly import an Excel attachment`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
    const registration = await page.request.post(`${api}/auth/register`, { data: {
      email: `excel-import-${mode}-${Date.now()}@casepilot.test`,
      display_name: "Import test", password: "CasePilot123!",
    } });
    expect(registration.status()).toBe(201);
    const spaceId = (await registration.json()).spaces[0].id;
    const catalog = `${api}/spaces/${spaceId}/collections`;
    const collection = (await (await page.request.get(catalog)).json())[0];
    const fields = {
      title: "  Login  ", description: "  Sign in\nwith a valid account  ",
      test_procedure: "1. Enter details\n2. Submit", validation: "1. Accepted\n2. Signed in",
      automation_info: "  run_login(0)  ",
    };
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ["title", "description", "test procedure", "vaildtion", "automation_info"],
      Object.values(fields),
    ]), "Cases");
    await page.goto(mode === "new" ? "/workbench" : `/workbench/collections/${collection.id}`);
    const composer = page.locator(mode === "new" ? ".new-conversation__composer" : ".principle-composer");
    const input = composer.locator('input[type="file"]');
    await expect(input).toBeEnabled();
    const upload = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/attachments"));
    await input.setInputFiles({ name: "login.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const thread = (await upload).url().replace(/\/attachments$/, "");
    const review = composer.getByRole("button", { name: "预览导入" });
    await expect(review).toBeEnabled({ timeout: 60_000 });
    await expect(composer).toContainText("首张表识别到 1 条用例");
    if (mode === "new") await expect(composer).toContainText("随需求发送即可，无需导入");
    await expect(composer.locator(".case-import__question")).toHaveCount(0);
    await review.click();
    const dialog = page.getByRole("dialog", { name: "从 Excel 导入用例" });
    await expect(dialog.locator("table")).toContainText("run_login(0)");
    await dialog.getByRole("button", { name: "取消" }).click();
    const list = async (id: string) => (await page.request.get(`${api}/collections/${id}/test-cases`)).json();
    expect(await list(collection.id)).toHaveLength(0);
    await review.click();
    const confirm = dialog.getByRole("button", { name: "导入 1 条用例" });
    if (mode === "new") {
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("目标用例集合").selectOption("new");
      await dialog.getByLabel("集合名称").fill("New import");
    } else {
      await expect(dialog.locator("select")).toHaveCount(0);
    }
    await confirm.click();
    await expect(composer).toContainText("已导入 1 条用例");
    const destination = mode === "new"
      ? (await (await page.request.get(catalog)).json()).find((item: { name: string }) => item.name === "New import")
      : collection;
    const rows = await list(destination.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].import_fields).toEqual(fields);
    expect(rows[0].steps).toHaveLength(2);
    expect((await (await page.request.get(thread)).json()).context.pending_attachments).toHaveLength(1);
    await page.goto(`/cases/${destination.id}/${rows[0].id}`);
    await expect(page.locator(".case-table").getByRole("img", { name: "自动化用例" })).toBeVisible();
    await expect(page.locator(".case-detail .case-automation-original pre")).toHaveJSProperty("textContent", fields.automation_info);
  });
}
