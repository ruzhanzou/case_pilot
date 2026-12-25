import { expect, test, type Page } from "@playwright/test";

test.use({ video: "off" });

async function mockLibrary(page: Page) {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const cases = Array.from({ length: 27 }, (_, i) => ({
    id: `c-${i}`, collection_ids: ["suite"], case_key: `TC-${i}`, current_revision_id: `rev-${i}`,
    revision_number: 1, title: `${i % 5 ? "登录" : "退出"}用例 ${i}`, module: "账户", priority: "P1",
    case_type: "功能", tags: [], source: "manual", preconditions: [], steps: [{ id: "s", action: "提交", expected: "成功" }],
  }));
  const suite = { id: "suite", space_id: "space", name: "账户功能", lifecycle_status: "maintenance", case_count: cases.length, mind_map_notes: [] };
  const playlist = { id: "prior", name: "上次执行", space_id: "space", source_collection_ids: ["suite"], source_collection_names: ["账户功能"], case_count: 27,
    cases: cases.map((test_case, position) => ({ position, case_id: test_case.id, test_case, available: true })), unavailable_case_ids: [] };
  const writes: { name: string; case_ids: string[] }[] = [];
  const data: Record<string, unknown> = {
    "/auth/me": { id: "a", display_name: "甲", spaces: [{ id: "space", name: "示例空间", role: "owner" }] },
    "/spaces/space/collections": [suite], "/collections/suite": suite,
    "/collections/suite/test-cases": cases, "/spaces/space/test-cases": cases,
    "/spaces/space/playlists": [playlist], "/playlists/prior": playlist,
    "/spaces/space/members": [{ account_id: "a", display_name: "甲", role: "owner", email: "a@example.com" }],
  };
  await page.route("**/api/v1/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/v1".length);
    if (path === "/spaces/space/playlists" && request.method() === "POST") {
      const input = request.postDataJSON();
      writes.push(input);
      const items = playlist.cases.filter(item => input.case_ids.includes(item.case_id));
      return route.fulfill({ json: { ...playlist, ...input, id: "created", cases: items, case_count: items.length } });
    }
    return route.fulfill({ json: data[path] ?? [] });
  });
  return { cases, writes };
}

test("筛选跨页执行仅预选命中用例，保存范围不受已有清单影响", async ({ page }) => {
  const { cases, writes } = await mockLibrary(page);
  await page.goto("/cases/suite");
  const query = page.getByLabel("搜索用例资产", { exact: true });
  await query.fill("无此用例");
  await expect(page.getByRole("button", { name: "执行筛选结果（0）" })).toBeDisabled();
  await query.fill("登录");
  const matched = cases.filter(item => item.title.includes("登录"));
  const launch = page.getByRole("button", { name: `执行筛选结果（${matched.length}）` });
  await expect(page.getByRole("button", { name: "执行全部（27）" })).toBeVisible();
  await launch.click();
  await expect(page.locator(".playlist-selected-tree").getByRole("checkbox")).toHaveCount(matched.length);
  await expect(page.getByText("当前集合已有可复用 Playlist")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "创建执行任务", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "保存 Playlist", exact: true }).click();
  await expect(page.getByRole("button", { name: "创建执行任务", exact: true })).toBeEnabled();
  expect(writes.map(input => input.case_ids)).toEqual([matched.map(item => item.id)]);
});

test("显式执行全部带入整集合，无筛选保留清单复用入口", async ({ page }) => {
  await mockLibrary(page);
  await page.goto("/cases/suite");
  await page.getByRole("button", { name: "创建 Playlist 执行" }).click();
  await expect(page.getByText("当前集合已有可复用 Playlist")).toBeVisible();
  await page.goto("/cases/suite");
  await page.getByLabel("搜索用例资产", { exact: true }).fill("登录");
  await page.getByRole("button", { name: "执行全部（27）" }).click();
  await expect(page.locator(".playlist-selected-tree").getByRole("checkbox")).toHaveCount(27);
});

for (const change of ["移除", "更新"]) {
  test(`用例${change}后停止整个筛选范围，不降级执行部分或全量`, async ({ page }) => {
    const { cases, writes } = await mockLibrary(page);
    await page.goto("/cases/suite");
    await page.getByLabel("搜索用例资产", { exact: true }).fill("退出");
    const start = page.getByRole("button", { name: "执行筛选结果（6）" });
    await expect(start).toBeEnabled();
    if (change === "更新") cases[0].current_revision_id = "new";
    else cases.shift();
    await start.click();
    await expect(page.getByRole("alert")).toContainText("用例已变动");
    await expect(page.getByRole("button", { name: "创建执行任务", exact: true })).toBeDisabled();
    await expect(page.locator(".playlist-editor")).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("离开新建任务前保护描述和清单，取消离开后保留编辑", async ({ page }) => {
  await mockLibrary(page);
  await page.goto("/executions");
  await expect(page.getByText("暂无执行任务")).toBeVisible();
  await expect(page.getByLabel("搜索任务")).toHaveCount(0);
  await page.getByRole("button", { name: "新建 Playlist 执行任务", exact: true }).click();
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  const description = page.getByLabel("任务描述 *");
  await description.fill("尚未提交的任务");
  await page.getByRole("button", { name: "返回任务列表" }).click();
  await expect(description).toHaveValue("尚未提交的任务");
  await page.getByRole("button", { name: "空间知识库" }).click();
  await expect(description).toHaveValue("尚未提交的任务");
  await description.clear();
  await page.getByRole("button", { name: "编辑 上次执行" }).click();
  const queue = page.locator(".playlist-selected-tree").getByRole("checkbox");
  await queue.first().click();
  await page.getByRole("button", { name: "空间知识库" }).click();
  await expect(queue).toHaveCount(26);
  await expect(page.getByRole("button", { name: "创建执行任务", exact: true })).toBeHidden();
  expect(dialogs).toHaveLength(3);
});

test("独立清单管理也保护未保存的修改", async ({ page }) => {
  await mockLibrary(page);
  await page.goto("/playlists");
  await page.getByRole("button", { name: "编辑 上次执行", exact: true }).click();
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  const name = page.getByLabel("Playlist 名称 *");
  await name.fill("临时改名");
  await page.getByRole("button", { name: "新建 Playlist", exact: true }).click();
  await page.getByRole("button", { name: "空间知识库" }).click();
  await expect(name).toHaveValue("临时改名");
  expect(dialogs).toHaveLength(2);
});
