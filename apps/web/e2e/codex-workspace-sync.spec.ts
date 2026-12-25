import { expect, test } from "@playwright/test";
test.skip(process.env.CASEPILOT_CODEX_BROWSER_ACCEPTANCE !== "1", "Requires real Codex stack");
test.use({ video: "off" });
test("Codex collection switch keeps the same conversation and updates both panels", async ({ page }) => {
  test.setTimeout(180_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `switch-review-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Switch Sync Review",
  });
  const a = await post(`/spaces/${sid}/collections`, { name: "同步审查甲集合" });
  const b = await post(`/spaces/${sid}/collections`, { name: "同步审查乙集合" });
  const conversation = await post("/conversations", { collection_id: a.id });
  await page.goto(`/workbench/conversations/${conversation.id}`);
  const heading = page.locator(".workbench-context-scope strong");
  await expect(heading).toHaveText("同步审查甲集合");
  const composer = page.locator(".principle-composer");
  await composer.locator("textarea").fill("请切换当前工作集合为「同步审查乙集合」。先查找目标 ID，并读取当前工作区的 selection_version，然后调用 select_collection 切换，清空选择。不要创建或修改任何资料。");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(`/conversations/${conversation.id}/messages`), { timeout: 100_000 }),
    composer.locator("button[type=submit]").click(),
  ]);
  expect(response.ok(), await response.text()).toBeTruthy();
  const turn = await response.json();
  expect(turn.assistant_message.metadata.workbench_agent.receipts.some((r: {tool: string}) => r.tool === "select_collection")).toBeTruthy();
  const path = `${api}/api/v1/conversations/${conversation.id}`;
  expect((await (await page.request.get(path)).json()).collection_id).toBe(b.id);
  await expect(heading).toHaveText("同步审查乙集合");
  await expect(page.getByRole("heading", { name: "同步审查乙集合", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/workbench/conversations/${conversation.id}$`));
  await page.reload();
  await expect(heading).toHaveText("同步审查乙集合");
});

test("fresh Codex conversation switches collections and confirms its design before drafting", async ({ page }) => {
  test.setTimeout(180_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `landing-review-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Landing Sync Review",
  });
  const a = await post(`/spaces/${sid}/collections`, { name: "入口同步验收集合" });
  await page.goto("/workbench");
  const composer = page.locator(".new-conversation__composer");
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  await expect(composer.locator("textarea")).toBeEnabled();
  await composer.locator("textarea").fill("请先查询并使用 select_collection 把这个对话切换到「入口同步验收集合」，然后按这条合成需求生成恰好一条待审用例：只有外置音箱重放时不触发主题提醒。调用 stage_case_drafts 保存候选，不正式入库。");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && /\/conversations\/[^/]+\/messages$/.test(r.url()), { timeout: 100_000 }),
    composer.locator('button[type=submit]').click(),
  ]);
  expect(response.ok(), await response.text()).toBeTruthy();
  const turn = await response.json();
  expect(turn.action.type, JSON.stringify(turn.assistant_message.content)).toBe("test_design");
  const path = `${api}/api/v1/conversations/${turn.conversation_id}`;
  const result = await (await page.request.get(path)).json();
  expect(result.collection_id).toBe(a.id);
  expect(result.candidates).toHaveLength(0);
  await expect(page.locator(".principle-composer")).toBeVisible();
  await expect(page.getByRole("heading", { name: "入口同步验收集合", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/workbench/conversations/${turn.conversation_id}$`));
  const design = page.getByRole("region", { name: "设计版本" });
  await design.getByRole("button", { name: /^生成候选用例/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  expect((await (await page.request.get(path)).json()).candidates).toHaveLength(1);
  const official = await page.request.get(`${api}/api/v1/collections/${a.id}/test-cases`);
  expect(await official.json()).toHaveLength(0);
  await page.reload();
  await expect(page.locator(".principle-composer")).toBeVisible();
});

test("late panel autosave cannot rewind a newer conversation snapshot", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `late-sync-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Delayed autosave fixture",
  });
  const a = await post(`/spaces/${sid}/collections`, { name: "快照同步验收集合" });
  const conversation = await post("/conversations", { collection_id: a.id });
  let release!: () => void;
  let received!: () => void;
  let delivered!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const oldSnapshotReady = new Promise<void>(resolve => { received = resolve; });
  const oldSnapshotDelivered = new Promise<void>(resolve => { delivered = resolve; });
  await page.route(`**/api/v1/workspaces/${conversation.id}`, async route => {
    if (route.request().method() !== "PATCH" || !("chat_width" in route.request().postDataJSON())) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBeTruthy();
    expect((await response.json()).messages).toHaveLength(0);
    received();
    await hold;
    await route.fulfill({ response });
    delivered();
  });
  try {
    await page.goto(`/workbench/conversations/${conversation.id}`);
    const composer = page.locator(".principle-composer");
    await expect(composer.locator("textarea")).toBeEnabled();
    await page.getByRole("separator", { name: "调整对话区域宽度" }).press("ArrowRight");
    await oldSnapshotReady;
    const prompt = "这是一条同步验收消息。请简短回复已收到，不必调用工具。";
    await composer.locator("textarea").fill(prompt);
    await composer.locator("button[type=submit]").click();
    await expect(composer.locator("textarea")).toBeEnabled({ timeout: 90_000 });
    const bubble = page.locator(".principle-messages .principle-message.is-user:not([data-testid=pending-conversation-message])")
      .getByText(prompt, { exact: true });
    await expect(bubble).toBeVisible();
    release();
    await oldSnapshotDelivered;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(bubble).toBeVisible();
  } finally {
    release();
  }
});

test("failed destination load blocks old actions until retry binds the same thread", async ({ page }) => {
  test.setTimeout(180_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `switch-review-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Switch Sync Review",
  });
  const a = await post(`/spaces/${sid}/collections`, { name: "同步审查甲集合" });
  const b = await post(`/spaces/${sid}/collections`, { name: "同步审查乙集合" });
  const conversation = await post("/conversations", { collection_id: a.id });
  await page.goto(`/workbench/conversations/${conversation.id}`);
  const heading = page.locator(".workbench-context-scope strong");
  await expect(heading).toHaveText("同步审查甲集合");
  await page.route(`**/api/v1/collections/${b.id}/test-cases`, route => route.fulfill({ status: 503, json: { detail: "Synthetic destination read error" } }));
  const composer = page.locator(".principle-composer");
  await composer.locator("textarea").fill("请切换当前工作集合为「同步审查乙集合」。先查找目标 ID，并读取当前工作区的 selection_version，然后调用 select_collection 切换，清空选择。不要创建或修改任何资料。");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(`/conversations/${conversation.id}/messages`), { timeout: 100_000 }),
    composer.locator("button[type=submit]").click(),
  ]);
  expect(response.ok(), await response.text()).toBeTruthy();
  const turn = await response.json();
  expect(turn.assistant_message.metadata.workbench_agent.receipts.some((r: {tool: string}) => r.tool === "select_collection")).toBeTruthy();
  const path = `${api}/api/v1/conversations/${conversation.id}`;
  expect((await (await page.request.get(path)).json()).collection_id).toBe(b.id);
  await expect(page.getByRole("alert")).toContainText("当前集合加载失败，操作已暂停");
  await expect(composer).toHaveCount(0);
  await expect(heading).toHaveCount(0);
  await page.unroute(`**/api/v1/collections/${b.id}/test-cases`);
  await page.getByRole("button", { name: "重试加载当前集合" }).click();
  await expect(heading).toHaveText("同步审查乙集合");
  await expect(composer.locator("textarea")).toBeEnabled();
  await expect(page).toHaveURL(new RegExp(`/workbench/conversations/${conversation.id}$`));
});

