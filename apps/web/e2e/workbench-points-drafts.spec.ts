import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { ConversationDto } from "../lib/casepilot-api";
import { openCaseView } from "./open-case-view";

const size = { width: 1600, height: 1000 };
const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
const mode = process.env.CASEPILOT_POINTS_DRAFTS;
test.use({ viewport: size, video: { mode: "on", size }, trace: "off", actionTimeout: 15_000 });

async function begin(page: Page, info: TestInfo) {
  const started = Date.now();
  const steps: object[] = [];
  const save = (file: string, value: unknown) => writeFileSync(info.outputPath(file + ".json"), JSON.stringify(value, null, 2));
  const show = async (label: string, pause = 2200) => {
    // Let the viewer read the current result. Assertions, not these holds, gate the next step.
    await page.waitForTimeout(400);
    const image = String(steps.length + 1).padStart(2, "0") + ".png";
    const at = (Date.now() - started) / 1000;
    await page.screenshot({ path: info.outputPath(image), animations: "disabled" });
    steps.push({ at, label, image });
    save("stages", steps);
    console.log(image, at, label);
    await page.waitForTimeout(pause);
  };
  const post = async (path: string, data: object) => {
    const res = await page.request.post(api + path, { data });
    expect(res.ok(), path + " " + res.status()).toBeTruthy();
    return res.json();
  };
  const get = async (path: string) => {
    const res = await page.request.get(api + path);
    expect(res.ok(), path + " " + res.status()).toBeTruthy();
    return res.json();
  };
  const user = await post("/auth/register", {
    email: crypto.randomUUID() + "@casepilot.test", password: crypto.randomUUID() + "Aa1!", display_name: "验收",
  });
  const read = (id: string): Promise<ConversationDto> => get("/conversations/" + id);
  const verifyPrivate = async (id: string) => {
    const state = await read(id);
    expect(await get("/collections/" + state.collection_id + "/test-cases")).toEqual([]);
    return state;
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  return { show, save, read, post, get, verifyPrivate, spaceId: user.spaces[0].id };
}

async function finish(page: Page) {
  const video = page.video();
  await page.close();
  await video?.path();
}

test("规划先生成可审阅的测试点，确认后才生成关联草稿", async ({ page }, info) => {
  const hundred = mode === "hundred";
  const count = hundred ? 100 : 8;
  const collectionName = hundred ? "图书馆预约系统" : "实时语音通话";
  test.skip(!hundred && mode !== "plan", "Requires an isolated stack with the voice or library planning provider");
  test.setTimeout(240_000);
  const { show, save, get, verifyPrivate } = await begin(page, info);
  await page.goto("/workbench");
  const prompt = page.getByLabel("写给 CasePilot");
  await expect(prompt).toBeVisible();
  const history = page.getByRole("button", { name: "关闭历史对话" }).last();
  if (await history.isVisible()) await history.click();
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  await prompt.fill(hundred ? "请为图书馆预约系统生成100条测试用例，覆盖图书检索、馆藏详情、提交预约、候补排队、取书安排、取消预约、消息提醒、个人预约、借阅资格、馆员管理 10 个模块。每个模块 10 条，先生成100个测试点，确认后再为每个测试点生成一条草稿。" : "为豆包 App 实时语音通话生成测试用例。先生成测试点供我审阅，确认后再生成候选草稿。覆盖麦克风授权、重复呼叫、打断播报、切换耳机、弱网重连、来电中断和结束释放资源。首包音频不超过 800ms，端到端语音响应不超过 1500ms，重连不超过 3 秒。");
  await show("新对话 · 发起测试点规划");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const picker = page.locator(".conversation-collection-picker");
  const clarify = page.getByRole("button", { name: "生成用例", exact: true });
  await expect(picker.or(clarify).first()).toBeVisible();
  if (await clarify.isVisible()) await clarify.click();
  await picker.getByPlaceholder("或输入新集合名称").fill(collectionName);
  await show("确认新建用例集合", 1100);
  await picker.getByRole("button", { name: "确认并进入工作台" }).click();
  await expect(page.locator(".principle-canvas h1")).toContainText(collectionName);
  const path = new URL(page.url()).pathname;
  const id = path.split("/conversations/")[1] || (await get("/collections/" + path.split("/collections/")[1] + "/workspace")).id;
  const confirm = page.getByRole("button", { name: /^(确认规划并生成用例|确认选择并生成候选)$/ });
  await expect(confirm).toBeEnabled({ timeout: 60_000 });
  const state = await verifyPrivate(id);
  const brief = state.test_briefs.at(-1)!;
  const points = brief.content.planning!.test_points;
  save("points", points.map(({ id, title, objective }) => ({ id, title, objective })));
  expect(state.context.phase).toBe("brief_review");
  expect(brief.status).toBe("draft");
  expect(state.candidates).toHaveLength(0);
  expect(points).toHaveLength(count);
  const map = page.getByRole("region", { name: "测试规划脑图" });
  await expect(map).toContainText("尚未生成用例");
  await expect(map).toContainText("待补齐 " + count + " 个测试点");
  await show("测试点规划草稿 · " + count + " 个测试点，0 条候选", 3200);
  const overview = map.locator(".planning-point-coverage");
  await overview.locator("summary").click();
  await expect(overview.getByRole("button")).toHaveCount(count);
  await show("审阅测试点清单 · 尚未生成用例", 3800);
  await overview.locator("summary").click();
  await map.getByLabel("规划展开层级").selectOption("20");
  const point = points[0];
  if (hundred) await map.getByLabel("搜索测试规划").fill(point.title);
  const details = map.getByRole("button", { name: "查看复用依据：" + point.title, exact: true });
  await expect(details).toBeVisible();
  await show(hundred ? "定位首个测试点" : "展开全部测试点", 3000);
  await details.click();
  const side = map.getByLabel("测试点详情", { exact: true });
  await expect(side).toContainText(point.title);
  await expect(side).toContainText("候选用例（0）");
  await show("查看首个测试点及其预期，尚无关联草稿", 3200);
  await side.getByRole("button", { name: "关闭测试点详情" }).click();
  if (hundred) await map.getByRole("button", { name: "返回全局" }).click();
  await confirm.hover();
  await show("审阅完毕 · 确认生成候选用例", 1600);
  const pending = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/test-briefs/confirm"));
  await confirm.click();
  expect((await pending).postDataJSON().version).toBe(brief.version);
  const batch = page.getByRole("region", { name: "候选结果" });
  const titles = batch.locator("summary[data-review-item] .task-candidate-title");
  await expect(titles).toHaveCount(count, { timeout: 90_000 });
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  const current = await verifyPrivate(id);
  expect(current.candidates).toHaveLength(count);
  expect(new Set(current.candidates.map(d => d.snapshot.title)).size).toBe(count);
  expect(new Set(points.map(p => p.id)).size).toBe(count);
  if (hundred) {
    expect(new Set(current.candidates.map(d => d.snapshot.module)).size).toBe(10);
    for (const candidate of current.candidates) {
      const source = points.find(p => p.id === candidate.snapshot.test_point_ids?.[0]);
      expect(candidate.snapshot.title.replace(/^LIB-\d{3} /, "")).toBe(source?.title);
    }
  }
  expect(current.candidates.every(d => d.snapshot.test_point_ids?.length === 1)).toBe(true);
  expect(current.candidates.flatMap(d => d.snapshot.test_point_ids ?? []).sort()).toEqual(points.map(p => p.id).sort());
  expect(current.candidates.every(d => d.status === "candidate" && d.version === 1)).toBe(true);
  save("drafts", current.candidates.map(d => ({ version: d.version, title: d.snapshot.title,
    points: d.snapshot.test_point_ids, steps: d.snapshot.steps.map(({ action, expected }) => ({ action, expected })) })));
  await show("Draft · 自动进入 " + count + " 条候选用例审阅", 2900);
  const first = current.candidates.find(d => d.snapshot.test_point_ids?.includes(point.id))!;
  await titles.filter({ hasText: first.snapshot.title }).click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await expect(drawer).toContainText(first.snapshot.steps[0].expected);
  await show("查看第一条候选草稿的步骤与预期", 3200);
  await drawer.getByRole("button", { name: "V" + brief.version + " · " + point.title }).click();
  await expect(side).toContainText(point.title);
  await expect(side).toContainText("候选用例（1）");
  await expect(page.getByText(/正在启动 CasePilot/)).toHaveCount(0);
  const linked = side.getByRole("region", { name: "关联候选用例" });
  await expect(linked).toContainText(first.snapshot.title);
  await show("回到原测试点 · 关联候选从 0 变为 1", 3200);
  await linked.getByRole("button").first().click();
  const inspector = page.locator(".principle-inspector");
  await expect(inspector).toContainText(first.snapshot.title);
  await expect(inspector).toContainText(first.snapshot.steps[0].expected);
  await show("由测试点返回同一条 Draft", 1900);
  await page.keyboard.press("Escape");
  await openCaseView(page, "list", "drafts");
  await expect(page.locator(".principle-case-row")).toHaveCount(count);
  if (hundred) {
    const last = page.locator(".principle-case-row").filter({ hasText: "LIB-100 " });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click();
    await expect(inspector).toContainText("LIB-100");
  }
  await show("用例列表 · " + count + " 条均为待采纳草稿", 2400);
  await finish(page);
});

test("Codex 先分析测试点，审阅后再按缺口生成草稿", async ({ page }, info) => {
  test.skip(mode !== "codex", "Requires a live Codex App Server stack");
  test.setTimeout(900_000);
  const { show, save, post, spaceId, verifyPrivate } = await begin(page, info);
  const collection = await post("/spaces/" + spaceId + "/collections", { name: "订单取消" });
  const { id } = await post("/conversations", { collection_id: collection.id });
  await page.goto("/workbench/conversations/" + id);
  const flow = page.getByRole("region", { name: "用例操作" });
  const expand = () => page.getByRole("button", { name: "工具", exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  const send = async (name: RegExp, region = flow) => {
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/conversations/" + id + "/messages"), { timeout: 360_000 });
    await region.getByRole("button", { name }).click();
    expect((await response).ok()).toBe(true);
    return verifyPrivate(id);
  };
  await prompt.fill("订单取消有四条规则：本人能取消未付款订单、已付款不可取消、二次确认点返回保留订单、确认取消后库存只释放一次。请先逐项列出这 4 个中文测试点，与当前空集合比对，供我审阅。先不生成候选。");
  await expand();
  await show("提交需求 · 先分析四个测试点", 3300);
  const state = await send(/^分析覆盖缺口/);
  const plan = page.getByRole("region", { name: "测试点", exact: true });
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await expect(plan.locator('[data-kind="point"]')).toHaveCount(4);
  await show("自动进入测试计划 · 4 个测试点，0 条候选");
  type Report = { id: string; points: { id: string; point: string; status: string }[] };
  const report = (state.context.codex_flows as Record<string, { coverage: Report }>)[collection.id].coverage;
  save("points", report.points);
  expect(state.candidates).toHaveLength(0);
  expect(report.points).toHaveLength(4);
  expect(report.points.every(p => p.status === "missing")).toBe(true);
  await expand();
  if (!await flow.locator("details[open]").isVisible()) await flow.getByRole("button", { name: "查缺口" }).click();
  const points = flow.locator('b[data-status="missing"]');
  await expect(points).toHaveCount(4);
  await points.first().scrollIntoViewIfNeeded();
  await show("审阅四个测试点 · 尚无候选", 3400);
  await points.last().scrollIntoViewIfNeeded();
  await page.keyboard.press("Escape");
  await prompt.fill("确认以上测试点。每个缺口各生成 1 条中文候选，写明操作步骤和预期结果，暂不入库。");
  for (const point of report.points) await expect(plan).toContainText(point.point);
  await plan.getByRole("button", { name: /^确认并生成候选/ }).hover();
  await show("确认测试点 · 每个缺口生成一条 Draft", 3200);
  const current = await send(/^确认并生成候选/, plan);
  const drafts = current.candidates;
  save("drafts", drafts.map(d => ({ title: d.snapshot.title, version: d.version, point: d.snapshot.coverage_point, steps: d.snapshot.steps })));

  expect(drafts).toHaveLength(4);
  expect(drafts.every(d => d.status === "candidate" && d.version === 1)).toBe(true);
  for (const point of report.points) {
    const draft = drafts.find(d => d.snapshot.coverage_point === point.point);
    expect(draft?.snapshot).toMatchObject({ coverage_report_id: report.id, coverage_gap: point.id });
  }
  const titles = page.locator("summary[data-review-item] .task-candidate-title");
  await expect(titles).toHaveCount(4);
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await show("Draft · 自动进入四条候选用例审阅", 3700);
  const first = drafts.find(d => d.snapshot.coverage_point === report.points[0].point)!;
  await titles.filter({ hasText: first.snapshot.title }).click();
  const drawer = page.getByRole("dialog", { name: "用例详情" });
  await expect(drawer).toContainText(first.snapshot.steps[0].expected);
  await expect(drawer).toContainText(report.points[0].point);
  await show("核对候选详情 · 原始测试点、步骤与预期", 4100);
  await page.reload();
  await openCaseView(page, "list", "drafts");
  await expect(page.locator(".principle-case-row")).toHaveCount(4);
  await show("刷新后 · 四条候选仍在，均未入库", 2300);
  await finish(page);
});
