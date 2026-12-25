import { expect, test, type Page } from "@playwright/test";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

async function setup(page: Page, size = 4) {
  const post = async (path: string, data: object) => {
    const result = await page.request.post(api + path, { data });
    expect(result.ok(), path + " " + result.status()).toBeTruthy();
    return result.json();
  };
  const account = await post("/auth/register", {
    email: crypto.randomUUID() + "@casepilot.test", password: crypto.randomUUID() + "Aa1!", display_name: "QA",
  });
  const space = "/spaces/" + account.spaces[0].id;
  const group = await post(space + "/collections", { name: "账号与安全" });
  const rows = await post("/collections/" + group.id + "/test-cases/batch", {
    cases: Array.from({ length: size }, (_, i) => ({
      title: ["验证码登录", "登录失败锁定", "登录后切换账号", "修改密码"][i] ?? "登录场景 " + i,
      module: i === 3 ? "密码" : "登录", priority: i === 3 ? "P0" : "P1",
      case_type: "功能", tags: [], preconditions: [], steps: [{ action: "输入", expected: "成功" }],
    })),
  });
  const playlist = await post(space + "/playlists", {
    name: "登录冒烟", case_ids: [rows[0].id], source_collection_ids: [group.id],
  });
  const run = await post(space + "/execution-runs", { description: "登录回归", assignee_ids: [account.id], playlist_id: playlist.id });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const open = async () => {
    await button("打开 CasePilot 对话").click({ timeout: 15_000 });
    await expect(page.getByRole("complementary", { name: "只读查询" })).toBeVisible();
  };
  const ask = async (text: string) => {
    const prompt = page.getByLabel("查询输入框");
    await prompt.fill(text);
    await prompt.press("Enter");
  };
  const home = "/cases/" + group.id;
  const draft = page.getByLabel("写给 CasePilot");
  return { button, open, ask, home, draft, space, rows, run, playlist };
}

test("只读查询到工作台草稿，确认前不创建 Playlist，确认后核对真实用例", async ({ page }, info) => {
  const { button, open, ask, home, draft, space, rows } = await setup(page);
  await page.goto(home);
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().includes("/api/v1/") && !["GET", "OPTIONS"].includes(req.method())) writes.push(req.url());
  });
  await open();
  await ask("登录模块有哪些 P1 用例？");
  const panel = page.getByRole("complementary", { name: "只读查询" });
  await expect(panel.getByRole("link")).toHaveCount(3);
  await expect(panel).not.toContainText("修改密码");
  await ask("用这 3 条创建 Playlist，命名为本周冒烟");
  await expect(panel).toContainText("尚未创建");
  await expect(page).toHaveURL(new RegExp(home));
  await page.screenshot({ path: info.outputPath("query.png") });
  await button("进入工作台").click();
  await expect(page).toHaveURL(/\/workbench$/);
  await expect(panel).toBeHidden();
  await expect(draft).toHaveValue("用这 3 条创建 Playlist，命名为本周冒烟");
  await draft.fill("用这 3 条创建 Playlist，命名为周五回归");
  await page.screenshot({ path: info.outputPath("draft.png") });
  await page.goBack();
  await expect(panel).toBeVisible();
  await button("返回工作台").click();
  await expect(draft).toHaveValue("用这 3 条创建 Playlist，命名为周五回归");
  expect(writes).toEqual([]);
  await draft.press("Enter");
  const proposal = page.getByRole("region", { name: "创建 Playlist", exact: true });
  await expect(proposal).toContainText("周五回归");
  await expect(proposal).toContainText("3 条用例");
  const playlists = async () => (await page.request.get(api + space + "/playlists")).json();
  expect(await playlists()).toHaveLength(1);
  await page.screenshot({ path: info.outputPath("proposal.png") });
  await proposal.getByRole("button", { name: "确认创建" }).click();
  await expect.poll(async () => (await playlists()).length).toBe(2);
  const created = (await playlists()).find((v: { name: string }) => v.name === "周五回归");
  expect(created.cases.map((v: { case_id: string }) => v.case_id).sort())
    .toEqual(rows.slice(0, 3).map((v: { id: string }) => v.id).sort());
});

