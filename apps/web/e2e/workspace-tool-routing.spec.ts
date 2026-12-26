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
  await expect(nav.getByRole("button")).toHaveText(["测试用例", "测试设计", "用例工作区", "上传文件", "需求梳理"], { useInnerText: true });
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
  await nav.getByRole("button", { name: "需求梳理", exact: true }).click();
  const pack = page.getByLabel("Context Pack", { exact: true });
  await expect(pack.getByRole("switch", { name: "先梳理需求" })).not.toBeChecked();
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
  expect(requests).toMatchObject([{ workbench_action: "generate", direct_generation: true }]);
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

test("failed polish keeps the acknowledged case visible and selected for the next message", async ({ page }) => {
  const { requests, workspace, source } = await mockWorkspace(page);
  await page.route("**/workspaces/conversation/selection", route => {
    workspace.context.workbench_selection = {
      schema_version: 1, version: 1, active_collection_id: "books", changed_by: "user",
      targets: [{ kind: "case", case_ids: ["one"] }],
      items: [{ ref: "asset:one", kind: "asset", version: "r1", case_id: "one", label: source.title }],
    };
    return route.fulfill({ json: workspace });
  });
  await page.route("**/conversations/conversation/messages", route =>
    route.request().postDataJSON().intent_override === "CASE_MODIFY"
      ? route.fulfill({ status: 503, json: { detail: "Please retry" } }) : route.fallback());
  await page.goto("/workbench/conversations/conversation");
  await page.locator(".principle-case-row > button").first().click();
  await page.locator(".principle-inspector").getByRole("button", { name: "AI 润色" }).click();
  await page.locator(".case-polish-submit").click();
  await expect(page.locator(".case-polish-error")).toBeVisible();
  await page.getByRole("button", { name: "关闭 AI 润色" }).click();
  await expect(page.getByRole("region", { name: "对话引用" })).toContainText(source.title);
  await expect(page.locator(".principle-case-row :checked")).toHaveCount(1);
  const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
  await chat.fill(question);
  await chat.press("Enter");
  await expect.poll(() => requests).toMatchObject([{ selection_version: 1, targets: [{ kind: "case", case_ids: ["one"] }] }]);
});

async function mockVersionedDraft(page: Page, text: string) {
  const state = await mockWorkspace(page);
  const { workspace } = state;
  Object.assign(workspace.context, { draft_text: text, draft_revision: 2 });
  await page.route("**/workspaces/conversation", route => {
    const req = route.request();
    if (req.method() !== "PATCH" || !("draft_text" in req.postDataJSON())) return route.fallback();
    const data = req.postDataJSON();
    if (data.draft_base_revision !== workspace.context.draft_revision) {
      return route.fulfill({ status: 409, json: { detail: "workspace_draft_changed" } });
    }
    Object.assign(workspace.context, { draft_text: data.draft_text, draft_revision: data.draft_base_revision + 1 });
    return route.fulfill({ json: workspace });
  });
  return state;
}

test("an accepted message clears its saved draft even when the receipt arrives after leaving", async ({ page }) => {
  const { workspace, requests } = await mockVersionedDraft(page, "已保存待发送");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/conversations/conversation/messages", async route => {
    await held;
    await route.fallback();
  });
  await page.goto("/workbench/conversations/conversation");
  const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
  await expect(chat).toHaveValue("已保存待发送");
  const sending = page.waitForRequest("**/conversations/conversation/messages");
  try {
    await chat.press("Enter");
    await sending;
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    await expect(page.locator(".new-conversation__composer")).toBeVisible();
  } finally { release(); }
  await expect.poll(() => workspace.context.draft_text).toBe("");
  await page.goBack();
  await expect(page.locator(".principle-chat")).toContainText("答复：已保存待发送");
  await expect(chat).toHaveValue("");
  expect(requests).toHaveLength(1);
});

for (const entry of ["message", "shortcut", "discard"]) {
  test(`resolving a restored draft conflict by ${entry} preserves a newer remote draft`, async ({ page }) => {
    const { requests, workspace } = await mockVersionedDraft(page, "另一窗口的新草稿");
    await page.addInitScript(() => sessionStorage.setItem("casepilot.draft.v2:conversation",
      JSON.stringify({ workspaceId: "conversation", text: "本地未保存的文字", base: 1 })));
    await page.goto("/workbench/conversations/conversation");
    const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
    await expect(chat).toHaveValue("本地未保存的文字");
    await page.getByText(/展开核对两份内容/).click();
    await expect(page.locator(".principle-composer details")).toContainText("另一窗口的新草稿");
    if (entry === "discard") {
      await page.getByRole("button", { name: "放弃本地修改并使用此草稿" }).click();
      await expect(chat).toHaveValue("另一窗口的新草稿");
      expect(requests).toEqual([]);
      return;
    }
    if (entry === "message") await chat.press("Enter");
    else {
      await page.getByRole("button", { name: "工具", exact: true }).click();
      await page.getByRole("region", { name: "用例操作" }).getByRole("button", { name: "需求生成", exact: true }).click();
    }
    await expect.poll(() => requests).toMatchObject([{ content: expect.stringContaining("本地未保存的文字") }]);
    await expect(chat).toHaveValue("另一窗口的新草稿");
    expect(workspace.context.draft_text).toBe("另一窗口的新草稿");
  });
}

