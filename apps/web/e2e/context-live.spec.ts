import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";

test.skip(process.env.CASEPILOT_CONTEXT_LIVE !== "1", "Requires isolated Codex App Server with a real model and no knowledge MCP");
test.use({ video: "off", trace: "off", viewport: { width: 1440, height: 900 } });

for (const build of [true, false]) {
  test(build ? "clarify one missing business rule before generating" : "generate directly with Context off", async ({ page }, info) => {
    test.setTimeout(360_000);
    const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
    const create = async (path: string, data: object) => {
      const response = await page.request.post(api + path, { data });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    const user = await create("/auth/register", {
      email: "review-" + crypto.randomUUID() + "@casepilot.test", password: "CasePilot123!", display_name: "QA",
    });
    const collection = await create("/spaces/" + user.spaces[0].id + "/collections", { name: "单据复签" });
    const thread = await create("/conversations", { collection_id: collection.id });
    const state = async () => (await page.request.get(api + "/conversations/" + thread.id)).json();
    await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
    await page.goto("/workbench/conversations/" + thread.id);
    const chat = page.locator(".principle-chat");
    const input = chat.locator(".principle-composer textarea");
    const toggle = chat.getByRole("switch", { name: "Context Build" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const model = await chat.getByLabel("生成模型").locator("option:checked").innerText();
    const pack = page.getByRole("region", { name: "Context Pack", exact: true });
    const rule = "当前状态为待复签时，点击复签后状态变为已复签，刷新详情仍显示已复签。仅测试这条成功路径，不涉及其他功能。";
    const prompt = "为单据复签功能生成一条测试用例。登录后的审核员打开单据详情并点击复签。";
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
      expect(turn.action.type, receipt.output).toBe(action === "build_context" ? "context_pack" : "generation");
      if (action === "generate") {
        expect(body.context_pack_version).toBe(build ? 2 : undefined);
        expect(receipt.skills).not.toContain("context-builder");
      }
      return turn;
    };
    if (build) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await input.fill(prompt + "可复签条件与复签后的单据状态使用本产品特有的复签规则。");
      const question = await submit(() => input.press("Enter"), "build_context");
      expect(question.action.status).toBe("waiting");
      await expect(pack).toContainText("待补充");
      await expect(input).toBeFocused();
      await page.screenshot({ animations: "disabled", path: info.outputPath("clarify.png") });
      await input.fill(rule);
      const ready = await submit(() => input.press("Enter"), "build_context");
      expect(ready.action.status).toBe("ready");
      await expect(pack).toContainText("v2 · 待核对");
      const preview = await state();
      expect(preview.context.context_pack.review.test_points).toBeUndefined();
      expect(preview.candidates).toHaveLength(0);
      await page.screenshot({ animations: "disabled", path: info.outputPath("context.png") });
      await submit(() => pack.getByRole("button", { name: "按 Context 生成" }).click(), "generate");
    } else {
      await input.fill(prompt + rule);
      await chat.getByRole("button", { name: "工具", exact: true }).click();
      const workflow = page.getByRole("region", { name: "用例操作" });
      await submit(() => workflow.getByRole("button", { name: "需求生成" }).click(), "generate");
    }
    const rows = page.locator(".principle-case-row");
    await expect(rows).toHaveCount(1);
    const saved = await state();
    const candidate = saved.candidates[0].snapshot;
    const official = await page.request.get(api + "/collections/" + collection.id + "/test-cases");
    const cases = await official.json();
    writeFileSync(info.outputPath("evidence.json"), JSON.stringify({
      model, turns, review: saved.context.context_pack?.review, title: candidate.title,
      steps: candidate.steps, usedVersion: candidate.context_pack_version, formalCases: cases.length,
    }, null, 2));
    expect(candidate.context_pack_version).toBe(build ? 2 : undefined);
    expect(JSON.stringify(candidate.steps)).toContain("已复签");
    expect(cases).toHaveLength(0);
    await rows.first().locator("button").first().click();
    await expect(page.locator(".principle-inspector")).toContainText("已复签");
    await page.screenshot({ animations: "disabled", path: info.outputPath(build ? "result.png" : "direct.png") });
  });
}