test("opening history loads the collection from the current thread detail, not the old summary", async ({ page }) => {
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `history-race-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "History scope fixture",
  });
  const a = await post(`/spaces/${sid}/collections`, { name: "历史摘要里的旧集合" });
  const b = await post(`/spaces/${sid}/collections`, { name: "对话详情中的当前集合" });
  const thread = await post("/conversations", { collection_id: a.id });
  const moved = await page.request.patch(`${api}/api/v1/workspaces/${thread.id}/selection`, {
    data: { base_version: 0, action: "clear", active_collection_id: b.id },
  });
  expect(moved.ok(), await moved.text()).toBeTruthy();
  await page.route("**/api/v1/conversations/history?*", route => route.fulfill({ json: {
    items: [{ id: thread.id, title: "从旧摘要打开", collection_id: a.id, collection_name: a.name,
      phase: "maintenance", last_message_preview: "", created_at: thread.created_at, updated_at: thread.updated_at }],
    next_cursor: null,
  } }));
  await page.goto("/workbench");
  await page.locator(".new-conversation__history").click();
  await page.getByRole("button", { name: /从旧摘要打开/ }).click();
  await expect(page.locator(".workbench-context-scope strong")).toHaveText(b.name);
  await expect(page).toHaveURL(new RegExp(`/workbench/conversations/${thread.id}$`));
});

test("a delayed input autosave cannot resurrect the text after sending", async ({ page }) => {
  test.setTimeout(180_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const { spaces: [{ id: sid }] } = await post("/auth/register", {
    email: `draft-race-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Draft order fixture",
  });
  const collection = await post(`/spaces/${sid}/collections`, { name: "草稿同步验收集合" });
  const thread = await post("/conversations", { collection_id: collection.id });
  const prompt = "测试草稿顺序，请回复收到。不必调用工具。";
  let release!: () => void;
  let arrived!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const intercepted = new Promise<void>(resolve => { arrived = resolve; });
  let released = false;
  await page.route(`**/api/v1/workspaces/${thread.id}`, async route => {
    const request = route.request();
    if (request.method() === "PATCH" && request.postDataJSON()?.draft_text === prompt) {
      expect(request.postDataJSON()).toMatchObject({ draft_base_revision: 0, expected_collection_id: collection.id });
      arrived();
      await held;
    }
    await route.continue();
  });
  try {
    await page.goto(`/workbench/conversations/${thread.id}`);
    const composer = page.locator(".principle-composer");
    await composer.locator("textarea").fill(prompt);
    await intercepted;
    const message = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`/conversations/${thread.id}/messages`))
      .then(() => released);
    await composer.locator("button[type=submit]").click();
    await expect(composer.locator("textarea")).toBeDisabled();
    released = true;
    release();
    expect(await message).toBeTruthy();
    const path = `${api}/api/v1/conversations/${thread.id}`;
    await expect.poll(async () => (await (await page.request.get(path)).json()).context.draft_text).toBe("");
    await page.reload();
    await expect(page.locator(".principle-composer textarea")).toHaveValue("");
  } finally { release(); }
});