test("leaving while send waits for a view save keeps the unsent draft without replaying it", async ({ page }) => {
  const { requests } = await mockWorkspace(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/workspaces/conversation", async route => {
    if (route.request().method() === "PATCH" && route.request().postDataJSON().active_view === "files") await held;
    await route.fallback();
  });
  await page.goto("/workbench/conversations/conversation");
  const chat = page.getByRole("textbox", { name: "对话消息", exact: true });
  const saving = page.waitForRequest(req => req.method() === "PATCH" && req.postDataJSON().active_view === "files");
  try {
    await page.locator(".principle-viewbar").getByRole("button", { name: "上传文件", exact: true }).click();
    await saving;
    await chat.fill("尚未提交的需求");
    await chat.press("Enter");
    await expect(chat).toHaveValue("");
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    await expect(page.locator(".new-conversation__composer")).toBeVisible();
  } finally { release(); }
  await page.goBack();
  await expect(chat).toHaveValue("尚未提交的需求");
  expect(requests).toEqual([]);
  await chat.press("Enter");
  await expect(page.locator(".principle-chat")).toContainText("答复：尚未提交的需求");
  await page.reload();
  await expect(chat).toBeEnabled();
  await expect(chat).toHaveValue("");
  expect(requests).toHaveLength(1);
});

function testDesign(version: number) {
  return { version, status: "draft", origin: "generate", covered: 0, total: 1,
    points: [{ id: "TP-01", module: "预约", objective: "预约可借图书", trigger: "提交预约", expected: "预约成功",
      platform: "Web", kind: "功能", risk: "P1", question: "", executable: true, source: "generate",
      version_source: version, status: "missing", candidates: [], formal: [] }] };
}

