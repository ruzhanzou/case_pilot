import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { writeFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { openCaseView } from "./open-case-view";

const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
const suite = process.env.CASEPILOT_MODULAR_LIVE;
test.use({ actionTimeout: 30_000, trace: "off", video: "off", viewport: { width: 1600, height: 980 } });
test.setTimeout(900_000);

async function setup(page: Page, info: TestInfo, name: string) {
  if (!process.env.CASEPILOT_E2E_BASE_URL || !process.env.CASEPILOT_E2E_API_URL) {
    throw new Error("Set isolated web and API URLs for live regression");
  }
  const post = async (url: string, data: object) => {
    const res = await page.request.post(api + url, { data });
    expect(res.ok(), url + " " + res.status()).toBeTruthy();
    return res.json();
  };
  const get = async (url: string) => {
    const res = await page.request.get(api + url);
    expect(res.ok(), url + " " + res.status()).toBeTruthy();
    return res.json();
  };
  const user = await post("/auth/register", {
    email: "regression-" + crypto.randomUUID() + "@casepilot.test",
    password: "QA-" + crypto.randomUUID() + "!", display_name: "QA",
  });
  const collection = await post("/spaces/" + user.spaces[0].id + "/collections", { name });
  const { id } = await post("/conversations", { collection_id: collection.id });
  const thread = "/conversations/" + id;
  const official = "/collections/" + collection.id + "/test-cases";
  const state = () => get(thread);
  const cases = () => get(official);
  const events: object[] = [];
  const record = (event: object) => {
    events.push(event);
    writeFileSync(info.outputPath("receipts.json"), JSON.stringify({ id, collection: collection.id, events }, null, 2));
  };
  record({ name });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench" + thread);
  const chat = page.locator(".principle-chat");
  const input = chat.getByRole("textbox", { name: "对话消息", exact: true });
  const tools = chat.getByRole("button", { name: "工具", exact: true });
  const flow = page.getByRole("region", { name: "用例操作" });
  await expect(input).toBeEnabled({ timeout: 60_000 });
  if (suite === "codex") {
    const selected = page.getByLabel("生成模型", { exact: true }).locator("option:checked");
    await expect(selected).toContainText("Codex");
    record({ modelLabel: await selected.innerText() });
  }
  const send = async (suffix: string, click: () => Promise<void>) => {
    const [res] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(suffix), { timeout: 300_000 }),
      click(),
    ]);
    expect(res.ok(), suffix + " " + res.status()).toBeTruthy();
    const body = res.request().postData() ? res.request().postDataJSON() : {};
    const result = await res.json();
    if (suffix === "/messages") {
      const agent = result.assistant_message?.metadata?.workbench_agent;
      record({
        content: body.content, action: body.workbench_action, direct: !!body.direct_generation, model: body.model_id,
        result: result.action, status: agent?.agent_turn_status, error: agent?.error_code,
        receipt: agent?.receipts?.map((r: {tool: string}) => r.tool),
        usage: agent?.completion?.codex_reported_usage,
        events: agent?.events?.map((row: {type: string}) => row.type),
        assistant: result.assistant_message?.content,
      });
      expect(result.conversation_id).toBe(id);
      if (suite === "codex") {
        expect(agent?.agent_turn_status, agent?.error_code).toBe("completed");
        expect(agent.events.some((row: {type: string}) => row.type === "model_started")).toBeTruthy();
        expect(agent.completion?.codex_reported_usage?.totalTokens).toBeGreaterThan(0);
      }
    } else record({ suffix, body });
    return { body, result };
  };
  const turn = (click: () => Promise<void>) => send("/messages", click);
  const adopt = async () => {
    const before = await cases();
    expect(before).toEqual([]);
    const [draft] = (await state()).candidates;
    expect(draft.included).toBe(true);
    await tools.click();
    await flow.getByRole("button", { name: "核对入库" }).click();
    await expect(flow).toContainText(draft.snapshot.title);
    const commit = await send("/candidates/commit", () => flow.getByRole("button", { name: /^确认入库/ }).click());
    expect(commit.body).toMatchObject({ candidate_ids: [draft.id], candidate_versions: { [draft.id]: draft.version } });
    expect(commit.result).toHaveLength(1);
    await expect(input).toBeEnabled();
    await page.reload();
    await expect(input).toBeEnabled();
    const after = await cases();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: commit.result[0].id, title: draft.snapshot.title, steps: draft.snapshot.steps });
    expect((await state()).candidates).toHaveLength(0);
    record({ draft, before, after });
    return after;
  };
  return { post, state, cases, official, input, tools, flow, turn, send, record, adopt };
}

