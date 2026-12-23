import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_CODEX_WORKFLOW_ACCEPTANCE !== "1", "Requires a Codex App Server stack");
test.use({ video: "off", viewport: { width: 1440, height: 920 } });

test("coverage to reviewed task, navigation, revision and reference generation", async ({ page }) => {
  test.setTimeout(360_000);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(process.env.CASEPILOT_E2E_API_URL + "/api/v1" + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const user = await post("/auth/register", {
    email: `flow-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "提醒回归" });
  await post(`/collections/${collection.id}/test-cases`, {
    title: "现场发言", steps: [{ action: "说出主题", expected: "提醒一次" }],
  });
  const session = await post("/conversations", { collection_id: collection.id });
  const url = "/workbench/conversations/" + session.id;
  await page.goto(url);
  const flow = page.getByRole("region", { name: "用例操作" });
  const openTools = () => page.getByRole("button", { name: "工具", exact: true }).click();
  const click = (name: RegExp) => flow.getByRole("button", { name }).click();
  await expect(page.getByRole("button", { name: /^(用例工作流|打开工作流)$/ })).toHaveCount(0);
  await expect(page.locator(".principle-case-area .codex-flow")).toHaveCount(0);
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  const matches = page.locator(".principle-case-area .workspace-matches");
  const selectMatch = matches.getByRole("button", { name: "仅引用此条", exact: true });
  await prompt.fill("在当前集合查找现场发言用例");
  await openTools();
  await click(/^检索已有/);
  await expect(matches).toContainText("现场发言");
  await expect(selectMatch).toBeVisible();
  await expect(flow.getByRole("button", { name: /^仅引用此条/ })).toHaveCount(0);
  await prompt.fill("现场发言提醒一次，播放录音不提醒，分析这两个测试点");
  await openTools();
  await click(/^分析覆盖/);
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await openTools();
  await expect(flow).toContainText("已覆盖");
  await expect(flow).toContainText("缺失");
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await click(/^补充生成/);
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await openCaseView(page, "list", "drafts");
  const choice = page.locator(".draft-choice");
  await expect(choice).toHaveCount(1);
  await choice.getByLabel(/加入对话/).check();
  await expect(flow.getByRole("button", { name: /^(改写所选|重新生成)/ })).toHaveCount(0);
  const changes = [
    "只修改所选草稿的标题，注明回放，保留其他字段。",
    "将所选草稿标题改为短句，其他字段保持不变。",
    "原位重新生成所选草稿，步骤改为连续播放两次，不触发提醒。",
  ];
  for (const [index, change] of changes.entries()) {
    await prompt.fill(change);
    const submitted = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/conversations/" + session.id + "/messages"));
    await prompt.press("Enter");
    const body = (await submitted).postDataJSON();
    expect(body.content).toBe(change);
    expect(body).not.toHaveProperty("workbench_action");
    expect(body.targets).toMatchObject([{ kind: "case", candidate_refs: [expect.any(String)] }]);
    await expect(choice).toContainText("v" + (index + 2));
  }
  await openTools();
  await click(/核对入库/);
  await click(/^确认入库/);
  await expect(choice).toHaveCount(0);
  await openTools();
  await click(/^用上次入库/);
  await page.getByLabel("Playlist 名称", { exact: true }).fill("回归清单");
  await page.getByRole("button", { name: "预览 Playlist" }).click();
  await page.getByRole("button", { name: "确认创建" }).click();
  await openTools();
  await flow.getByLabel("任务描述").fill("回放验证");
  await click(/^预览执行任务/);
  await page.getByRole("button", { name: "确认创建" }).click();
  const cards = page.locator(".flow-receipts");
  await expect(cards).toContainText("回放验证");
  await page.reload();
  await cards.getByText("回放验证").click();
  await expect(page.locator(".execution-header h1")).toHaveText("回放验证");
  await page.goto(url);
  await cards.getByText("回归清单").click();
  await expect(page.locator(".playlist-details li")).toHaveCount(1);
  await page.getByRole("link", { name: "创建执行任务" }).click();
  await expect(page.locator(".playlist-saved-list .is-active")).toContainText("回归清单");
  await page.goto(url);
  await openTools();
  await click(/找用例/);
  await click(/^在工作区查看检索结果/);
  await selectMatch.click();
  await expect(prompt).toBeFocused();
  await prompt.fill("参考所选用例，生成播放背景音乐不提醒的候选");
  await openTools();
  await click(/找用例/);
  await click(/^参考生成/);
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".task-result-cases summary[data-review-item]")).toHaveCount(1);
});

test("Playlist manager saves ordered membership and supports rename and removal", async ({ page }) => {
  const post = async (path: string, data: object) => {
    const response = await page.request.post(process.env.CASEPILOT_E2E_API_URL + "/api/v1" + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const user = await post("/auth/register", {
    email: `order-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "播放器" });
  for (const title of ["暂停", "播放"]) {
    await post(`/collections/${collection.id}/test-cases`, {
      title, steps: [{ action: title, expected: "状态切换" }],
    });
  }
  await page.goto("/playlists");
  const manager = page.locator(".playlist-manager");
  await manager.getByRole("button", { name: "新建 Playlist" }).click();
  await manager.getByLabel(/Playlist 名称/).last().fill("清单A");
  for (const title of ["暂停", "播放"]) {
    await manager.locator(".playlist-case-tree label").filter({ hasText: title }).click();
  }
  await expect(manager.locator(".playlist-selected-tree").getByRole("checkbox")).toHaveCount(2);
  await manager.getByRole("button", { name: "上移第 2 条" }).click();
  await manager.getByRole("button", { name: "保存 Playlist" }).click();
  await expect(manager.locator(".playlist-details li").first()).toContainText("播放");
  await page.reload();
  await expect(manager.locator(".playlist-details li").last()).toContainText("暂停");
  await manager.getByRole("button", { name: "编辑 清单A" }).click();
  await manager.getByLabel(/Playlist 名称/).last().fill("清单B");
  await manager.getByRole("button", { name: "保存 Playlist" }).click();
  await expect(manager.getByRole("heading", { name: "清单B" })).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await manager.getByRole("button", { name: "删除 清单B" }).click();
  await expect(manager.locator(".playlist-empty")).toBeVisible();
});
