import { expect, type Page, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_CODEX_WORKFLOW_ACCEPTANCE !== "1", "Requires a Codex App Server stack");
test.use({ video: "off", viewport: { width: 1440, height: 920 } });

async function searchOriginal(page: Page) {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const user = await post("/auth/register", {
    email: `reference-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "参考用例验证" });
  const official = `/collections/${collection.id}/test-cases`;
  const original = await post(official, {
    title: "现场发言", steps: [{ action: "说出主题", expected: "提醒一次" }],
  });
  const { id } = await post("/conversations", { collection_id: collection.id });
  const chat = "/conversations/" + id;
  const state = async () => (await page.request.get(api + chat)).json();
  const saved = async () => (await page.request.get(api + official)).json();
  const url = "/workbench" + chat;
  await page.goto(url);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  const flow = page.getByRole("region", { name: "用例操作" });
  const tools = page.getByRole("button", { name: "工具", exact: true });
  await expect(page.getByRole("button", { name: /^(用例工作流|打开工作流)$/ })).toHaveCount(0);
  await expect(page.locator(".principle-case-area .codex-flow")).toHaveCount(0);
  await prompt.fill("在当前集合查找现场发言用例");
  await tools.click();
  await flow.getByRole("button", { name: /^检索已有/ }).click();
  const matches = page.getByRole("region", { name: "查询结果" });
  await expect(matches).toContainText(original.title);
  const selectMatch = matches.getByRole("button", { name: "仅引用此条", exact: true });
  await expect(selectMatch).toBeVisible();
  await expect(flow.getByRole("button", { name: /^仅引用此条/ })).toHaveCount(0);
  return { original, state, saved, chat, url, prompt, flow, tools, selectMatch };
}

test("reference a formal case, confirm its design and adopt only the second chat revision", async ({ page }, info) => {
  test.setTimeout(180_000);
  const { original, state, saved, chat, prompt, flow, tools, selectMatch } = await searchOriginal(page);
  const source = {
    id: original.id, current_revision_id: original.current_revision_id,
    title: original.title, steps: original.steps,
  };
  await selectMatch.click();
  await expect(prompt).toBeFocused();
  await prompt.fill("参考所选用例，新增播放背景音乐时不出现提醒的用例。");
  await tools.click();
  await flow.getByRole("button", { name: /^参考生成/ }).click();
  const design = page.getByRole("region", { name: "设计版本" });
  const confirm = design.getByRole("button", { name: /^生成候选用例/ });
  await expect(confirm).toBeEnabled();
  expect((await state()).candidates).toHaveLength(0);
  expect(await saved()).toMatchObject([source]);
  await confirm.click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".task-result-cases summary[data-review-item]")).toHaveCount(1);
  const [draft] = (await state()).candidates;
  const reference = [{ ref: "asset:" + original.id, version: original.current_revision_id }];
  expect(draft).toMatchObject({ version: 1, snapshot: { title: "静音播放", reference_cases: reference } });
  await openCaseView(page, "list", "drafts");
  // Keep the source until the reviewer explicitly narrows the mixed selection.
  const removeSource = page.getByRole("button", { name: /移除引用.*现场发言/ });
  const choice = page.locator(".draft-choice");
  await choice.getByLabel(/加入对话/).check();
  await expect(removeSource).toBeVisible();
  const onlyDrafts = page.getByRole("button", { name: "仅引用候选" });
  await expect(onlyDrafts).toBeEnabled();
  await page.screenshot({ path: info.outputPath("mixed-references.png") });
  await onlyDrafts.click();
  await expect(removeSource).toHaveCount(0);
  await expect(onlyDrafts).toHaveCount(0);
  await expect(choice.getByLabel(/加入对话/)).toBeChecked();
  for (const [index, change] of [
    "只修改所选草稿的标题，将标题改为第2版回放，保留其他字段。",
    "将所选草稿标题改为短句“第3版回放”，其他字段保持不变。",
  ].entries()) {
    await prompt.fill(change);
    const sent = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(chat + "/messages"));
    await prompt.press("Enter");
    const payload = (await sent).postDataJSON();
    expect(payload).toMatchObject({
      content: change, codex_thread_version: 0,
      targets: [{ kind: "case", case_ids: [], candidate_refs: [draft.ref] }],
    });
    expect(payload).not.toHaveProperty("workbench_action");
    const version = index + 2;
    await expect(choice.getByLabel(/加入对话/)).toHaveAccessibleName(new RegExp(`第${version}版回放`));
    const current = await state();
    expect(current.context.codex_thread).toMatchObject({ active: true, version: 0 });
    expect(current.candidates).toMatchObject([{
      id: draft.id, ref: draft.ref, version,
      snapshot: { title: `第${version}版回放`, steps: draft.snapshot.steps, reference_cases: reference },
    }]);
    expect(await saved()).toMatchObject([source]);
  }
  await tools.click();
  await flow.getByRole("button", { name: "核对入库" }).click();
  await expect(flow).toContainText("第3版回放");
  const commit = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/candidates/commit"));
  await flow.getByRole("button", { name: /^确认入库/ }).click();
  const result = await commit;
  expect(result.ok(), await result.text()).toBeTruthy();
  expect(result.request().postDataJSON()).toMatchObject({
    candidate_ids: [draft.id], candidate_versions: { [draft.id]: 3 },
  });
  const [adopted] = await result.json();
  expect(adopted.id).not.toBe(original.id);
  expect(adopted.steps).toMatchObject(draft.snapshot.steps);
  await expect(choice).toHaveCount(0);
  await page.reload();
  expect((await state()).candidates).toHaveLength(0);
  const rows = await saved();
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([expect.objectContaining(source), expect.objectContaining({
    id: adopted.id, current_revision_id: adopted.current_revision_id, title: "第3版回放",
    steps: adopted.steps,
  })]));
});

test("coverage to reviewed task, navigation, revision and reference generation", async ({ page }) => {
  test.setTimeout(360_000);
  const { chat, url, prompt, flow, tools, selectMatch } = await searchOriginal(page);
  const openTools = () => tools.click();
  const click = (name: RegExp) => flow.getByRole("button", { name }).click();
  await prompt.fill("现场发言提醒一次，播放录音不提醒，分析这两个测试点");
  await openTools();
  await click(/^分析覆盖/);
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await openTools();
  await expect(flow).toContainText("已覆盖");
  await expect(flow).toContainText("缺失");
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await click(/^补充生成/);
  const confirmDesign = page.getByRole("region", { name: "设计版本" })
    .getByRole("button", { name: /^生成候选用例/ });
  await expect(confirmDesign).toBeEnabled({ timeout: 60_000 });
  await page.reload();
  await expect(confirmDesign).toBeEnabled();
  await confirmDesign.click();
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
    const submitted = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(chat + "/messages"));
    await prompt.press("Enter");
    const body = (await submitted).postDataJSON();
    expect(body.content).toBe(change);
    expect(body).not.toHaveProperty("workbench_action");
    expect(body.targets).toMatchObject([{ kind: "case", candidate_refs: [expect.any(String)] }]);
    await expect(choice.getByLabel(/加入对话/)).toHaveAccessibleName(new RegExp(`第${index + 2}版回放`));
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
  await page.getByRole("button", { name: /^生成候选用例/ }).click({ timeout: 60_000 });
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
