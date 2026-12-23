import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { ConversationDto, ConversationTurnDto, TestCaseDto, WorkspaceCandidateDto } from "../lib/casepilot-api";
import { openCaseView } from "./open-case-view";

// Requires an isolated CasePilot stack with scripts/qa/codex_library_fixture.py
// as the Responses provider. All workspace actions are issued through the UI.
test.skip(process.env.CASEPILOT_HUNDRED_JOURNEY !== "1", "Requires the isolated library replay stack");
const size = { width: 1600, height: 960 };
test.use({ viewport: size, video: { mode: "on", size }, trace: "off", actionTimeout: 15_000 });

const code = (n: number) => "LIB-" + String(n).padStart(3, "0");
const key = (draft: WorkspaceCandidateDto) => draft.snapshot.title.slice(0, 7);
const content = (c: WorkspaceCandidateDto["snapshot"] | TestCaseDto) => ({
  title: c.title, module: c.module, priority: c.priority, tags: c.tags,
  case_type: c.case_type, preconditions: c.preconditions,
  steps: c.steps.map(({ action, expected }) => ({ action, expected })),
});
const byKey = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);

test("百条用例从对话生成到跨批多轮改写、入库与参考生成", async ({ page }, info) => {
  test.setTimeout(900_000);
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 100) / 10;
  const checkpoints: object[] = [];
  const turns: object[] = [];
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => {
    if (r.status() >= 500) errors.push(r.status() + " " + new URL(r.url()).pathname);
  });
  const save = (name: string, data: unknown) =>
    writeFileSync(info.outputPath(name + ".json"), JSON.stringify(data, null, 2));
  // Holds are for legibility in the recording. Only assertions drive synchronization.
  const hold = (ms = 1500) => page.waitForTimeout(ms);
  const capture = async (title: string, detail: string) => {
    const image = String(checkpoints.length + 1).padStart(2, "0") + ".png";
    await hold(300);
    const t = elapsed();
    await page.screenshot({ path: info.outputPath(image), animations: "disabled" });
    checkpoints.push({ t, title, detail, image });
    save("checkpoints", checkpoints);
    console.log(image, t, title);
    await hold();
  };

  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const request = async (path: string, data?: object) => {
    const res = await page.request.fetch(api + path, { method: data ? "POST" : "GET", data });
    expect(res.ok(), path + " " + res.status()).toBeTruthy();
    return res.json();
  };
  const user = await request("/auth/register", {
    email: "library-" + crypto.randomUUID() + "@casepilot.test",
    password: crypto.randomUUID() + "Aa!", display_name: "验收",
  });
  const library = await request("/spaces/" + user.spaces[0].id + "/collections", { name: "图书馆预约系统" });
  const session = await request("/conversations", { collection_id: library.id });
  const path = "/conversations/" + session.id;
  const read = (): Promise<ConversationDto> => request(path);
  const formal = (): Promise<TestCaseDto[]> => request("/collections/" + library.id + "/test-cases");
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench" + path);
  const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const active = (name: string) => expect(tab(name)).toHaveAttribute("aria-selected", "true");
  const send = async (text: string) => {
    await expect(chat).toBeEnabled();
    await expect(chat).toHaveValue("");
    await chat.fill(text);
    await hold(1150);
    const start = elapsed();
    const pending = page.waitForResponse(r => r.request().method() === "POST" &&
      r.url().endsWith(path + "/messages"), { timeout: 120_000 });
    await chat.press("Enter");
    const res = await pending;
    const body = res.request().postDataJSON();
    expect(body.content).toBe(text);
    expect(body).not.toHaveProperty("workbench_action");
    expect(body).not.toHaveProperty("intent_override");
    expect(res.ok(), text + " " + res.status()).toBeTruthy();
    const turn: ConversationTurnDto = await res.json();
    const message = turn.assistant_message;
    const agent = message?.metadata.workbench_agent as {events?: {type: string; tool?: string}[]} | undefined;
    const tools = agent?.events?.filter(e => e.type === "tool_completed").map(e => e.tool);
    const result = { start, end: elapsed(), text, type: turn.action.type, tools, response: message?.content };
    turns.push(result);
    save("turns", turns);
    console.log(text, turn.action.type, tools, message?.content.slice(0, 100));
    await expect(chat).toHaveValue("");
    await expect(chat).toBeEnabled();
    return turn;
  };
  const batch = page.getByRole("region", { name: "候选结果" });
  const titles = batch.locator("summary[data-review-item] .task-candidate-title");
  const rows = page.locator(".principle-case-list .principle-case-row");
  const filter = page.locator(".workbench-case-filter");
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  const inspector = page.locator(".principle-inspector");
  await expect(chat).toBeVisible();
  expect((await read()).candidates).toHaveLength(0);
  expect(await formal()).toHaveLength(0);
  await capture("进入空集合", "对话和工作区绑定同一个图书馆预约集合，候选和正式用例均为 0 条。");
  let drafts: WorkspaceCandidateDto[] = [];
  for (let n = 1; n <= 5; n++) {
    const begin = 20 * (n - 1);
    const instruction = n === 1
      ? "为图书馆预约系统生成100条测试用例，10个模块，每个模块10条。按每批20条分5批，先生成第1批。"
      : "继续生成第" + n + "批，共20条。";
    const turn = await send(instruction);
    expect(turn.action.type).toBe("generation");
    const calls = turn.assistant_message?.metadata.workbench_agent as {events: {type: string; tool: string}[]};
    expect(calls.events.filter(e => e.type === "tool_completed").map(e => e.tool))
      .toEqual(["load_workbench_skill", "stage_case_drafts"]);
    await active("用例审阅");
    await expect(titles).toHaveCount(20);
    await expect(titles.first()).toContainText(code(begin + 1));
    const next = (await read()).candidates;
    expect(next).toHaveLength(20 * n);
    const old = new Map(next.map(d => [d.id, d]));
    for (const d of drafts) expect(old.get(d.id)).toEqual(d);
    drafts = next;
    const current = drafts.filter(d => Number(key(d).slice(4)) > begin);
    expect((await titles.allTextContents()).sort()).toEqual(current.map(d => d.snapshot.title).sort());
    await expect(batch.locator('summary [data-case-tag="generate"]')).toHaveCount(20);
    await capture("第 " + n + " 批 · 累计 " + drafts.length + " 条",
      "自动打开用例审阅，显示本批 " + code(begin + 1) + " 至 " + code(begin + 20) + "，此前批次逐条保持不变。");
    if (n === 1) {
      const log = page.locator(".principle-chat .workbench-activity summary").last();
      await log.click();
      await expect(log).toContainText("Skill 1");
      await expect(log).toContainText("Tool 1");
      await capture("展开技能和工具记录", "核对实际执行顺序，先加载生成技能，再写入 20 条候选。");
      await log.click();
      await titles.first().click();
      const first = drafts.find(d => key(d) === code(1))!.snapshot;
      await expect(drawer).toContainText(first.steps[0].expected);
      await drawer.getByRole("button", { name: "下一条用例" }).click();
      await expect(drawer).toContainText(code(2));
      await capture("逐条审阅", "从首条切换到第二条，核对标题、前置条件、步骤与预期。");
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
    }
  }
  const ids = Array.from({ length: 100 }, (_, i) => code(i + 1));
  expect(drafts.map(key).sort()).toEqual(ids);
  expect(new Set(drafts.map(d => d.id)).size).toBe(100);
  expect(new Set(drafts.map(d => d.ref)).size).toBe(100);
  expect(new Set(drafts.map(d => d.generation_job_id)).size).toBe(5);
  const modules = new Set(drafts.map(d => d.snapshot.module));
  expect(modules.size).toBe(10);
  for (const m of modules) expect(drafts.filter(d => d.snapshot.module === m)).toHaveLength(10);
  for (const d of drafts) {
    expect(d).toMatchObject({ included: true, version: 1, status: "candidate" });
    expect(d.snapshot.steps[0]).toMatchObject({ action: expect.stringMatching(/\S/), expected: expect.stringMatching(/\S/) });
    expect(d.snapshot.preconditions?.[0]).toBeTruthy();
  }
  const snapshot = (name: string) => save(name, drafts.map(d => ({ ...content(d.snapshot), version: d.version })).sort(byKey));
  snapshot("original");
  await openCaseView(page, "list", "drafts");
  await expect(rows).toHaveCount(100);
  await expect(filter.locator('[type="search"]')).toBeVisible();
  await capture("合并查看 100 条", "列表汇总 5 批共 100 条，覆盖 10 个模块，每模块 10 条，编号和候选引用均无重复。");
  const search = filter.getByRole("searchbox");
  const clear = filter.getByRole("button", { name: "清空筛选" });
  await search.fill(code(100));
  await expect(rows).toHaveCount(1);
  await rows.locator("button").first().click();
  await expect(inspector.locator("h2")).toContainText(code(100));
  await expect(inspector).toContainText(drafts.find(d => key(d) === code(100))!.snapshot.steps[0].expected);
  await capture("查到并打开最后一条", "按标题前缀只命中 LIB-100，右侧展示对应的馆员跨馆处理限制。");
  await inspector.getByRole("button", { name: "关闭用例详情" }).click();
  await clear.click();
  await expect(rows).toHaveCount(100);
  await openCaseView(page, "map", "drafts");
  const map = page.locator(".case-mind-map");
  // At 100 cases React Flow virtualizes the map. Check the navigator and actual focus.
  const mapStatus = map.locator('.case-map-search [role="status"]');
  await expect(mapStatus).toContainText("/ 100");
  await expect(map.locator(".case-map-node--case").filter({ hasText: code(100) })).toBeInViewport();
  await capture("列表切换到脑图", "脑图共 100 条，保留刚查看的 LIB-100 的位置。");
  const findInMap = map.getByLabel("搜索用例资产");
  await findInMap.fill(code(1));
  await expect(mapStatus).toHaveText("1 / 1");
  await expect(map.locator(".case-map-node--case").filter({ hasText: code(1) })).toBeInViewport();
  await capture("脑图搜索定位", "跨模块检索 LIB-001，视口跳到图书检索模块，仅 1 条命中。");
  await findInMap.clear();
  const matches = page.getByRole("region", { name: "查询结果" });
  const query = async (text: string, numbers: number[]) => {
    const turn = await send(text);
    expect(turn.action.type).toBe("case_query");
    await active("查询用例");
    await expect(matches.locator("summary")).toHaveCount(numbers.length);
    for (const n of numbers) await expect(matches).toContainText(code(n));
  };
  const firstSet = [1, 3, 12];
  const nextSet = [3, 12, 21];
  await query("查询预约候选用例 LIB-001、LIB-003、LIB-012", firstSet);
  await capture("脑图自动跳到查询结果", "自然语言点名 3 条候选，工作区准确返回这 3 条。");
  await matches.locator("summary strong").first().click();
  await expect(drawer).toContainText(code(1));
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  expect((await read()).candidates).toEqual(drafts);
  const revisions: object[] = [];
  const revise = async (name: string, instruction: string, numbers: number[], patch: "P0" | "P2" | "tags" | "regenerate") => {
    const turn = await send(instruction);
    expect(turn.action.type).toBe("generation");
    const work = turn.assistant_message?.metadata.codex_work;
    expect(work).toMatchObject({ mode: patch === "regenerate" ? "regenerate" : "rewrite" });
    const next = (await read()).candidates;
    expect(next).toHaveLength(100);
    const before = new Map(drafts.map(d => [d.id, d]));
    const changes = [];
    for (const d of next) {
      const old = before.get(d.id)!;
      expect(old).toBeDefined();
      if (!numbers.map(code).includes(key(old))) {
        expect(d, key(old)).toEqual(old);
        continue;
      }
      expect(d).toMatchObject({ version: old.version + 1, ref: old.ref, included: true, status: "candidate" });
      const previous = content(old.snapshot);
      const expected = { ...previous };
      if (patch === "regenerate") {
        expected.steps = [...previous.steps, { action: "刷新当前页面并重新查看结果",
          expected: "刷新后结果保持不变：" + previous.steps[0].expected }];
      } else if (patch === "tags") expected.tags = ["核心回归"];
      else expected.priority = patch;
      expect(content(d.snapshot)).toEqual(expected);
      changes.push({ code: key(d), from: old.version, to: d.version, before: previous, after: content(d.snapshot) });
    }
    expect(changes.map(c => c.code).sort()).toEqual(numbers.map(code));
    revisions.push({ name, instruction, changes, unchanged: next.length - changes.length });
    save("revisions", revisions);
    drafts = next;
    snapshot("revised");
    await active("用例列表");
    await expect(inspector.locator("h2")).toHaveText(drafts.find(d => key(d) === code(numbers[0]))!.snapshot.title);
    const focused = drafts.find(d => key(d) === code(numbers[0]))!;
    await expect(inspector).toContainText("v" + focused.version);
    await expect(inspector).toContainText(focused.snapshot.steps.at(-1)!.expected);
    await expect(inspector).toContainText(focused.snapshot.priority);
    if (patch === "tags") await expect(inspector).toContainText("核心回归");
    await expect(rows).toHaveCount(100);
    await capture(name, changes.map(c => c.code + " v" + c.from + " → v" + c.to).join("、") +
      "。另外 97 条保持不变，自动定位 " + key(focused) + "。");
  };
  await revise("第一轮 · 提高优先级", "将候选 LIB-001、LIB-003、LIB-012 的优先级改为 P0", firstSet, "P0");
  await revise("第二轮 · 沿用上轮范围", "将所选候选的标签改为核心回归", firstSet, "tags");
  await filter.getByRole("combobox", { name: "优先级" }).selectOption("P0");
  await expect(rows).toHaveCount(3);
  for (const n of firstSet) await expect(rows.filter({ hasText: code(n) })).toHaveCount(1);
  await capture("交叉核对优先级", "筛选 P0 只出现第一组 3 条，详情保留核心回归标签。");
  await clear.click();
  await send("改选候选 LIB-003、LIB-012、LIB-021");
  await expect(filter).toContainText("已选 3 条");
  expect((await read()).candidates).toEqual(drafts);
  await revise("第三轮 · 跨批改选", "把所选候选的优先级改为 P2", nextSet, "P2");
  await revise("第四轮 · 原位重新生成", "原位重新生成所选候选，补充刷新页面后结果保持不变的检查", nextSet, "regenerate");
  await send("清空已选用例");
  await expect(filter.getByRole("button", { name: "清空改写和参考选择" })).toHaveCount(0);
  await page.reload();
  await openCaseView(page, "list", "drafts");
  await expect(rows).toHaveCount(100);
  expect((await read()).candidates).toEqual(drafts);
  expect(await formal()).toHaveLength(0);
  await search.fill(code(3));
  await rows.locator("button").first().click();
  await expect(inspector).toContainText("v5");
  await expect(inspector).toContainText("核心回归");
  await expect(inspector).toContainText("刷新当前页面并重新查看结果");
  await capture("刷新后检查第五版", "LIB-003 的 P2、核心回归和追加步骤均保留，100 条候选仍未入库。");
  await clear.click();
  await page.getByRole("button", { name: "采纳入库 100 条", exact: true }).click();
  await expect.poll(async () => (await formal()).length, { timeout: 45_000 }).toBe(100);
  await expect(rows.locator('[data-case-tag="adopted"]')).toHaveCount(100);
  const saved = (await formal()).sort(byKey);
  expect(saved.map(content)).toEqual(drafts.map(d => content(d.snapshot)).sort(byKey));
  expect(new Set(saved.map(d => d.case_key)).size).toBe(100);
  expect((await read()).candidates).toHaveLength(0);
  save("adopted", saved.map(d => ({ ...content(d), case_key: d.case_key, version: d.revision_number })));
  await capture("一次采纳 100 条", "正式库具有 100 个唯一编号，每条的标题、模块、优先级、标签、类型、前置条件和步骤均与最终候选一致。");
  await page.reload();
  await expect(rows.locator('[data-case-tag="adopted"]')).toHaveCount(100);
  await query("查询正式用例 LIB-001、LIB-003", [1, 3]);
  await capture("从正式库重新查询", "刷新后自动进入查询用例，检查正式编号及两条不同优先级的用例。");
  await expect(matches.locator("summary").filter({ hasText: code(1) })).toContainText("P0");
  await expect(matches.locator("summary").filter({ hasText: code(3) })).toContainText("P2");
  const pending = page.locator('.collection-changes[data-status="ready"]');
  const audit = (items: TestCaseDto[]) => items.map(item => ({
    ...content(item), id: item.id, key: item.case_key, revision: item.current_revision_id, version: item.revision_number,
  })).sort(byKey);
  const clickDecision = async (button: RegExp, decision: "apply" | "reject") => {
    const response = page.waitForResponse(r => r.request().method() === "POST" &&
      r.url().includes("/case-change-sets/") && r.url().endsWith("/" + decision));
    await pending.getByRole("button", { name: button }).click();
    expect((await response).ok()).toBe(true);
    await expect(pending).toHaveCount(0);
  };
  await send("选中正式用例 LIB-001");
  await send("将所选正式用例的优先级改为 P1");
  await active("用例审阅");
  await expect(pending).toContainText("涉及 1 条用例");
  await expect(pending).toContainText(code(1));
  await pending.locator("summary").filter({ hasText: code(1) }).click();
  await expect(drawer).toContainText("P0");
  await expect(drawer).toContainText("P1");
  expect(audit(await formal())).toEqual(audit(saved));
  await capture("正式用例先预览", "请求将 LIB-001 调整为 P1，审阅区显示单条差异，确认前 100 条正式记录及版本不变。");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await clickDecision(/一键采纳全部待审阅用例/, "apply");
  const edited = (await formal()).sort(byKey);
  expect(audit(edited.slice(1))).toEqual(audit(saved.slice(1)));
  expect(edited[0].id).toEqual(saved[0].id);
  expect(edited[0].revision_number).toBe(saved[0].revision_number + 1);
  expect(content(edited[0])).toEqual({ ...content(saved[0]), priority: "P1" });
  save("formal", edited.map(d => ({ ...content(d), case_key: d.case_key, version: d.revision_number })));
  await capture("采纳正式修改", "仅 LIB-001 从 P0 调整到 P1，版本递增一次，另外 99 条的内容与版本保持不变。");

  await send("改选正式用例 LIB-004");
  await send("准备删除所选正式用例，先审阅");
  await active("用例审阅");
  await expect(pending).toContainText("删除确认");
  await expect(pending).toContainText(code(4));
  await expect(pending).toContainText("涉及 1 条用例");
  expect(audit(await formal())).toEqual(audit(edited));
  await capture("只预览删除", "删除确认只包含 LIB-004。确认前从服务端读回的 100 条正式用例不变。");
  await clickDecision(/^取消变更$/, "reject");
  expect(audit(await formal())).toEqual(audit(edited));
  await capture("取消删除", "取消后重新查询正式集合，LIB-004 仍在，所有版本和内容保持不变。");

  await send("改选正式用例 LIB-002");
  const reference = await send("参考正式用例 LIB-002，新增一条中英文混合书名检索用例");
  expect(reference.action.type).toBe("generation");
  await active("用例审阅");
  await expect(titles).toHaveCount(1);
  await expect(titles).toContainText(code(101));
  await expect(batch.locator('summary [data-case-tag="reuse"]')).toHaveCount(1);
  const [extra] = (await read()).candidates;
  expect(extra.snapshot.reference_cases).toMatchObject([{
    ref: "asset:" + edited[1].id, version: edited[1].current_revision_id,
  }]);
  await titles.click();
  await expect(drawer).toContainText(extra.snapshot.steps[0].expected);
  await capture("参考正式用例新增候选", "从 LIB-002 当前修订生成 LIB-101，自动打开新批次，标记为复用。原正式用例保持不变。");
  await page.keyboard.press("Escape");
  await openCaseView(page, "list");
  await expect(rows).toHaveCount(101);
  const tag = (name: string) => filter.locator("button[data-case-tag=" + name + "]");
  await tag("reuse").click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(code(101));
  await capture("按复用来源筛选", "筛选仅命中 1 条复用候选，尚未采纳。");
  await tag("adopted").click();
  await expect(rows).toHaveCount(100);
  await tag("all").click();
  await expect(rows).toHaveCount(101);
  await page.reload();
  await expect(rows.locator('[data-case-tag="adopted"]')).toHaveCount(100);
  await expect(rows.locator('[data-case-tag="reuse"]')).toHaveCount(1);
  await expect(page.locator('[data-case-tag="select"]')).toHaveCount(0);
  expect((await read()).candidates).toEqual([extra]);
  expect(audit(await formal())).toEqual(audit(edited));
  expect(errors).toEqual([]);
  save("reference", { ...content(extra.snapshot), reference: edited[1].case_key, version: extra.version });
  await capture("刷新核对来源", "100 条正式用例和 1 条独立参考候选，选择状态没有混作来源。");
  await send("改选候选 LIB-101");
  await send("准备删除所选候选用例，先审阅");
  await active("用例审阅");
  await expect(pending).toContainText("删除确认");
  await expect(pending).toContainText(code(101));
  await expect(pending).toContainText("涉及 1 条用例");
  expect((await read()).candidates).toEqual([extra]);
  await pending.locator("summary").filter({ hasText: code(101) }).click();
  await expect(drawer).toContainText(code(101));
  await drawer.locator(".collection-changes__field input[type=checkbox]").check();
  await capture("确认范围仅含参考候选", "审阅删除目标 LIB-101，执行前该候选仍可查到。");
  await page.keyboard.press("Escape");
  await clickDecision(/^确认删除已选用例$/, "apply");
  await expect.poll(async () => (await read()).candidates.length).toBe(0);
  await openCaseView(page, "list");
  await expect(rows).toHaveCount(100);
  await page.reload();
  await expect(rows.locator('[data-case-tag="adopted"]')).toHaveCount(100);
  await expect(rows.filter({ hasText: code(101) })).toHaveCount(0);
  await expect(rows.filter({ hasText: code(2) })).toHaveCount(1);
  expect((await read()).candidates).toHaveLength(0);
  expect(audit(await formal())).toEqual(audit(edited));
  await capture("删除候选后核对正式库", "最终保留 100 条已采纳用例，0 条候选。参考来源 LIB-002 与其他正式用例的内容及版本均未被删除操作改变。");
  expect(errors).toEqual([]);
  // Finish encoding in the test timeout, including on a busy machine recording several suites.
  const video = page.video();
  await page.close();
  expect(video).not.toBeNull();
  await video!.path();
});
