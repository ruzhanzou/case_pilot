import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) test(`workflow scrolls with messages and streams task steps at ${width}px`, async ({ page }, info) => {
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
  const step = (sequence: number, type: string, tool: string, plan?: string[]) =>
    page.evaluate(detail => { window.dispatchEvent(new CustomEvent("test-agent-step", { detail })); }, { sequence, type, tool, plan });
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
  workspace.messages.push(failure);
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
  const flow = messages.getByRole("region", { name: "用例工作流" });
  const composer = page.locator(".principle-composer");
  await expect(flow).toBeInViewport();
  await expect(messages.getByText("任务已停止 · 未执行业务操作")).toBeVisible();
  await expect(messages.getByText("执行证据 · 0")).toHaveCount(0);
  const height = await messages.evaluate(el => el.clientHeight);
  const composerTop = (await composer.boundingBox())!.y;
  await flow.getByRole("button", { name: "用例工作流" }).click();
  const count = flow.getByRole("combobox", { name: "本次新增" });
  await count.selectOption("10");
  await expect(flow).toBeInViewport({ ratio: 0.95 });
  expect(await messages.evaluate(el => el.clientHeight)).toBe(height);
  expect((await composer.boundingBox())!.y).toBe(composerTop);
  expect(await messages.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await messages.evaluate(el => { el.scrollTop = 0; });
  await expect(flow).not.toBeInViewport();
  await composer.getByRole("button", { name: "打开工作流" }).click();
  await expect(flow).toBeInViewport({ ratio: 0.95 });
  await expect(count).toHaveValue("10");
  await composer.locator("textarea").fill("生成登录和注册测试用例");
  try {
    await flow.getByRole("button", { name: "需求生成" }).click();
    const live = messages.getByRole("region", { name: "Agent 实时进度" });
    await expect(live).toBeVisible();
    await step(1, "tool_completed", "outline_work", ["search", "generate", "review"]);
    await step(2, "tool_started", "search_case_assets");
    await expect(live.locator('[data-state="running"]')).toContainText("检索用例资产");
    await step(3, "tool_completed", "search_case_assets");
    await step(4, "tool_started", "generate_case_drafts");
    await expect(live.locator(".agent-call")).toHaveCount(2);
    await expect(live.locator('[data-state="done"]')).toContainText("检索用例资产");
    await expect(live.locator('[data-state="running"]')).toContainText("生成待审用例");
    await expect(live).toBeInViewport({ ratio: 0.95 });
    await expect(flow).toBeHidden();
    expect(submissions).toMatchObject([{ workbench_action: "generate", requested_case_count: 10 }]);
    await page.screenshot({ path: info.outputPath("workflow-progress.png"), animations: "disabled" });
    await messages.evaluate(el => { el.scrollTop = 0; });
    await expect(live).not.toBeInViewport();
    await step(5, "tool_completed", "generate_case_drafts");
    await step(6, "tool_started", "revise_case_drafts");
    await expect(live.locator('[data-state="running"]')).toContainText("更新候选版本");
    await expect(live).not.toBeInViewport();
  } finally { finish(); }
  await expect(flow.getByRole("button", { name: "用例工作流" })).toHaveAttribute("aria-expanded", "false");
  await expect(flow).toContainText("新增 10 条候选");
});