for (const clarify of [false, true]) {
  for (const plan of [false, true]) {
    test(`generation clarify=${clarify} points=${plan}`, async ({ page }, info) => {
      test.skip(suite !== "codex", "Requires a live Codex App Server");
      const { state, cases, input, tools, flow, turn, send, record, adopt } = await setup(page, info, "单据复签");
      const toggle = async (name: string, enabled: boolean) => {
        const control = (name === "先梳理需求" ? page.locator(".principle-chat") : page).getByRole("switch", { name, exact: true });
        await expect(control).toBeEnabled();
        if ((await control.getAttribute("aria-checked")) !== String(enabled)) await control.click();
        await expect(control).toHaveAttribute("aria-checked", String(enabled));
      };
      await toggle("先确认测试点", plan);
      await toggle("先梳理需求", clarify);
      const success = "当前状态为待复签时，审核员点击复签，状态变为已复签，刷新后仍显示已复签。";
      const denied = "当前状态为已归档时，点击复签，提示“已归档不可复签”，状态仍为已归档。";
      const goal = "审核员已登录，在单据详情页点击复签按钮。仅覆盖" +
        (plan ? "待复签和已归档两种初始状态，每种各一条独立用例。" : "待复签状态的一条成功用例。");
      const rule = success + (plan ? denied : "") + "只验证上述行为，排除其他场景。";
      const pack = page.getByRole("region", { name: "Context Pack", exact: true });
      if (clarify) {
        const depth = page.locator(".principle-chat select[aria-label=梳理深度]");
        if (await depth.isVisible()) await depth.selectOption("standard");
        await input.fill(goal + "复签后的状态和操作结果遵循产品专有规则，尚需确认。");
        const question = await turn(() => input.press("Enter"));
        expect(question.body.workbench_action).toBe("build_context");
        expect(question.result.action.status).toBe("waiting");
        await expect(pack).toContainText("待补充");
        const current = await state();
        expect(current.context.context_pack.depth).toBe("standard");
        expect(current.context.context_pack.review.questions.length).toBeGreaterThan(0);
        expect(current.candidates).toHaveLength(0);
        record({ questions: current.context.context_pack.review.questions });
        await input.fill(rule);
        const answer = await turn(() => input.press("Enter"));
        expect(answer.result.action.status).toBe("ready");
        await expect(pack).toContainText("待核对");
        const confirmed = await state();
        expect(confirmed.context.context_pack.user_rounds).toBe(1);
        expect(confirmed.candidates).toHaveLength(0);
        expect(confirmed.context.designs).toHaveLength(0);
      } else {
        await input.fill("请生成测试用例。" + goal + rule);
        await tools.click();
        await flow.getByRole("button", { name: "生成与找用例" }).click();
      }
      const generated = await turn(() => clarify
        ? pack.getByRole("button", { name: plan ? "确认需求并生成测试点" : "确认需求并生成候选", exact: true }).click()
        : flow.getByRole("button", { name: "需求生成", exact: true }).click());
      expect(generated.body.workbench_action).toBe("generate");
      expect(!!generated.body.direct_generation).toBe(!plan);
      expect(generated.body.context_pack_version).toBe(clarify ? 2 : undefined);
      let pointId: string | undefined;
      if (plan) {
        expect(generated.result.action.type).toBe("test_design");
        const design = page.getByRole("region", { name: "设计版本" });
        await expect(design).toBeVisible();
        const designed = await state();
        expect(designed.candidates).toHaveLength(0);
        expect(await cases()).toHaveLength(0);
        const points: {id: string; objective: string}[] = designed.context.designs[0].points;
        record({ points });
        expect(points.length).toBeGreaterThanOrEqual(2);
        const point = points.find(p => /待复签|已复签|成功/.test(p.objective) && !p.objective.includes("归档"));
        expect(point).toBeDefined();
        pointId = point!.id;
        await design.getByRole("button", { name: "取消全选" }).click();
        await design.getByRole("checkbox", { name: pointId, exact: true }).check();
        const selection = await send("/design", () => design.getByRole("button", { name: /^生成候选用例 \(1\)/ }).click());
        expect(selection.body.selected).toEqual([pointId]);
      }
      const row = page.locator(".task-result-cases summary[data-review-item]");
      await expect(row).toHaveCount(1, { timeout: 240_000 });
      const saved = await state();
      expect(saved.candidates).toHaveLength(1);
      const draft = saved.candidates[0].snapshot;
      record({ candidate: draft });
      expect(JSON.stringify(draft.steps)).toContain("已复签");
      expect(JSON.stringify(draft.steps)).not.toContain("已归档");
      if (plan) expect(draft.test_point_ids).toEqual([pointId]);
      if (clarify) expect(draft.context_pack_version).toBe(2);
      await expect(row.first()).toContainText(draft.title);
      await page.screenshot({ path: info.outputPath("candidates.png"), animations: "disabled" });
      await adopt();
    });
  }
}

