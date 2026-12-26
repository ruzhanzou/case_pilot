import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.CASEPILOT_WORKBENCH_MVP_ACCEPTANCE !== "1", "Requires isolated API, Postgres and worker");
test.use({ video: "off", viewport: { width: 1500, height: 960 } });

async function createWorkspace(page: Page) {
  const api = `${process.env.CASEPILOT_E2E_API_URL}/api/v1`;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const user = await post("/auth/register", {
    email: `selection-${crypto.randomUUID()}@casepilot.test`,
    display_name: "选择恢复", password: "CasePilot123!",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "借阅" });
  const thread = await post("/conversations", { collection_id: collection.id });
  return { api, collection, thread, post };
}

for (const initial of ["empty", "canonical", "legacy"] as const) {
  test(`selection failure restores the ${initial} selection before the next message`, async ({ page }) => {
    const saved = initial !== "empty";
    const { api, collection, thread, post } = await createWorkspace(page);
    const list = `/collections/${collection.id}/test-cases`;
    const seed = (key: string, title: string) => post(list, {
      case_key: key, title, steps: [{ action: "提交借阅", expected: title }],
    });
    const first = await seed("LIB-01", "借出成功");
    await seed("LIB-02", "库存不足");
    const cases = async () => (await page.request.get(api + list)).json();
    const before = await cases();
    if (initial === "legacy") {
      const result = await page.request.patch(`${api}/workspaces/${thread.id}`, {
        data: { selected_targets: [{ label: first.title, target: { kind: "case", case_ids: [first.id] } }] },
      });
      expect(result.ok(), await result.text()).toBe(true);
    }
    const path = `/conversations/${thread.id}`;
    await page.goto("/workbench" + path);
    const a = page.getByRole("checkbox", { name: "加入对话 · LIB-01" });
    const b = page.getByRole("checkbox", { name: "加入对话 · LIB-02" });
    const selectionUrl = `${api}/workspaces/${thread.id}/selection`;
    if (initial === "canonical") {
      const savedResponse = page.waitForResponse(r => r.url() === selectionUrl && r.request().method() === "PATCH");
      await a.check();
      expect((await savedResponse).ok()).toBe(true);
    }

    await expect(a).toBeChecked({ checked: saved });
    let refused = false;
    await page.route(selectionUrl, async route => {
      if (!refused && route.request().method() === "PATCH") {
        refused = true;
        return route.fulfill({ status: 503, json: { detail: "selection_save_unavailable" } });
      }
      await route.continue();
    });
    const restored = page.waitForResponse(r => refused && r.url() === api + path && r.request().method() === "GET");
    await b.click();
    expect((await restored).ok()).toBe(true);
    await expect(page.getByRole("alert")).toContainText("用例选择未能保存");
    await expect(b).not.toBeChecked();
    await expect(a).toBeChecked({ checked: saved });
    const selected = page.locator(".principle-case-row").filter({ has: page.getByRole("checkbox", { name: /^加入对话 · LIB-/, checked: true }) });
    await expect(selected).toHaveCount(saved ? 1 : 0);
    if (saved) await expect(selected).toContainText(first.title);
    await expect(page.locator(".principle-composer .principle-target-context")).toHaveCount(0);

    const sent = page.waitForResponse(r => r.url() === api + path + "/messages" && r.request().method() === "POST");
    const input = page.getByRole("textbox", { name: "对话消息", exact: true });
    await input.fill(saved ? "只查询选中用例的标题，不要修改。" : "查询当前集合用例数量，不要修改。");
    await input.press("Enter");
    const response = await sent;
    expect(response.ok(), await response.text()).toBe(true);
    const body = response.request().postDataJSON();
    expect(body.selection_version).toBe(initial === "canonical" ? 1 : 0);
    expect(body.targets.flatMap((target: { case_ids: string[] }) => target.case_ids)).toEqual(saved ? [first.id] : []);
    const turn = await response.json();
    expect(turn.action.type).toBe("case_query");
    expect(turn.action.count).toBe(saved ? 1 : 2);
    const results = page.getByRole("region", { name: "查询结果", exact: true });
    await expect(results).toContainText(first.title);
    await expect(results.locator("tbody tr")).toHaveCount(saved ? 1 : 2);
    await expect(page.locator(".principle-analysis-summary")).toContainText(`找到 ${saved ? 1 : 2} 条用例`);
    expect(await cases()).toEqual(before);
  });
}

async function loadedChatSeparator(page: Page) {
  // The separator renders before the workspace is bound and can persist changes.
  await expect(page.getByRole("textbox", { name: "对话消息", exact: true })).toBeEnabled();
  return page.getByRole("separator", { name: "调整对话区域宽度" });
}

for (const width of [520, 720]) {
  test(`chat panel restores ${width}px after reloading the conversation`, async ({ page }) => {
    const { api, thread } = await createWorkspace(page);
    await page.goto(`/workbench/conversations/${thread.id}`);
    const separator = await loadedChatSeparator(page);
    await expect(separator).toHaveAttribute("aria-valuenow", "360");
    const box = await separator.boundingBox();
    if (!box) throw new Error("Missing chat separator");
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const saved = page.waitForResponse(r => r.url() === `${api}/workspaces/${thread.id}` &&
      r.request().method() === "PATCH" && r.request().postDataJSON().chat_width === width);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + width - 360, y);
    await page.mouse.up();
    const response = await saved;
    expect(response.ok(), await response.text()).toBe(true);
    await page.reload();
    await expect(await loadedChatSeparator(page)).toHaveAttribute("aria-valuenow", String(width));
  });
}

test("a refused panel resize reports that the width was not saved", async ({ page }) => {
  const { api, thread } = await createWorkspace(page);
  await page.goto(`/workbench/conversations/${thread.id}`);
  await page.route(`${api}/workspaces/${thread.id}`, route => {
    const request = route.request();
    if (request.method() === "PATCH" && request.postDataJSON().chat_width) {
      return route.fulfill({ status: 503, json: { detail: "unavailable" } });
    }
    return route.continue();
  });
  const separator = await loadedChatSeparator(page);
  const refused = page.waitForResponse(r => r.url() === `${api}/workspaces/${thread.id}` &&
    r.request().method() === "PATCH" && r.request().postDataJSON().chat_width === 376);
  await separator.press("ArrowRight");
  expect((await refused).status()).toBe(503);
  await expect(separator).toHaveAttribute("aria-valuenow", "376");
  await expect(page.getByRole("alert")).toContainText("面板宽度未能保存");
  await page.reload();
  await expect(await loadedChatSeparator(page)).toHaveAttribute("aria-valuenow", "360");
});
