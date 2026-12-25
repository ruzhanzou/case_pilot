import { expect, test, type Locator, type Page } from "@playwright/test";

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

test("the landing composer gives multiline drafts room and keeps its controls reachable", async ({ page }, info) => {
  await mockWorkspace(page, false);
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, dictation_available: true, default_model_id: "auto",
    models: [{ id: "auto", label: "Codex · QA assistant", provider: "Codex App Server" }],
    internal_projects: [{ id: "sample", name: "Example App", aliases: [] }],
  } }));
  await page.setViewportSize({ width: 1410, height: 680 });
  await page.goto("/workbench");
  const composer = page.locator(".new-conversation__landing form");
  const editor = composer.getByLabel("写给 CasePilot");
  const send = composer.getByRole("button", { name: "发送", exact: true });
  await expect(composer.getByLabel("内部项目")).toBeVisible();
  await expect(send).toBeInViewport();
  const initial = (await editor.boundingBox())!;
  expect(initial.width).toBeGreaterThanOrEqual(900);
  expect(initial.height).toBeGreaterThanOrEqual(140);
  await page.screenshot({ path: info.outputPath("landing.png") });
  await editor.fill("登录成功\n登录失败\n会话超时");
  await editor.press("Shift+Enter");
  await expect(editor).toHaveValue("登录成功\n登录失败\n会话超时\n");
  expect(await editor.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  const text = "验证验证码登录和过期后的重新发送。\n".repeat(40);
  await editor.fill(text);
  expect((await editor.boundingBox())!.height).toBeGreaterThan(initial.height);
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 560 });
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport();
    await expect(editor).toHaveValue(text);
    expect(await composer.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const footer = (await composer.locator("footer").boundingBox())!;
    const context = (await composer.locator(".new-conversation__context").boundingBox())!;
    expect(context.y).toBeGreaterThanOrEqual(footer.y + footer.height - 1);
  }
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
  await expect(page.getByRole("combobox", { name: "内部项目" })).toHaveCount(0);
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

test("internal project preview matches unique directory names and sends only explicit overrides", async ({ page }) => {
  await mockWorkspace(page, false);
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, default_model_id: "auto",
    models: [{ id: "auto", label: "Codex", provider: "Codex App Server" }],
    internal_projects: [
      { id: "sample", name: "Example App", aliases: ["ExampleApp", "Shared"] },
      { id: "other", name: "Other App", aliases: ["Shared"] },
    ],
  } }));
  await page.route("**/agent-runs/*/events", route => route.fulfill({ status: 204 }));
  await page.goto("/workbench");
  const picker = page.getByRole("combobox", { name: "内部项目" });
  const composer = page.getByLabel("写给 CasePilot");
  await expect(picker).toHaveValue("auto");
  for (const text of ["MyExampleApp", "Example AppPro", "Shared", "Example App 和 Other App"]) {
    await composer.fill(text);
    await expect(picker).toHaveValue("auto");
  }
  for (const text of ["测试ExampleApp登录", "EXAMPLE   App 的登录功能"]) {
    await composer.fill(text);
    await expect(picker).toHaveValue("sample");
  }
  const submit = async (id?: string) => {
    const request = page.waitForRequest("**/conversations/first/messages");
    await composer.press("Enter");
    const data = (await request).postDataJSON();
    expect(data.internal_project_id).toBe(id);
    expect(data.content).toBe("EXAMPLE   App 的登录功能");
    await expect(picker).toBeEnabled();
  };
  await submit();
  await picker.selectOption("other");
  await submit("other");
  await picker.selectOption("off");
  await submit("off");
  await picker.selectOption("auto");
  await submit("auto");
});

