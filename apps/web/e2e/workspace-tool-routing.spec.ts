import { expect, test, type Page } from "@playwright/test";

const question = "查询当前集合里关于预约的用例";
const instruction = "参考 LIB-01 生成拒绝重复预约的用例，保留原用例";

async function mockWorkspace(page: Page) {
  await page.setViewportSize({ width: 1510, height: 920 });
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const collection = { id: "books", space_id: "space", name: "图书借阅", lifecycle_status: "maintenance", case_count: 1, mind_map_notes: [] };
  const source = { id: "one", case_key: "LIB-01", title: "预约可借图书", module: "预约", priority: "P1",
    case_type: "功能", tags: [], source_refs: [], preconditions: [], source: "manual", steps: [{ action: "提交预约", expected: "预约成功" }],
    current_revision_id: "r1", revision_number: 1, collection_ids: [collection.id] };
  const context: Record<string, unknown> = { active_view: "list", phase: "maintenance", context_build_enabled: false };
  const messages: Record<string, unknown>[] = [];
  const candidates: Record<string, unknown>[] = [];
  const workspace = { id: "conversation", space_id: "space", collection_id: collection.id, status: "active",
    context, messages, candidates, workflow_runs: [], test_briefs: [], operation_history: [] };
  const requests: Record<string, unknown>[] = [];
  const match = { ref: "asset:one", version: "r1", title: source.title, case_key: source.case_key, module: source.module, priority: source.priority };
  const writes: string[] = [];
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA", spaces: [{ id: "space", name: "图书馆", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { workbench_agent_enabled: true, models: [
      { id: "auto", label: "Auto", provider: "Codex App Server" }], default_model_id: "auto" };
    else if (path.endsWith("/collections")) data = [collection];
    else if (path.endsWith("/collections/books")) data = collection;
    else if (path.endsWith("/test-cases")) data = [source];
    else if (path.endsWith("/messages") && request.method() === "POST") {
      const body = request.postDataJSON();
      requests.push(body);
      const query = body.content === question;
      const generate = body.content === instruction || body.workbench_action === "generate";
      const user = { id: "user" + requests.length, role: "user", intent: query ? "CASE_QUERY" : "KNOWLEDGE_QA",
        status: "completed", content: body.content, target_case_ids: [], metadata: {}, citations: [] };
      if (!query && !generate) {
        const assistant = { ...user, id: "answer" + requests.length, role: "assistant", content: `答复：${body.content}` };
        messages.push(user, assistant);
        return route.fulfill({ json: { conversation_id: workspace.id, user_message: user, assistant_message: assistant,
          intent: user.intent, action: { type: "workbench_agent" } } });
      }
      const tools = query ? ["load_workbench_skill", "search_internal_knowledge", "query_assets"] : ["query_assets", "generate_case_drafts"];
      const events = tools.flatMap((tool, i) => [
        { type: "tool_started", tool, sequence: 2*i + 1, ...(tool === "load_workbench_skill" ? { skill_id: "inspect_reuse" } : {}) },
        { type: "tool_completed", tool, sequence: 2*i + 2, returned_count: 1 },
      ]);
      const action = query ? { type: "case_query", count: 1 } : { type: "generation", mode: "reference",
        status: "awaiting_review", batch_id: "batch", candidate_ids: ["draft"] };
      const receipt = query ? { result_count: 1, case_query: { collection_id: collection.id,
        matches: [match], partial: false, receipt_ids: ["r"] } } : { codex_work: action };
      const assistant = { ...user, id: "answer" + requests.length, role: "assistant",
        content: query ? "找到 1 条预约用例。" : "已参考 LIB-01 生成一条候选，请在工作区审阅。",
        metadata: { ...receipt, workbench_agent: { run_id: "run" + requests.length, status: "completed", events, receipts: [] } } };
      if (!query) {
        candidates.push({ id: "draft", ref: "codex-batch-1", generation_job_id: "batch", position: 0, version: 1,
          status: "candidate", included: true, snapshot: { ...source, title: "拒绝重复预约", reference_cases: [match],
            steps: [{ action: "再次预约同一本书", expected: "提示已有预约，保留原预约记录" }] } });
        context.phase = "candidate_review";
      }
      messages.push(user, assistant);
      data = { conversation_id: workspace.id, user_message: user, assistant_message: assistant, intent: user.intent, action };
    } else if (path.endsWith("/workspace") || path.endsWith("/conversation")) {
      if (request.method() === "PATCH") Object.assign(context, request.postDataJSON());
      data = workspace;
    } else if (request.method() !== "GET") writes.push(path);
    await route.fulfill({ json: data });
  });
  return { requests, writes, source, workspace };
}

