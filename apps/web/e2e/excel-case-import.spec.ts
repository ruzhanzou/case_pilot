import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

async function holdIndexStatus(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/knowledge-sources/*", async route => {
    await gate;
    await route.continue();
  });
  return release;
}

test("mixed Excel rows can be reviewed, exported for repair and imported separately", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const registration = await page.request.post(`${api}/auth/register`, { data: {
    email: `excel-partial-${Date.now()}@casepilot.test`, display_name: "Excel review", password: "CasePilot123!",
  } });
  const space = (await registration.json()).spaces[0].id;
  const collection = (await (await page.request.get(`${api}/spaces/${space}/collections`)).json())[0];
  const book = XLSX.utils.book_new();
  const headers = ["用例标题", "操作步骤", "预期结果", "原编号"];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    headers, ["登录", "提交", "出现欢迎页", "001"], [],
    ["退出", "退出账号", "", "002"], ["保存", "保存设置", "符合预期", "003"],
  ]), "Cases");
  await page.goto(`/workbench/collections/${collection.id}`);
  const composer = page.locator(".principle-composer");
  const upload = composer.locator('input[type="file"]');
  await expect(upload).toBeEnabled();
  // Hold the index status request open until after import. The selected file
  // is sufficient for the preview but must not be sent as evidence yet.
  const release = await holdIndexStatus(page);
  await upload.setInputFiles({
    name: "mixed.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const review = composer.getByRole("button", { name: "预览导入" });
  await expect(review).toBeEnabled({ timeout: 5_000 });
  const input = composer.locator("textarea").first();
  await input.fill("退出后返回登录页。");
  await review.click();
  const dialog = page.getByRole("dialog", { name: "从 Excel 导入用例" });
  await expect(dialog.locator("table")).toContainText("登录");
  await expect(dialog).toContainText("第 4 行");
  await expect(dialog).toContainText("第 5 行");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "下载待补齐用例" }).click();
  const repaired = XLSX.read(await readFile(await (await download).path()));
  expect(XLSX.utils.sheet_to_json(repaired.Sheets[repaired.SheetNames[0]], { header: 1, defval: "" })).toEqual([
    headers, ["退出", "退出账号", "", "002"], ["保存", "保存设置", "符合预期", "003"],
  ]);
  await dialog.getByRole("button", { name: "填写 AI 补齐指令" }).click();
  await expect(input).toHaveValue(/^退出后返回登录页。\n.*第 4、5 行/);
  const list = async () => (await page.request.get(`${api}/collections/${collection.id}/test-cases`)).json();
  expect(await list()).toHaveLength(0);
  await review.click();
  await dialog.getByRole("button", { name: "仅导入 1 条完整用例" }).click();
  await expect(composer).toContainText("已导入 1 条用例");
  expect(await list()).toMatchObject([{ title: "登录" }]);
  await expect(input).toHaveValue(/第 4、5 行/);
  const send = composer.locator('button[type="submit"]');
  await expect(send).toBeDisabled();
  release();
  await expect(send).toBeEnabled({ timeout: 30_000 });
  await expect(review).toHaveCount(0);
  await composer.getByRole("button", { name: "查看 2 条待补齐用例" }).click();
  await expect(dialog.getByRole("button", { name: "下载待补齐用例" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "导入 0 条用例" })).toBeDisabled();
  await dialog.getByRole("button", { name: "取消" }).click();

  XLSX.utils.sheet_add_aoa(repaired.Sheets[repaired.SheetNames[0]], [["返回登录页"], ["显示已保存"]], { origin: "C2" });
  await page.goto(`/cases/${collection.id}`);
  await page.getByRole("button", { name: "从 Excel 导入用例" }).click();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "completed.xlsx", buffer: XLSX.write(repaired, { type: "buffer", bookType: "xlsx" }),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await dialog.getByRole("button", { name: "导入 2 条用例" }).click();
  await expect(dialog).toBeHidden();
  const titles = (await list()).map((row: { title: string }) => row.title);
  expect(titles.sort()).toEqual(["登录", "保存", "退出"].sort());
});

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
    const release = await holdIndexStatus(page);
    // Ensure the first snapshot is pending even when indexing wins the race.
    await page.route("**/api/v1/conversations/*", async route => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const snapshot = await response.json();
      for (const file of snapshot.context.pending_attachments ?? []) file.status = "uploaded";
      await route.fulfill({ response, json: snapshot });
    }, { times: 1 });
    const upload = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/attachments"));
    await input.setInputFiles({ name: "login.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const thread = (await upload).url().replace(/\/attachments$/, "");
    const review = composer.getByRole("button", { name: "预览导入" });
    await expect(review).toBeEnabled({ timeout: 5_000 });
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
    // Creating an import destination must not cancel the pending index refresh
    // for the unbound conversation.
    await composer.locator("textarea").first().fill("根据这份表格生成登录用例");
    const send = composer.locator('button[type="submit"]');
    await expect(send).toBeDisabled();
    release();
    await expect(send).toBeEnabled({ timeout: 10_000 });
    await expect(composer).toContainText("已导入 1 条用例");
    expect((await (await page.request.get(thread)).json()).context.pending_attachments).toHaveLength(1);
    await page.goto(`/cases/${destination.id}/${rows[0].id}`);
    await expect(page.locator(".case-table").getByRole("img", { name: "自动化用例" })).toBeVisible();
    await expect(page.locator(".case-detail .case-automation-original pre")).toHaveJSProperty("textContent", fields.automation_info);
  });
}

test("AI import previews mappings and editable mind map modules before saving", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const registration = await page.request.post(`${api}/auth/register`, { data: {
    email: `excel-ai-${Date.now()}@casepilot.test`, display_name: "Preview", password: "CasePilot123!",
  } });
  const space = (await registration.json()).spaces[0].id;
  const collection = (await (await page.request.get(`${api}/spaces/${space}/collections`)).json())[0];
  const list = async () => (await page.request.get(`${api}/collections/${collection.id}/test-cases`)).json();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["用例名称", "怎么做", "验证点", "模块"],
    ["登录", "点击登录", "显示首页", "账号/登录"],
    ["退出", "点击退出", "显示登录页", ""],
  ]), "Cases");
  await page.route("**/case-import/columns", route => route.fulfill({ json: { matches: [
    { column: 1, field: "test_procedure" }, { column: 2, field: "validation" },
  ] } }));
  await page.route("**/case-import/suggestions", route => route.fulfill({ json: {
    suggestions: [{ row: 3, module: "账号/退出" }],
  } }));
  await page.goto(`/cases/${collection.id}`);
  await page.getByRole("button", { name: "从 Excel 导入用例" }).click();
  const dialog = page.getByRole("dialog", { name: "从 Excel 导入用例" });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "custom.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await expect(dialog).toContainText("缺少必填列");
  const recognize = dialog.getByRole("button", { name: "AI 识别与补齐" });
  await recognize.click({ timeout: 4000 });
  await expect(dialog).toContainText("怎么做 → 操作步骤");
  await expect(dialog.getByLabel("第 3 行模块")).toHaveValue("账号/退出");
  await dialog.getByRole("button", { name: "恢复原表" }).click();
  await expect(dialog.getByRole("button", { name: "导入 0 条用例" })).toBeDisabled();
  await recognize.click();
  await dialog.getByLabel("第 3 行模块").fill("账号/退出登录");
  expect(await list()).toHaveLength(0);
  await dialog.getByRole("button", { name: "导入 2 条用例" }).click();
  await expect(dialog).toBeHidden();
  expect(await list()).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: "登录", module: "账号/登录" }),
    expect.objectContaining({ title: "退出", module: "账号/退出登录" }),
  ]));
  await page.getByRole("button", { name: "用例脑图" }).click();
  await expect(page.locator(`.react-flow__node[data-id="module-${encodeURIComponent("账号/退出登录")}"]`)).toBeVisible();
});