const first = { action: "打开待复签单据详情", expected: "显示待复签状态" };
const original = { action: "点击复签按钮", expected: "显示已复签状态" };
const edited = { ...original, action: "在详情页底部点击复签按钮" };
const sample = [
  { code: "A01", title: "复签待处理单据", steps: [first, original] },
  { code: "B02", title: "查看已归档单据", steps: [{ action: "打开归档单据详情", expected: "显示已归档状态" }] },
];
const instruction = `仅将第二个操作步骤“${original.action}”修改为“${edited.action}”。` +
  "保持标题、第一个操作步骤、每步预期结果和其余字段逐字不变。不要修改其他用例。";

async function uploadSample(page: Page) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["用例编号", "用例标题", "模块", "操作步骤", "预期结果"],
    ...sample.map(row => [
      row.code, row.title, "单据",
      row.steps.map((step, i) => `${i + 1}. ${step.action}`).join("\n"),
      row.steps.map((step, i) => `${i + 1}. ${step.expected}`).join("\n"),
    ]),
  ]), "Cases");
  const composer = page.locator(".principle-composer");
  const file = composer.locator('input[type="file"]');
  await expect(file).toBeEnabled();
  const [upload] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/attachments")),
    file.setInputFiles({ name: "review.xlsx", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  ]);
  expect(upload.ok()).toBeTruthy();
  const preview = composer.getByRole("button", { name: "预览导入" });
  await expect(preview).toBeEnabled({ timeout: 60_000 });
  await expect(composer).toContainText("首张表识别到 2 条用例");
  return { preview, ids: (await upload.json()).document_ids };
}

test("Excel attachment edits one source row before adoption", async ({ page }, info) => {
  test.skip(suite !== "codex", "Requires a live Codex App Server");
  const { input, state, tools, flow, turn, cases, record, adopt } = await setup(page, info, "候选改写");
  const plan = page.getByRole("switch", { name: "先确认测试点" });
  await expect(plan).toHaveAttribute("aria-checked", "false");
  const { ids } = await uploadSample(page);
  expect(await cases()).toEqual([]);
  await input.fill("直接读取附件 review.xlsx 的 Cases 表，只改写用例编号 A01（复签待处理单据）这一行，生成一条候选。" +
    instruction + "请以 A01 原行作为改写基础，保留来源。排除 B02，不能导入正式集合。");
  await tools.click();
  await flow.getByRole("button", { name: "生成与找用例" }).click();
  await flow.getByLabel("本次新增").selectOption("1");
  const generation = await turn(() => flow.getByRole("button", { name: "Excel 参考生成" }).click());
  expect(generation.body.workbench_action).toBe("reference_excel");
  const row = page.locator(".task-result-cases summary[data-review-item]");
  await expect(row).toHaveCount(1, { timeout: 45_000 });
  const drafts = (await state()).candidates;
  record({ ids, sample, drafts });
  expect(drafts).toHaveLength(1);
  const draft = drafts[0].snapshot;
  expect(draft).toMatchObject({
    excel_action: "modify", title: sample[0].title, steps: [first, edited], excel_reference_id: expect.any(String),
  });
  const sources = draft.source_refs.filter((r: { document_id?: string }) => ids.includes(r.document_id));
  expect(sources).toHaveLength(1);
  expect(sources[0]).toMatchObject({ label: "review.xlsx", locator: expect.stringMatching(/Cases.*行 2 .*A01/) });
  expect(sources[0].excerpt).toContain(original.action);
  expect(sources[0].excerpt).not.toContain("B02");
  await expect(row).toContainText(sample[0].title);
  await page.screenshot({ path: info.outputPath("candidates.png"), animations: "disabled" });
  const [formal] = await adopt();
  expect(formal.steps).toMatchObject([first, edited]);
  expect(formal.source_refs).toEqual(expect.arrayContaining([expect.objectContaining({ locator: sources[0].locator })]));
});