test("design filters keep counts and draft selection when collapsed, then reset on version change", async ({ page }, info) => {
  const { workspace } = await mockWorkspace(page);
  const design = testDesign(2);
  design.points.push({ ...design.points[0], id: "TP-02", objective: "拒绝重复预约", platform: "Android", risk: "P0" });
  design.total = design.points.length;
  Object.assign(workspace.context, { designs: [{ ...testDesign(1), status: "confirmed" }, design], active_view: "plan" });
  await page.setViewportSize({ width: 1410, height: 680 });
  await page.goto("/workbench/conversations/conversation");
  const area = page.getByRole("region", { name: "设计版本" });
  const toggle = area.getByRole("button", { name: /^筛选/ });
  const platform = area.getByRole("combobox", { name: "平台" });
  const confirm = area.getByRole("button", { name: "生成候选用例 (2)" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(platform).toBeHidden();
  await toggle.click();
  await platform.selectOption("Android");
  await toggle.click();
  await expect(toggle).toHaveText("筛选 (1)");
  await expect(area.getByRole("status")).toHaveText("匹配 1 项");
  await expect(area.getByRole("button", { name: "按全部勾选生成 (2)" })).toBeEnabled();
  await area.getByRole("button", { name: "脑图", exact: true }).click();
  const points = area.locator('[data-kind="point"]');
  await expect(points).toHaveCount(1);
  await expect(points).toContainText("拒绝重复预约");
  await area.getByRole("button", { name: "清空筛选" }).click();
  await expect(toggle).toBeFocused();
  await expect(points).toHaveCount(2);
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: info.outputPath("design.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "结果与审阅" }).click();
  await toggle.click();
  await platform.selectOption("Android");
  await area.getByRole("combobox", { name: "风险" }).selectOption("P1");
  await expect(area.getByText("匹配 0 项")).toBeVisible();
  expect(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await area.getByRole("combobox", { name: "设计历史版本" }).selectOption("1");
  await expect(platform).toHaveValue("");
  await expect(toggle).toHaveText("筛选");
  await expect(points).toHaveCount(1);
  await expect(confirm).toHaveCount(0);
});

test("design selection can narrow or clear across filters without merging hidden points", async ({ page }) => {
  const { workspace } = await mockWorkspace(page);
  const design = testDesign(1);
  design.points.push(
    { ...design.points[0], id: "TP-02", objective: "预约上限", risk: "P0" },
    { ...design.points[0], id: "TP-03", objective: "预约冲突", risk: "P0" },
    { ...design.points[0], id: "TP-04", objective: "预约期限", risk: "P0", question: "期限是几天？" },
  );
  design.total = design.points.length;
  Object.assign(workspace.context, { designs: [design], active_view: "plan" });
  await page.goto("/workbench/conversations/conversation");
  const area = page.getByRole("region", { name: "设计版本" });
  const button = (name: string) => area.getByRole("button", { name, exact: true });
  await button("筛选").click();
  await area.getByLabel("风险", { exact: true }).selectOption("P0");
  await expect(area.getByText("筛选外已选 1 项")).toBeVisible();
  await expect(button("按全部勾选生成 (3)")).toBeEnabled();
  await button("合并当前所选 (2)").click();
  await expect(area.locator("form")).toContainText("TP-02, TP-03");
  await expect(area.getByLabel("验证目标")).toHaveValue("预约上限、预约冲突");
  await button("取消").click();
  await button("取消全选").click();
  await expect(button("生成候选用例 (0)")).toBeDisabled();
  await button("清空筛选").click();
  await expect(area.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await button("全选").click();
  await area.getByLabel("风险", { exact: true }).selectOption("P0");
  await button("仅选当前结果").click();
  await expect(button("生成候选用例 (2)")).toBeEnabled();
  await expect(area.getByRole("checkbox", { name: "TP-04" })).not.toBeChecked();
  await button("脑图").click();
  await area.getByRole("searchbox").fill("预约冲突");
  await expect(area.getByText(/其中 1 个在当前视图外/)).toBeVisible();
  await expect(button("合并当前所选 (1)")).toBeDisabled();
  await button("仅选当前结果").click();
  await button("列表").click();
  await button("清空筛选").click();
  await expect(area.getByRole("checkbox", { name: "TP-03" })).toBeChecked();
  await page.route("**/workspaces/conversation/design", route => route.fulfill({ json: workspace }));
  const sent = page.waitForRequest("**/workspaces/conversation/design");
  await button("生成候选用例 (1)").click();
  expect((await sent).postDataJSON()).toMatchObject({ action: "confirm", selected: ["TP-03"] });
});

test("changing context depth preserves the request, answers and unsent clarification", async ({ page }) => {
  const { workspace, requests } = await mockWorkspace(page);
  const goal = "图书预约只测试读者操作";
  const answer = "已登录的读者";
  const draft = "上限为三本";
  Object.assign(workspace.context, { active_view: "context", context_build_enabled: true,
    context_pack: { mode: "requirement", depth: "standard", status: "waiting", version: 2,
      goal, answers: [{ question: "哪些读者？", answer }], rounds: 2, sources: [], pins: [], lookups: [],
      review: { scope: goal, question: "上限是几本？", facts: [], assumptions: [] } } });
  await page.goto("/workbench/conversations/conversation");
  const area = page.getByRole("region", { name: "Context Pack", exact: true });
  const composer = page.locator(".principle-composer");
  const chat = composer.getByRole("textbox", { name: "对话消息" });
  await chat.fill(draft);
  await area.locator("summary").filter({ hasText: "梳理设置" }).click();
  await area.getByRole("button", { name: "深入", exact: true }).click();
  await expect(composer.locator('button[type="submit"]')).toBeDisabled();
  await expect(composer).toContainText("按新深度重新梳理");
  await expect(composer).not.toContainText("回车提交补充");
  await chat.press("Enter");
  await expect(chat).toHaveValue(draft);
  await area.getByRole("button", { name: "标准", exact: true }).click();
  await expect(composer).toContainText("回车提交补充");
  await area.locator("summary").filter({ hasText: "梳理设置" }).click();
  await area.getByRole("button", { name: "深入", exact: true }).click();
  await area.getByRole("button", { name: "按新深度重新梳理" }).click();
  await expect.poll(() => requests).toMatchObject([{
    content: [goal, answer, draft].join("\n"), workbench_action: "build_context",
    context_pack_version: 2, context_depth: "deep", context_restart: true,
  }]);
});

test("requirements review matches the generation mode and keeps partial scope explicit", async ({ page }) => {
  const { workspace, requests } = await mockWorkspace(page);
  const pack = { mode: "requirement", depth: "standard", status: "ready", version: 2, partial: false,
    goal: "预约图书", rounds: 2, answers: [], sources: [], pins: [], lookups: [],
    review: { scope: "预约图书", verified_scope: "仅已登录读者", facts: [], assumptions: [] } };
  Object.assign(workspace.context, { active_view: "context", context_build_enabled: true, context_pack: pack });
  await page.goto("/workbench/conversations/conversation");
  const area = page.getByRole("region", { name: "Context Pack", exact: true });
  const composer = page.locator(".principle-composer");
  const reviewFirst = page.getByRole("switch", { name: "先确认测试点" });
  await expect(area.getByRole("button", { name: "确认需求并生成候选" })).toBeEnabled();
  await expect(composer).toContainText("回车确认需求并生成候选");
  await reviewFirst.click();
  await expect(area.getByRole("button", { name: "确认需求并生成测试点" })).toBeEnabled();
  await expect(composer).toContainText("回车确认需求并生成测试点");
  await reviewFirst.click();
  pack.partial = true;
  await page.reload();
  const confirm = area.getByRole("button", { name: "仅按已明确范围生成候选" });
  await expect(confirm).toBeEnabled();
  await composer.getByRole("textbox", { name: "对话消息" }).press("Enter");
  expect(requests).toEqual([]);
  await confirm.click();
  await expect.poll(() => requests).toMatchObject([{
    workbench_action: "generate", context_pack_version: 2, context_confirm_partial: true, direct_generation: true,
  }]);
});

test("historical design receipts link only to a matching visible version", async ({ page }) => {
  const { workspace } = await mockWorkspace(page);
  workspace.context.designs = [testDesign(2)];
  workspace.messages.push(...[1, 2].map(version => ({
    id: "reply" + version, role: "assistant", intent: "KNOWLEDGE_QA", status: "completed",
    content: "测试设计 V" + version, target_case_ids: [], citations: [],
    metadata: { codex_work: { type: "test_design", version, point_count: 1, status: "awaiting_confirmation" } },
  })));
  await page.goto("/workbench/conversations/conversation");
  const current = page.getByRole("button", { name: /审阅测试设计.*V2/ });
  await expect(current).toBeVisible();
  await expect(page.getByRole("button", { name: /审阅测试设计.*V1/ })).toHaveCount(0);
  await current.click();
  await expect(page.getByRole("region", { name: "设计版本" }).locator("header strong").first()).toContainText("V2");
});

test("design confirmation respects a manual close and keeps its result accessible in chat", async ({ page }) => {
  const { workspace, source } = await mockWorkspace(page);
  const design = testDesign(1);
  Object.assign(workspace.context, { designs: [design], active_view: "plan" });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/workspaces/conversation/design", async route => {
    await held;
    design.status = "confirmed";
    workspace.context.phase = "candidate_review";
    workspace.candidates.push({ id: "draft", ref: "codex-batch-1", generation_job_id: "batch", position: 0, version: 1,
      status: "candidate", included: true, snapshot: { ...source, title: "确认生成的候选" } });
    workspace.messages.push({ id: "reply", role: "assistant", intent: "KNOWLEDGE_QA", status: "completed",
      content: "已生成一条候选", target_case_ids: [], citations: [], metadata: {
        codex_work: { type: "generation", mode: "generate", batch_id: "batch", candidate_ids: ["draft"] },
      } });
    await route.fulfill({ json: workspace });
  });
  await page.goto("/workbench/conversations/conversation");
  const sent = page.waitForRequest("**/workspaces/conversation/design");
  try {
    await page.getByRole("button", { name: /生成候选用例/ }).click();
    await sent;
    await page.getByRole("button", { name: "关闭工作区", exact: true }).click();
  } finally { release(); }
  await expect(page.locator(".principle-chat")).toContainText("已生成一条候选");
  await expect(page.locator(".principle-canvas")).toBeHidden();
  await page.getByRole("button", { name: "审阅当前候选" }).click();
  await expect(page.locator(".principle-canvas")).toContainText("确认生成的候选");
});

test("shared Context operations identify the collection and project shown with the pack", async ({ page }) => {
  const { workspace } = await mockWorkspace(page);
  const pack = { mode: "requirement", status: "ready", version: 2, goal: "图书预约", answers: [], sources: [], pins: [],
    updated_at: "2026-01-01T12:00:00Z", lookups: [], rounds: 0 };
  Object.assign(workspace.context, { context_build_enabled: true, context_pack: pack, internal_project: { id: "library", name: "图书馆" },
    context_history: [{ ...pack, version: 1, published: true }] });
  await page.route("**/workspaces/conversation/context/**", route => route.fulfill({ json: workspace }));
  await page.goto("/workbench/conversations/conversation");
  await page.locator(".principle-viewbar").getByRole("button", { name: "需求梳理", exact: true }).click();
  const publish = page.waitForRequest("**/context/2/publish");
  await page.getByRole("button", { name: /确认共享版本 V2/ }).click();
  const expected = { expected_collection_id: "books", expected_project_id: "library" };
  expect.soft((await publish).postDataJSON()).toEqual(expected);
  await page.getByText(/历史版本与差异/).click();
  const reuse = page.waitForRequest("**/context/1/reuse?current_version=2");
  await page.getByRole("button", { name: /沿用 V1/ }).click();
  expect((await reuse).postDataJSON()).toEqual(expected);
});