test("chat can review custom Excel headers and reports only the confirmed import", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const registration = await page.request.post(`${api}/auth/register`, { data: {
    email: `excel-chat-${Date.now()}@casepilot.test`, display_name: "Preview", password: "CasePilot123!",
  } });
  const space = (await registration.json()).spaces[0].id;
  const collection = (await (await page.request.get(`${api}/spaces/${space}/collections`)).json())[0];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["场景名", "执行动作", "应看到", "模块"],
    ["登录", "提交", "显示首页", "账号/登录"], ["退出", "点击退出", "", "账号/退出"],
  ]), "Cases");
  await page.goto(`/workbench/collections/${collection.id}`);
  const composer = page.locator(".principle-composer");
  const upload = composer.locator('input[type="file"]');
  await expect(upload).toBeEnabled();
  await upload.setInputFiles({
    name: "custom.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await composer.getByRole("button", { name: "识别「custom.xlsx」中的用例" }).click();
  const dialog = page.getByRole("dialog", { name: "从 Excel 导入用例" });
  const recognize = dialog.getByRole("button", { name: "AI 识别与补齐" });
  await page.route("**/case-import/columns", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await recognize.click();
  await expect(dialog).toContainText("已保留原表预览");
  await page.route("**/case-import/columns", route => route.fulfill({ json: { matches: [
    { column: 0, field: "title" }, { column: 1, field: "test_procedure" }, { column: 2, field: "validation" },
  ] } }));
  await page.route("**/case-import/suggestions", route => route.fulfill({ json: { suggestions: [] } }));
  await recognize.click();
  await dialog.getByRole("button", { name: "仅导入 1 条完整用例" }).click();
  await expect(composer).toContainText("已导入 1 条用例");
  await composer.getByRole("button", { name: "查看 1 条待补齐用例" }).click();
  await expect(dialog.getByText("第 3 行缺少", { exact: false })).toBeVisible();
  await expect(recognize).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "导入 0 条用例" })).toBeDisabled();
});
