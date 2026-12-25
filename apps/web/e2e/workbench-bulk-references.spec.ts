import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.use({ video: "off", trace: "off" });
test.skip(!process.env.CASEPILOT_E2E_API_URL, "Needs an isolated API");
test("reference only filtered formal revisions in one request", async ({ page }) => {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const account = await post("/auth/register", {
    email: `selection-${crypto.randomUUID()}@casepilot.test`,
    display_name: "选择验收", password: "CasePilot123!",
  });
  const collection = await post(`/spaces/${account.spaces[0].id}/collections`, { name: "选择测试" });
  const rows = [];
  for (const title of ["保留甲", "排除", "保留乙"]) {
    rows.push(await post(`/collections/${collection.id}/test-cases`, {
      title, steps: [{ action: "打开页面", expected: "显示列表" }],
    }));
  }
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench/collections/" + collection.id);
  await openCaseView(page, "list");
  await page.getByRole("searchbox", { name: "搜索用例" }).fill("保留");
  const requests: object[] = [];
  page.on("request", req => {
    if (req.method() === "PATCH" && req.url().endsWith("/selection")) requests.push(req.postDataJSON());
  });
  const add = page.getByRole("button", { name: "引用当前结果（2）" });
  await expect(add).toBeEnabled({ timeout: 4000 });
  await add.click();
  await expect(page.getByRole("button", { name: "创建 Playlist", exact: true })).toBeEnabled();
  await expect(add).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    sources: [rows[0], rows[2]].map(row => ({ ref: "asset:" + row.id, version: row.current_revision_id })),
  });
  await page.reload();
  await openCaseView(page, "list");
  await expect(page.locator(".formal-choice :checked")).toHaveCount(2);
  await page.getByRole("button", { name: "清空引用", exact: true }).click();
  await expect(page.getByRole("button", { name: "引用当前结果（3）" })).toBeEnabled({ timeout: 4000 });
});
