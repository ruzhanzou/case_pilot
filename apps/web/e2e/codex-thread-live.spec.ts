import { expect, test, type Page } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_CODEX_REAL_ACCEPTANCE !== "1", "Requires live Codex inference");
test.use({ trace: "off", video: "off", viewport: { width: 1480, height: 980 } });

async function register(page: Page) {
  const base = process.env.CASEPILOT_E2E_API_URL;
  if (!base || !process.env.CASEPILOT_E2E_BASE_URL) throw new Error("Set both live acceptance service URLs");
  const api = base + "/api/v1";
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const account = await post("/auth/register", {
    email: `thread-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "线程验收",
  });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  return { account, api, post };
}

test("direct design, compact, revise and recover the original requirement in a new Thread", async ({ page }, info) => {
  test.setTimeout(1_500_000);
  const { account, api, post } = await register(page);
  const { id: collection } = await post(`/spaces/${account.spaces[0].id}/collections`, { name: "图书续借规则" });
  const { id } = await post("/conversations", { collection_id: collection });
  const chat = "/conversations/" + id;
  const state = async () => (await page.request.get(api + chat)).json();
  await page.goto("/workbench" + chat);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const input = page.getByRole("textbox", { name: "对话消息", exact: true });
  const thread = page.locator(".workbench-thread");
  const send = async (text: string, version: number) => {
    await input.fill(text);
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(chat + "/messages"),
      { timeout: 510_000 });
    const started = Date.now();
    await input.press("Enter");
    const reply = await response;
    expect(reply.ok(), await reply.text()).toBeTruthy();
    const body = reply.request().postDataJSON();
    expect(body.codex_thread_version).toBe(version);
    expect(body).not.toHaveProperty("workbench_action");
    const turn = await reply.json();
    const assistant = turn.assistant_message;
    const tools = assistant?.metadata.workbench_agent?.receipts?.map((r: { tool: string }) => r.tool) ?? [];
    console.log({ turn: turn.action.type, status: assistant?.status, tools, milliseconds: Date.now() - started });
    expect(assistant?.metadata.workbench_agent?.agent_turn_status, assistant?.content).toBe("completed");
    return { turn, tools };
  };

  const rule = "LIB-" + crypto.randomUUID().slice(0, 8).toUpperCase();
  await expect(thread).toContainText("共享 Thread #1");
  const first = await send(`本次需求代号为 ${rule}，代号只用于对话，不要写进用例。图书借阅系统中，已登录的读者已续借同一本书两次，再次点击续借时应提示“已达续借上限”，到期日保持不变。请直接生成恰好一条待审用例，仅一个测试点，不入库。`, 0);
  expect(first.turn.action.type, first.turn.assistant_message.content).toBe("test_design");
  const design = page.getByRole("region", { name: "测试设计" });
  const confirm = design.getByRole("button", { name: /^生成候选用例 \(1\)/ });
  await expect(confirm).toBeEnabled();
  expect((await state()).candidates).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("design.png") });
  await confirm.click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await openCaseView(page, "list", "drafts");
  const before = await state();
  expect(before.candidates).toHaveLength(1);
  const [original] = before.candidates;
  expect(JSON.stringify(original.snapshot.steps)).toContain("已达续借上限");
  expect(JSON.stringify(original.snapshot.steps)).toMatch(/到期|归还/);
  const choice = page.locator(".draft-choice").getByLabel(/加入对话/);
  await choice.check();
  await thread.getByRole("button", { name: "压缩 Thread" }).click();
  const compact = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/codex-thread/compact"),
    { timeout: 510_000 });
  await page.getByRole("dialog").getByRole("button", { name: "确认压缩" }).click();
  const result = await compact;
  expect(result.ok(), await result.text()).toBeTruthy();
  await expect(thread.getByRole("status")).toContainText("已压缩");
  await expect(thread).toContainText("共享 Thread #1");
  await page.screenshot({ path: info.outputPath("compacted.png") });

  const title = "第三次续借被拒绝";
  const second = await send(`只修改所选候选用例的标题为“${title}”，原地更新，不新增，其余字段不变。`, 0);
  expect(second.tools).toContain("revise_case_drafts");
  await expect(choice).toHaveAccessibleName(new RegExp(title));
  const updated = await state();
  expect(updated.candidates).toMatchObject([{
    id: original.id, ref: original.ref, version: 2, snapshot: { title, steps: original.snapshot.steps },
  }]);
  expect(updated.context.codex_thread).toMatchObject({ active: true, version: 0 });
  await thread.getByRole("button", { name: "新建 Thread" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "新建并切换" }).click();
  await expect(thread.getByRole("status")).toContainText("已切换到 Thread #2");
  await expect(choice).toBeChecked();
  const third = await send("请只回答本对话最开始指定的需求代号。不要操作工作区，不修改用例。", 1);
  expect(third.turn.assistant_message.content).toContain(rule);
  await page.reload();
  const boundary = page.getByText("已切换到 Thread #2 · 手动新建", { exact: true });
  await expect(boundary).toBeVisible();
  await expect(thread).toContainText("共享 Thread #2");
  await expect(choice).toHaveAccessibleName(new RegExp(title));
  const after = await state();
  expect(after.context.codex_thread).toMatchObject({ active: true, version: 1 });
  expect(after.candidates).toEqual(updated.candidates);
  expect(await (await page.request.get(api + "/collections/" + collection + "/test-cases")).json()).toHaveLength(0);
  await boundary.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("restored.png") });
});

test("Context generates a test plan, then chat revises one point and a requirement separately", async ({ page }, info) => {
  test.setTimeout(2_100_000);
  const { account, api, post } = await register(page);
  const { id: collection } = await post(`/spaces/${account.spaces[0].id}/collections`, { name: "图书续借成功路径" });
  const { id } = await post("/conversations", { collection_id: collection });
  const chat = "/conversations/" + id;
  const state = async () => (await page.request.get(api + chat)).json();
  await page.goto("/workbench" + chat);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const input = page.getByRole("textbox", { name: "对话消息", exact: true });
  const pack = page.getByLabel("Context Pack", { exact: true });
  const submit = async (action: () => Promise<void>) => {
    const request = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(chat + "/messages"),
      { timeout: 510_000 });
    await action();
    const response = await request;
    expect(response.ok(), await response.text()).toBeTruthy();
    const turn = await response.json();
    const assistant = turn.assistant_message;
    const tools = assistant?.metadata.workbench_agent?.receipts?.map((row: { tool: string }) => row.tool) ?? [];
    console.log({ type: turn.action.type, action: response.request().postDataJSON().workbench_action, tools });
    expect(assistant?.metadata.workbench_agent?.agent_turn_status, assistant?.content).toBe("completed");
    return tools;
  };
  await page.locator(".principle-chat").getByRole("switch", { name: "先梳理需求" }).click();
  await expect(pack.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await input.fill("只测试图书成功续借一次，仅设计一个测试点和一条用例。已登录读者在网页端我的借阅页打开一本借阅中、未逾期、无人预约且未达续借上限的书，应还日期为 2026-11-10。点击一次续借后，页面提示“续借成功”，应还日期延后 7 天至 2026-11-17，刷新后保持该日期。提示和日期都符合才通过，其他路径与通知均不在范围内。");
  await submit(() => input.press("Enter"));
  const generate = pack.getByRole("button", { name: "确认需求并生成测试点", exact: true });
  await expect(generate).toBeEnabled();
  await page.screenshot({ path: info.outputPath("context-ready.png") });
  await submit(() => generate.click());
  const plan = page.getByRole("region", { name: "测试设计" });
  await expect(plan).toContainText("测试设计 V1");
  const before = await state();
  expect(before.context.context_pack).toMatchObject({ version: 1, published: true });
  const [original] = before.context.designs;
  expect(original.points).toHaveLength(1);
  const [point] = original.points;
  const risk = point.risk === "P0" ? "P1" : "P0";
  await input.fill(`只把当前设计中 ${point.id} 的风险等级由 ${point.risk} 改成 ${risk}。请先查阅当前测试点，只保存新的待审测试设计，其余不变，不生成候选。`);
  const edits = await submit(() => input.press("Enter"));
  expect(edits).toEqual(expect.arrayContaining(["read_test_points", "update_test_points"]));
  await expect(plan).toContainText("测试设计 V2");
  const revised = await state();
  expect(revised.candidates).toHaveLength(0);
  expect(revised.context.designs[0]).toEqual(original);
  expect(revised.context.designs[1]).toMatchObject({
    version: 2, status: "draft", context_version: 1, points: [{ id: point.id, risk, expected: point.expected }],
  });
  await page.screenshot({ path: info.outputPath("revised-plan.png") });
  await plan.getByRole("button", { name: /^生成候选用例 \(1\)/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  const confirmed = await state();
  expect(confirmed.candidates).toMatchObject([{ snapshot: { design_version: 2, priority: risk } }]);
  const constraint = "仅验证桌面浏览器";
  await input.fill(`只修订当前 Context，在约束末尾追加原文「${constraint}」。保存为待确认的新版本，保留原版本，暂不发布，不修改测试设计和用例。`);
  const maintenance = await submit(() => input.press("Enter"));
  expect(maintenance).toEqual(expect.arrayContaining(["read_context", "update_context"]));
  await expect(pack).toContainText(constraint);
  await page.reload();
  await expect(pack).toContainText(constraint);
  const after = await state();
  expect(after.context.context_pack).toMatchObject({ version: 2, published: false });
  const review = confirmed.context.context_pack.review;
  const updated = after.context.context_pack.review;
  expect(updated.constraints).toEqual([...(review.constraints ?? []), constraint]);
  expect(updated).toEqual({ ...review, constraints: updated.constraints, constraint_sources: updated.constraint_sources });
  expect(after.context.designs).toEqual(confirmed.context.designs);
  expect(after.candidates).toEqual(confirmed.candidates);
  await page.screenshot({ path: info.outputPath("revised-context.png") });
});

test("members share the collection Thread until a private attachment requires isolation", async ({ page, browser }, info) => {
  test.setTimeout(2_100_000);
  const owner = await register(page);
  const other = await browser.newContext({ baseURL: process.env.CASEPILOT_E2E_BASE_URL, viewport: { width: 1480, height: 980 } });
  try {
    const memberPage = await other.newPage();
    const member = await register(memberPage);
    const space = owner.account.spaces[0].id;
    await owner.post(`/spaces/${space}/members`, { email: member.account.email });
    const { id: collection } = await owner.post(`/spaces/${space}/collections`, { name: "共享仓储规则" });
    const open = async (client: Page) => {
      const workspace = await client.request.put(owner.api + "/collections/" + collection + "/workspace");
      expect(workspace.ok()).toBeTruthy();
      const { id } = await workspace.json();
      const chat = "/conversations/" + id;
      await client.goto("/workbench" + chat);
      const bar = client.locator(".workbench-thread");
      await expect(bar).toContainText("共享 Thread #1");
      const input = client.getByRole("textbox", { name: "对话消息", exact: true });
      const send = async (text: string) => {
        await input.fill(text);
        const response = client.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(chat + "/messages"),
          { timeout: 510_000 });
        await input.press("Enter");
        const result = await response;
        expect(result.ok(), await result.text()).toBeTruthy();
        const turn = await result.json();
        expect(turn.assistant_message.status, turn.assistant_message.content).toBe("completed");
        await expect(input).toBeEnabled();
        return turn;
      };
      return { id, bar, send, state: async () => (await client.request.get(owner.api + chat)).json() };
    };
    const first = await open(page);
    const second = await open(memberPage);
    expect(first.id).not.toBe(second.id);
    const shared = "WH-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const initial = `本集合约定的仓库代号是 ${shared}。只需回复收到，不要调用工具或修改用例。`;
    await first.send(initial);
    await expect(first.bar).toContainText("使用中");
    const recalled = await second.send("刚才约定的仓库代号是什么？只回复代号，不要查询或修改任何数据。");
    expect(recalled.assistant_message.content).toContain(shared);
    expect(JSON.stringify((await second.state()).messages)).not.toContain(initial);
    await expect(second.bar).toContainText("共享 Thread #1");
    const privateCode = "PK-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const composer = memberPage.locator(".principle-composer");
    await composer.locator('input[type="file"]').setInputFiles({
      name: "包装核对.txt", mimeType: "text/plain", buffer: Buffer.from(`包装验收代号为 ${privateCode}。`),
    });
    await expect(composer.locator('[data-status="ready"]')).toHaveCount(1, { timeout: 90_000 });
    const read = await second.send("请阅读我上传的文档，只回复包装验收代号，不修改用例。");
    expect(read.assistant_message.content).toContain(privateCode);
    expect(read.assistant_message.metadata.workbench_agent.receipts).toEqual(
      expect.arrayContaining([expect.objectContaining({ tool: "read_attachment_evidence" })]));
    const isolated = await first.send("包装验收代号是什么？缺少依据请回复未提供，不要猜测，不要修改用例。");
    expect(isolated.user_message.metadata.codex_thread_switch).toEqual({ reason: "scope", number: 2 });
    expect(isolated.assistant_message.content).not.toContain(privateCode);
    expect(isolated.assistant_message.content).not.toMatch(/PK-[0-9A-F]{8}/i);
    await expect(first.bar).toContainText("共享 Thread #2");
    await page.reload();
    await expect(page.getByText(/已切换到 Thread #2 · 工作区设置或可用资料已变化/)).toBeVisible();
    const own = await first.state();
    expect(own.messages).toHaveLength(4);
    expect(JSON.stringify(own)).not.toContain(privateCode);
    expect(JSON.stringify(own)).not.toContain("包装核对.txt");
    await page.screenshot({ path: info.outputPath("member-isolation.png") });
  } finally {
    await other.close();
  }
});

test("a new Thread can recall rounds 2 and 21 but not round 1 after 21 real turns", async ({ page }, info) => {
  test.skip(process.env.CASEPILOT_CODEX_LONG_THREAD !== "1", "Makes 22 additional live model turns");
  test.setTimeout(3_600_000);
  const { account, api, post } = await register(page);
  const { id: collection } = await post(`/spaces/${account.spaces[0].id}/collections`, { name: "仓库收货批次" });
  const { id } = await post("/conversations", { collection_id: collection });
  const chat = "/conversations/" + id;
  await page.goto("/workbench" + chat);
  const input = page.getByRole("textbox", { name: "对话消息", exact: true });
  const thread = page.locator(".workbench-thread");
  const send = async (text: string, version: number) => {
    await input.fill(text);
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(chat + "/messages"),
      { timeout: 510_000 });
    await input.press("Enter");
    const reply = await response;
    expect(reply.ok(), await reply.text()).toBeTruthy();
    expect(reply.request().postDataJSON().codex_thread_version).toBe(version);
    const { assistant_message: assistant } = await reply.json();
    expect(assistant.metadata.workbench_agent.agent_turn_status).toBe("completed");
    await expect(input).toBeEnabled();
    return assistant.content as string;
  };
  const codes = Array.from({ length: 21 }, () => "RC-" + crypto.randomUUID().slice(0, 8).toUpperCase());
  for (const [index, code] of codes.entries()) {
    const reply = await send(`第${index + 1}批收货编号为 ${code}，仅用于本对话。只回复收到，不要复述编号或修改工作区。`, 0);
    expect(reply).not.toContain(codes[0]);
    await expect(thread).toContainText("共享 Thread #1");
  }
  await thread.getByRole("button", { name: "新建 Thread" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "新建并切换" }).click();
  await expect(thread.getByRole("status")).toContainText("已切换到 Thread #2");
  const answer = await send("依次列出第1批、第2批和第21批收货编号，只看本对话，未知写「未知」，不要猜测，不要使用工具。", 1);
  expect(answer).toContain("未知");
  expect(answer).not.toContain(codes[0]);
  expect(answer.match(/RC-[0-9A-F]{8}/g)).toEqual([codes[1], codes[20]]);
  const state = await (await page.request.get(api + chat)).json();
  expect(state.messages.filter((m: { role: string }) => m.role === "user")).toHaveLength(22);
  expect(state.messages[0].content).toContain(codes[0]);
  expect(state.context.codex_thread).toMatchObject({ active: true, version: 1 });
  await page.reload();
  const boundary = page.getByText("已切换到 Thread #2 · 手动新建", { exact: true });
  const latest = page.locator(".principle-message.is-assistant").last();
  await expect(latest).toContainText(answer);
  await expect(latest).toBeInViewport({ ratio: 0.95 });
  await expect(boundary).toBeInViewport();
  await page.screenshot({ path: info.outputPath("round-window.png") });
});
