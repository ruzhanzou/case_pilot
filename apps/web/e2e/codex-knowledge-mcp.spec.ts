import { expect, test } from "@playwright/test";

test.skip(process.env.CASEPILOT_CODEX_MCP_BROWSER_ACCEPTANCE !== "1", "Requires local synthetic MCP");
test.use({ video: "off" });

test("Codex MCP shows its name and status without exposing the response payload", async ({ page }) => {
  test.setTimeout(180_000);
  const { CASEPILOT_E2E_API_URL: api, CASEPILOT_E2E_BASE_URL: web,
    CASEPILOT_E2E_MCP_FIXTURE_EMAIL: email, CASEPILOT_E2E_MCP_RESPONSE_MARKER: marker } = process.env;
  for (const url of [api, web]) {
    expect(new URL(url ?? "").hostname).toMatch(/^(?:127\.0\.0\.1|localhost)$/);
  }
  expect(email).toMatch(/^mcp-browser-[a-f0-9-]+@casepilot\.test$/);
  expect(marker).toMatch(/^synthetic-result-[a-f0-9-]+$/);
  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const account = await post<{ spaces: { id: string }[] }>("/auth/login", {
    email, password: "CasePilot123!",
  });
  const collection = await post<{ id: string }>(`/spaces/${account.spaces[0].id}/collections`, {
    name: "Synthetic MCP browser check",
  });
  const conversation = await post<{ id: string }>("/conversations", { collection_id: collection.id });
  await page.goto(`/workbench/conversations/${conversation.id}`);
  const composer = page.locator(".principle-composer");
  await expect(composer.locator("textarea")).toBeEnabled({ timeout: 45_000 });
  await composer.getByRole("button", { name: "工具", exact: true }).click();
  const search = page.getByRole("switch", { name: "搜索知识库" });
  await expect(search).not.toBeChecked();
  await search.click();
  await expect(search).toBeChecked();
  await page.keyboard.press("Escape");
  await composer.locator("textarea").fill(
    "合成只读自测：用 search_internal_knowledge 查询 CASEPILOT-SYNTHETIC-READ 一次。" +
    "只回答查到了还是没查到，不复述原文，不生成或保存用例。",
  );
  const [submitted] = await Promise.all([
    page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`/conversations/${conversation.id}/messages`)),
    composer.locator("button[type=submit]").click(),
  ]);
  expect(submitted.postDataJSON().use_space_knowledge).toBe(true);
  const toolName = "查询内部知识库（MCP）";
  const live = page.locator(".live-agent-progress");
  await live.getByText(/^执行事件/).click();
  await expect(live.locator("li").filter({ hasText: toolName }).filter({ hasText: "工具已开始" }))
    .toBeVisible({ timeout: 60_000 });

  const checkSaved = async () => {
    const activity = page.locator(".workbench-agent-activity").last();
    await expect(activity).toBeVisible({ timeout: 90_000 });
    if (!await activity.evaluate(element => (element as HTMLDetailsElement).open)) {
      await activity.locator("summary").click();
    }
    await expect(activity.locator("li").filter({ hasText: toolName }).filter({ hasText: "已返回" }))
      .toBeVisible();
    await expect(activity).not.toContainText(marker!);
  };
  await checkSaved();
  await page.reload();
  await checkSaved();
  const response = await page.request.get(`${api}/api/v1/conversations/${conversation.id}`);
  expect(response.ok()).toBeTruthy();
  expect(await response.text()).not.toContain(marker);
  expect((await response.json()).candidates).toHaveLength(0);
});