test("switching project starts a new context instead of generating from the previous project", async ({ page }) => {
  await mockWorkspace(page, false);
  const previous = { id: "one", name: "Project One", aliases: [] };
  const next = { id: "two", name: "Project Two", aliases: [] };
  await page.route("**/generation-models**", route => route.fulfill({ json: {
    workbench_agent_enabled: true, default_model_id: "auto", internal_projects: [previous, next],
    models: [{ id: "auto", label: "Codex", provider: "Codex App Server" }],
  } }));
  const chat = {
    id: "bound", space_id: "space", title: "原项目", collection_id: collection.id, status: "active",
    messages: [], candidates: [], workflow_runs: [], test_briefs: [], operation_history: [], operation_plan: null,
    context: { phase: "idle", context_build_enabled: true, internal_project: previous,
      context_pack: { mode: "requirement", status: "ready", version: 4, goal: "旧需求", rounds: 1,
        review: { scope: "原项目", facts: [], assumptions: [], question: "" },
        answers: [], sources: [], pins: [], lookups: [], updated_at: new Date().toISOString() } },
  };
  await page.route("**/api/v1/conversations/bound", route => route.fulfill({ json: chat }));
  await page.route("**/api/v1/workspaces/bound", route => route.fulfill({ json: chat }));
  await page.route("**/agent-runs/*/events", route => route.fulfill({ status: 204 }));
  await page.route("**/conversations/bound/messages", route => route.fulfill({ status: 400, json: { detail: "invalid_request" } }));
  await page.goto("/workbench/conversations/bound");
  const picker = page.getByRole("combobox", { name: "内部项目" });
  await expect(picker).toHaveValue("one");
  await picker.selectOption("two");
  const composer = page.getByLabel("对话消息");
  await composer.fill("新项目的需求");
  const sent = page.waitForRequest("**/conversations/bound/messages");
  await composer.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({
    content: "新项目的需求", internal_project_id: "two", workbench_action: "build_context",
    context_pack_version: 4, context_restart: true,
    context_scope: { expected_collection_id: collection.id, expected_project_id: "one" },
  });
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
  await expect(page.getByRole("switch", { name: "先梳理需求" })).toBeVisible();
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
  await page.getByRole("switch", { name: "先梳理需求" }).click();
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

test("planning and reuse are isolated by account and space, another strategy clears reuse", async ({ page }) => {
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
    await expect(page.getByRole("switch", { name: "先梳理需求" })).toBeVisible();
    await page.getByRole("button", { name: "工具", exact: true }).click();
  };
  const plan = page.getByRole("switch", { name: "先确认测试点" });
  await open("one", "space");
  await strategy.selectOption("select");
  await page.keyboard.press("Escape");
  await plan.click();
  await open("two", "space");
  await expect(plan).not.toBeChecked();
  await expect(strategy).toHaveValue("generate");
  await open("one", "another");
  await expect(plan).not.toBeChecked();
  await expect(strategy).toHaveValue("generate");
  await open("one", "space");
  await expect(plan).toBeChecked();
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
  await expect(page.getByRole("switch", { name: "先梳理需求" })).not.toBeChecked();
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
  await page.getByRole("switch", { name: "先梳理需求" }).click();
  await page.getByLabel("梳理深度").selectOption("deep");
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
    context_build_enabled: true, context_depth: "deep",
  });
});

for (const existing of [true, false]) {
  test(`manual workspace entry from ${existing ? "a thread" : "an empty chat"} keeps the draft and does not send a message`, async ({ page }) => {
    if (!existing) await page.setViewportSize({ width: 390, height: 844 });
    await mockWorkspace(page, false);
    const destination = existing ? collection : { ...collection, id: "created", name: "移动端回归", case_count: 0 };
    const chat = {
      id: "first", space_id: "space", title: "闲聊", status: "active", candidates: [], operation_plan: null,
      workflow_runs: [], operation_history: [], test_briefs: [],
      context: { phase: "idle", pending_attachments: existing
        ? [{ id: "note", name: "需求.md", size: 45, status: "ready" }] : [] },
      messages: existing ? [{ id: "hello", role: "assistant", content: "你好", status: "completed",
        metadata: {}, citations: [], target_case_ids: [] }] : [],
    };
    const writes: string[] = [];
    let bound = false;
    let created = false;
    await page.route("**/api/v1/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/v1", "");
      if (path === "/workspaces/first" && request.method() === "PATCH") {
        return route.fulfill({ json: { ...chat, collection_id: destination.id,
          context: { ...chat.context, ...request.postDataJSON(), draft_revision: 1 } } });
      }
      if (request.method() !== "GET") writes.push(`${request.method()} ${path}`);
      if (path === "/spaces/space/collections") {
        if (request.method() === "POST") {
          expect(request.postDataJSON().name).toBe(destination.name);
          created = true;
          return route.fulfill({ json: destination });
        }
        return route.fulfill({ json: created ? [collection, destination] : [collection] });
      }
      if (path === "/conversations/first/collection" || path === "/conversations") {
        expect(request.postDataJSON().collection_id).toBe(destination.id);
        bound = true;
      } else if (path !== "/conversations/first" && path !== "/workspaces/first") {
        return route.fallback();
      }
      return route.fulfill({ json: { ...chat, collection_id: bound ? destination.id : null } });
    });
    await page.goto(existing ? "/workbench/conversations/first" : "/workbench");
    const draft = "暂不发送的草稿";
    const composer = page.locator(".new-conversation__composer textarea");
    await composer.fill(draft);
    const enter = page.getByRole("button", { name: "进入工作区", exact: true });
    const dialog = page.getByRole("dialog", { name: "选择用例集合" });
    await enter.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(composer).toHaveValue(draft);
    await enter.click();
    const submit = dialog.getByRole("button", { name: "确认并进入工作区" });
    await expect(submit).toBeDisabled();
    if (existing) await dialog.getByLabel("选择已有集合").selectOption(collection.id);
    else await dialog.getByLabel("新集合名称").fill(` ${destination.name} `);
    expect(writes).toEqual([]);
    await submit.click();
    await expect(page.getByRole("button", { name: "关闭工作区", exact: true })).toBeInViewport();
    if (!existing) await page.getByRole("button", { name: "关闭工作区", exact: true }).click();
    await expect(page.locator(".principle-composer textarea")).toHaveValue(draft);
    await expect(page).toHaveURL(/\/workbench\/conversations\/first$/);
    if (existing) {
      await expect(page.locator(".principle-messages")).toContainText("你好");
      await expect(page.locator(".principle-composer")).toContainText("需求.md");
    }
    expect(writes).toEqual(existing
      ? ["PATCH /conversations/first/collection"]
      : ["POST /spaces/space/collections", "POST /conversations"]);
  });
}