test("各页面独立保留查询草稿，执行任务可查询，已有 Playlist 可以生成待确认任务", async ({ page }, info) => {
  const { button, open, ask, home, draft, space } = await setup(page);
  await page.goto(home);
  await open();
  const input = page.getByLabel("查询输入框");
  await input.fill("这个问题先不发");
  await button("关闭对话").click();
  await open();
  await expect(input).toHaveValue("这个问题先不发");
  await button("新建对话").click();
  await expect(input).toHaveValue("");
  await button("当前页面的对话记录").click();
  await page.getByRole("button", { name: /这个问题先不发/ }).click();
  await expect(input).toHaveValue("这个问题先不发");
  await button("QA 用例执行").click();
  await expect(page).toHaveURL(/\/executions/);
  await open();
  await expect(input).toHaveValue("");
  await ask("列出全部任务");
  const panel = page.getByRole("complementary", { name: "只读查询" });
  await expect(panel.getByRole("link")).toContainText("登录回归");
  await page.screenshot({ path: info.outputPath("tasks.png") });
  await page.getByRole("navigation").getByRole("button", { name: "管理 Playlist", exact: true }).click();
  await open();
  await ask("有哪些登录相关的 Playlist？");
  await expect(panel.getByRole("link")).toContainText("登录冒烟");
  await button("用这份 Playlist 创建执行任务").click();
  await page.screenshot({ path: info.outputPath("playlists.png") });
  await button("进入工作台").click();
  await expect(draft).toHaveValue("用这份 Playlist 创建执行任务");
  await draft.fill("用这份 Playlist 创建执行任务 周末回归");
  await draft.press("Enter");
  const task = page.getByRole("region", { name: "创建执行任务", exact: true });
  await expect(task).toContainText("周末回归");
  const tasks = async () => (await page.request.get(api + space + "/execution-runs")).json();
  expect(await tasks()).toHaveLength(1);
  await task.getByRole("button", { name: "确认创建" }).click();
  await expect.poll(async () => (await tasks()).length).toBe(2);
});

test("草稿中只指定一条用例时，修改请求的目标只有这一条", async ({ page }, info) => {
  const { open, ask, home, draft, rows, button } = await setup(page);
  await page.goto(home);
  await open();
  await ask("查询支付相关用例");
  await expect(page.getByText(/当前范围没有匹配/)).toBeVisible();
  await ask("登录模块有哪些 P1 用例？");
  await button("把这 3 条改为 P0").click();
  await button("进入工作台").click();
  await draft.fill("只把 TC-999999999 改为 P0");
  await draft.press("Enter");
  await expect(page.getByText(/请核对引用的用例编号/).first()).toBeVisible();
  await draft.fill(`只把 ${rows[1].case_key} 改为 P0`);
  const request = page.waitForResponse(response => response.url().endsWith("/messages") && response.request().method() === "POST");
  await draft.press("Enter");
  const response = await request;
  expect(response.request().postDataJSON().target_case_ids).toEqual([rows[1].id]);
  expect(response.ok(), "修改提案应提交成功").toBeTruthy();
  await expect(page).toHaveURL(/\/workbench\/conversations\//);
  await expect(page.getByRole("region", { name: "修改范围确认" })).toContainText("共 1 条用例");
  await page.screenshot({ path: info.outputPath("modify.png") });
  await button("确认修改并生成建议").click();
  const apply = page.locator(".collection-changes__review").getByRole("button", { name: /一键采纳全部待审阅用例/ });
  await expect(apply).toBeVisible({ timeout: 35_000 });
  const readPriorities = async () => {
    const data = await (await page.request.get(api + "/collections/" + home.split("/").at(-1) + "/test-cases")).json();
    return rows.map((row: { id: string }) => data.find((r: { id: string }) => r.id === row.id).priority);
  };
  expect(await readPriorities()).toEqual(["P1", "P1", "P1", "P0"]);
  await apply.click();
  await expect.poll(readPriorities).toEqual(["P1", "P0", "P1", "P0"]);
});

test.describe("手机上的完整流程", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("12 条引用的发送箭头能直接触摸，不误触新对话", async ({ page }, info) => {
    const { open, ask, home, draft, button } = await setup(page, 12);
    await page.goto(home);
    await open();
    await ask("列出全部用例");
    await button("用这 12 条创建 Playlist").tap();
    await page.screenshot({ path: info.outputPath("mobile-chat.png") });
    await button("进入工作台").tap();
    await expect(draft).toHaveValue("用这 12 条创建 Playlist");
    const send = page.locator(".new-conversation__composer button[type=submit]");
    await expect(send).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("mobile-workbench.png") });
    const box = (await send.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width - 10, box.y + box.height / 2);
    await expect(page.getByRole("region", { name: "创建 Playlist", exact: true })).toContainText("12 条用例");
    await button("确认创建").tap({ trial: true, timeout: 5000 });
    await page.screenshot({ path: info.outputPath("mobile-proposal.png") });
  });
});

