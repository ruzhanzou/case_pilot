import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";

test.skip(process.env.CASEPILOT_CONTEXT_LIVE !== "1", "Requires isolated Codex App Server with a real model and no knowledge MCP");
test.use({ video: "off", trace: "off", viewport: { width: 1440, height: 900 } });

async function openLiveContext(page: import("@playwright/test").Page, name: string) {
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const create = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const user = await create("/auth/register", {
    email: "review-" + crypto.randomUUID() + "@casepilot.test", password: "CasePilot123!", display_name: "QA",
  });
  const collection = await create("/spaces/" + user.spaces[0].id + "/collections", { name });
  const thread = await create("/conversations", { collection_id: collection.id });
  const state = async () => (await page.request.get(api + "/conversations/" + thread.id)).json();
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench/conversations/" + thread.id);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const chat = page.locator(".principle-chat");
  const input = chat.locator(".principle-composer textarea");
  const toggle = chat.getByRole("switch", { name: "先梳理需求" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const model = await chat.getByLabel("生成模型").locator("option:checked").innerText();
  const pack = page.getByRole("region", { name: "Context Pack", exact: true });
  return { api, collection, state, chat, input, toggle, model, pack };
}

test("ASR final transcript keeps the sample, comparison and pass rule distinct", async ({page}, info) => {
  test.setTimeout(240_000);
  const { input, toggle, pack, state } = await openLiveContext(page, "Windows 离线转录");
  await toggle.click();
  await expect(pack).toContainText("0 / 15");
  await input.fill("Windows 离线 ASR，提交一段单人普通话录音，只核对最终转录文本。" +
    "以人工逐字稿为基准，两边去掉标点后逐字一致即通过。排除中间文本、语义和时延。");
  const response = page.waitForResponse(r => r.url().endsWith("/messages") &&
    r.request().method() === "POST", {timeout: 180_000});
  await input.press("Enter");
  const turn = await (await response).json();
  expect(turn.action.status).toBe("ready");
  await expect(pack).toContainText("1 / 15");
  await expect(pack).toContainText("追问轮次 0 / 3");
  for (const field of [/^输入 · M\d+$/, /^产物 · M\d+$/, /^验收对照 · M\d+$/, /^观察项$/, /^通过标准$/]) {
    await expect(pack.getByText(field)).toBeVisible();
  }
  const saved = await state();
  const review = saved.context.context_pack.review;
  expect(review.question).toBe("");
  expect(review.targets).toHaveLength(1);
  expect(review.rules).toHaveLength(1);
  const [rule] = review.rules;
  expect(review.verified_rule_ids).toEqual([rule.id]);
  expect(rule.target_id).toBe(review.targets[0].id);
  expect(review.targets[0].materials).toEqual(expect.arrayContaining([
    expect.objectContaining({id: rule.input_ids[0], role: "input", text: expect.stringContaining("录音"), source: "goal"}),
    expect.objectContaining({id: rule.output_id, role: "output", text: expect.stringMatching(/最终|终稿/), source: "goal"}),
    expect.objectContaining({id: rule.reference_ids[0], role: "reference", text: expect.stringContaining("逐字稿"), source: "goal"}),
  ]));
  expect(rule.criterion.source).toBe("goal");
  expect(rule.criterion.text).toContain("标点");
  expect(rule.criterion.text).toContain("逐字");
  expect(saved.candidates).toHaveLength(0);
  expect(saved.context.designs).toHaveLength(0);
  await page.screenshot({ animations: "disabled", path: info.outputPath("asr-context.png") });
});

for (const scenario of ["VoiceAI", "clarify", "direct"]) {
  const voice = scenario === "VoiceAI";
  const build = scenario !== "direct";
  const title = voice ? "VoiceAI interruption stays on Android through design and case review" :
    build ? "clarify one missing business rule before generating" : "generate directly with Context off";
  test(title, async ({ page }, info) => {
    test.setTimeout(360_000);
    const { api, collection, state, chat, input, toggle, model, pack } =
      await openLiveContext(page, voice ? "VoiceAI 语音插话" : "单据复签");
    const rule = voice ? "立即停止原播报，执行新指令开始播放音乐。只验证这两个结果，不测其他条件。" :
      "当前状态为待复签时，点击复签后状态变为已复签，刷新详情仍显示已复签。仅测试这条成功路径，不涉及其他功能。";
    const prompt = voice ? "仅生成一条 Android 语音助手插话用例。正在播报天气时，用户对麦克风说「打开音乐」。需核实原播报处理和新指令结果。" :
      "为单据复签功能生成一条测试用例。登录后的审核员打开单据详情并点击复签。";
    const turns: object[] = [];
    const submit = async (click: () => Promise<unknown>, action: string) => {
      const sent = page.waitForResponse(r => r.url().endsWith("/messages") && r.request().method() === "POST", { timeout: 180_000 });
      await click();
      const response = await sent;
      expect(response.ok(), String(response.status())).toBeTruthy();
      const body = response.request().postDataJSON();
      const turn = await response.json();
      const agent = turn.assistant_message?.metadata?.workbench_agent;
      const tools = agent?.events?.filter((row: {type: string}) => row.type === "tool_completed")
        .map((row: {tool: string}) => row.tool);
      const receipt = {
        input: body.content, action: body.workbench_action, version: body.context_pack_version,
        result: turn.action.type, status: turn.action.status, output: turn.assistant_message?.content,
        tools, completion: agent?.completion?.completion_code,
        skills: agent?.events?.map((row: {skill_id?: string}) => row.skill_id).filter(Boolean),
      };
      turns.push(receipt);
      writeFileSync(info.outputPath("turns.json"), JSON.stringify({ model, turns }, null, 2));
      expect(body.workbench_action).toBe(action);
      if (action === "build_context") expect(receipt.skills).toContain("context-builder");
      expect(turn.action.type, receipt.output).toBe(action === "build_context" ? "context_pack" : "test_design");
      if (action === "generate") {
        expect(body.context_pack_version).toBe(build ? 2 : undefined);
        expect(receipt.skills).not.toContain("context-builder");
      }
      return turn;
    };
    if (build) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await input.fill(voice ? prompt : prompt + "可复签条件与复签后的单据状态使用本产品特有的复签规则。");
      const question = await submit(() => input.press("Enter"), "build_context");
      expect(question.action.status).toBe("waiting");
      await expect(pack).toContainText("待补充");
      await expect(pack).toContainText("追问轮次 1 / 3");
      const group = (await state()).context.context_pack.review.questions;
      expect(group.length).toBeGreaterThan(0);
      expect(group.length).toBeLessThanOrEqual(3);
      if (voice) {
        await expect(pack).toContainText("1 / 15");
        await expect(chat.getByRole("button", {name: /^(整组)?暂不确定$/})).toBeVisible();
      }
      await page.screenshot({ animations: "disabled", path: info.outputPath("clarify.png") });
      await input.fill(rule);
      const ready = await submit(() => input.press("Enter"), "build_context");
      expect(ready.action.status).toBe("ready");
      await expect(pack).toContainText("v2 · 待核对");
      const preview = await state();
      expect(preview.context.context_pack.user_rounds).toBe(1);
      expect(preview.context.context_pack.review.verified_rule_ids.length).toBeGreaterThan(0);
      expect(preview.context.context_pack.review.test_points).toBeUndefined();
      expect(preview.candidates).toHaveLength(0);
      expect(preview.context.designs).toHaveLength(0);
      if (voice) {
        const context = preview.context.context_pack;
        expect(context.depth).toBe("standard");
        expect(context.rounds).toBe(2);
        const platforms = context.review.details.filter((d: {field: string}) => d.field === "platform");
        expect(platforms.map((d: {text: string}) => d.text)).toEqual(["Android"]);
      }
      await page.screenshot({ animations: "disabled", path: info.outputPath("context.png") });
      await submit(() => pack.getByRole("button", { name: "确认需求并生成测试点" }).click(), "generate");
    } else {
      await input.fill(prompt + rule);
      await chat.getByRole("button", { name: "工具", exact: true }).click();
      const workflow = page.getByRole("region", { name: "用例操作" });
      await workflow.getByRole("button", { name: "生成与找用例" }).click();
      await submit(() => workflow.getByRole("button", { name: "需求生成", exact: true }).click(), "generate");
    }
    await expect(page.getByRole("button", { name: "测试设计", exact: true })).toHaveAttribute("aria-pressed", "true");
    const designed = await state();
    expect(designed.candidates).toHaveLength(0);
    if (voice) expect(designed.context.designs[0].points[0].platform).toBe("Android");
    await page.getByRole("button", { name: /^生成候选用例/ }).click();
    const rows = page.locator(".task-result-cases summary[data-review-item]");
    await expect(rows).toHaveCount(1);
    const saved = await state();
    const candidate = saved.candidates[0].snapshot;
    if (build) {
      const point = designed.context.designs[0].points[0];
      expect(point.rule_ids.length).toBeGreaterThan(0);
      expect(saved.context.context_pack.review.verified_rule_ids).toEqual(expect.arrayContaining(point.rule_ids));
      expect(candidate.rule_ids).toEqual(expect.arrayContaining(point.rule_ids));
    }
    const official = await page.request.get(api + "/collections/" + collection.id + "/test-cases");
    const cases = await official.json();
    writeFileSync(info.outputPath("evidence.json"), JSON.stringify({
      model, turns, review: saved.context.context_pack?.review, title: candidate.title,
      steps: candidate.steps, usedVersion: candidate.context_pack_version, formalCases: cases.length,
    }, null, 2));
    expect(candidate.context_pack_version).toBe(build ? 2 : undefined);
    expect(JSON.stringify(candidate.steps)).toContain(voice ? "音乐" : "已复签");
    if (voice) expect(JSON.stringify(candidate.steps)).not.toMatch(/Windows|Linux/);
    expect(cases).toHaveLength(0);
    await expect(rows.first()).toContainText(candidate.title);
    await page.screenshot({ animations: "disabled", path: info.outputPath(build ? "result.png" : "direct.png") });
  });
}

test("confirm only the independent rule while another verdict is still open", async ({page}, info) => {
  test.setTimeout(360_000);
  const { input, toggle, pack, state } = await openLiveContext(page, "说话人归属");
  await toggle.click();
  await input.fill("导入双人访谈录音，核对最终转写稿中每句的说话人编号。编号已对齐。" +
    "轮流发言的每句编号必须与人工标注一致。重叠发言也要单独验证，但采用本产品特有的判定规则。");
  const response = () => page.waitForResponse(r => r.url().endsWith("/messages") &&
    r.request().method() === "POST", {timeout: 180_000});
  const first = response();
  await input.press("Enter");
  expect((await (await first).json()).action.status).toBe("waiting");
  const review = (await state()).context.context_pack.review;
  expect(review.verified_rule_ids).toHaveLength(1);
  expect(review.rules.length).toBeGreaterThan(1);
  const confirm = pack.getByRole("button", {name: "仅设计已明确范围", exact: true});
  await expect(confirm).toBeEnabled();
  await page.screenshot({animations: "disabled", path: info.outputPath("partial.png")});
  const submitted = response();
  await confirm.click();
  const turn = await submitted;
  expect(turn.request().postDataJSON()).toMatchObject({
    workbench_action: "generate", context_pack_version: 1, context_confirm_partial: true,
  });
  expect((await turn.json()).action.type).toBe("test_design");
  const saved = await state();
  expect(saved.context.context_pack).toMatchObject({
    partial: true, status: "ready", user_rounds: 1, published: true, answers: [],
  });
  expect(saved.context.context_pack.review.gaps.length).toBeGreaterThan(0);
  const points = saved.context.designs[0].points;
  expect(points.length).toBeGreaterThan(0);
  for (const point of points) expect(point.rule_ids).toEqual(review.verified_rule_ids);
  expect(saved.candidates).toHaveLength(0);
  writeFileSync(info.outputPath("partial.json"), JSON.stringify({review, points}, null, 2));
});
