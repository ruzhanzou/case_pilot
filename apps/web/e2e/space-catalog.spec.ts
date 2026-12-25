import { expect, test } from "@playwright/test";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

test("从新对话跨集合找回用例、清单和任务，保留对话后继续生成", async ({ page }, info) => {
  test.setTimeout(180_000);
  const post = async (url: string, data: object) => {
    const response = await page.request.post(api + url, { data });
    expect(response.ok(), url + " " + response.status()).toBeTruthy();
    return response.json();
  };
  const account = await post("/auth/register", {
    email: crypto.randomUUID() + "@casepilot.test", password: crypto.randomUUID() + "Aa1!", display_name: "QA",
  });
  const space = "/spaces/" + account.spaces[0].id;
  const groups: string[] = [];
  const ids: string[] = [];
  for (const name of ["账号", "订单"]) {
    const group = await post(space + "/collections", { name });
    groups.push(group.id);
    const rows = await post("/collections/" + group.id + "/test-cases/batch", {
      cases: Array.from({ length: 3 }, (_, index) => ({
        title: name + "校验 " + (index + 1), module: name, priority: index ? "P1" : "P0",
        case_type: "功能", tags: [], preconditions: [], steps: [{ action: "输入", expected: "成功" }],
      })),
    });
    ids.push(...rows.map((row: { id: string }) => row.id));
  }
  const playlist = await post(space + "/playlists", { name: "综合回归", case_ids: ids, source_collection_ids: groups });
  const task = await post(space + "/execution-runs", {
    description: "版本验收", assignee_ids: [account.id], playlist_id: playlist.id,
  });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench");
  await page.getByRole("button", { name: /查空间资产/ }).click();
  const composer = page.getByLabel("写给 CasePilot");
  await composer.press("Enter");
  const catalog = page.getByRole("region", { name: "空间查询结果" });
  await expect(catalog).toBeVisible();
  const picker = page.locator(".conversation-collection-picker");
  await expect(picker).toHaveCount(0);
  await expect(catalog.getByRole("button", { name: "正式用例 6" })).toBeVisible();
  await expect(catalog.getByRole("link")).toHaveCount(5);
  await expect(catalog.getByRole("button", { name: "下一页" })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("catalog.png") });
  await catalog.getByRole("button", { name: "下一页" }).click();
  await expect(catalog.getByRole("link")).toHaveCount(1);
  await catalog.getByRole("searchbox").fill("订单 P0");
  await catalog.getByRole("searchbox").press("Enter");
  const link = catalog.getByRole("link", { name: /订单校验 1/ });
  await expect(link).toHaveAttribute("href", "/cases/" + groups[1] + "/" + ids[3]);
  const opened = page.waitForEvent("popup");
  await link.click();
  const detail = await opened;
  await expect(detail.getByText("订单校验 1", { exact: true }).first()).toBeVisible();
  await detail.close();
  await catalog.getByRole("button", { name: /用例集/ }).click();
  await expect(catalog.getByRole("link", { name: /账号/ })).toHaveAttribute("href", "/cases/" + groups[0]);
  await catalog.getByRole("button", { name: "Playlist 1" }).click();
  await expect(catalog.getByRole("link", { name: /综合回归/ })).toHaveAttribute("href", "/playlists/" + playlist.id);
  const playlistPage = page.waitForEvent("popup");
  await catalog.getByRole("link", { name: /综合回归/ }).click();
  const openedPlaylist = await playlistPage;
  await expect(openedPlaylist.getByText("综合回归", { exact: true }).first()).toBeVisible();
  await openedPlaylist.close();
  await catalog.getByRole("button", { name: "执行任务 1" }).click();
  await expect(catalog.getByRole("link", { name: /版本验收.*未执行 6/ })).toHaveAttribute("href", "/executions/tasks/" + task.id);
  const taskPage = page.waitForEvent("popup");
  await catalog.getByRole("link", { name: /版本验收/ }).click();
  const openedTask = await taskPage;
  await expect(openedTask.getByRole("heading", { name: "版本验收" })).toBeVisible();
  await openedTask.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(catalog.getByRole("searchbox")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("task-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route("**/catalog?*", route => route.abort(), { times: 1 });
  await catalog.getByRole("button", { name: "刷新结果" }).click();
  await expect(catalog.getByRole("alert")).toBeVisible();
  await catalog.getByRole("button", { name: "重试" }).click();
  await expect(catalog.getByRole("alert")).toHaveCount(0);
  await expect(catalog.getByRole("button", { name: "刷新结果" })).toBeEnabled();
  await catalog.getByRole("searchbox").fill("不存在的任务");
  await catalog.getByRole("searchbox").press("Enter");
  await expect(catalog.getByText(/没有匹配结果/)).toBeVisible();
  await catalog.getByRole("button", { name: "清空筛选" }).click();
  await expect(catalog.getByRole("link")).toHaveCount(1);
  await page.reload();
  await expect(catalog.getByRole("link")).toHaveCount(5);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  await composer.fill("为登录模块生成测试用例");
  await composer.press("Enter");
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder("或输入新集合名称").fill("登录回归");
  await picker.getByRole("button", { name: "确认并进入工作台" }).click();
  const plan = page.getByRole("region", { name: "测试规划工作区" });
  const confirm = plan.getByRole("button", { name: /^(确认规划并生成用例|确认选择并生成候选)$/ });
  await expect(confirm).toBeEnabled({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^确认 V.*并生成候选|生成选中范围/ })).toHaveCount(0);
  await confirm.click();
  await expect(page.getByRole("region", { name: "候选结果" })).toBeVisible({ timeout: 45_000 });
});
