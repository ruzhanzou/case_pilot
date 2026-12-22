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
  test(`login keeps passwords empty and gates demo access (options: ${demo})`, async ({ page }) => {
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
    const identifier = page.getByLabel("Username or email");
    await expect(identifier).toHaveValue(process.env.NEXT_PUBLIC_CASEPILOT_DEFAULT_USERNAME?.trim() ?? "");
    await expect(identifier).toHaveAttribute("autocomplete", "username");
    await expect(page.getByLabel("Password")).toHaveValue("");
    const open = page.getByRole("button", { name: "Open demo workspace" });
    await expect(open).toHaveCount(demo ? 1 : 0);
    await page.getByRole("button", { name: /New to CasePilot/ }).click();
    await expect(page.getByLabel("Display name")).toHaveValue("");
    await expect(identifier).toHaveValue("");
    await expect(page.getByLabel("Password")).toHaveValue("");
    await expect(open).toHaveCount(0);
    if (demo) {
      await page.getByRole("button", { name: /Already have an account/ }).click();
      await open.click();
      await expect(page.getByRole("heading", { name: "What would you like to test?" })).toBeVisible();
    }
  });
}

test("a local username can be submitted without an email suffix", async ({ page }) => {
  await page.route("**/api/v1/auth/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/options")) return route.fulfill({ json: { demo_enabled: false } });
    return route.fulfill({ status: 401, json: { detail: "invalid_credentials" } });
  });
  await page.goto("/workbench");
  const identifier = page.getByLabel("Username or email");
  await identifier.fill("demo");
  await page.getByLabel("Password").fill("incorrect-password");
  const login = page.waitForRequest("**/api/v1/auth/login");
  await page.getByRole("button", { name: "Sign in to workspace" }).click();
  expect((await login).postDataJSON().email).toBe("demo");
  await expect(page.getByRole("alert")).toContainText("Incorrect username or password");
});

test("strategy and knowledge choices are visible without overwriting a typed request", async ({ page }) => {
  await mockWorkspace(page, true);
  await page.goto("/workbench");
  const toggle = page.getByRole("switch", { name: "搜索知识库" });
  const composer = page.getByLabel("写给 CasePilot");
  await page.getByRole("button", { name: "工具", exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Escape");
  await composer.fill("测试对象为账号登录");
  await page.getByRole("button", { name: "工具", exact: true }).click();
  const strategy = page.getByLabel("用例生成策略");
  await strategy.selectOption("select_and_generate");
  await page.keyboard.press("Escape");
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

test("without the agent, workspace search clears a one-time reuse operation", async ({ page }) => {
  await mockWorkspace(page, false);
  await page.goto("/workbench");
  const tools = page.getByRole("button", { name: "工具", exact: true });
  await tools.click();
  await expect(page.getByText("当前空间暂未接入工具。")).toBeVisible();
  await expect(page.getByRole("switch", { name: "搜索知识库" })).toHaveCount(0);
  const strategy = page.getByLabel("用例生成策略");
  await strategy.selectOption("select");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /查空间资产/ }).click();
  await tools.click();
  await expect(strategy).toHaveValue("generate");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("写给 CasePilot")).toHaveValue("查询所有用例资产、用例集、Playlist 和执行任务");
});

test("prefer existing stays on across chat turns, reloads and collection workspaces until dismissed", async ({ page }) => {
  await mockWorkspace(page, false);
  const messages: { id: string; role: string; content: string; status: string; metadata: object; citations: unknown[] }[] = [];
  const conversation = {
    id: "first", space_id: "space", title: "登录", collection_id: null, status: "active",
    context: { phase: "idle" }, messages, candidates: [], workflow_runs: [], test_briefs: [],
    operation_history: [], operation_plan: null,
  };
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, knowledge_search_available: false, default_model_id: "auto",
    models: [{ id: "auto", label: "Codex", provider: "Codex App Server" }],
  } }));
  await page.route("**/api/v1/conversations/first", route => route.fulfill({ json: conversation }));
  await page.route("**/api/v1/conversations/bound", route => route.fulfill({ json: {
    ...conversation, id: "bound", collection_id: "existing",
  } }));
  await page.route("**/agent-runs/*/events", route => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/conversations/*/messages", route => {
    const user = { id: String(messages.length), role: "user", content: route.request().postDataJSON().content,
      status: "completed", metadata: {}, citations: [], target_case_ids: [], created_at: new Date().toISOString() };
    const assistant = { ...user, role: "assistant", id: user.id + "-reply", content: "收到" };
    messages.push(user, assistant);
    return route.fulfill({ json: {
      conversation_id: route.request().url().split("/").at(-2), user_message: user, assistant_message: assistant,
      intent: "SMALL_TALK", action: { type: "workbench_agent", status: "completed" },
    } });
  });
  const submit = async (content: string) => {
    const composer = page.locator("form:is(.new-conversation__composer, .principle-composer) textarea");
    await composer.fill(content);
    const sent = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
    await composer.press("Enter");
    const body = (await sent).postDataJSON();
    expect(body.content).toBe(content);
    await expect(tools).toBeEnabled();
    return body;
  };
  const tools = page.getByRole("button", { name: "工具", exact: true });
  const off = page.getByRole("button", { name: "关闭优先复用已有用例" });
  const strategy = page.getByLabel("用例生成策略");
  await page.goto("/workbench");
  await expect(page.getByRole("switch", { name: "准备上下文" })).toBeVisible();
  await tools.click();
  await strategy.selectOption("select");
  await page.getByText("本轮优先参考的用例集").click();
  await page.getByRole("checkbox", { name: /登录用例集/ }).check();
  await page.keyboard.press("Escape");
  await expect(off).toBeVisible();
  const first = await submit("检查登录覆盖情况");
  expect(first).toMatchObject({ prefer_existing_assets: true, source_collection_ids: ["existing"] });
  expect(first).not.toHaveProperty("generation_strategy");
  await expect(off).toBeVisible();
  const next = await submit("这次直接新增两个场景");
  expect(next).toMatchObject({ prefer_existing_assets: true, source_collection_ids: [] });
  await page.goto("/workbench");
  await page.reload();
  await expect(off).toBeVisible();
  await page.getByRole("button", { name: /查空间资产/ }).click();
  await tools.click();
  await expect(strategy).toHaveValue("select");
  await page.keyboard.press("Escape");
  await page.getByRole("switch", { name: "准备上下文" }).click();
  const prepare = await submit("先梳理需求");
  expect(prepare.context_build_enabled).toBe(true);
  expect(prepare).not.toHaveProperty("prefer_existing_assets");
  await page.goto("/workbench/conversations/bound");
  await expect(off).toBeVisible();
  expect((await submit("查找登录用例")).prefer_existing_assets).toBe(true);
  await off.click();
  await expect(off).toHaveCount(0);
  expect(await submit("新增登录场景")).not.toHaveProperty("prefer_existing_assets");
  await page.goto("/workbench");
  await tools.click();
  await expect(strategy).toHaveValue("generate");
});

test("reuse preference is isolated by account and space and cleared by another strategy", async ({ page }) => {
  await mockWorkspace(page, false);
  let accountId = "one";
  let spaceId = "space";
  await page.route("**/auth/me", route => route.fulfill({ json: {
    ...account, id: accountId, spaces: [{ ...account.spaces[0], id: spaceId }],
  } }));
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, knowledge_search_available: false, default_model_id: "auto",
    models: [{ id: "auto", label: "Codex", provider: "Codex App Server" }],
  } }));
  const strategy = page.getByLabel("用例生成策略");
  const open = async (user: string, space: string) => {
    accountId = user;
    spaceId = space;
    await page.goto("/workbench");
    await expect(page.getByRole("switch", { name: "准备上下文" })).toBeVisible();
    await page.getByRole("button", { name: "工具", exact: true }).click();
  };
  await open("one", "space");
  await strategy.selectOption("select");
  await open("two", "space");
  await expect(strategy).toHaveValue("generate");
  await open("one", "another");
  await expect(strategy).toHaveValue("generate");
  await open("one", "space");
  await expect(strategy).toHaveValue("select");
  await strategy.selectOption("select_and_generate");
  await open("one", "space");
  await expect(strategy).toHaveValue("generate");
});

