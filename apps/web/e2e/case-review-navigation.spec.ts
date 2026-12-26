import { expect, test, type Page } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.use({ viewport: { width: 1560, height: 910 } });

async function openWorkspace(page: Page, mode: "list" | "candidates" | "changes" | "findings", {
  singleModule = false, generated = false, locale = "zh-CN", stepsByCase = [], extraCases = 0,
}: { singleModule?: boolean; generated?: boolean; locale?: string; stepsByCase?: { action: string; expected: string }[][]; extraCases?: number } = {}) {
  const collection = { id: "alpha", space_id: "space", name: "账号登录", lifecycle_status: "maintenance", case_count: 4, mind_map_notes: [] };
  const cases = ["手机号登录", "解绑设备", "验证码登录", "扫码登录"].map((title, index) => ({
    id: `case-${index}`, case_key: `TC-0${index}`, title, collection_ids: ["alpha"],
    current_revision_id: `revision-${index}`, revision_number: 1, module: index === 1 && !singleModule ? "设备" : "账号",
    priority: index === 3 ? "P1" : "P0", case_type: "功能", tags: ["Smoke"], source: "manual", source_refs: [],
    preconditions: ["账号已注册"], steps: stepsByCase[index] ?? [{ id: "step", action: title, expected: "显示确认信息" }],
  }));
  for (let i = 0; i < extraCases; i++) {
    cases.push({ ...cases[0], id: `more-${i}`, case_key: `ROW-${i}`, title: `订单明细 ${i}` });
  }
  collection.case_count = cases.length;
  const candidates = mode === "candidates" ? cases.map((snapshot, position) => ({
    id: snapshot.id, ref: generated ? `codex-batch-${position + 1}` : snapshot.case_key, snapshot, position, version: 1, included: true, status: "candidate",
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
    context: { phase: candidates.length ? "candidate_review" : "maintenance",
      active_view: mode === "list" ? "list" : "plan", draft_text: "", draft_revision: 0 },
    test_briefs: [], candidates, candidate_history: candidates, workflow_runs: [],
    messages: mode === "list" ? [] : [{ id: "answer", role: "assistant", intent, status: "awaiting_confirmation", content: "待审阅",
      metadata: { operation_id: "op", change_set_id: operation.related_change_set_id, analysis_report: report }, citations: [], target_case_ids: [] }],
    operation_plan: mode === "list" ? null : { operations: [operation] },
  };
  const writes: string[] = [];
  await page.addInitScript(value => localStorage.setItem("casepilot.locale.v1", value), locale);
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/workspaces/workspace") && route.request().method() === "PATCH") {
      const edit = route.request().postDataJSON();
      if (edit.draft_text !== undefined) {
        expect(edit.draft_base_revision).toBe(workspace.context.draft_revision);
        workspace.context.draft_text = edit.draft_text;
        workspace.context.draft_revision++;
      }
    }
    if (route.request().method() !== "GET" && !path.endsWith("/state") && !path.endsWith("/workspace")) writes.push(path);
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA", spaces: [{ id: "space", name: "测试空间", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { models: [{ id: "auto", label: "Auto" }], default_model_id: "auto" };
    else if (path.endsWith("/spaces/space/collections")) data = [collection];
    else if (path.endsWith("/collections/alpha")) data = collection;
    else if (path.endsWith("/test-cases")) data = cases;
    else if (path.endsWith("/case-change-sets/change")) data = change;
    else if (path.includes("/workspace-candidates/") && route.request().method() === "PATCH") {
      const row = candidates.find(item => item.id === path.split("/").at(-1))!;
      const { base_version, snapshot, included } = route.request().postDataJSON();
      expect(base_version).toBe(row.version);
      if (snapshot) { row.snapshot = snapshot; row.version++; }
      if (included !== undefined) row.included = included;
      data = row;
    }
    else if (path.endsWith("/workspace") || /\/(workspaces|conversations)\//.test(path)) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/collections/alpha");
  return writes;
}

test("large lists mount nearby rows and keep search and keyboard navigation across the full collection", async ({ page }) => {
  await openWorkspace(page, "list", { extraCases: 500 });
  const rows = page.locator(".principle-case-row");
  await expect(rows.first()).toContainText("手机号登录");
  expect(await rows.count()).toBeLessThan(150);
  const area = page.locator(".principle-case-area");
  await area.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const last = rows.filter({ hasText: "订单明细 499" });
  await expect(last).toBeVisible();
  await last.getByRole("button").first().click();
  await page.keyboard.press("ArrowUp");
  await expect(rows.locator('button[aria-pressed="true"]')).toContainText("订单明细 498");
  await page.locator('.workbench-case-filter input[type="search"]').fill("订单明细 222");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("订单明细 222");
});

test("the list inspector displays procedure and validation as independent ordered sections", async ({ page }, info) => {
  const writes = await openWorkspace(page, "list", { locale: "en", stepsByCase: [
    [{ action: "Enter the **account**", expected: "The account name appears" },
      { action: "Select sign in", expected: "" }],
    [{ action: "Remove the device", expected: "The device disappears" },
      { action: "", expected: "The device session ends" }],
    [{ action: "Request a code", expected: "   " }],
  ] });
  await page.locator(".principle-case-row").first().getByRole("button").first().click();
  const inspector = page.locator(".principle-inspector");
  const procedure = inspector.getByRole("region", { name: "Procedure" });
  const validation = inspector.getByRole("region", { name: "Validation" });
  await expect(procedure.getByRole("listitem")).toHaveText(["1Enter the account", "2Select sign in"]);
  await expect(validation.getByRole("listitem")).toHaveText(["1The account name appears"]);
  await inspector.screenshot({ path: info.outputPath("case-sections.png") });
  await inspector.getByLabel("Next case").click();
  await expect(procedure.getByRole("listitem")).toHaveText(["1Remove the device"]);
  await expect(validation.getByRole("listitem")).toHaveText(["1The device disappears", "2The device session ends"]);
  await inspector.getByLabel("Next case").click();
  await expect(validation).toContainText("No validation recorded.");
  await expect(validation.getByRole("listitem")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("mobile candidate details wrap long procedure and validation text and keep editable fields separate", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const action = "输入账号" + "A".repeat(120);
  const expected = "显示账号" + "B".repeat(130);
  await openWorkspace(page, "candidates", { stepsByCase: [[{ action, expected }]] });
  await page.getByRole("button", { name: "结果与审阅" }).click();
  await page.locator(".task-result-cases [data-review-item]").first().click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await expect(drawer.getByRole("region", { name: "操作步骤" })).toContainText(action);
  await expect(drawer.getByRole("region", { name: "预期结果" })).toContainText(expected);
  expect(await drawer.locator(".case-drawer-body").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await drawer.screenshot({ path: info.outputPath("mobile-sections.png") });
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(drawer.getByLabel(/操作步骤/)).toHaveValue(action);
  await expect(drawer.getByLabel(/用例校验点/)).toHaveValue(expected);
  await expect(drawer.getByRole("region", { name: "预期结果" })).toHaveCount(0);
});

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

test("a single-module batch keeps repeated metadata in the expanded case and row actions keyboard accessible", async ({ page }) => {
  await page.setViewportSize({ width: 1422, height: 699 });
  const writes = await openWorkspace(page, "candidates", { singleModule: true });
  const row = page.locator(".task-result-cases [data-review-item]").first();
  await expect(row.locator(".case-row-meta")).toHaveText("TC-00");
  await expect(row.locator(".task-source-badge")).toHaveText("全新生成");
  await expect(row.getByRole("checkbox")).toBeChecked();
  const edit = row.getByRole("button", { name: "编辑 TC-00" });
  await expect(edit).toHaveCSS("opacity", "0");
  const area = page.locator(".principle-case-area");
  const initialWidth = (await area.boundingBox())!.width;
  const chatWidth = (await page.locator(".principle-chat").boundingBox())!.width;
  await row.focus();
  await expect(edit).toHaveCSS("opacity", "1");
  await row.press("Enter");
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await expect(drawer.locator(".case-drawer-meta")).toContainText("已生成");
  await expect(drawer.locator(".case-drawer-meta")).toContainText("账号 · 功能");
  expect(await drawer.evaluate(node => node.matches(":modal"))).toBe(false);
  const list = (await area.boundingBox())!;
  const detail = (await drawer.boundingBox())!;
  expect(list.width).toBeGreaterThanOrEqual(350);
  expect(list.width).toBeLessThan(initialWidth);
  expect(detail.width).toBe(Math.round(initialWidth * 0.42));
  await expect(row.locator(".task-candidate-title")).toHaveCSS("font-size", "14px");
  await expect(drawer.locator("h2")).toHaveCSS("font-size", "17px");
  expect(list.x + list.width).toBeCloseTo(detail.x, 0);
  expect(list.y).toBeCloseTo(detail.y, 0);
  expect(list.height).toBeCloseTo(detail.height, 0);
  expect((await page.locator(".principle-chat").boundingBox())!.width).toBe(chatWidth);
  const priority = (await row.locator(".priority-badge").boundingBox())!;
  const include = (await row.getByRole("checkbox").boundingBox())!;
  expect(include.x - (priority.x + priority.width)).toBeLessThan(24);
  expect(include.x + include.width).toBeLessThan(detail.x);
  await expect(drawer.getByRole("button", { name: "对话修改" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  expect((await area.boundingBox())!.width).toBe(initialWidth);
  expect(writes).toEqual([]);
});

test("review divider resizes, remembers a custom width and resets without writing case data", async ({ page }) => {
  const writes = await openWorkspace(page, "candidates");
  const rows = page.locator(".task-result-cases [data-review-item]");
  await rows.first().locator("strong").click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  const divider = drawer.getByRole("separator", { name: "调整用例详情宽度" });
  const width = () => drawer.evaluate(node => node.clientWidth);
  await expect(divider).toBeVisible();
  const initial = await width();
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 75, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBe(initial + 80);
  await page.keyboard.press("ArrowDown");
  await expect(drawer.locator("h2")).toHaveText("解绑设备");
  await expect.poll(width).toBe(initial + 80);
  await divider.press("ArrowRight");
  await expect.poll(width).toBe(initial + 64);
  await divider.press("End");
  expect((await page.locator(".principle-case-area").boundingBox())!.width).toBeGreaterThanOrEqual(350);
  await divider.press("Home");
  await expect.poll(width).toBe(360);
  await expect(drawer.getByRole("button", { name: "对话修改" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await rows.first().locator("strong").click();
  await expect.poll(width).toBe(360);
  await divider.dblclick();
  await expect.poll(width).toBe(initial);
  await page.setViewportSize({ width: 1060, height: 760 });
  await expect(divider).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("Enter toggles only the current draft and keeps keyboard review active", async ({ page }) => {
  await page.setViewportSize({ width: 1422, height: 699 });
  const writes = await openWorkspace(page, "candidates", { singleModule: true, generated: true });
  const rows = page.locator(".task-result-cases [data-review-item]");
  const first = rows.first();
  const title = first.locator(".task-candidate-title");
  await expect(title).toHaveText("手机号登录");
  await expect(rows.locator(".task-row-info")).toHaveCount(0);
  expect((await title.boundingBox())!.x - (await first.boundingBox())!.x).toBeLessThan(12);
  await title.click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  const include = drawer.getByRole("checkbox", { name: "纳入此用例" });
  const body = drawer.locator(".case-drawer-body");
  await expect(body).toBeFocused();
  await expect(include).toHaveAttribute("aria-keyshortcuts", "Enter");
  await body.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await body.dispatchEvent("keydown", { key: "Enter", repeat: true });
  await page.keyboard.press("Shift+Enter");
  await expect(include).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(include).not.toBeChecked();
  await expect(first.getByRole("checkbox")).not.toBeChecked();
  await expect(include).toBeEnabled();
  await include.press("Enter");
  await expect(include).toBeChecked();
  await expect(include).toBeEnabled();
  await expect(body).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(drawer.locator("h2")).toHaveText("解绑设备");
  await page.keyboard.press("Enter");
  await expect(rows.nth(1).getByRole("checkbox")).not.toBeChecked();
  await expect(first.getByRole("checkbox")).toBeChecked();
  await expect(include).toBeEnabled();
  await drawer.getByRole("button", { name: "编辑", exact: true }).press("Enter");
  const steps = drawer.getByLabel("操作步骤（每行一项）");
  await steps.fill("原步骤");
  await steps.press("Enter");
  await expect(steps).toHaveValue("原步骤\n");
  expect(writes).toEqual(["case-0", "case-0", "case-1"].map(id => `/api/v1/workspace-candidates/${id}`));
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
    await expect(result).toContainText(mode === "candidates" ? "其中筛选内 3 条，筛选外 1 条" : "已选范围包含筛选外的 1 条");
    const drawer = page.getByRole("dialog", { name: "用例详情" });
    if (mode === "candidates") {
      await summaries.first().getByRole("checkbox").press("ArrowDown");
      await expect(drawer).toHaveCount(0);
    }
    const initialHeight = await summaries.first().evaluate(node => node.parentElement!.offsetHeight);
    await summaries.first().click();
    await expect(drawer.getByRole("heading", { name: "手机号登录", exact: true })).toBeVisible();
    await expect(drawer.getByLabel("上一条用例")).toBeDisabled();
    // The candidate pane fills the list height. Short change previews fit their contents.
    const bounds = await drawer.boundingBox();
    if (mode === "candidates") {
      expect(bounds!.width).toBeGreaterThanOrEqual(360);
      expect(bounds!.width).toBeLessThanOrEqual(480);
    } else {
      expect(bounds!.width).toBeLessThanOrEqual(520);
      expect(bounds!.height).toBeLessThan(650);
    }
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
      await expect(drawer.getByRole("button", { name: "对话修改", exact: true })).toBeEnabled();
      await page.keyboard.press("Escape");
      await openCaseView(page, "list", "drafts");
      await page.getByRole("button", { name: "编辑 手机号登录", exact: true }).click();
      const editor = page.locator(".principle-candidate-editor");
      await editor.locator("input").first().fill("未保存的标题");
      const input = page.getByRole("textbox", { name: "对话消息" });
      await input.fill("更新用例预期");
      await input.press("Enter");
      await expect(input).toHaveValue("更新用例预期");
      await expect(page.getByText("请先保存正在编辑的候选。")).toBeVisible();
      await page.locator(".principle-inspector").press("ArrowDown");
      await expect(editor.locator("input").first()).toHaveValue("未保存的标题");
      await expect(editor).toContainText("请先保存候选修改");
    } else {
      await expect(drawer).toContainText("验证手机号登录");
      await expect(drawer).toContainText("显示确认信息");
      await drawer.getByLabel("标题", { exact: true }).uncheck();
      await expect(drawer.getByRole("button", { name: "应用本条已选修改（0）" })).toBeDisabled();
      await page.keyboard.press("ArrowDown");
      await expect(drawer.locator("h2")).toHaveText("验证码登录");
      await expect(drawer.getByLabel("标题", { exact: true })).toBeChecked();
      await expect(drawer.getByRole("button", { name: "应用本条已选修改（1）" })).toBeEnabled();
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

test("candidate edits survive closing and failed saves, then advance within the filtered batch", async ({ page }, info) => {
  const writes = await openWorkspace(page, "candidates");
  const result = page.getByRole("region", { name: "候选结果" });
  const search = result.getByRole("searchbox", { name: "搜索候选结果" });
  await search.fill("登录");
  const rows = result.locator("[data-review-item]");
  await expect(rows).toHaveCount(3);
  await rows.first().getByRole("button", { name: "编辑 TC-00" }).click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  const title = drawer.getByLabel("标题", { exact: true });
  const next = drawer.getByRole("button", { name: "保存并下一条" });
  await expect(title).toBeFocused();
  await title.fill("使用手机号验证身份");
  await title.dispatchEvent("keydown", { key: "s", ctrlKey: true, isComposing: true });
  await title.press("ArrowDown");
  await expect(title).toHaveValue("使用手机号验证身份");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await result.getByRole("button", { name: "继续编辑" }).click();
  await expect(title).toHaveValue("使用手机号验证身份");
  expect(writes).toEqual([]);

  await page.route("**/workspace-candidates/case-0", route => route.fulfill({
    status: 503, json: { detail: "请重试" },
  }), { times: 1 });
  await next.click();
  await expect(drawer.getByRole("alert")).toContainText("请重试");
  await expect(title).toHaveValue("使用手机号验证身份");
  await next.click();
  await expect(title).toHaveValue("验证码登录");
  await expect(search).toHaveValue("登录");
  await expect(rows).toHaveCount(2);
  const steps = drawer.getByLabel("操作步骤（每行一项）");
  await steps.fill("输入验证码\n确认提交");
  await page.screenshot({ path: info.outputPath("candidate-editor.png"), animations: "disabled" });
  await steps.press("Control+s");
  await expect(drawer).toContainText("确认提交");
  await expect(drawer).toContainText("V2");
  await expect(drawer.locator(".case-drawer-body")).toBeFocused();
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  await title.fill("使用短信验证码登录");
  await title.press("Meta+s");
  await expect(drawer).toContainText("V3");
  await expect(drawer).toContainText("确认提交");
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  await title.fill("取消这次编辑");
  await drawer.getByRole("button", { name: "取消编辑" }).click();
  await expect(drawer.locator("h2")).toHaveText("使用短信验证码登录");
  await expect(drawer.locator(".case-drawer-body")).toBeFocused();
  await drawer.getByLabel("关闭用例详情").click();
  await search.clear();
  await expect(rows.first()).toContainText("使用手机号验证身份");
  expect(writes).toEqual(["case-0", "case-2", "case-2"].map(id => `/api/v1/workspace-candidates/${id}`));
});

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
  await expect(drawer.getByRole("button", { name: "对话修改" })).toBeInViewport();
  await expect.poll(async () => {
    const bounds = await drawer.boundingBox();
    return bounds && Math.round(bounds.y + bounds.height);
  }).toBe(844);
  expect(await drawer.locator(".case-drawer-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile-drawer.png"), animations: "disabled" });
  await drawer.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(drawer.getByRole("button", { name: "保存并下一条" })).toBeInViewport();
  expect(await drawer.locator(".case-drawer-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile-candidate-editor.png"), animations: "disabled" });
  await drawer.getByLabel("关闭用例详情").click();
  await expect(rows.nth(1)).toBeFocused();
});

test("candidate map edits target the opened node and survive inclusion changes", async ({ page }) => {
  const writes = await openWorkspace(page, "candidates");
  await openCaseView(page, "map", "drafts");
  await page.getByRole("button", { name: "打开解绑设备的完整编辑器" }).click();
  const editor = page.locator(".principle-inspector fieldset.principle-candidate-editor");
  const title = editor.getByLabel("标题", { exact: true });
  await expect(title).toHaveValue("解绑设备");
  await title.fill("解除绑定后设备下线");
  await openCaseView(page, "list", "drafts");
  const other = page.locator('[data-case-id="case-0"]');
  await other.getByRole("checkbox", { name: "待采纳", exact: true }).uncheck();
  await expect(editor.getByRole("button", { name: "保存候选修改" })).toBeEnabled();
  await expect(title).toHaveValue("解除绑定后设备下线");
  await editor.getByRole("button", { name: "保存并下一条" }).click();
  await expect(title).toHaveValue("验证码登录");
  await expect(other).toContainText("手机号登录");
  await expect(page.locator('[data-case-id="case-1"]')).toContainText("解除绑定后设备下线");
  expect(writes).toEqual(["/api/v1/workspace-candidates/case-0", "/api/v1/workspace-candidates/case-1"]);
});

test("review keeps checkbox choices on reload and submits only checked cases", async ({ page }) => {
  await openWorkspace(page, "changes");
  const review = page.locator(".collection-changes__review");
  const search = review.getByLabel("按编号、标题或模块查找变更");
  await review.getByRole("button", { name: "取消匹配项的全部变更" }).click();
  await search.fill("解绑设备");
  await review.getByRole("button", { name: "选中匹配项的全部变更" }).click();
  await page.reload();
  await expect(review).toContainText("已选 1/4 条用例");
  const apply = page.waitForRequest("**/case-change-sets/change/apply");
  await page.route("**/case-change-sets/change/apply", route => route.fulfill({ status: 409, json: { detail: "conflict" } }));
  await review.getByRole("button", { name: "应用已选修改" }).click();
  expect((await apply).postDataJSON()).toEqual({ review_refs: ["case-1"], accepted_fields: { "case-1": ["title"] } });
});