for (const suggested of [true, false]) {
  test(`collection recommendation respects the existing destination (${suggested})`, async ({ page }) => {
    await mockWorkspace(page, true, suggested ? "existing" : undefined);
    await page.goto("/workbench/conversations/first");
    const picker = page.locator(".conversation-collection-picker");
    const name = picker.getByLabel("新集合名称");
    const target = picker.getByLabel("选择已有集合");
    const button = picker.getByRole("button", { name: "确认并进入工作台" });
    await page.getByRole("button", { name: "进入工作区", exact: true }).click();
    await expect(target).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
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

for (const existing of [true, false]) for (const direct of [true, false]) {
  test(`chat preview ${direct ? "opens drafts directly" : "waits for test point confirmation"} (${existing ? "existing" : "new"} collection)`, async ({ page }) => {
    await mockWorkspace(page, false);
    const destination = existing ? collection : { ...collection, id: "new", name: "手机登录", case_count: 0 };
    const assistant = { role: "assistant", intent: "KNOWLEDGE_QA", status: "completed", citations: [], target_case_ids: [] };
    const messages = [
      { ...assistant, id: "used", content: "旧草案", metadata: { chat_preview: { case_count: 3, consumed_at: "done" } } },
      { ...assistant, id: "bound", content: "已转入", metadata: { chat_preview: { case_count: 1, collection_id: "old" } } },
      { ...assistant, id: "text", content: "1. 普通消息", metadata: {} },
      { ...assistant, id: "user", role: "user", content: "继续", metadata: {} },
      { ...assistant, id: "preview", content: "登录测试草案", metadata: { chat_preview: { case_count: 2, topic: "登录测试" } } },
    ];
    const chat = { id: "first", space_id: "space", title: "手机应用", collection_id: null, status: "active",
      context: { phase: "idle" }, messages, candidates: [], workflow_runs: [], test_briefs: [], operation_plan: null };
    const points = ["正确密码提交后显示当前账号", "密码为空时提示补充密码"];
    const plan = { message_id: "preview", points, selection_version: 0, topic: "登录测试", point_features: ["密码验证", "密码验证"] };
    const previewFlow = { preview_plan: plan, events: [{ kind: "preview_points", count: 2, at: "2026-12-22T10:00:00Z" }] };
    const planned = { ...chat, collection_id: destination.id,
      context: { phase: "maintenance", active_view: "plan", codex_flows: { [destination.id]: previewFlow } } };
    const candidates = ["正确密码", "空密码"].map((title, position) => ({
      id: "draft-" + position, ref: "codex-batch-" + (position + 1), generation_job_id: "batch", position, version: 1,
      status: "candidate", included: true,
      snapshot: { title, test_point: points[position], test_feature: "密码验证", module: "登录测试/密码验证", priority: "P1", case_type: "功能", preconditions: ["打开登录页"],
        steps: [{ action: "输入密码", expected: "显示登录结果" }], tags: ["待核实"], source_refs: [] },
    }));
    const workspace = { ...chat, collection_id: destination.id, context: { phase: "candidate_review", active_view: "plan" },
      candidates, candidate_history: candidates, messages: [...messages, {
        ...assistant, id: "receipt", content: "2 条候选待审阅",
        metadata: { preview_message_id: "preview", codex_work: { type: "generation", mode: "generate", batch_id: "batch" } },
      }] };
    const submissions: unknown[] = [];
    const confirmations: unknown[] = [];
    await page.route("**/api/v1/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/conversations/first/chat-preview/preview/prepare") && request.method() === "POST") {
        submissions.push(request.postDataJSON());
        return route.fulfill({ json: request.postDataJSON().direct_generation ? workspace : planned });
      }
      if (path.endsWith("/conversations/first/chat-preview/preview/confirm") && request.method() === "POST") {
        confirmations.push(request.postDataJSON());
        return route.fulfill({ json: workspace });
      }
      if (path.endsWith("/spaces/space/collections") && submissions.length && !existing) {
        return route.fulfill({ json: [collection, destination] });
      }
      if (path.endsWith("/conversations/first") || path.endsWith("/workspaces/first")) {
        return route.fulfill({ json: confirmations.length || (direct && submissions.length) ? workspace : submissions.length ? planned : chat });
      }
      if (path.endsWith("/generation-models")) return route.fulfill({ json: {
        default_model_id: "auto", models: [{ id: "auto", provider: "Codex App Server", label: "Auto" }],
      } });
      return route.fallback();
    });

    await page.goto("/workbench/conversations/first");
    const picker = page.locator(".new-conversation__message--assistant .conversation-collection-picker");
    await expect(picker).toHaveCount(1);
    const switcher = page.getByRole("switch", { name: "先确认测试点" });
    await expect(switcher).toHaveAttribute("aria-checked", "false");
    if (!direct) await switcher.click();
    const submit = picker.getByRole("button", { name: direct ? "直接生成候选（2 条）" : "审阅测试点（2 个）" });
    const name = picker.getByLabel("新集合名称");
    await expect(name).toHaveValue("登录测试");
    await name.clear();
    await expect(submit).toBeDisabled();
    await name.fill(" 手机登录 ");
    await page.getByRole("button", { name: "进入工作区", exact: true }).click();
    await expect(picker.getByLabel("选择已有集合")).toBeFocused();
    await expect(name).toHaveValue(" 手机登录 ");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (existing) await picker.getByLabel("选择已有集合").selectOption(collection.id);
    expect(submissions).toHaveLength(0);
    await submit.click();
    const review = page.getByRole("tab", { name: "用例审阅" });
    if (direct) {
      await expect(review).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tabpanel", { name: "用例审阅" })).toContainText("正确密码");
      expect(confirmations).toEqual([]);
      expect(submissions).toEqual([{ ...(existing ? { collection_id: "existing" } : { new_collection_name: "手机登录" }), direct_generation: true }]);
      await expect(switcher).not.toBeChecked();
      return;
    }
    await expect(switcher).toBeChecked();
    const planTab = page.getByRole("button", { name: "测试设计" });
    const panel = page.getByRole("region", { name: "测试点", exact: true });
    await expect(planTab).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("tree", { name: "测试计划树" })).toBeVisible();
    await expect(panel.getByRole("treeitem", { name: "密码验证 · 2 个测试点" })).toBeVisible();
    await expect(panel.locator(".plan-point-name")).toHaveText(points);
    await page.getByRole("button", { name: "用例工作区", exact: true }).click();
    await expect(page.getByRole("tabpanel", { name: "用例审阅" })).toContainText("暂无待审阅用例");
    await planTab.click();
    await page.reload();
    await expect(planTab).toHaveAttribute("aria-pressed", "true");
    await expect(panel.locator(".plan-point-name")).toHaveText(points);
    expect(confirmations).toEqual([]);
    const confirm = panel.getByRole("button", { name: "确认并生成候选 · 2" });
    await confirm.click();
    await expect(review).toHaveAttribute("aria-selected", "true");
    expect(confirmations).toEqual([{ collection_id: destination.id, selection_version: 0 }]);
    await expect(page.getByRole("tabpanel", { name: "用例审阅" })).toContainText("正确密码");
    await planTab.click();
    const reviewed = page.getByRole("region", { name: "测试设计" });
    await expect(reviewed.getByRole("treeitem", { name: "密码验证 · 2 个测试点" })).toBeVisible();
    await expect(reviewed.locator(".plan-point-name")).toHaveText(points);
    await expect(confirm).toHaveCount(0);
    await expect(page).toHaveURL(/\/workbench\/conversations\/first$/);
    await page.reload();
    await expect(review).toHaveAttribute("aria-selected", "true");
    await expect(picker).toHaveCount(0);
    expect(submissions).toEqual([existing ? { collection_id: "existing" } : { new_collection_name: "手机登录" }]);
  });
}