test("connected tools are scoped, individually selectable and sent with the message", async ({ page }) => {
  await mockWorkspace(page, true);
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, knowledge_search_available: true, default_model_id: "auto",
    models: [{ id: "auto", label: "Codex", provider: "Codex App Server" }],
    available_tools: [
      { name: "enterprise_lookup", label: "示例搜索", scope: "space", description: "查找资料" },
      { name: "enterprise_notes", label: "查询记录", scope: "space", description: "只读查询" },
      { name: "enterprise_cases", label: "集合查询", scope: "collection", description: "集合内查询" },
    ],
  }}));
  await page.goto("/workbench");
  const trigger = page.getByRole("button", { name: "工具", exact: true });
  const composer = page.getByLabel("写给 CasePilot");
  await expect(page.getByRole("switch", { name: "准备上下文" })).not.toBeChecked();
  await expect(page.getByText("自动识别意图")).toHaveCount(0);
  await composer.fill("请查找登录需求");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "已接入工具" });
  const all = dialog.getByRole("switch", { name: "全部工具" });
  const lookup = dialog.getByRole("switch", { name: "示例搜索" });
  const notes = dialog.getByRole("switch", { name: "查询记录" });
  await expect(dialog.getByText("集合查询")).toHaveCount(0);
  await all.click();
  await expect(notes).toBeChecked();
  await all.click();
  await expect(notes).not.toBeChecked();
  await lookup.click();
  await expect(notes).not.toBeChecked();
  await expect(dialog.getByRole("switch", { name: "搜索知识库" })).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(trigger).toContainText("1");
  await trigger.click();
  await expect(lookup).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const sent = page.waitForRequest(r => r.url().endsWith("/conversations/first/messages"));
  await composer.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({
    content: "请查找登录需求", enabled_tool_names: ["enterprise_lookup"],
    use_space_knowledge: false, context_build_enabled: false,
  });
  await expect(composer).toHaveValue("请查找登录需求");
  await trigger.click();
  await expect(lookup).toBeChecked();
  await lookup.click();
  await page.keyboard.press("Escape");
  await page.getByRole("switch", { name: "准备上下文" }).click();
  await trigger.click();
  await expect(dialog.getByLabel("用例生成策略")).toBeDisabled();
  await expect(lookup).toBeDisabled();
  await expect(dialog.getByRole("switch", { name: "搜索知识库" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const next = page.waitForRequest(r => r.url().endsWith("/conversations/first/messages"));
  await composer.press("Enter");
  expect((await next).postDataJSON()).toMatchObject({
    content: "请查找登录需求", enabled_tool_names: [], use_space_knowledge: false,
    context_build_enabled: true,
  });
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
