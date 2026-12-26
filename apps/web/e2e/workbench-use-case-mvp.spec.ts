import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_WORKBENCH_MVP_ACCEPTANCE !== "1", "Requires isolated API, Postgres and worker");
test.use({ video: "off" });

test("filters and reviews the selected cases, then creates a pinned playlist without executing", async ({ page }) => {
  test.setTimeout(150_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const get = async (path: string) => {
    const response = await page.request.get(`${api}/api/v1${path}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const user = await post("/auth/register", {
    email: `workbench-mvp-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "MVP browser",
  });
  const space = user.spaces[0].id;
  const collection = await post(`/spaces/${space}/collections`, { name: "Voice AI 三栏工作区" });
  const seed = (key: string, title: string, priority: string) => post(`/collections/${collection.id}/test-cases`, {
    case_key: key, title, priority, module: "Voice AI", case_type: "功能", tags: ["Synthetic"],
    preconditions: ["测试场景已准备"], steps: [{ id: "s1", action: "输入声音", expected: "获得可判定结果" }],
    source: "manual",
  });
  const a = await seed("VA-101", "外置音箱回放", "P0");
  const b = await seed("VA-102", "现场与回放对照", "P1");
  const c = await seed("VA-103", "本地录音", "P0");
  const thread = await post("/conversations", { collection_id: collection.id });
  await page.goto(`/workbench/conversations/${thread.id}`);
  const search = page.getByRole("searchbox", { name: /搜索用例|Search cases/ });
  await expect(search).toBeVisible();
  await search.fill("回放");
  await expect(page.locator(".principle-case-row")).toHaveCount(2);
  await page.getByRole("button", { name: /外置音箱回放/ }).click();
  await expect(page.getByRole("checkbox", { name: /加入对话 · VA-101|Add to chat · VA-101/ })).not.toBeChecked();
  await page.getByRole("checkbox", { name: /加入对话 · VA-101|Add to chat · VA-101/ }).check();
  await page.getByRole("checkbox", { name: /加入对话 · VA-102|Add to chat · VA-102/ }).check();
  await page.getByLabel(/优先级|Priority/).selectOption("P0");
  await expect(page.locator(".workbench-case-filter [role=status]")).toHaveText(/1 条命中 · 对话引用 2 条.*1 条不在当前结果/);
  await page.getByRole("button", { name: /审阅所选用例|Review selected cases/ }).click();
  await expect.poll(async () => {
    const state = await get(`/conversations/${thread.id}`);
    const match = state.operation_history?.find((row: { intent: string }) => row.intent === "CASE_REVIEW");
    return { status: match?.status, targets: match?.target.case_ids?.sort() };
  }, { timeout: 55_000 }).toEqual({ status: "completed", targets: [a.id, b.id].sort() });
  await openCaseView(page, "list");
  await expect(page.getByRole("button", { name: /创建 Playlist|Create playlist/ })).toBeEnabled();
  await page.getByRole("button", { name: /创建 Playlist|Create playlist/ }).click();
  const panel = page.getByRole("region", { name: /Playlist 工作区|Playlist workspace/ });
  await panel.getByLabel(/Playlist 名称|Playlist name/).fill("回放测试清单");
  await panel.getByRole("button", { name: /上移 VA-102|Move VA-102 up/ }).click();
  await panel.getByRole("button", { name: /预览 Playlist|Preview playlist/ }).click();
  await expect(panel.getByRole("button", { name: /确认创建|Confirm creation/ })).toBeVisible();
  expect(await get(`/spaces/${space}/playlists`)).toEqual([]);
  await page.reload();
  await expect(panel.getByRole("button", { name: /确认创建|Confirm creation/ })).toBeVisible();
  await panel.getByRole("button", { name: /确认创建|Confirm creation/ }).click();
  await expect(panel.getByRole("status")).toHaveText(/已创建，未启动执行|Created. Execution has not started/);
  const lists = await get(`/spaces/${space}/playlists`);
  expect(lists).toHaveLength(1);
  await expect(panel.getByRole("status").getByRole("link")).toHaveAttribute("href", `/playlists/${lists[0].id}`);
  await expect(panel.getByRole("button", { name: /确认创建|Confirm creation/ })).toHaveCount(0);
  expect(lists[0].cases.map((row: { test_case: { id: string; current_revision_id: string } }) =>
    [row.test_case.id, row.test_case.current_revision_id])).toEqual([[b.id,b.current_revision_id],[a.id,a.current_revision_id]]);
  expect(lists[0].cases.some((row: { test_case: { id: string } }) => row.test_case.id === c.id)).toBe(false);
  const runs = await get(`/spaces/${space}/execution-runs`);
  expect(runs).toEqual([]);
});
