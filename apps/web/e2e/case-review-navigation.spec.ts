import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1560, height: 910 } });

async function openWorkspace(page: Page, mode: "list" | "candidates" | "changes" | "findings") {
  const collection = { id: "alpha", space_id: "space", name: "账号登录", lifecycle_status: "maintenance", case_count: 4, mind_map_notes: [] };
  const cases = ["手机号登录", "解绑设备", "验证码登录", "扫码登录"].map((title, index) => ({
    id: `case-${index}`, case_key: `TC-0${index}`, title, collection_ids: ["alpha"],
    current_revision_id: `revision-${index}`, revision_number: 1, module: index === 1 ? "设备" : "账号",
    priority: index === 3 ? "P1" : "P0", case_type: "功能", tags: ["Smoke"], source: "manual", source_refs: [],
    preconditions: ["账号已注册"], steps: [{ id: "step", action: title, expected: "显示确认信息" }],
  }));
  const candidates = mode === "candidates" ? cases.map((snapshot, position) => ({
    id: snapshot.id, ref: snapshot.case_key, snapshot, position, version: 1, included: true, status: "candidate",
  })) : [];
  const change = { id: "change", status: "ready", items: cases.map(row => ({
    ref: row.id, target_type: "formal", operation: "modify", status: "pending",
    base_snapshot: row, proposed_snapshot: { ...row, title: `验证${row.title}` },
    field_diff: [{ field: "title", before: row.title, after: `验证${row.title}` }],
  })) };
  const intent = mode === "changes" ? "CASE_MODIFY" : mode === "findings" ? "CASE_REVIEW" : "CASE_GENERATE";
  const report = mode === "findings" ? {
    summary: "检查结果", limitations: [],
    findings: cases.map(row => ({ title: row.title, severity: "medium", case_refs: [row.id],
      recommendation: "补全验证点", evidence: "验证点不明确" })),
  } : undefined;
  const operation = { id: "op", intent, sequence: 0, status: "awaiting_confirmation", target: {}, payload: {},
    related_change_set_id: mode === "changes" ? change.id : undefined,
    result: { candidate_ids: candidates.map(item => item.id) } };
  const workspace = {
    id: "workspace", space_id: "space", collection_id: "alpha", status: "active", title: collection.name,
    context: { phase: candidates.length ? "candidate_review" : "maintenance", active_view: mode === "list" ? "list" : "plan" },
    test_briefs: [], candidates, workflow_runs: [],
    messages: mode === "list" ? [] : [{ id: "answer", role: "assistant", intent, status: "awaiting_confirmation", content: "待审阅",
      metadata: { operation_id: "op", change_set_id: operation.related_change_set_id, analysis_report: report }, citations: [], target_case_ids: [] }],
    operation_plan: mode === "list" ? null : { operations: [operation] },
  };
  const writes: string[] = [];
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET" && !path.endsWith("/state") && !path.endsWith("/workspace")) writes.push(path);
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA", spaces: [{ id: "space", name: "测试空间", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { models: [{ id: "auto", label: "Auto" }], default_model_id: "auto" };
    else if (path.endsWith("/spaces/space/collections")) data = [collection];
    else if (path.endsWith("/collections/alpha")) data = collection;
    else if (path.endsWith("/test-cases")) data = cases;
    else if (path.endsWith("/case-change-sets/change")) data = change;
    else if (path.endsWith("/workspace") || /\/(workspaces|conversations)\//.test(path)) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/collections/alpha");
  return writes;
}

test("workspace arrows follow combined filters without writing a selection or stealing input keys", async ({ page }, info) => {
  const writes = await openWorkspace(page, "list");
  const filters = page.getByRole("region", { name: "用例筛选" });
  const rows = page.locator(".principle-case-row");
  const details = page.locator(".principle-inspector");
  const add = filters.getByRole("button", { name: "添加条件" });
  await add.click();
  await filters.getByLabel("条件 1 值").fill("登录");
  await add.click();
  await filters.getByLabel("条件 2 字段").selectOption("priority");
  await filters.getByLabel("条件 2 值").selectOption("P0");
  await expect(rows).toHaveCount(2);
  await filters.getByLabel("条件组合方式").selectOption("or");
  await expect(rows).toHaveCount(4);
  await filters.getByLabel("条件组合方式").selectOption("and");
  await rows.first().getByRole("button", { name: /手机号登录/ }).click();
  await expect(details).toBeFocused();
  await expect(details.getByLabel("上一条用例")).toBeDisabled();
  await details.getByLabel("下一条用例").click();
  await expect(details.locator("h2")).toHaveText("验证码登录");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(rows.last().locator(":scope > button")).toBeFocused();
  await rows.first().getByRole("button", { name: /手机号登录/ }).click();
  await page.keyboard.press("ArrowDown");
  await expect(details.locator("h2")).toHaveText("验证码登录");
  await expect(rows.last().locator(":scope > button")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(details.locator("h2")).toHaveText("验证码登录");
  await filters.getByLabel("条件 1 值").press("ArrowUp");
  await page.locator(".principle-composer textarea").press("ArrowUp");
  await details.press("Shift+ArrowUp");
  await expect(details.locator("h2")).toHaveText("验证码登录");
  await details.press("ArrowUp");
  await expect(details.locator("h2")).toHaveText("手机号登录");
  await expect(rows.locator("input:checked")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("workbench-filters.png") });
  await filters.getByLabel("条件 1 值").fill("不存在");
  await expect(rows).toHaveCount(0);
  await details.press("ArrowDown");
  await expect(details.locator("h2")).toHaveText("手机号登录");
  await filters.getByRole("button", { name: "收起条件" }).click();
  await filters.getByRole("button", { name: "清空筛选" }).click();
  await expect(rows).toHaveCount(4);
  expect(writes).toEqual([]);
});

for (const mode of ["candidates", "changes"] as const) {
  test(`task ${mode} open the previous and next matching case without accepting edits`, async ({ page }, info) => {
    const writes = await openWorkspace(page, mode);
    const result = page.locator(".case-task-detail");
    const filters = result.getByRole("region", { name: "用例筛选" });
    await filters.getByRole("button", { name: "添加条件" }).click();
    await filters.getByLabel("条件 1 字段").selectOption("module");
    await filters.getByLabel("条件 1 值").fill("账号");
    const summaries = result.locator("[data-review-item]");
    await expect(summaries).toHaveCount(3);
    await expect(result).toContainText("已选范围包含筛选外的 1 条");
    const drawer = page.getByRole("dialog", { name: "用例详情" });
    if (mode === "candidates") {
      await summaries.first().getByRole("checkbox").press("ArrowDown");
      await expect(drawer).toHaveCount(0);
    }
    const initialHeight = await summaries.first().evaluate(node => node.parentElement!.offsetHeight);
    await summaries.first().click();
    await expect(drawer.getByRole("heading", { name: "手机号登录", exact: true })).toBeVisible();
    await expect(drawer.getByLabel("上一条用例")).toBeDisabled();
    // A short case should leave the list visible without a full-height empty panel.
    const bounds = await drawer.boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(mode === "changes" ? 520 : 404);
    expect(bounds!.height).toBeLessThan(650);
    expect(await drawer.locator(".case-drawer-body").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (mode === "candidates") {
      await expect(summaries.first()).toContainText("P0");
      await expect(summaries.first()).not.toContainText("关联测试点 0 个");
      await expect(drawer).not.toContainText("未记录来源");
      await expect(drawer).not.toContainText("未提供测试点关联");
    }
    expect(await summaries.first().evaluate(node => node.parentElement!.offsetHeight)).toBe(initialHeight);
    await page.keyboard.press("ArrowDown");
    await expect(drawer.locator("h2")).toHaveText("验证码登录");
    await expect(drawer).toContainText("2 / 3");
    await drawer.getByLabel("下一条用例").click();
    await expect(drawer.locator("h2")).toHaveText("扫码登录");
    await expect(drawer.getByLabel("下一条用例")).toBeDisabled();
    await page.keyboard.press("ArrowUp");
    await expect(drawer.locator("h2")).toHaveText("验证码登录");
    await page.screenshot({ path: info.outputPath(`${mode}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(summaries.nth(1)).toBeFocused();
    await expect(filters.getByLabel("条件 1 值")).toHaveValue("账号");
    await summaries.first().click();
    await expect(drawer).toBeVisible();
    if (mode === "candidates") {
      await expect(result.locator("summary input:checked")).toHaveCount(3);
      await expect(drawer).toContainText("显示确认信息");
      await drawer.getByRole("checkbox", { name: "纳入此用例" }).press("ArrowDown");
      await expect(drawer.locator("h2")).toHaveText("验证码登录");
      await page.keyboard.press("ArrowUp");
      await expect(drawer.locator("h2")).toHaveText("手机号登录");
      await result.getByRole("button", { name: "编辑候选", exact: true }).click();
      const editor = page.locator(".principle-candidate-editor");
      await editor.locator("input").first().fill("未保存的标题");
      await page.locator(".principle-inspector").press("ArrowDown");
      await expect(editor.locator("input").first()).toHaveValue("未保存的标题");
      await expect(editor).toContainText("请先保存候选修改");
    } else {
      await expect(drawer).toContainText("验证手机号登录");
      await expect(drawer).toContainText("显示确认信息");
      await drawer.getByLabel("标题", { exact: true }).uncheck();
      await expect(drawer.getByRole("status")).toContainText("仅保存勾选的字段");
      await page.keyboard.press("ArrowDown");
      await expect(drawer.locator("h2")).toHaveText("验证码登录");
      await expect(drawer.getByLabel("标题", { exact: true })).toBeChecked();
      await page.keyboard.press("ArrowUp");
      await expect(drawer.getByLabel("标题", { exact: true })).not.toBeChecked();
      await page.keyboard.press("Escape");
      await summaries.first().click();
      await expect(drawer.getByLabel("标题", { exact: true })).not.toBeChecked();
      await page.mouse.click(80, 180);
      await expect(drawer).toHaveCount(0);
    }
    expect(writes).toEqual([]);
  });
}

test("review findings navigate case links and ignore hidden findings", async ({ page }) => {
  const writes = await openWorkspace(page, "findings");
  const result = page.locator(".case-review-plan");
  await result.getByRole("button", { name: "添加条件" }).click();
  await result.getByLabel("条件 1 值").fill("登录");
  await expect(result.locator(".case-review-plan__finding")).toHaveCount(3);
  await result.getByRole("button", { name: "TC-00", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await expect(drawer).toContainText("验证点不明确");
  await page.keyboard.press("ArrowDown");
  await expect(drawer.locator("h2")).toHaveText("验证码登录");
  await drawer.getByLabel("关闭用例详情").click();
  await expect(result.getByRole("button", { name: "TC-02", exact: true })).toBeFocused();
  await expect(result.locator("input:checked")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("narrow workbench keeps the filter controls reachable above the list", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page, "list");
  await page.getByRole("button", { name: "结果与审阅", exact: true }).click();
  const filters = page.getByRole("region", { name: "用例筛选" });
  await filters.getByRole("button", { name: "添加条件" }).click();
  await filters.getByLabel("条件 1 值").fill("登录");
  await expect(page.locator(".principle-case-row")).toHaveCount(3);
  expect(await filters.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await filters.getByRole("button", { name: "收起条件" }).click();
  await page.screenshot({ path: info.outputPath("narrow-filters.png") });
  await page.locator(".principle-case-row > button").first().click();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".principle-inspector h2")).toHaveText("验证码登录");
});

test("narrow review drawer fits the viewport and returns to the current case", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page, "candidates");
  await page.getByRole("button", { name: "结果与审阅", exact: true }).click();
  const rows = page.locator(".task-result-cases [data-review-item]");
  await rows.first().click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await drawer.getByLabel("下一条用例").click();
  await expect(drawer.locator("h2")).toHaveText("解绑设备");
  await expect(drawer.getByRole("button", { name: "编辑候选" })).toBeInViewport();
  await expect.poll(async () => {
    const bounds = await drawer.boundingBox();
    return bounds && Math.round(bounds.y + bounds.height);
  }).toBe(844);
  expect(await drawer.locator(".case-drawer-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile-drawer.png"), animations: "disabled" });
  await drawer.getByLabel("关闭用例详情").click();
  await expect(rows.nth(1)).toBeFocused();
});