test("切换筛选后不沿用旧查询，返回原列表时保留搜索条件", async ({ page }) => {
  const { open, ask, home, button, draft } = await setup(page);
  await page.goto(home);
  await open();
  await ask("登录模块有哪些 P1 用例？");
  await expect(button("把这 3 条改为 P0")).toBeVisible();
  const search = page.getByLabel("搜索用例资产");
  await search.fill("修改密码");
  await expect(button("重新查询")).toBeVisible();
  await ask("把这 3 条改为 P0");
  await expect(page.getByText(/查询结果与当前列表不一致/)).toBeVisible();
  await ask("用当前筛选结果创建 Playlist");
  await button("进入工作台").click();
  await expect(draft).toHaveValue("用当前筛选结果创建 Playlist");
  await expect(page.getByRole("link", { name: /修改密码/ })).toBeVisible();
  await button("返回用例资产").click();
  await expect(search).toHaveValue("修改密码");
  await expect(button("关闭对话")).toBeVisible();
});

test("工作台发送前同名清单的成员发生变化，阻止沿用旧清单", async ({ page }) => {
  const { open, ask, button, draft, rows, playlist } = await setup(page);
  await page.goto("/playlists");
  await open();
  await ask("列出所有 Playlist");
  await button("用这份 Playlist 创建执行任务").click();
  await button("进入工作台").click();
  await expect(draft).toHaveValue("用这份 Playlist 创建执行任务");
  const changed = await page.request.patch(api + "/playlists/" + playlist.id, {
    data: { name: playlist.name, case_ids: [rows[1].id], source_collection_ids: playlist.source_collection_ids },
  });
  expect(changed.ok()).toBe(true);
  await draft.press("Enter");
  await expect(page.getByText(/清单已变化/).first()).toBeVisible();
  await expect(draft).toHaveValue("用这份 Playlist 创建执行任务");
  await expect(button("确认创建")).toHaveCount(0);
});

test("从有阻塞的任务创建 Playlist 时只预览阻塞的正式用例", async ({ page }) => {
  const { run, button, open, ask, draft } = await setup(page);
  const record = run.records[0];
  const blocked = await page.request.patch(api + "/execution-records/" + record.id, {
    data: { status: "blocked", completed_step_ids: [], actual_result: "账号未开通", defect_ref: "", base_updated_at: record.updated_at },
  });
  expect(blocked.ok()).toBe(true);
  await page.goto("/executions");
  await open();
  await ask("哪些进行中的任务有阻塞？");
  await expect(page.getByRole("complementary", { name: "只读查询" }).getByRole("link")).toContainText("登录回归");
  await ask("用阻塞用例创建 Playlist");
  await button("进入工作台").click();
  await draft.press("Enter");
  const proposal = page.getByRole("region", { name: "创建 Playlist", exact: true });
  await expect(proposal).toContainText("验证码登录");
  await expect(proposal).toContainText("1 条用例");
});
