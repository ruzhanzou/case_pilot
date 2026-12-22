import { expect, test, type Page } from "@playwright/test";

const account = { id: "tester", display_name: "QA", email: "qa@example.com",
  spaces: [{ id: "space", name: "QA", role: "owner" }] };
const collection = { id: "existing", name: "登录用例集", space_id: "space", case_count: 2 };

async function mockWorkspace(page: Page, knowledge: boolean, suggestedId?: string) {
  const conversation = {
    id: "first", space_id: "space", title: "登录用例设计", collection_id: null, context: {},
    candidates: [], workflow_runs: [], test_briefs: [], operation_history: [],
  };
  const operation = { id: "choose", sequence: 0, status: "awaiting_collection", intent: "CASE_GENERATE" };
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let json: unknown = [];
    if (path.endsWith("/auth/me")) json = account;
    else if (path.endsWith("/generation-models")) json = {
      knowledge_search_available: knowledge, default_model_id: "auto", models: [{ id: "auto", label: "Auto" }],
    };
    else if (path.endsWith("/spaces/space/collections")) json = [collection];
    else if (path.endsWith("/collections/existing")) json = collection;
    else if (path.endsWith("/conversations")) json = { ...conversation, messages: [], operation_plan: null };
    else if (path.endsWith("/conversations/first/messages")) {
      return route.fulfill({ status: 400, json: { detail: "invalid_request" } });
    } else if (path.endsWith("/conversations/first")) json = {
      ...conversation,
      messages: [{ id: "question", role: "assistant", content: "选择集合", status: "awaiting_collection",
        metadata: { operation_id: operation.id, allow_create_collection: true, suggested_collection_id: suggestedId } }],
      operation_plan: { status: "awaiting_collection", operations: [operation] },
    };
    else if (path.endsWith("/confirm-collection")) {
      return route.fulfill({ status: 400, json: { detail: "invalid_request" } });
    }
    await route.fulfill({ json });
  });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
}

for (const demo of [true, false, null]) {
  test(`login keeps credentials empty and gates demo access (options: ${demo})`, async ({ page }) => {
    await page.route("**/api/v1/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/auth/options")) return route.fulfill({
        status: demo === null ? 503 : 200, json: { demo_enabled: demo },
      });
      if (path.endsWith("/auth/demo")) return route.fulfill({ json: account });
      if (path.endsWith("/auth/me")) return route.fulfill({ status: 401, json: { detail: "login_required" } });
      if (path.endsWith("/generation-models")) return route.fulfill({ json: { models: [], default_model_id: "auto" } });
      await route.fulfill({ json: [] });
    });
    const options = page.waitForResponse(r => r.url().endsWith("/auth/options"));
    await page.goto("/");
    await options;
    await expect(page.getByLabel("Email")).toHaveValue("");
    await expect(page.getByLabel("Password")).toHaveValue("");
    const open = page.getByRole("button", { name: "Open demo workspace" });
    await expect(open).toHaveCount(demo ? 1 : 0);
    await page.getByRole("button", { name: /New to CasePilot/ }).click();
    await expect(page.getByLabel("Display name")).toHaveValue("");
    await expect(page.getByLabel("Email")).toHaveValue("");
    await expect(page.getByLabel("Password")).toHaveValue("");
    await expect(open).toHaveCount(0);
    if (demo) {
      await page.getByRole("button", { name: /Already have an account/ }).click();
      await open.click();
      await expect(page.getByRole("heading", { name: "What would you like to test?" })).toBeVisible();
    }
  });
}

test("strategy and knowledge choices are visible without overwriting a typed request", async ({ page }) => {
  await mockWorkspace(page, true);
  await page.goto("/workbench");
  const toggle = page.getByRole("switch", { name: "搜索知识库" });
  const composer = page.getByLabel("写给 CasePilot");
  await expect(page.getByText("知识库可用，本次未开启")).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(page.getByText("本次已开启知识库搜索")).toBeVisible();
  await composer.fill("测试对象为账号登录");
  const strategy = page.getByLabel("用例生成策略");
  await strategy.selectOption("select_and_generate");
  await expect(composer).toHaveValue("测试对象为账号登录");
  await expect(page.getByText(/复用已有用例，补齐缺少的场景/)).toBeVisible();
  await page.getByRole("checkbox", { name: /登录用例集/ }).check();
  const sent = page.waitForRequest(r => r.url().endsWith("/conversations/first/messages"));
  await composer.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({
    content: "复用已有用例，补齐缺少的场景。\n测试对象为账号登录",
    generation_strategy: "select_and_generate", source_collection_ids: ["existing"], use_space_knowledge: true,
  });
  await expect(composer).toHaveValue("测试对象为账号登录");
});

test("workspace search example clears reuse and shows unavailable knowledge accurately", async ({ page }) => {
  await mockWorkspace(page, false);
  await page.goto("/workbench");
  await expect(page.getByText("知识库搜索暂不可用")).toBeVisible();
  await expect(page.getByRole("switch", { name: "搜索知识库" })).toBeDisabled();
  const strategy = page.getByLabel("用例生成策略");
  await strategy.selectOption("select");
  await page.getByRole("button", { name: /查空间资产/ }).click();
  await expect(strategy).toHaveValue("generate");
  await expect(page.getByLabel("写给 CasePilot")).toHaveValue("查询所有用例资产、用例集、Playlist 和执行任务");
});

for (const suggested of [true, false]) {
  test(`collection recommendation respects the existing destination (${suggested})`, async ({ page }) => {
    await mockWorkspace(page, true, suggested ? "existing" : undefined);
    await page.goto("/workbench/conversations/first");
    const picker = page.locator(".conversation-collection-picker");
    const name = picker.getByLabel("新集合名称");
    const target = picker.getByLabel("选择已有集合");
    const button = picker.getByRole("button", { name: "确认并进入工作台" });
    await expect(target).toHaveValue(suggested ? "existing" : "");
    await expect(name).toHaveValue(suggested ? "" : "登录用例集 (2)");
    if (!suggested) {
      await name.clear();
      await expect(button).toBeDisabled();
      await name.fill("自定义新集合");
    }
    const submitted = page.waitForRequest(r => r.url().endsWith("/confirm-collection"));
    await button.click();
    const body = (await submitted).postDataJSON();
    expect(body.collection_id).toBe(suggested ? "existing" : undefined);
    expect(body.create_collection_name).toBe(suggested ? undefined : "自定义新集合");
  });
}
