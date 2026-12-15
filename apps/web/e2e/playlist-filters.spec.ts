import { expect, test } from "@playwright/test";
import type { PlaylistDto, TestCaseDto } from "../lib/casepilot-api";

test.skip(process.env.CASEPILOT_REAL_ACCEPTANCE !== "1", "Requires isolated services");
test.use({ video: "off" });
const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

test("Playlist adds every matching page once and keeps the full list when reviewing a subset", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: `playlist-filters-${Date.now()}@casepilot.test`, password: "CasePilot123!", display_name: "筛选验收",
  });
  const space = `/spaces/${user.spaces[0].id}`;
  const login = await post(`${space}/collections`, { name: "登录" });
  const account = await post(`${space}/collections`, { name: "账户" });
  const sample = { priority: "P0", tags: ["核心"], steps: [{ action: "提交", expected: "成功" }] };
  const cases: TestCaseDto[] = await post(`/collections/${login.id}/test-cases/batch`, {
    cases: [
      ...Array.from({ length: 101 }, (_, index) => ({ ...sample, case_key: `LOGIN-${index}`, title: `登录校验 ${index}` })),
      { ...sample, title: "普通优先级", priority: "P1" },
      { ...sample, title: "其他标签", tags: ["辅助"] },
      { ...sample, title: "脚本检查", import_fields: { automation_info: "login.py" } },
    ],
  });
  const [first] = await post(`/collections/${account.id}/test-cases/batch`, {
    cases: [{ ...sample, title: "账户初始化" }],
  });

  await page.goto("/playlists");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const select = (name: string) => page.getByRole("combobox", { name, exact: true });
  const candidates = page.locator(".playlist-case-tree").getByRole("checkbox");
  const selected = page.locator(".playlist-selected-tree").getByRole("checkbox");
  await button("新建 Playlist").click();
  await page.getByRole("textbox", { name: "Playlist 名称 *", exact: true }).fill("核心回归");
  await select("用例集合").selectOption(account.id);
  await expect(candidates).toHaveCount(1);
  await candidates.check();

  await select("用例集合").selectOption(login.id);
  await select("优先级").selectOption("P0");
  await select("自动化状态").selectOption("automated");
  await expect(page.locator(".playlist-case-tree")).toContainText("脚本检查");
  await expect(candidates).toHaveCount(1);
  await button("添加条件").click();
  await select("条件 1 字段").selectOption("tags");
  await page.getByLabel("条件 1 值").fill("核心");
  await select("自动化状态").selectOption("manual");
  await expect(candidates).toHaveCount(100);
  await candidates.first().check();
  await expect(selected).toHaveCount(2);
  await button("加入全部匹配").click();
  await expect(selected).toHaveCount(102);
  const selectedSearch = page.getByRole("searchbox", { name: "搜索已选用例" });
  await selectedSearch.fill("账户初始化");
  await expect(selected).toHaveCount(1);
  await expect(candidates).toHaveCount(100);
  await selectedSearch.clear();
  await button("按集合").click();
  await expect(page.locator(".playlist-selected-tree summary")).toHaveCount(2);
  await expect(selected).toHaveCount(102);
  await button("保存 Playlist").click();

  const details = page.locator(".playlist-details");
  await expect(details.locator("summary")).toHaveCount(102);
  await details.getByRole("textbox", { name: "搜索用例", exact: true }).fill("登录校验 100");
  await expect(details.locator("summary")).toHaveCount(1);
  await expect(details.locator("summary")).toContainText("登录校验 100");
  const [saved]: PlaylistDto[] = await (await page.request.get(`${api}${space}/playlists`)).json();
  expect(saved.cases[0].case_id).toBe(first.id);
  expect(saved.cases.slice(1).map(item => item.case_id).sort()).toEqual(cases.slice(0, 101).map(item => item.id).sort());
  const originalIndex = saved.cases.findIndex(item => item.case_id === cases[100].id);
  await expect(details.getByRole("listitem")).toHaveAttribute("value", String(originalIndex + 1));
  await expect(details.locator("a")).toHaveAttribute("href", `/executions/new/${saved.id}`);
  await button("清空筛选").click();
  await expect(details.locator("summary")).toHaveCount(102);

  await page.setViewportSize({ width: 390, height: 844 });
  await button("编辑清单").click();
  await expect(selected).toHaveCount(102);
  await button("添加条件").click();
  await expect(page.getByLabel("条件 1 值")).toBeVisible();
  expect(await page.locator(".playlist-manager").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});
