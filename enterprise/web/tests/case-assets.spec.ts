import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = `${process.env.CASEPILOT_E2E_API_URL}/api/v1`;

test.skip(!process.env.CASEPILOT_E2E_BASE_URL || !process.env.CASEPILOT_E2E_API_URL,
  "Requires an isolated Web and API instance with the enterprise extension");

async function register(client: APIRequestContext, name: string) {
  const email = `assets-${crypto.randomUUID()}@casepilot.test`;
  const registration = await client.post(`${api}/auth/register`, {
    data: { email, display_name: name, password: "CasePilot123!" },
  });
  expect(registration.status()).toBe(201);
  return { id: (await registration.json()).spaces[0].id as string, email };
}

function waitForAllCollections(page: Page, spaceId: string, query = "") {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.searchParams.get("tab") === "all"
      && !url.searchParams.has("collection_ids")
      && url.pathname === `/api/v1/spaces/${spaceId}/extensions/case-relations/collections`
      && (url.searchParams.get("q") ?? "") === query;
  });
}

test("the case asset entry lists collections by FR and opens their cases", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const space = await register(page.request, "资产验收");
  const sidebar = page.getByRole("navigation", { name: "主导航" });
  const assets = sidebar.getByRole("button", { name: "用例资产管理", exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const fr = page.getByRole("tab", { name: "FR", exact: true });
  const other = page.getByRole("tab", { name: "Other", exact: true });
  await page.goto("/workbench");
  await expect(sidebar.getByRole("button").nth(2)).toHaveAccessibleName("用例资产管理");
  await expect(button("返回用例集合")).toHaveCount(0);
  await expect(assets.locator(".lucide-layers")).toBeVisible();
  await expect(assets).toContainText("用例资产");
  await expect(sidebar.locator(".lucide-network")).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "用例关系" })).toHaveCount(0);
  await assets.click();
  await expect(page).toHaveURL("/cases");
  await expect(page.getByRole("tab", { name: "全部" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab")).toHaveCount(3);
  await expect(other).toBeVisible();

  const collection = "图书预约验收";
  const number = "00009123";
  const dialog = page.getByRole("dialog");
  const field = dialog.getByLabel("FR 编号");
  await button("创建用例集合").click();
  await dialog.getByLabel("集合名称").fill(collection);
  await field.fill(number);
  const created = page.waitForResponse(response =>
    response.url() === `${api}/spaces/${space.id}/collections` && response.request().method() === "POST");
  await button("创建集合").click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  await expect(page).toHaveURL(`/cases/${id}`);
  await expect(dialog).toHaveCount(0);

  const saved = await page.request.post(`${api}/collections/${id}/test-cases/batch`, {
    data: { cases: ["预约图书", "取消预约"].map(title => ({ title, steps: [{ action: "提交", expected: "成功" }] })) },
  });
  expect(saved.status()).toBe(201);
  const [, caseItem] = await saved.json();
  await page.reload();
  await expect(page.locator(".case-library__header")).toContainText(number);
  await button("返回用例资产").click();
  await expect(page).toHaveURL("/cases");
  const search = waitForAllCollections(page, space.id, number);
  await page.getByRole("searchbox").fill(number);
  expect((await search).status()).toBe(200);
  const link = page.getByRole("link", { name: collection });
  const row = page.getByRole("row").filter({ has: link });
  await expect(link).toHaveAttribute("href", `/cases/${id}`);
  await expect(row).toContainText(number);
  await expect(page.getByRole("columnheader", { name: "创建时间" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "更新时间" })).toBeVisible();
  const timestamp = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;
  await expect(row.locator("time")).toHaveText([timestamp, timestamp]);
  await row.getByRole("cell", { name: "2", exact: true }).click();
  await expect(page).toHaveURL(`/cases/${id}`);
  await button("进入/继续工作区").click();
  await expect(page).toHaveURL(`/workbench/collections/${id}`);
  await page.locator(".principle-canvas-actions").getByRole("button", { name: "返回用例集合" }).click();
  await expect(page).toHaveURL(`/cases/${id}`);
  await expect(page.getByLabel("搜索用例资产", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: /取消预约$/ }).click();
  await expect(page).toHaveURL(`/cases/${id}/${caseItem.id}`);
  await expect(page.locator(".case-detail")).toContainText("取消预约");

  await button("编辑集合").click();
  await expect(field).toHaveValue(number);
  await field.clear();
  await button("保存修改").click();
  await expect(dialog).toHaveCount(0);
  await button("返回用例资产").click();
  await expect(page.getByRole("searchbox")).toHaveValue(number);
  await page.getByRole("searchbox").clear();
  await expect(page.getByRole("group", { name: "最近打开" }).getByRole("button", { name: collection })).toBeVisible();
  await expect(link).toBeVisible();
  await fr.click();
  await expect(page).toHaveURL("/cases/views/fr");
  await expect(page.getByText("暂无关联 FR 的用例集")).toBeVisible();
  const crossTab = waitForAllCollections(page, space.id, "取消预约");
  await page.getByRole("searchbox").fill("取消预约");
  expect((await crossTab).status()).toBe(200);
  await expect(link).toBeVisible();
  await expect(row.getByRole("cell", { name: "2", exact: true })).toBeVisible();
  await expect(page.getByText("搜索结果包含 FR 和 Other 中的所有匹配集合")).toBeVisible();
  await page.getByRole("searchbox").clear();
  await expect(link).toHaveCount(0);
  await other.click();
  await expect(page).toHaveURL("/cases/views/other");
  await page.reload();
  await expect(other).toHaveAttribute("aria-selected", "true");
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(`/cases/${id}`);
  await button("返回用例资产").click();
  await expect(other).toHaveAttribute("aria-selected", "true");
  await sidebar.getByRole("button", { name: "管理 Playlist" }).click();
  await expect(page).toHaveURL("/playlists");
});

test("a direct visit to Other opens a newly created collection and preserves browser history", async ({ page }) => {
  const space = await register(page.request, "History");
  await page.goto("/cases/views/other");
  await page.getByRole("button", { name: "Create collection", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const name = "New unlinked collection";
  await dialog.getByLabel("Collection name").fill(name);
  const created = page.waitForResponse(response =>
    response.url() === `${api}/spaces/${space.id}/collections` && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create collection", exact: true }).click();
  const { id } = await (await created).json();
  await expect(page).toHaveURL(`/cases/${id}`);
  await expect(page.locator(".case-library__header")).toContainText(name);
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Other" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("link", { name })).toBeVisible();
  await page.goForward();
  await expect(page.locator(".case-library__header")).toContainText(name);
});

test("legacy bookmarks show the matching tab, including empty collections", async ({ page }) => {
  const space = await register(page.request, "Bookmarks");
  for (const [name, fr_number] of [["Linked", "FR-1"], ["Unlinked", ""]]) {
    const created = await page.request.post(`${api}/spaces/${space.id}/collections`, {
      data: { name, custom_fields: { fr_number } },
    });
    expect(created.status()).toBe(201);
  }
  for (const [path, tab, name] of [["/case-relations", "FR", "Linked"], ["/case-relations/other", "Other", "Unlinked"]]) {
    await page.goto(path);
    await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
    const link = page.getByRole("link", { name, exact: true });
    await expect(page.getByRole("row").filter({ has: link }).getByRole("cell", { name: "0", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: name === "Linked" ? "Unlinked" : "Linked", exact: true })).toHaveCount(0);
  }
});

test("switching spaces drops the previous collection scope", async ({ page, request }) => {
  const first = await register(page.request, "First");
  const second = await register(request, "Second");
  const membership = await request.post(`${api}/spaces/${second.id}/members`, { data: { email: first.email } });
  expect(membership.status()).toBe(201);
  const collection = await page.request.post(`${api}/spaces/${first.id}/collections`, {
    data: { name: "First collection", custom_fields: { fr_number: "FR-01" } },
  });
  expect(collection.status()).toBe(201);
  await page.goto(`/cases/${(await collection.json()).id}`);
  await expect(page.locator(".case-library__header")).toContainText("FR-01");
  await page.getByRole("button", { name: "Back to case assets" }).click();
  await expect(page.getByRole("link", { name: "First collection" })).toBeVisible();
  await page.getByLabel("Switch quality space").selectOption(second.id);
  await expect(page).toHaveURL("/workbench");
  await expect(page.getByLabel("Switch quality space")).toHaveValue(second.id);
  const loaded = waitForAllCollections(page, second.id);
  await page.getByRole("button", { name: "Test Case Management" }).click();
  expect((await loaded).status()).toBe(200);
  await expect(page.getByRole("link", { name: "First collection" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Other" }).click();
  await expect(page).toHaveURL("/cases/views/other");
  await page.goBack();
  await expect(page.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Switch quality space")).toHaveValue(second.id);
});