for (const width of [1440, 390]) test(`focus and search restrict chat drafts only after explicit selection at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 780 });
  await mockWorkspace(page, false);
  const points = ["按书名检索", "预约借阅", "按作者检索", "取消预约"];
  const plan = { message_id: "suggestions", selection_version: 0, topic: "图书馆", points,
    point_features: ["查询", "预约", "查询", "预约"] };
  const flow = { events: [{ kind: "preview_points", count: 4 }], preview_plan: plan };
  const chat = { id: "first", collection_id: collection.id, space_id: "space", title: "图书馆", status: "active",
    context: { phase: "maintenance", active_view: "plan", codex_flows: { [collection.id]: flow } },
    candidates: [], workflow_runs: [], test_briefs: [], operation_plan: null, messages: [] };
  const submissions: unknown[] = [];
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/chat-preview/suggestions/confirm")) {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { detail: "chat_preview_plan_changed" } });
    }
    if (path.endsWith("/conversations/first") || path.endsWith("/workspaces/first")) return route.fulfill({ json: chat });
    return route.fallback();
  });
  await page.goto("/workbench/conversations/first?tab=plan");
  const panel = page.getByRole("region", { name: "测试点", exact: true });
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const submit = panel.getByRole("button", { name: /^确认并生成候选/ });
  await expect(submit).toHaveText("确认并生成候选 · 4");
  const point = panel.locator(".plan-point-name").first();
  const position = (await point.boundingBox())!;
  await dragPlan(page, point, { x: position.x + 15, y: position.y + 8 }, -45, 28);
  await expect(submit).toHaveText("确认并生成候选 · 4");
  await button("全局显示脑图").click();
  await button("聚焦分支：预约").click();
  await expect(panel.locator(".plan-point-name")).toHaveText([points[1], points[3]]);
  await expect(panel).toContainText("其中 2 个在当前视图外");
  await panel.getByRole("searchbox").fill("取消");
  await expect(panel.locator(".plan-point-name")).toHaveText([points[3]]);
  await expect(submit).toHaveText("确认并生成候选 · 4");
  await button("仅选当前结果").click();
  await panel.getByRole("searchbox").clear();
  await button("全部分支").click();
  await button("隐藏用例叶子节点").click();
  await expect(panel.locator(".plan-point-name")).toHaveCount(0);
  await expect(submit).toHaveText("确认并生成候选 · 1");
  await button("显示用例叶子节点").click();
  await expect(panel.getByRole("checkbox", { name: "纳入取消预约" })).toBeChecked();
  await expect(submit).toHaveText("确认并生成候选 · 1");
  await page.reload();
  await expect(submit).toHaveText("确认并生成候选 · 1");
  await panel.getByRole("checkbox", { name: "纳入预约", exact: true }).check();
  await expect(submit).toHaveText("确认并生成候选 · 2");
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("checked.png") });
  if (width > 680) {
    await button("全屏查看测试计划").click();
    await expect(button("退出全屏")).toBeVisible();
    const full = (await point.boundingBox())!;
    await dragPlan(page, point, { x: full.x + 15, y: full.y + 8 }, -46, 32);
    await expect(submit).toHaveText("确认并生成候选 · 2");
    await button("全局显示脑图").click();
    await button("退出全屏").click();
    await expect(button("全屏查看测试计划")).toBeVisible();
  }
  expect(submissions).toEqual([]);
  await submit.click();
  await expect.poll(() => submissions).toEqual([{ collection_id: collection.id, selection_version: 0, point_numbers: [2, 4] }]);
  await expect(submit).toBeEnabled();
  await expect(submit).toHaveText("确认并生成候选 · 2");
});

test("a search opens query results and keeps pending chat preview points available", async ({ page }) => {
  await mockWorkspace(page, false);
  const points = ["正确密码提交后显示当前账号", "密码为空时提示补充密码"];
  const matches = [{ ref: "asset:login", version: "r1", title: "已有登录用例" }];
  const events = [{ kind: "preview_points", count: 2, at: "2026-12-22T10:00:00Z" },
    { kind: "search", count: 1, at: "2026-12-22T10:01:00Z" }];
  const flow = { events, matches, preview_plan: { message_id: "preview", selection_version: 0, points } };
  const chat = { id: "first", collection_id: collection.id, space_id: "space", title: "登录测试", status: "active",
    context: { phase: "maintenance", active_view: "plan", codex_flows: { [collection.id]: flow } },
    candidates: [], workflow_runs: [], test_briefs: [], operation_history: [], messages: [
      { id: "query", role: "assistant", intent: "CASE_QUERY", status: "completed", content: "查到登录用例。",
        citations: [], target_case_ids: [], metadata: { case_query: { collection_id: collection.id, matches } } },
    ] };
  const submitted: string[] = [];
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") submitted.push(path);
    if (path.endsWith("/conversations/first") || path.endsWith("/workspaces/first")) return route.fulfill({ json: chat });
    return route.fallback();
  });
  await page.goto("/workbench/conversations/first");
  await expect(page.getByRole("tab", { name: "查询用例" })).toHaveAttribute("aria-selected", "true");
  // Restoring a workspace opens the live collection. Only the query snapshot has this match.
  await expect(page.getByRole("button", { name: "当前集合 · 0" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "查询结果" })).not.toContainText("已有登录用例");
  await page.getByRole("button", { name: "查询快照 · 1" }).click();
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText("已有登录用例");
  const plan = page.getByRole("button", { name: "测试设计" });
  await plan.click();
  const panel = page.getByRole("region", { name: "测试点", exact: true });
  await expect(panel.locator(".plan-point-name")).toHaveText(points);
  await expect(panel.getByRole("button", { name: "确认并生成候选 · 2" })).toBeEnabled();

  // Older workspaces retain the preview payload even after a new generation.
  events.splice(1, 0, { kind: "generate", count: 1, at: "2026-12-22T10:00:30Z" });
  await page.reload();
  await plan.click();
  await expect(panel).toHaveCount(0);
  expect(submitted).toEqual([]);
});

test("a test plan link opens the original chat scenarios without regenerating old candidates", async ({ page }) => {
  await mockWorkspace(page, false);
  const assistant = { role: "assistant", intent: "KNOWLEDGE_QA", status: "completed", citations: [], target_case_ids: [] };
  const points = ["Android · 断网后恢复登录", "iOS · 取消授权后返回登录页"];
  const candidates = points.map((point, position) => ({
    id: "draft-" + position, ref: "codex-batch-" + (position + 1), generation_job_id: "batch", position, version: 1,
    status: "candidate", included: true,
    snapshot: { title: point.split(" · ")[1], module: "登录测试", priority: "P1", case_type: "功能", preconditions: [],
      steps: [{ action: "测试操作", expected: "建议结果" }], tags: ["待核实"],
      source_refs: [{ locator: "conversation_message:original", label: "对话草案", excerpt: "场景" }] },
  }));
  const chat = { id: "first", collection_id: collection.id, space_id: "space", title: "登录测试", status: "active",
    context: { phase: "candidate_review", active_view: "list" }, test_briefs: [], operation_history: [], workflow_runs: [],
    candidates, candidate_history: candidates, messages: [
      { ...assistant, id: "original", content: "登录草案", metadata: {
        chat_preview: { collection_id: collection.id, case_count: points.length, consumed_at: "done", points },
      } },
      { ...assistant, id: "result", content: "已有候选", metadata: {
        preview_message_id: "original", codex_work: { type: "generation", mode: "generate", batch_id: "batch",
          candidate_ids: candidates.map(item => item.id) },
      } },
    ] };
  const submitted: string[] = [];
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") submitted.push(path);
    if (path.endsWith("/conversations/first") || path.endsWith("/workspaces/first")) return route.fulfill({ json: chat });
    return route.fallback();
  });
  await page.goto("/workbench/conversations/first?tab=plan");
  const panel = page.getByRole("region", { name: "测试设计" });
  await expect(panel.locator(".plan-point-name")).toHaveText(points);
  await expect(panel).toContainText("无需重新生成");
  candidates.forEach((row, index) => { row.snapshot.tags = [points[index].split(" · ")[0]]; });
  await page.reload();
  await expect(panel.locator(".plan-point-name")).toHaveText(points.map(point => point.split(" · ")[1]));
  await expect(panel.getByRole("treeitem", { name: "Android · 1 个测试点" })).toContainText("断网后恢复登录");
  await expect(panel.getByRole("treeitem", { name: "iOS · 1 个测试点" })).toContainText("取消授权后返回登录页");
  await expect(page.getByRole("button", { name: /确认并生成候选/ })).toHaveCount(0);
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await expect(page.getByRole("tabpanel", { name: "用例审阅" })).toContainText("断网后恢复登录");
  expect(submitted).toEqual([]);
});

async function dragPlan(page: Page, tracked: Locator, from: { x: number; y: number }, dx: number, dy: number) {
  const before = (await tracked.boundingBox())!;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
  const after = (await tracked.boundingBox())!;
  // Centered cards can start at half a CSS pixel, while scroll offsets are rounded.
  expect(Math.abs(after.x - before.x - dx)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y - before.y - dy)).toBeLessThanOrEqual(1);
}

for (const width of [1440, 390]) test(`original scenes support zoom, module overview and case links at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: width === 1440 ? 694 : 780 });
  await mockWorkspace(page, false);
  const scenes = ["检索与浏览", "预约与借阅", "归还与续期"];
  const labels = ["按作者查询", "检索无匹配结果", "查看图书详情", "从收藏列表返回检索结果", "取消收藏",
    "预约可借阅的图书", "借阅最后一本馆藏", "已达借阅上限", "同一图书重复预约", "在另一设备上核对预约状态",
    "正常归还", "查询归还记录", "续期成功", "到期前收到续借提醒", "续借时图书已被其他读者预约"];
  const titles = labels.map((label, i) => "BK-" + String(i + 1).padStart(2, "0") + " " + label);
  const content = titles.map((title, i) =>
    (i % 5 ? "" : "### " + scenes[i / 5] + "\n") + (i + 1) + ". **" + title + "**").join("\n");
  const platforms = titles.map((_, i) => ["Android", "iOS", "Android + iOS"][i - 12] ?? "Android / iOS");
  const points = titles.map((title, i) => platforms[i] + " · " + title);
  const candidates = titles.map((title, position) => ({
    id: "borrow-" + position, ref: "codex-books-" + (position + 1), generation_job_id: "books", position, version: 1,
    status: "candidate", included: position !== 1,
    snapshot: { title, module: "借阅", priority: position % 3 ? "P1" : "P0", case_type: "功能",
      preconditions: ["已登录读者账号"], steps: [{ action: "打开图书馆", expected: "显示目录" }], tags: [platforms[position]],
      source_refs: [{ locator: "conversation_message:preview", label: "对话草案", excerpt: "场景" }] },
  }));
  const assistant = { role: "assistant", intent: "KNOWLEDGE_QA", status: "completed", citations: [], target_case_ids: [] };
  const chat = { id: "first", collection_id: collection.id, space_id: "space", title: "借阅服务", status: "active",
    context: { phase: "candidate_review", active_view: "list" }, test_briefs: [], operation_history: [], workflow_runs: [],
    candidates, candidate_history: candidates, messages: [
      { ...assistant, id: "preview", content, metadata: { chat_preview: {
        collection_id: collection.id, case_count: 15, topic: "图书借阅", consumed_at: "done", points } } },
      { ...assistant, id: "result", content: "已有候选", metadata: {
        preview_message_id: "preview", codex_work: { type: "generation", mode: "generate", batch_id: "books",
          candidate_ids: candidates.map(item => item.id) } } },
    ] };
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/conversations/first") || path.endsWith("/workspaces/first")) return route.fulfill({ json: chat });
    return route.fallback();
  });
  await page.goto("/workbench/conversations/first?tab=plan");
  const panel = page.getByRole("region", { name: "测试设计" });
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  await expect(button("按平台")).toHaveCount(0);
  const branches = panel.locator('[data-kind="feature"]');
  await expect(branches).toHaveCount(3);
  await expect(panel.locator(".plan-point-name")).toHaveText(titles);
  if (width > 680) {
    await expect(panel.locator('svg[aria-hidden=true] > path[d^="M"]').filter({ visible: true }).first()).toBeVisible();
    const root = await panel.locator('[data-kind="root"] > [data-card]').boundingBox();
    const first = await branches.first().locator(":scope > [data-card]").boundingBox();
    expect(root!.y).toBeGreaterThan(first!.y);
    expect(root!.x + root!.width).toBeLessThan(first!.x);
  }
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const canvas = panel.locator("[data-scale]");
  const card = panel.locator('[data-kind="root"] > [data-card]');
  const origin = (await card.boundingBox())!;
  const frame = (await canvas.boundingBox())!;
  if (width > 680) {
    // All 15 points fit. Panning must work even without scrollable overflow.
    await dragPlan(page, card, { x: frame.x + 60, y: frame.y + 50 }, 82, 44);
    await page.screenshot({ path: info.outputPath("panned.png") });
    await button("恢复百分之百").click();
    await page.mouse.move(frame.x + 80, frame.y + 68);
    await page.mouse.wheel(51, 31);
    await expect.poll(async () => Math.abs((await card.boundingBox())!.x - origin.x + 51)).toBeLessThanOrEqual(1);
    await expect.poll(async () => Math.abs((await card.boundingBox())!.y - origin.y + 31)).toBeLessThanOrEqual(1);
    await button("恢复百分之百").click();
  }
  await dragPlan(page, card, { x: origin.x + 62, y: origin.y + 20 }, 48, 32);
  await expect(panel.locator(".plan-point-name")).toHaveCount(15);
  await button("隐藏用例叶子节点").click();
  await expect(panel.locator(".plan-point-name")).toHaveCount(0);
  await button("显示用例叶子节点").click();
  await expect.poll(async () => Math.abs((await card.boundingBox())!.x - origin.x - 48)).toBeLessThanOrEqual(1);
  await button("恢复百分之百").click();
  await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(origin.x, 0);
  await page.screenshot({ path: info.outputPath("scenes.png") });
  await expect(panel.getByRole("checkbox")).toHaveCount(0);
  await branches.nth(1).press("f");
  await expect(panel.locator(".plan-point-name")).toHaveText(titles.slice(5, 10));
  await panel.getByRole("searchbox").fill(titles[0]);
  await expect(panel.getByText("没有匹配的测试点。")).toBeVisible();
  await panel.getByRole("searchbox").clear();
  await panel.getByRole("treeitem", { name: /^图书借阅 ·/ }).press("Escape");
  await expect(panel.locator(".plan-point-name")).toHaveText(titles);
  const initial = (await card.boundingBox())!.width;
  await button("放大脑图").click();
  await expect(canvas).toHaveAttribute("data-scale", "1.2");
  expect((await card.boundingBox())!.width / initial).toBeCloseTo(1.2, 2);
  await dragPlan(page, card, { x: frame.x + 124, y: frame.y + 70 }, -62, 48);
  await button("缩小脑图").click();
  await expect(canvas).toHaveAttribute("data-scale", "1");
  await canvas.dispatchEvent("wheel", { ctrlKey: true, deltaY: -32 });
  await expect.poll(async () => Number(await canvas.getAttribute("data-scale"))).toBeGreaterThan(1);
  await button("恢复百分之百").click();
  await expect(canvas).toHaveAttribute("data-scale", "1");
  const treeRoot = panel.locator('[data-kind="root"]');
  await treeRoot.press("=");
  await expect(canvas).toHaveAttribute("data-scale", "1.2");
  await treeRoot.press("0");
  await expect(canvas).toHaveAttribute("data-scale", "1");
  if (width < 680) {
    await canvas.evaluate(el => {
      const gesture = (type: string, separation: number) => el.dispatchEvent(new TouchEvent(type, {
        touches: separation ? [0, 1].map(i => new Touch({ identifier: i, target: el, clientX: 140 + separation * i, clientY: 450 })) : [],
        cancelable: true,
      }));
      gesture("touchstart", 80);
      gesture("touchmove", 100);
      gesture("touchend", 0);
    });
    await expect(canvas).toHaveAttribute("data-scale", "1.25");
    await button("恢复百分之百").click();
  }
  await panel.locator('[data-kind="point"] > [data-card] > button[data-action]').first().click();
  const detail = panel.locator('[data-kind="case"]');
  await expect(detail).toContainText("已登录读者账号");
  await expect(detail).toContainText("显示目录");
  await expect(detail).not.toContainText(titles[0]);
  await page.screenshot({ path: info.outputPath("preview.png") });
  await button("放大脑图").click();
  if (width > 680) {
    await branches.first().focus();
    await expect.poll(() => canvas.evaluate(el => {
      const path = el.querySelector<SVGPathElement>('[role="tree"] > svg > path:last-child')!;
      const start = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!);
      const root = el.querySelector('[data-kind="root"] > [data-card]')!.getBoundingClientRect();
      return Math.hypot(start.x - root.right, start.y - (root.top + root.height / 2));
    })).toBeLessThan(1);
  }
  await canvas.evaluate(el => el.scrollTo(30, 75));
  await button("隐藏用例叶子节点").click();
  await expect(branches).toHaveCount(3);
  await expect(panel.getByRole("treeitem", { name: /· 5 个测试点$/ })).toHaveCount(3);
  await expect(panel.locator(".plan-point-name")).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  await expect(button("显示用例叶子节点")).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("modules.png") });
  const moduleCard = branches.nth(1).locator(":scope > [data-card]");
  const before = (await moduleCard.boundingBox())!;
  await dragPlan(page, moduleCard, { x: before.x + 80, y: before.y + 18 }, -60, -36);
  await expect(branches).toHaveCount(3);
  await button("显示用例叶子节点").click();
  await expect(detail).toContainText("已登录读者账号");
  await expect(canvas).toHaveAttribute("data-scale", "1.2");
  await expect.poll(() => canvas.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual([30, 75]);
  await button("展开全部用例详情").click();
  await expect(detail).toHaveCount(15);
  await button("全局显示脑图").click();
  await expect.poll(() => canvas.evaluate(el => Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth))).toBeLessThanOrEqual(1);
  await button("折叠所有用例").click();
  await expect(detail).toHaveCount(0);
  await button("恢复百分之百").click();
  await button("隐藏用例叶子节点").click();
  await branches.nth(1).locator(":scope > [data-card] > [data-action]").click();
  await expect(panel.locator(".plan-point-name")).toHaveText(titles.slice(5, 10));
  await button("全部分支").click();
  await panel.getByRole("searchbox").fill("Android + iOS");
  await expect(panel.locator(".plan-point-name")).toHaveText([titles[14]]);
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await expect(page.locator(".task-included-count")).toContainText("14 / 15");
  await page.screenshot({ path: info.outputPath("review.png") });
});