for (const imported of [false, true]) {
  test(imported ? "import Excel then edit a formal case" : "reject then approve a formal case edit", async ({ page }, info) => {
    test.skip(suite !== "ordinary", "Requires the ordinary conversation and live rewrite worker");
    const { input, cases, official, post, state, turn, send, record } = await setup(page, info, imported ? "导入后改写" : "正式改写");
    if (imported) {
      const { preview } = await uploadSample(page);
      await preview.click();
      const dialog = page.getByRole("dialog", { name: "从 Excel 导入用例" });
      for (const row of sample) await expect(dialog.locator("table")).toContainText(row.title);
      expect(await cases()).toEqual([]);
      await dialog.getByRole("button", { name: "导入 2 条用例" }).click();
      await expect(page.locator(".principle-composer")).toContainText("已导入 2 条用例");
    } else {
      for (const { code, title, steps } of sample) {
        await post(official, { case_key: code, title, steps, priority: "P1", module: "单据", preconditions: ["审核员已登录"] });
      }
    }
    const before = await cases();
    const row = (rows: typeof before, index: number) => rows.find((r: {title: string}) => r.title === sample[index].title);
    const a = row(before, 0);
    const b = row(before, 1);
    expect(before).toHaveLength(2);
    expect(a.steps).toMatchObject([first, original]);
    expect(b.title).toBe(sample[1].title);
    record({ before });
    await page.reload();
    await expect(input).toBeEnabled();
    const model = page.getByLabel("生成模型", { exact: true });
    await expect(model).not.toHaveValue("auto");
    record({ model: await model.inputValue() });
    for (const decision of imported ? ["apply"] : ["reject", "apply"]) {
      await openCaseView(page, "list");
      const selected = page.getByRole("checkbox", { name: "加入对话 · " + a.case_key, exact: true });
      await selected.check();
      await expect(page.getByRole("checkbox", { name: "加入对话 · " + b.case_key, exact: true })).not.toBeChecked();
      await input.fill(`请修改选中的正式用例「${a.title}」（${a.case_key}）。${instruction}`);
      await expect(page.locator('.principle-composer button[type="submit"]')).toBeEnabled();
      const proposal = await turn(() => input.press("Enter"));
      expect(proposal.result.intent).toBe("CASE_MODIFY");
      const confirm = page.getByRole("button", { name: "确认修改并生成建议", exact: true });
      await expect(confirm).toBeEnabled({ timeout: 45_000 });
      expect(await cases()).toEqual(before);
      const job = await send("/resume", () => confirm.click());
      expect(job.body.confirm_modification).toBe(true);
      expect(job.result.action.job_id).toBeTruthy();
      const review = page.locator(".collection-changes__review");
      const change = review.locator("summary[data-review-item]");
      await expect(change).toHaveCount(1, { timeout: 360_000 });
      await expect(change).toContainText(a.title);
      await expect(review).not.toContainText(b.title);
      await change.click();
      await expect(review.locator(".collection-changes__before")).toContainText(original.action);
      await expect(review.locator(".collection-changes__after")).toContainText(edited.action);
      const workspace = await state();
      const jobId = job.result.action.job_id;
      const workflow = workspace.workflow_runs.find((run: {job_id: string}) => run.job_id === jobId);
      record({ decision, jobId, review: await review.innerText(), workflow });
      for (const name of ["rewrite.batch", "rewrite.constraints_validated"]) {
        const stage = workflow?.stages.find((item: {stage: string}) => item.stage === name);
        expect(stage).toMatchObject({ status: "completed", model: await model.inputValue() });
        expect(stage.latency_ms).toBeGreaterThan(0);
      }
      expect(await cases()).toEqual(before);
      await page.screenshot({ path: info.outputPath(decision + ".png"), animations: "disabled" });
      await page.keyboard.press("Escape");
      if (decision === "reject") {
        await send("/reject", () => review.getByRole("button", { name: "取消变更" }).click());
        await expect(review.getByRole("button", { name: "取消变更" })).toHaveCount(0);
        await page.reload();
        await expect(input).toBeEnabled();
        expect(await cases()).toEqual(before);
        record({ rejected: await cases() });
      } else {
        await send("/apply", () => review.getByRole("button", { name: /^一键采纳全部待审阅用例/ }).click());
      }
    }
    await page.reload();
    await expect(input).toBeEnabled();
    const after = await cases();
    record({ after });
    expect(after).toHaveLength(2);
    expect(row(after, 1)).toEqual(b);
    const revised = row(after, 0);
    expect(revised).toMatchObject({
      id: a.id, title: a.title, priority: a.priority, module: a.module, preconditions: a.preconditions,
      steps: [first, edited], revision_number: a.revision_number + 1,
    });
    expect(revised.current_revision_id).not.toBe(a.current_revision_id);
    await openCaseView(page, "list");
    await expect(page.locator(".principle-case-row").filter({ hasText: a.title })).toHaveCount(1);
  });
}
