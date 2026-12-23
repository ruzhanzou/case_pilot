import { expect, test } from "@playwright/test";

test.skip(process.env.CASEPILOT_WORKBENCH_MVP_ACCEPTANCE !== "1", "Requires isolated API, Postgres and worker");
test.use({ video: "off", viewport: { width: 1500, height: 960 } });

for (const saved of [false, true]) {
  test(`selection failure restores ${saved ? "the last saved case" : "an empty selection"} before the next message`, async ({ page }) => {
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
    const list = `/collections/${collection.id}/test-cases`;
    const seed = (key: string, title: string) => post(list, {
      case_key: key, title, steps: [{ action: "提交借阅", expected: title }],
    });
    const first = await seed("LIB-01", "借出成功");
    await seed("LIB-02", "库存不足");
    const cases = async () => (await page.request.get(api + list)).json();
    const before = await cases();
    const thread = await post("/conversations", { collection_id: collection.id });
    const path = `/conversations/${thread.id}`;
    await page.goto("/workbench" + path);
    const a = page.getByRole("checkbox", { name: "加入对话 · LIB-01" });
    const b = page.getByRole("checkbox", { name: "加入对话 · LIB-02" });
    const selectionUrl = `${api}/workspaces/${thread.id}/selection`;
    if (saved) {
      const savedResponse = page.waitForResponse(r => r.url() === selectionUrl && r.request().method() === "PATCH");
      await a.check();
      expect((await savedResponse).ok()).toBe(true);
    }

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
    expect(body.selection_version).toBe(saved ? 1 : 0);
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