test("ordinary chat routes tool results to query and review, with Context Build off and no published requirements", async ({ page }, info) => {
  const { requests, writes, source } = await mockWorkspace(page);
  await page.goto("/workbench/collections/books");
  const nav = page.locator(".principle-viewbar");
  await expect(nav.getByRole("button")).toHaveText(["测试用例", "测试设计", "用例工作区", "上传文件", "Context"], { useInnerText: true });
  const filters = page.locator(".workbench-case-filter");
  await expect(filters.getByRole("group", { name: "按用例标签筛选" })).toHaveCount(0);
  await expect(filters.getByRole("button", { name: "审阅所选用例" })).toHaveCount(0);
  await expect(filters.getByRole("status")).toHaveCount(0);
  const list = page.getByRole("tab", { name: "用例列表" });
  await expect(list).toHaveAttribute("aria-selected", "true");
  expect((await list.boundingBox())!.y).toBeGreaterThanOrEqual((await nav.boundingBox())!.y + (await nav.boundingBox())!.height);
  await list.press("ArrowDown");
  await expect(page.locator(".principle-inspector")).not.toBeVisible();
  await list.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "用例脑图" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "用例脑图" }).press("Home");
  await expect(list).toHaveAttribute("aria-selected", "true");
  await nav.getByRole("button", { name: "Context", exact: true }).click();
  const pack = page.getByLabel("Context Pack", { exact: true });
  await expect(pack.getByRole("switch", { name: /Context Build/ })).not.toBeChecked();
  await expect(pack).toContainText("共享需求 · 尚未发布");
  await expect(pack).toContainText("新设计仅使用本轮需求");
  await expect(pack).toContainText("0 份长期资料");
  const chat = page.getByRole("textbox", { name: "对话消息" });
  await expect(page.locator(".workbench-composer-hint")).toHaveCount(0);
  await chat.fill(question);
  await chat.press("Enter");
  await expect(page.getByRole("tab", { name: "查询用例" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText(source.title);
  const activity = page.locator(".workbench-activity summary").first();
  await expect(page.locator(".principle-chat .principle-artifact-link")).toHaveCount(1);
  await expect(activity).toContainText("Skill");
  await expect(activity).toContainText("MCP");
  await activity.click();
  await page.screenshot({ path: info.outputPath("query.png"), animations: "disabled" });
  await page.getByRole("region", { name: "查询结果" }).getByText(source.title, { exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("预约成功");
  await page.keyboard.press("Escape");
  await chat.fill(instruction);
  await chat.press("Enter");
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  const batch = page.getByRole("region", { name: "候选结果" });
  await expect(batch).toContainText("拒绝重复预约");
  await expect(batch.locator('summary[data-review-item] [data-case-tag="reuse"]')).toHaveCount(1);
  await expect(page.locator('[data-case-tag="select"]')).toHaveCount(0);
  await batch.getByText("拒绝重复预约", { exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("保留原预约记录");
  await page.screenshot({ path: info.outputPath("reference.png"), animations: "disabled" });
  await page.getByRole("tab", { name: "查询用例" }).click();
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText("预约可借图书");
  expect(requests.map(body => body.content)).toEqual([question, instruction]);
  for (const body of requests) {
    expect(body).not.toHaveProperty("workbench_action");
    expect(body).not.toHaveProperty("intent_override");
  }
  expect(writes).toEqual([]);
});

test("chat respects manual tabs and a closed workspace until a new query result arrives", async ({ page }) => {
  const { source } = await mockWorkspace(page);
  await page.goto("/workbench/conversations/conversation");
  const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
  const send = async (message: string) => {
    await chat.fill(message);
    await chat.press("Enter");
  };
  const query = page.getByRole("tab", { name: "查询用例" });
  const playlists = page.getByRole("tab", { name: "Playlists" });
  const close = page.getByRole("button", { name: "关闭工作区", exact: true });
  const open = page.getByRole("button", { name: "进入工作区", exact: true });
  await send(question);
  await expect(query).toHaveAttribute("aria-selected", "true");
  await playlists.click();
  await send("什么是边界值");
  await expect(page.getByText("答复：什么是边界值", { exact: true })).toBeVisible();
  await expect(playlists).toHaveAttribute("aria-selected", "true");

  await close.click();
  await expect(open).toBeVisible();
  await expect(playlists).toBeHidden();
  await send("什么是等价类");
  await expect(page.getByText("答复：什么是等价类", { exact: true })).toBeVisible();
  await expect(open).toBeVisible();
  await expect(query).toBeHidden();
  await send(question);
  await expect(query).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText(source.title);
  await expect(close).toBeVisible();
  await close.click();
  await open.click();
  await expect(close).toBeVisible();
  await expect(page.getByText("答复：什么是等价类", { exact: true })).toBeVisible();
});

test("a result from the landing conversation opens its own tab despite a saved list view", async ({ page }) => {
  const { workspace, source } = await mockWorkspace(page);
  await page.route("**/api/v1/conversations", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ json: { ...workspace, collection_id: null } });
  });
  await page.goto("/workbench");
  const prompt = page.locator(".new-conversation__composer textarea");
  await prompt.fill(question);
  await prompt.press("Enter");
  await expect(page.getByRole("tab", { name: "查询用例" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText(source.title);
  await expect(page).toHaveURL(/\/workbench\/conversations\/conversation$/);
});

test("the generation shortcut in Tools opens the returned batch for review", async ({ page }) => {
  const { requests } = await mockWorkspace(page);
  await page.goto("/workbench/conversations/conversation");
  await page.getByRole("button", { name: "关闭工作区" }).click();
  await page.getByRole("textbox", { name: "对话消息", exact: true }).fill(instruction);
  await page.getByRole("button", { name: "工具", exact: true }).click();
  const flow = page.getByRole("region", { name: "用例操作" });
  await flow.getByRole("button", { name: "需求生成", exact: true }).click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "候选结果" })).toContainText("拒绝重复预约");
  expect(requests).toMatchObject([{ workbench_action: "generate" }]);
});

test("closing during a query keeps the reply in chat until its result link is clicked", async ({ page }) => {
  await mockWorkspace(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/conversations/conversation/messages", async route => {
    await held;
    await route.fallback();
  });
  await page.goto("/workbench/conversations/conversation");
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  await prompt.fill(question);
  const sending = page.waitForRequest("**/conversations/conversation/messages");
  try {
    await prompt.press("Enter");
    await sending;
    await page.getByRole("button", { name: "关闭工作区" }).click();
  } finally { release(); }
  const link = page.getByRole("button", { name: "查看查询结果" });
  await expect(link).toBeVisible();
  await expect(page.locator(".principle-canvas")).toBeHidden();
  await link.click();
  await expect(page.getByRole("tab", { name: "查询用例" })).toHaveAttribute("aria-selected", "true");
});
