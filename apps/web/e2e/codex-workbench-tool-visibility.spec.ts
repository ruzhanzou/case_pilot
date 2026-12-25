import { expect, test } from "@playwright/test";

test.skip(process.env.CASEPILOT_CODEX_BROWSER_ACCEPTANCE !== "1", "Requires real Codex stack");
test.use({video: "off"});

test("Codex calls are visible while running and saved with the generated draft", async ({ page }) => {
  test.setTimeout(300_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  expect(api).toBeTruthy();
  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const get = async (path: string) => {
    const response = await page.request.get(`${api}/api/v1${path}`);
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const account = await post<{ spaces: { id: string }[] }>("/auth/register", {
    email: `codex-browser-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Codex Browser Acceptance",
  });
  const collection = await post<{ id: string }>(`/spaces/${account.spaces[0].id}/collections`, {
    name: "语音播放验收用例",
  });
  const conversation = await post<{ id: string }>("/conversations", { collection_id: collection.id });
  const checkUnconfigured = async (selector: string) => {
    await page.locator(selector).getByRole("button", { name: "工具", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "已接入工具" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("switch", { name: "搜索知识库" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  };
  if (process.env.CASEPILOT_CODEX_UNCONFIGURED_KNOWLEDGE_ACCEPTANCE === "1") {
    await page.goto("/workbench");
    await checkUnconfigured(".new-conversation__composer");
  }
  await page.goto(`/workbench/conversations/${conversation.id}`);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const composer = page.locator(".principle-composer");
  await expect(composer.locator("textarea")).toBeEnabled({ timeout: 60_000 });
  if (process.env.CASEPILOT_CODEX_UNCONFIGURED_KNOWLEDGE_ACCEPTANCE === "1") {
    await checkUnconfigured(".principle-composer");
  }
  await composer.locator("textarea").fill(
    "合成测试需求：只有外置音箱重放时，不触发主题提醒。先查询本集合已有覆盖，再生成恰好一条待审用例，别正式入库。",
  );
  const [submitted] = await Promise.all([
    page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`/conversations/${conversation.id}/messages`)),
    composer.locator("button[type=submit]").click(),
  ]);
  expect(submitted.postDataJSON().use_space_knowledge).toBe(false);
  const live = page.locator(".live-agent-progress");
  await expect(live).toBeVisible();
  await live.getByText(/^执行事件/).click();
  await expect(live.getByText(/检索可复用资产|检索用例资产/).first()).toBeVisible({ timeout: 60_000 });
  await expect(live.getByText(/工具已开始|工具已返回/).first()).toBeVisible();
  const activity = page.locator(".workbench-agent-activity").last();
  await expect(activity).toBeVisible({ timeout: 180_000 });
  await activity.locator("summary").click();
  await expect(activity.getByText(/准备待审草稿|生成待审用例/).first()).toBeVisible();
  const design = page.getByRole("region", { name: "测试设计" });
  await expect(design).toContainText("测试设计 V1");
  expect((await get(`/conversations/${conversation.id}`)).candidates).toHaveLength(0);
  await design.getByRole("button", { name: /^生成候选用例 \(1\)/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => (await get(`/conversations/${conversation.id}`)).candidates.length)
    .toBe(1);
  expect(await get(`/collections/${collection.id}/test-cases`)).toHaveLength(0);
  await page.reload();
  const reloaded = page.locator(".workbench-agent-activity").last();
  await expect(reloaded).toBeVisible();
  await reloaded.locator("summary").click();
  await expect(reloaded.getByText(/检索可复用资产|检索用例资产/).first()).toBeVisible();
  expect((await get(`/conversations/${conversation.id}`)).candidates).toHaveLength(1);
});

test("natural-language Playlist and task creation each wait for a human click", async ({ page }) => {
  test.setTimeout(300_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  expect(api).toBeTruthy();
  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const account = await post<{ spaces: { id: string }[] }>("/auth/register", {
    email: `codex-execute-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Codex Execution Acceptance",
  });
  const sid = account.spaces[0].id;
  const collection = await post<{ id: string }>(`/spaces/${sid}/collections`, { name: "播放验证" });
  await post(`/collections/${collection.id}/test-cases`, {
    title: "扬声器重放不触发提醒", steps: [{ action: "重放", expected: "零次提醒" }],
  });
  const conversation = await post<{ id: string }>("/conversations", { collection_id: collection.id });
  await page.goto(`/workbench/conversations/${conversation.id}`);
  const composer = page.locator(".principle-composer");
  const send = async (prompt: string) => {
    const box = composer.locator("textarea");
    await expect(box).toBeEnabled({ timeout: 60_000 });
    await box.fill(prompt);
    await composer.locator("button[type=submit]").click();
  };
  const confirmation = async (heading: string) => {
    const card = page.getByRole("region", { name: heading });
    await expect(card).toBeVisible({ timeout: 130_000 });
    await expect(card).toContainText("不启动执行");
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().includes("/codex-execution-proposals/") &&
          r.url().endsWith("/confirm"), { timeout: 30_000 }),
      card.getByRole("button", { name: "确认创建" }).click(),
    ]);
    const result = await response.json();
    expect(response.ok()).toBeTruthy();
    expect(result).toMatchObject({ status: "created", case_count: 1, execution_started: false });
    await expect(card).toContainText("已创建，未启动执行");
    return result;
  };
  await send("查找当前集合的「扬声器重放不触发提醒」正式用例，把它加入名为「重放回归清单」的新 Playlist。只准备方案，等我确认。");
  const playlist = await confirmation("创建 Playlist");
  expect(playlist.kind).toBe("playlist");
  await send("用刚创建的「重放回归清单」创建一个 Execute Task，说明为「重放回归人工执行」。现在只准备，等我确认，不启动。");
  const task = await confirmation("创建执行任务");
  expect(task).toMatchObject({ kind: "execute_task", record_status: "not_run" });
  expect(task.revision_pins).toEqual(playlist.revision_pins);
});
