import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1600, height: 960 } });

const points = [
  { id: "p1", point: "预约可借图书", status: "covered", reason: "已有成功预约场景", refs: ["asset:book"] },
  { id: "p2", point: "取消预约", status: "partial", reason: "缺少库存恢复校验", refs: ["asset:book"] },
  { id: "p3", point: "拒绝重复预约", status: "missing", reason: "未找到重复提交场景", refs: [] },
  { id: "p4", point: "预约自动过期", status: "unknown", reason: "过期时长尚未确定", refs: [] },
];

async function openConversation(page: Page, scenario: "current" | "with-history" | "superseded" | "other-collection") {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const collection = { id: "books", space_id: "space", name: "图书预约", lifecycle_status: "maintenance",
    case_count: 1, mind_map_notes: [] };
  const source = { id: "book", case_key: "LIB-01", title: "预约成功后取消", module: "预约", priority: "P1",
    case_type: "功能", tags: [], source_refs: [], preconditions: [], source: "manual",
    steps: [{ action: "取消预约", expected: "预约记录已取消" }], current_revision_id: "r1",
    revision_number: 1, collection_ids: [collection.id] };
  const selection = { schema_version: 1, version: 3, targets: [], items: [] };
  const events = [{ kind: "coverage", at: "2026-01-01T12:00:00Z", count: points.length }];
  if (scenario === "superseded") events.push({ kind: "search", at: "2026-01-01T12:01:00Z", count: 1 });
  const coverage = { id: "report", project_id: null, selection_version: selection.version, points, observed_count: 1,
    partial_search: false, sources: [{ ref: "asset:book", version: "r1", title: source.title }] };
  const flowId = scenario === "other-collection" ? "other" : collection.id;
  // Keep another task more recent than the query so switching to Query actually changes the focused task.
  const history = [
    { id: "query", role: "assistant", intent: "CASE_QUERY", status: "completed", created_at: "2026-01-01T11:50:00Z",
      content: "找到一条预约用例。", citations: [], target_case_ids: [],
      metadata: { case_query: { collection_id: flowId, matches: coverage.sources } } },
    { id: "review", role: "assistant", intent: "CASE_REVIEW", status: "completed", created_at: "2026-01-01T11:55:00Z",
      content: "审阅完成。", citations: [], target_case_ids: [], metadata: {} },
  ];
  const workspace = {
    id: "conversation", space_id: collection.space_id, collection_id: collection.id, status: "active",
    context: { active_view: "plan", phase: "maintenance", workbench_selection: selection,
      codex_flows: { [flowId]: { events, coverage } } },
    messages: scenario === "with-history" ? history : scenario === "other-collection" ? history.slice(0, 1) : [],
    candidates: [], workflow_runs: [], test_briefs: [], operation_history: [],
  };
  const submissions: unknown[] = [];
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA",
      spaces: [{ id: "space", name: "图书馆", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { workbench_agent_enabled: true,
      internal_projects: [{ id: "other", name: "其他项目", aliases: [] }],
      models: [{ id: "auto", label: "Auto", provider: "Codex App Server" }], default_model_id: "auto" };
    else if (path.endsWith("/collections")) data = [collection];
    else if (path.endsWith("/collections/books")) data = collection;
    else if (path.endsWith("/test-cases")) data = [source];
    else if (path.endsWith("/messages") && request.method() === "POST") {
      submissions.push(request.postDataJSON());
      data = { conversation_id: workspace.id, intent: "KNOWLEDGE_QA", action: { type: "workbench_agent" },
        assistant_message: { id: "reply", role: "assistant", content: "收到", metadata: {}, citations: [], status: "completed" } };
    } else if (path.endsWith("/conversations/conversation") || path.endsWith("/workspaces/conversation")) {
      data = workspace;
    }
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/conversations/conversation");
  return { selection, submissions };
}

test("restore all test points, keep them across tabs and only submit gaps on confirmation", async ({ page }) => {
  const { submissions } = await openConversation(page, "current");
  const plan = page.getByRole("button", { name: "测试设计" });
  const report = page.getByRole("region", { name: "测试点", exact: true });
  await expect(plan).toHaveAttribute("aria-pressed", "true");
  await expect(report.getByRole("heading")).toHaveText("测试点 · 4");
  const tree = report.getByRole("tree", { name: "测试计划树" });
  for (const [i, point] of points.entries()) {
    const branch = tree.locator(`[data-kind="feature"][data-status="${point.status}"]`);
    await expect(branch).toHaveAccessibleName(["已覆盖", "部分覆盖", "缺失", "待确认"][i] + " · 1 个测试点");
    await expect(branch.locator(".plan-point-name")).toHaveText(point.point);
    await expect(branch).toContainText(point.reason);
  }
  await tree.getByRole("treeitem", { name: /^预约可借图书/ }).press("ArrowRight");
  await expect(tree.locator('[data-kind="case"]')).toContainText("预约成功后取消");
  const confirm = report.getByRole("button", { name: "确认并生成候选 · 2", exact: true });
  await expect(confirm).toBeEnabled();
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  await expect(report).toBeHidden();
  await plan.click();
  await expect(report.locator('[data-kind="point"]')).toHaveCount(points.length);
  expect(submissions).toEqual([]);
  await confirm.click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({
    workbench_action: "fill_gaps", coverage_report_id: "report", selection_version: 3, direct_generation: true,
  })]);
});

