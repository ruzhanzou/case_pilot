import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) test(`tools preserve the conversation layout and stream task steps at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  // Keep the stream open and deliver individual updates while the POST is pending.
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      private forward = (event: Event) => {
        this.dispatchEvent(new MessageEvent("workbench.activity", { data: JSON.stringify((event as CustomEvent).detail) }));
      };
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).includes("/agent-runs/")) window.addEventListener("test-agent-step", this.forward);
      }
      close() {
        window.removeEventListener("test-agent-step", this.forward);
        super.close();
      }
    };
  });
  let sequence = 0;
  const step = (type: string, tool?: string, extra: Record<string, unknown> = {}) =>
    page.evaluate(detail => { window.dispatchEvent(new CustomEvent("test-agent-step", { detail })); }, { ...extra, sequence: ++sequence, type, tool });
  const collection = { id: "alpha", space_id: "space", name: "登录与注册", lifecycle_status: "empty", case_count: 0, mind_map_notes: [] };
  const message = (id: string, role: string, content: string, metadata = {}, status = "completed") => ({
    id, role, content, metadata, status, intent: "UNRESOLVED", created_at: "2026-12-16T02:39:50Z",
    related_job_id: null, target_case_ids: [], citations: [],
  });
  const workspace = {
    id: "workspace", space_id: "space", collection_id: "alpha", status: "active", title: collection.name,
    context: { phase: "idle", chat_width: 360, context_build_enabled: false },
    messages: Array.from({ length: 12 }, (_, i) => message(String(i), i % 2 ? "assistant" : "user", `历史对话 ${i}`)),
    test_briefs: [], candidates: [], workflow_runs: [], operation_history: [], operation_plan: null,
  };
  const failure = message("failed", "assistant", "模型服务暂时不可用，请稍后重试。", {
    workbench_agent: {
      run_id: "run", status: "failed", events: [], receipts: [],
      business_outcome: { activity: "not_executed", run_id: "run", receipt_ids: [], authority: "server_tool_records", plan_coverage: "not_planned" },
      answer_sections: { version: 1, authority: "server_tool_records", run_id: "run", information_authority: "unverified_dialogue", actions: [], read_results: [] },
    },
  }, "failed");
  const calls = [
    { sequence: 1, type: "tool_started", tool: "load_workbench_skill", skill_id: "inspect_reuse" },
    { sequence: 2, type: "tool_completed", tool: "load_workbench_skill" },
    { sequence: 3, type: "tool_started", tool: "search_internal_knowledge" },
    { sequence: 4, type: "tool_completed", tool: "search_internal_knowledge" },
    { sequence: 5, type: "tool_started", tool: "query_assets" },
    { sequence: 6, type: "tool_completed", tool: "query_assets", returned_count: 2, has_more: true },
  ].map(event => ({ ...event, arguments: { input: "PRIVATE_TOOL_ARGUMENTS" }, text: "PRIVATE_MODEL_TEXT" }));
  workspace.messages.push(message("answer", "assistant", "可以从正常流程和异常场景入手。", {
    workbench_agent: {
      run_id: "answer", status: "completed", elapsed_ms: 65820, receipts: [],
      events: [
        { sequence: 1, type: "run_started" },
        { sequence: 2, type: "model_started", text: "PRIVATE_MODEL_TEXT" },
        { sequence: 3, type: "run_completed" },
      ],
    },
  }), message("saved", "assistant", "找到了两条可复用用例。", {
    workbench_agent: { run_id: "prior", status: "completed", events: calls, receipts: [] },
  }), failure);
  const submissions: unknown[] = [];
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA", spaces: [{ id: "space", name: "测试空间", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { workbench_agent_enabled: true, models: [{ id: "auto", label: "Codex · Auto", provider: "Codex App Server" }], default_model_id: "auto" };
    else if (path.endsWith("/collections")) data = [collection];
    else if (path.endsWith("/collections/alpha")) data = collection;
    else if (path.endsWith("/events")) {
      await held;
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    } else if (path.endsWith("/messages") && route.request().method() === "POST") {
      submissions.push(route.request().postDataJSON());
      await held;
      data = { conversation_id: "workspace", assistant_message: failure, action: { type: "workbench_agent", status: "failed" } };
    } else if (path.includes("/conversations/") || path.includes("/workspaces/") || path.endsWith("/workspace")) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/conversations/workspace");
  const messages = page.locator(".principle-messages");
  const flow = page.getByRole("region", { name: "用例操作" });
  const composer = page.locator(".principle-composer");
  const tools = composer.getByRole("button", { name: "工具", exact: true });
  await expect(tools).toBeVisible();
  await expect(page.getByRole("button", { name: /^(用例工作流|打开工作流)$/ })).toHaveCount(0);
  await expect(messages.getByRole("switch", { name: /Context Build/ })).toBeVisible();
  await expect(flow).toBeHidden();
  await expect(messages.getByText("任务已停止 · 未执行业务操作")).toBeVisible();
  await expect(messages.getByText("执行证据 · 0")).toHaveCount(0);
  const answer = messages.locator("#case-message-answer details.workbench-agent-activity");
  await expect(answer).toHaveJSProperty("open", false);
  await expect(answer.locator(":scope > summary")).toContainText(/处理过程.*1 分 5 秒/);
  await answer.locator(":scope > summary").click();
  await expect(answer).toContainText("模型处理 1 轮", { useInnerText: true });
  await expect(answer.locator(".agent-call")).toHaveCount(0);
  await expect(answer).not.toContainText("PRIVATE_");
  await answer.locator(":scope > summary").click();
  const saved = messages.locator("#case-message-saved details.workbench-agent-activity");
  await expect(saved).toHaveJSProperty("open", false);
  await expect(saved.locator("summary")).not.toContainText("秒");
  await expect(saved.locator("summary")).toContainText(/Skill 1.*MCP 1.*Tool 1/);
  await saved.locator("summary").click();
  await expect(saved.locator(".agent-call")).toHaveCount(3);
  await expect(saved.locator('[data-kind="Skill"]')).toContainText("inspect_reuse");
  await expect(saved.locator('[data-kind="MCP"]')).toContainText("查询内部知识库");
  await expect(saved.locator('[data-kind="Tool"]')).toContainText("返回 2 条");
  await expect(saved).not.toContainText("PRIVATE_");
  await saved.locator("summary").click();
  await composer.locator("textarea").fill("生成登录和注册测试用例");
  const height = await messages.evaluate(el => el.clientHeight);
  const composerTop = (await composer.boundingBox())!.y;
  await tools.click();
  const count = flow.getByRole("combobox", { name: "本次新增" });
  await count.selectOption("10");
  await expect(flow).toBeInViewport({ ratio: 0.95 });
  expect(await messages.evaluate(el => el.clientHeight)).toBe(height);
  expect((await composer.boundingBox())!.y).toBe(composerTop);
  expect(await messages.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(flow).toBeHidden();
  await expect(messages).toContainText("下次生成 · 新增 10 条候选");
  await messages.evaluate(el => { el.scrollTop = 0; });
  await tools.click();
  await expect(flow).toBeInViewport({ ratio: 0.95 });
  await expect(count).toHaveValue("10");
  try {
    await flow.getByRole("button", { name: "需求生成" }).click();
    const live = messages.getByRole("region", { name: "Agent 实时进度" });
    await expect(live).toBeVisible();
    const process = live.locator("details.agent-process");
    const summary = process.locator(":scope > summary");
    await expect(process).toHaveJSProperty("open", true);
    await step("run_started");
    await step("model_started", undefined, { text: "PRIVATE_MODEL_TEXT" });
    await expect(summary).toContainText("正在思考");
    await expect(summary).toContainText(/已用\s*[1-9]\d*\s*秒/);
    await expect(process.locator(".agent-model-step")).toContainText("正在分析你的请求");
    await step("reasoning_delta", undefined, { delta: "PRIVATE_REASONING" });
    await expect(live).not.toContainText("PRIVATE_");
    const stop = live.getByRole("button", { name: "停止 Agent 任务" });
    await expect(stop).toBeEnabled();
    expect(Math.abs((await stop.boundingBox())!.y - (await summary.boundingBox())!.y)).toBeLessThan(4);
    await summary.click();
    await expect(process).toHaveJSProperty("open", false);
    await step("tool_completed", "outline_work", { plan: ["search", "generate", "review"] });
    await step("tool_started", "search_case_assets");
    await expect(live.locator('[data-state="running"]')).toContainText("检索用例资产");
    await expect(process).toHaveJSProperty("open", false);
    await expect(process.locator(".agent-plan")).toBeHidden();
    await summary.click();
    await expect(process.locator(".agent-plan")).toBeVisible();
    await expect(process.locator(".agent-plan li")).toHaveText(["查找用例", "生成候选", "审阅"]);
    await step("tool_completed", "search_case_assets");
    await step("model_started");
    await expect(process.locator(".agent-model-step")).toContainText("正在分析已返回的结果 · 第 2 轮");
    await step("tool_started", "generate_case_drafts");
    await expect(live.locator(".agent-call")).toHaveCount(2);
    await expect(live.locator('[data-state="done"]')).toContainText("检索用例资产");
    await expect(live.locator('[data-state="running"]')).toContainText("生成待审用例");
    await expect(summary).toContainText("正在生成待审用例");
    await expect(live).toBeInViewport({ ratio: 0.95 });
    await expect(flow).toBeHidden();
    expect(submissions).toMatchObject([{ workbench_action: "generate", requested_case_count: 10 }]);
    await page.screenshot({ path: info.outputPath("workflow-progress.png"), animations: "disabled" });
    await messages.evaluate(el => { el.scrollTop = 0; });
    await expect(live).not.toBeInViewport();
    await step("tool_completed", "generate_case_drafts");
    await step("tool_started", "revise_case_drafts");
    await expect(live.locator('[data-state="running"]')).toContainText("更新候选版本");
    await expect(live).not.toBeInViewport();
    await step("tool_completed", "revise_case_drafts");
    for (const event of calls.slice(0, 4)) {
      await step(event.type, event.tool, event);
    }
    await expect(live.locator('[data-kind="Skill"]')).toContainText("inspect_reuse");
    await expect(live.locator('[data-kind="MCP"]')).toContainText("已返回");
    await expect(live).not.toContainText("PRIVATE_");
    await expect(live).not.toBeInViewport();
    expect(await messages.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await step("run_failed");
    await expect(process).toHaveJSProperty("open", false);
    await expect(summary).toContainText("任务未完成");
    await expect(summary.getByRole("timer")).toHaveCount(0);
    await expect(stop).toHaveCount(0);
  } finally { finish(); }
  await expect(flow).toBeHidden();
  await tools.click();
  await expect(count).toHaveValue("10");
});
