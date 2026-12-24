import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";
import { writeFileSync } from "node:fs";
import * as XLSX from "xlsx";

test.skip(process.env.CASEPILOT_CHAT_PLAN_FIXTURE !== "1", "Requires the scripted context review fixture");
test.use({ video: "off", viewport: { width: 1480, height: 1000 } });

async function setupContext(page: import("@playwright/test").Page) {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: `context-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "会议主题提醒" });
  const conversation = await post("/conversations", { collection_id: collection.id });
  const url = "/conversations/" + conversation.id;
  await page.goto("/workbench" + url);
  const composer = page.locator(".principle-composer");
  const textarea = composer.locator("textarea");
  return { api, collection, conversation, url, composer, textarea };
}

test("a new attachment during clarification rebuilds with the original goal", async ({ page }) => {
  const { composer, textarea } = await setupContext(page);
  const chat = page.locator(".principle-chat");
  const context = page.getByLabel("Context Pack", { exact: true });
  await chat.getByRole("switch", { name: "Context Build" }).click();
  await expect(context.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  const goal = "为主题提醒生成现场发言和音箱回放两条用例。";
  await textarea.fill(goal);
  await textarea.press("Enter");
  await expect(context).toContainText("v1 · 等待补充");
  await composer.locator('input[type="file"]').setInputFiles({
    name: "回放补充.md", mimeType: "text/markdown", buffer: Buffer.from("只测试外置音箱，提醒已开启。"),
  });
  await expect(composer.locator('[data-status="ready"]')).toHaveCount(1, { timeout: 45_000 });
  await expect(context).toContainText("需重新构建");
  const extra = "补充下设备范围，详见附件。";
  await textarea.fill(extra);
  const submitted = page.waitForResponse(r => r.url().endsWith("/messages") && r.request().method() === "POST");
  await textarea.press("Enter");
  const response = await submitted;
  expect(response.ok(), await response.text()).toBeTruthy();
  expect(response.request().postDataJSON()).toMatchObject({
    content: [goal, extra].join("\n"), context_pack_version: 1, context_restart: true, workbench_action: "build_context",
  });
  await expect(context).toContainText("v2 · 等待补充");
  await expect(context).toContainText("回放补充.md");
});

test("Excel → question → versioned Context Pack → review-only candidates", async ({ page }, info) => {
  const { api, collection, conversation, url, composer, textarea } = await setupContext(page);
  await expect(composer.getByText(/集合资料与当前上下文|引用文件/)).toHaveCount(0);
  const context = page.getByLabel("Context Pack", { exact: true });
  await page.getByRole("button", { name: "Context", exact: true }).click();
  const toggle = page.locator(".principle-chat").getByRole("switch", { name: "Context Build" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(context).toContainText("Context Build 已关闭");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const depth = page.locator(".principle-chat").getByLabel("梳理深度");
  await expect(depth).toHaveValue("standard");
  await context.getByRole("button", {name: "深入", exact: true}).click();
  await expect(depth).toHaveValue("deep");
  await context.getByRole("button", { name: /参考 Excel/ }).click();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["用例标题", "前置条件", "操作步骤", "预期结果", "优先级"],
    ["主题提醒样例", "已开启主题提醒，主题为火车换乘", "现场说出火车换乘", "显示一条主题提醒", "P1"],
  ]), "主题提醒");
  const sample = XLSX.write(book, { bookType: "xlsx", type: "buffer" });
  writeFileSync(info.outputPath("examples.xlsx"), sample);
  await composer.locator('input[type="file"]').setInputFiles({
    name: "参考用例.xlsx", buffer: sample, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  await expect(context.getByText("已引用 1 份表格")).toBeVisible({ timeout: 45_000 });
  await expect(composer.getByRole("button", { name: "用 Excel 构建上下文" })).toBeEnabled();
  await expect(composer.getByRole("button", { name: "预览导入" })).toBeEnabled();
  const conflicts: number[] = [];
  page.on("response", response => {
    if (response.url().endsWith("/workspaces/" + conversation.id) && response.status() === 409) {
      conflicts.push(response.status());
    }
  });
  await textarea.fill("参考表格的用例格式，准备会议主题提醒用例。已开启提醒并配置「火车换乘」，现场说出该主题只提醒一次。也要测试音箱回放。");
  const building = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await composer.getByRole("button", { name: "用 Excel 构建上下文" }).click();
  expect((await building).postDataJSON()).toMatchObject({ workbench_action: "build_context", context_mode: "excel", context_depth: "deep" });
  await expect(context).toContainText("等待补充");
  await expect(page.locator(".principle-chat")).toContainText("context-builder");
  await page.screenshot({ path: info.outputPath("question.png") });
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(textarea).toHaveValue("");
  await expect(depth).toHaveValue("deep");
  await expect(context).toContainText("1 / 15");
  await page.getByRole("button", { name: "触发提醒", exact: true }).click();
  await page.getByRole("button", { name: "不触发提醒", exact: true }).click();
  await expect(textarea).toHaveValue("不触发提醒");
  await expect(context).toContainText("1 / 15");
  const flow = page.getByRole("region", { name: "用例操作" });
  const tools = page.getByRole("button", { name: "工具", exact: true });
  await tools.click();
  await flow.getByRole("button", { name: "生成与找用例" }).click();
  const count = flow.getByRole("combobox", { name: "本次新增" });
  await expect(count).toHaveValue("");
  await count.selectOption("20");
  const clearCount = flow.getByRole("button", { name: "清空本次新增数量" });
  await clearCount.click();
  await expect(count).toHaveValue("");
  await count.selectOption("2");
  await expect(count).toHaveValue("2");
  await page.keyboard.press("Escape");
  await expect(flow).toBeHidden();
  await expect(page.locator(".principle-messages")).toContainText("新增 2 条候选");
  await textarea.fill("只有外置音箱回放同一句话时不触发提醒。生成两条独立用例。");
  const answer = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await textarea.press("Enter");
  const answerBody = (await answer).postDataJSON();
  expect(answerBody.workbench_action).toBe("build_context");
  expect(answerBody).not.toHaveProperty("requested_case_count");
  await expect(context).toContainText("v2 · 待核对");
  await expect(context).toContainText("2 / 15");
  await expect(context).toContainText("将确认版本并进入测试设计");
  await expect(context).toContainText("外置音箱回放");
  const state = async () => (await page.request.get(api + url)).json();
  const preview = await state();
  expect(preview.candidates).toHaveLength(0);
  expect(preview.context.context_pack.review.test_points).toBeUndefined();
  await page.screenshot({ path: info.outputPath("pack.png") });
  await expect(page.locator(".principle-messages")).toContainText("新增 2 条候选");
  const generating = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await context.getByRole("button", { name: "按 Context 生成", exact: true }).click();
  expect((await generating).postDataJSON()).toMatchObject({
    workbench_action: "reference_excel", requested_case_count: 2, context_pack_version: 2,
    context_scope: { expected_collection_id: collection.id, expected_project_id: null },
  });
  await expect(page.getByRole("button", { name: "测试设计", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /^确认并生成候选/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".task-result-cases summary[data-review-item]")).toHaveCount(2);
  await expect(page.locator(".principle-messages")).not.toContainText("下次生成 · 新增 2 条候选");
  await expect(page.locator(".principle-case-area")).toContainText("外置音箱单独回放不触发主题提醒");
  const saved = await state();
  expect(saved.candidates).toHaveLength(2);
  for (const row of saved.candidates) {
    expect(row.snapshot.context_pack_version).toBe(2);
    expect(row.snapshot.source_refs.some((ref: { label: string }) => ref.label === "参考用例.xlsx")).toBe(true);
  }
  expect(await (await page.request.get(api + "/collections/" + collection.id + "/test-cases")).json()).toHaveLength(0);
  writeFileSync(info.outputPath("example.json"), JSON.stringify({
    context_pack: saved.context.context_pack,
    candidates: saved.candidates.map((row: { id: string; snapshot: unknown }) => ({ id: row.id, snapshot: row.snapshot })),
  }, null, 2));
  await page.screenshot({ path: info.outputPath("candidates.png") });
  await page.getByRole("button", { name: "Context", exact: true }).click();
  await expect(context).toContainText("v2 · 已用于生成");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(context).toContainText("Context Build 已关闭");
  await textarea.fill("根据需求生成一条录音回放用例");
  await tools.click();
  await flow.getByRole("button", { name: "生成与找用例" }).click();
  await expect(count).toHaveValue("");
  const submitted = page.waitForRequest(r => r.url().endsWith("/messages") && r.method() === "POST");
  await flow.getByRole("button", { name: "需求生成", exact: true }).click();
  const body = (await submitted).postDataJSON();
  expect(body.workbench_action).toBe("generate");
  expect(body).not.toHaveProperty("requested_case_count");
  expect(body.context_pack_version).toBeUndefined();
  expect(body.context_scope).toBeUndefined();
  await expect(page.getByRole("button", {name: "测试设计", exact: true})).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", {name: /^确认并生成候选/}).click();
  await expect(page.locator(".principle-case-area")).toContainText("录音回放");
  expect(conflicts).toEqual([]);
});

test("corrections share the budget and a new chat only reuses a confirmed version by choice", async ({ page }) => {
  const { api, collection, textarea } = await setupContext(page);
  const toggle = page.locator(".principle-chat").getByRole("switch", { name: "Context Build" });
  const context = page.getByLabel("Context Pack", { exact: true });
  await toggle.click();
  await textarea.fill("会议中已开启火车换乘提醒，现场说出该主题只提醒一次。还要测试音箱回放。");
  await textarea.press("Enter");
  await expect(context).toContainText("v1 · 等待补充");
  await page.getByRole("button", { name: "不触发提醒", exact: true }).click();
  await textarea.press("Enter");
  await expect(context).toContainText("v2 · 待核对");
  await textarea.fill("补充，回放来自外置音箱。");
  await expect(context.getByRole("button", { name: "更新当前 Context" })).toBeEnabled();
  await textarea.press("Enter");
  await expect(context).toContainText("v3 · 待核对");
  await expect(context).toContainText("3 / 15");
  await context.getByRole("button", { name: "确认共享版本 V3" }).click();
  await expect(context).toContainText("共享需求 · V3");
  const fresh = await page.request.post(api + "/conversations", { data: { collection_id: collection.id } });
  const chat = await fresh.json();
  expect(chat.context.context_pack).toBeNull();
  await page.goto("/workbench/conversations/" + chat.id);
  await toggle.click();
  await expect(context).toContainText("0 / 15");
  await context.locator("summary").filter({ hasText: "历史版本与差异" }).click();
  await context.getByRole("button", { name: "沿用 V3" }).click();
  await expect(context).toContainText("v3 · 待核对");
  await expect(context).toContainText("3 / 15");
  await page.reload();
  await page.getByRole("button", { name: "Context", exact: true }).click();
  await expect(context).toContainText("v3 · 待核对");
  expect((await (await page.request.get(api + "/conversations/" + chat.id)).json()).messages).toHaveLength(0);
});

test("file shortcut waits for autosave, then revises only the checked draft", async ({ page }) => {
  const { conversation: thread } = await setupContext(page);
  const chat = page.locator(".principle-chat");
  const input = chat.getByRole("textbox", { name: "对话消息", exact: true });
  await chat.locator('input[type="file"]').setInputFiles({
    name: "rules.txt", mimeType: "text/plain", buffer: Buffer.from("重放录音时不出现提醒。"),
  });
  const generate = chat.getByRole("button", { name: "用附件生成" });
  await expect(generate).toBeEnabled({ timeout: 45_000 });
  await expect(chat).toContainText("回车仅发送附件");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requirement = "生成一条回放用例";
  const isSave = (r: import("@playwright/test").Request) =>
    r.method() === "PATCH" && r.url().endsWith("/workspaces/" + thread.id) && r.postDataJSON().draft_text === requirement;
  await page.route("**/workspaces/" + thread.id, async route => {
    if (isSave(route.request())) await held;
    await route.continue();
  });
  const autosave = page.waitForRequest(isSave);
  const messages: Array<{ content: string; workbench_action?: string }> = [];
  const conflicts: number[] = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url().endsWith("/messages")) messages.push(r.postDataJSON());
  });
  page.on("response", r => { if (r.status() === 409) conflicts.push(r.status()); });
  try {
    await input.fill(requirement);
    await autosave;
    await generate.click();
    await expect(input).toBeDisabled();
    expect(messages).toEqual([]);
  } finally { release(); }
  await expect(page.getByRole("button", { name: "测试设计", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /^确认并生成候选/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await openCaseView(page, "list", "drafts");
  const row = page.locator(".principle-case-row");
  await expect(row).toHaveCount(1);
  await expect(input).toHaveValue("");
  await row.getByRole("checkbox", { name: "加入对话 · 录音回放" }).check();
  await expect(row.getByRole("checkbox", { name: "加入对话 · 录音回放" })).toBeChecked();
  await expect(chat.locator(".principle-target-context")).toHaveCount(0);
  await expect(chat.getByRole("button", { name: /^改写所选/ })).toHaveCount(0);
  const change = "标题中注明版本";
  await input.fill(change);
  await input.press("Enter");
  await expect(row).toContainText("第2版回放");
  await page.reload();
  await expect(input).toHaveValue("");
  await expect(row).toContainText("第2版回放");
  expect(messages).toHaveLength(2);
  expect(messages[0].workbench_action).toBe("generate");
  expect(messages[1].content).toBe(change);
  expect(messages[1]).not.toHaveProperty("workbench_action");
  expect(conflicts).toEqual([]);
});

test("chat revises the current test point and only its confirmed version becomes a draft", async ({ page }) => {
  const { api, url, textarea } = await setupContext(page);
  const state = async () => (await page.request.get(api + url)).json();
  const design = page.getByRole("region", { name: "测试设计" });
  await textarea.fill("为录音回放生成一条用例。重放录音时不出现提醒。");
  await textarea.press("Enter");
  await expect(design).toContainText("测试设计 V1");
  const before = await state();
  const expected = "重放结束后 30 秒内不出现提醒";
  await textarea.fill(`将第一个测试点升为 P0，预期改为“${expected}”。`);
  await textarea.press("Enter");
  await expect(design).toContainText("测试设计 V2");
  const revised = await state();
  expect(revised.context.designs[0]).toEqual(before.context.designs[0]);
  expect(revised.context.designs[1]).toMatchObject({
    version: 2, status: "draft", points: [{ id: before.context.designs[0].points[0].id, risk: "P0", expected }],
  });
  expect(revised.candidates).toHaveLength(0);
  await page.reload();
  await expect(design).toContainText("测试设计 V2");
  await design.getByRole("button", { name: /^确认并生成候选 \(1\)/ }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  expect((await state()).candidates).toMatchObject([{
    snapshot: { design_version: 2, priority: "P0", steps: [{ action: "重放录音", expected }] },
  }]);
});

test("direct generation keeps one draft across compaction, a Thread switch and two chat edits", async ({ page }, info) => {
  test.setTimeout(180_000);
  const { api, url, collection, textarea } = await setupContext(page);
  const state = async () => (await page.request.get(api + url)).json();
  const control = page.locator(".workbench-thread");
  const send = async (text: string, version: number) => {
    await textarea.fill(text);
    const reply = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(url + "/messages"));
    await textarea.press("Enter");
    const response = await reply;
    expect(response.ok(), await response.text()).toBeTruthy();
    expect(response.request().postDataJSON()).toMatchObject({ content: text, codex_thread_version: version });
  };
  await send("生成一条回放用例，重放录音时不触发提醒。", 0);
  const confirm = page.getByRole("button", { name: /^确认并生成候选 \(1\)/ });
  await expect(confirm).toBeEnabled();
  expect((await state()).candidates).toHaveLength(0);
  await confirm.click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await openCaseView(page, "list", "drafts");
  const [original] = (await state()).candidates;
  const choice = page.locator(".draft-choice").getByLabel(/加入对话/);
  await choice.check();
  await control.getByRole("button", { name: "压缩 Thread" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认压缩" }).click();
  await expect(control.getByRole("status")).toContainText("已压缩", { timeout: 60_000 });
  await expect(control).toContainText("共享 Thread #1");
  await send("只修改所选草稿的标题，注明第2版回放，保留其他字段。", 0);
  await expect(choice).toHaveAccessibleName(/第2版回放/);
  await control.getByRole("button", { name: "新建 Thread" }).click();
  const dialog = page.getByRole("dialog", { name: "切换到新 Thread？" });
  await expect(dialog).toContainText("所有成员");
  await page.screenshot({ path: info.outputPath("switch-confirmation.png") });
  await dialog.getByRole("button", { name: "新建并切换" }).click();
  await expect(control.getByRole("status")).toContainText("已切换到 Thread #2");
  await expect(choice).toBeChecked();
  await send("将所选草稿标题改为短句“第3版回放”，其他字段保持不变。", 1);
  await expect(choice).toHaveAccessibleName(/第3版回放/);
  const marker = page.getByText("已切换到 Thread #2 · 手动新建", { exact: true });
  await expect(page.locator(".principle-messages").getByText(/已切换到 Thread #2 · 手动新建/)).toHaveCount(1);
  await page.reload();
  await expect(marker).toBeVisible();
  await expect(control).toContainText("共享 Thread #2");
  await expect(choice).toHaveAccessibleName(/第3版回放/);
  const latest = await state();
  expect(latest.context.codex_thread).toMatchObject({ version: 1, active: true });
  expect(latest.candidates).toMatchObject([{
    id: original.id, ref: original.ref, version: 3, snapshot: { title: "第3版回放", steps: original.snapshot.steps },
  }]);
  expect(await (await page.request.get(api + "/collections/" + collection.id + "/test-cases")).json()).toHaveLength(0);
  await marker.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("continued-review.png") });
});

test("a second tab keeps its unsent draft when another tab replaces the shared Thread", async ({ page }, info) => {
  const { url, api, textarea } = await setupContext(page);
  const state = async () => (await page.request.get(api + url)).json();
  await textarea.fill("这是一个同步检查，请回复已收到，不必调用工具。");
  await textarea.press("Enter");
  await expect(page.getByRole("button", { name: "压缩 Thread" })).toBeEnabled();
  const initial = await state();
  const old = await page.context().newPage();
  await old.goto("/workbench" + url);
  const previous = old.locator(".workbench-thread");
  await expect(previous).toContainText("共享 Thread #1");
  await page.getByRole("button", { name: "新建 Thread" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "新建并切换" }).click();
  await expect(page.locator(".workbench-thread")).toContainText("共享 Thread #2");
  const input = old.getByRole("textbox", { name: "对话消息", exact: true });
  const draft = "请确认收到这条补充，不必调用工具。";
  await input.fill(draft);
  const responses: number[] = [];
  old.on("response", r => {
    if (r.request().method() === "POST" && r.url().endsWith(url + "/messages")) responses.push(r.status());
  });
  await input.press("Enter");
  await expect(previous.getByRole("alert")).toContainText("共享 Thread 已更新为 #2");
  await expect(input).toHaveValue(draft);
  expect(responses).toEqual([409]);
  expect((await state()).messages).toHaveLength(initial.messages.length);
  await old.screenshot({ path: info.outputPath("stale-tab.png") });
  await input.press("Enter");
  await expect(old.locator(".principle-messages").getByText(draft, { exact: true })).toHaveCount(1);
  await expect(previous.getByRole("button", { name: "压缩 Thread" })).toBeEnabled();
  expect(responses).toEqual([409, 202]);
  expect((await state()).messages).toHaveLength(initial.messages.length + 2);
});

test("both composers record editable drafts, cancel and preserve text on failure", async ({page}) => {
  let calls = 0;
  await page.addInitScript(() => {
    // Exercise the browser's actual recorder without opening the machine's microphone.
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const target = audio.createMediaStreamDestination();
      oscillator.connect(target);
      oscillator.start();
      await audio.resume();
      return target.stream;
    };
  });
  await page.route("**/generation-models**", async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), dictation_available: true, dictation_format: "wav16"}});
  });
  await page.route("**/dictation", async route => {
    expect(route.request().headers()["content-type"]).toBe("audio/wav");
    const wav = new Uint8Array(route.request().postDataBuffer()!);
    const header = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE");
    expect(header.getUint16(22, true)).toBe(1);
    expect(header.getUint32(24, true)).toBe(16000);
    expect(header.getUint16(34, true)).toBe(16);
    expect(header.getUint32(40, true)).toBe(wav.length - 44);
    expect(wav.length).toBeGreaterThan(16000);
    calls++;
    await route.fulfill(calls % 2 ? {json: {text: "停止播报"}} : {status: 502, json: {detail: "dictation_failed"}});
  });
  const {url, api} = await setupContext(page);
  for (const landing of [false, true]) {
    if (landing) {
      await page.goto("/workbench");
      await page.getByRole("switch", { name: "准备上下文" }).click();
      await expect(page.getByLabel("梳理深度")).toHaveValue("standard");
      await page.getByLabel("梳理深度").selectOption("quick");
    }
    const composer = page.locator(landing ? ".new-conversation__composer" : ".principle-composer");
    const input = composer.locator("textarea");
    await input.fill("Android");
    const record = composer.getByRole("button", {name: "语音输入"});
    const stop = composer.getByRole("button", {name: "停止并转写"});
    await record.click();
    await expect(stop).toBeVisible();
    await expect(composer.locator('[type="submit"]')).toBeDisabled();
    await composer.getByRole("button", {name: "取消录音或转写"}).click();
    await expect(input).toHaveValue("Android");
    await record.click();
    await expect(stop).toContainText("0:01");
    await stop.click();
    await expect(input).toHaveValue("Android\n停止播报");
    await input.fill("保留文字");
    await record.click();
    await expect(stop).toContainText("0:01");
    await stop.click();
    await expect(composer.getByRole("alert")).toContainText("转写失败");
    await expect(input).toHaveValue("保留文字");
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    });
    await record.click();
    await expect(composer.getByRole("alert")).toContainText("录音权限");
  }
  expect(calls).toBe(4);
  expect((await (await page.request.get(api + url)).json()).messages).toHaveLength(0);
});