test("a pending project change blocks using the previous coverage report", async ({ page }) => {
  const { submissions } = await openConversation(page, "current");
  const report = page.getByRole("region", { name: "测试点", exact: true });
  const confirm = report.getByRole("button", { name: /确认并生成候选/ });
  const picker = page.getByRole("combobox", { name: "内部项目" });
  await expect(confirm).toBeEnabled();
  await picker.selectOption("other");
  await expect(confirm).toBeDisabled();
  await expect(report.getByRole("status")).toContainText("项目");
  const tools = page.getByRole("button", { name: "工具", exact: true });
  await tools.click();
  await expect(page.getByRole("button", { name: /补充生成/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await picker.selectOption("off");
  await expect(confirm).toBeEnabled();
  expect(submissions).toEqual([]);
});

test("a changed selection keeps the report readable but blocks draft generation", async ({ page }) => {
  const { selection, submissions } = await openConversation(page, "current");
  const report = page.getByRole("region", { name: "测试点", exact: true });
  const confirm = report.getByRole("button", { name: "确认并生成候选 · 2" });
  await expect(confirm).toBeEnabled();
  selection.version++;
  await page.reload();
  await expect(report.getByRole("status")).toContainText("选择范围已变化");
  await expect(report.locator('[data-kind="point"]')).toHaveCount(points.length);
  await expect(confirm).toBeDisabled();
  expect(submissions).toEqual([]);
});

test("returning from a historical query restores the current coverage plan", async ({ page }) => {
  const { submissions } = await openConversation(page, "with-history");
  const plan = page.getByRole("button", { name: "测试设计" });
  const report = page.getByRole("region", { name: "测试点", exact: true });
  await expect(plan).toHaveAttribute("aria-pressed", "true");
  await expect(report.locator('[data-kind="point"]')).toHaveCount(points.length);
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText("预约成功后取消");
  await expect(report).toBeHidden();
  await plan.click();
  await expect(report.locator('[data-kind="point"]')).toHaveCount(points.length);
  await expect(report.getByRole("button", { name: "确认并生成候选 · 2" })).toBeEnabled();
  expect(submissions).toEqual([]);
});

for (const scenario of ["superseded", "other-collection"] as const) {
  test(`${scenario} reports cannot take over the active plan or trigger generation`, async ({ page }) => {
    const { submissions } = await openConversation(page, scenario);
    const plan = page.getByRole("button", { name: "测试设计" });
    await expect(plan).toHaveAttribute("aria-pressed", "false");
    if (scenario === "other-collection") {
      await expect(page.getByRole("button", { name: "查看查询结果" })).toHaveCount(0);
      await expect(page.getByRole("tabpanel", { name: "查询用例" })).toContainText("预约成功后取消");
    }
    await plan.click();
    await expect(plan).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("region", { name: "测试点", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /确认并生成候选/ })).toHaveCount(0);
    expect(submissions).toEqual([]);
  });
}
