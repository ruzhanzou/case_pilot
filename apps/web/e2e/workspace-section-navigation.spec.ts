import { expect, test, type Page } from "@playwright/test";

const batches = [
  { id: "hold", title: "Reserve an available book", point: "An available copy can be held" },
  { id: "return", title: "Return a borrowed book", point: "A returned copy is available again" },
];

const renewals = ["未达上限可续借", "达到上限后拒绝续借"];

function draftBrief(blocked: boolean) {
  return {
    id: "brief", version: 2, source_operation_id: "generate", status: "draft", markdown_content: "# 图书续借",
    content: {
      test_object: "图书续借", test_objective: "验证借阅次数限制", scope: ["续借次数限制"],
      open_questions: blocked ? [{ question: "续借上限是多少？", blocking: true }] : [],
      planning: {
        feature_points: [{ id: "F1", name: "续借", module: "借阅", description: "", requirement_refs: ["REQ-1"] }],
        test_points: renewals.map((title, i) => ({ id: "P" + i, title, scenario: "续借图书", objective: title,
          primary_feature_id: "F1", feature_point_ids: ["F1"] })),
      },
    },
  };
}

async function openWorkspace(page: Page, mode: "reuse" | "edited" | "ineligible" | "current" | "archived" | "draft" | "blocked" | "linked" | "draftQuery" = "current") {
  const archived = mode === "archived";
  const brief = mode === "current" || mode === "draftQuery" || archived ? undefined : draftBrief(mode === "blocked");
  if (brief && mode === "reuse") Object.assign(brief.content.planning, {
    reuse: { decisions: [{ point_id: "P1", action: "reuse", source: { kind: "formal", label: "历史续借" } }] },
  });
  if (brief && mode === "ineligible") Object.assign(brief.content.planning.test_points[0], {
    executable: false, executable_analysis: "续借期限待澄清",
  });
  await page.addInitScript(locale => localStorage.setItem("casepilot.locale.v1", locale), brief ? "zh-CN" : "en");
  const collection = { id: "books", space_id: "space", name: "Books", lifecycle_status: "maintenance",
    case_count: mode === "draftQuery" ? 0 : 1, mind_map_notes: [] };
  const saved = { id: "book", case_key: "LIB-01", title: "Renew an active loan", module: "Loans",
    collection_ids: [collection.id], current_revision_id: "r1", revision_number: 1, source: "manual",
    case_type: "Functional", priority: "P1", tags: [], source_refs: [], preconditions: [],
    steps: [{ action: "Renew the loan", expected: "The due date is extended" }] };
  const link = { brief_version: 2, test_point_id: "P0", test_case_id: saved.id, revision_id: "r1",
    case_key: saved.case_key, title: saved.title, origin: "manual", stale: false };
  const history = (brief ? [] : batches).map(({ id, title, point }) => ({
    id, generation_job_id: id, ref: `codex-${id}-1`, version: 1, position: 0, included: true,
    status: archived ? "incorporated" : "candidate",
    snapshot: { title, module: "Loans", test_point: point, priority: "P1", case_type: "Functional",
      tags: [], source_refs: [], preconditions: [], steps: [{ action: title, expected: point }] },
  }));
  const generation = brief ? [
    { id: "request", role: "user", content: "为图书续借生成用例" },
    { id: "planned", role: "assistant", intent: "CASE_GENERATE", content: "请确认测试点。",
      metadata: { artifact_type: "test_brief", brief_operation: "draft", brief_version: mode === "edited" ? 1 : brief.version,
        operation_id: brief.source_operation_id } },
  ] : batches.flatMap(({ id, title }) => [
    { id: "request-" + id, role: "user", content: "Generate cases for " + title },
    { id: "generated-" + id, role: "assistant", content: "Draft ready", intent: "KNOWLEDGE_QA",
      metadata: { codex_work: { type: "generation", batch_id: id, mode: "generate" } } },
  ]);
  const messages = [
    ...generation,
    { id: "search", role: "user", content: "Find renewals" },
    { id: "result", role: "assistant", intent: "CASE_QUERY", content: "One result",
      metadata: { case_query: { collection_id: collection.id,
        matches: mode === "draftQuery" ? history.map(row => ({
          ref: "candidate:" + row.ref, version: String(row.version), title: row.snapshot.title,
        })) : [{ ref: "asset:book", version: "r1", title: saved.title }] } } },
  ].map((item, index) => ({ status: "completed", metadata: {}, target_case_ids: [], citations: [],
    created_at: `2026-01-01T10:0${index}:00Z`, ...item }));
  const workspace = { id: "thread", collection_id: collection.id, space_id: collection.space_id, status: "active",
    context: { active_view: "plan", phase: brief ? "brief_review" : archived ? "maintenance" : "candidate_review",
      codex_flows: brief ? {} : { books: { batch_id: "return", events: [] } } },
    planning_case_links: mode === "linked" ? [
      link, { ...link, test_point_id: "P1", revision_id: "r0", title: "Previous revision" },
      { ...link, test_point_id: "P1", brief_version: 1, title: "From another plan" },
    ] : [],
    messages, candidate_history: history, candidates: archived ? [] : history, test_briefs: brief && mode === "edited"
      ? [{ ...draftBrief(false), id: "previous", version: 1, status: "superseded" }, brief] : brief ? [brief] : [],
    workflow_runs: [], operation_history: brief ? [{ id: brief.source_operation_id, source_message_id: "request",
      intent: "CASE_GENERATE", status: "awaiting_confirmation", sequence: 0, requires_confirmation: true,
      target: {}, payload: { destination_collection_id: collection.id }, result: {} }] : [] };
  const submissions: unknown[] = [];
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA",
      spaces: [{ id: "space", name: "Library", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { models: [], default_model_id: "auto" };
    else if (path.endsWith("/collections")) data = [collection];
    else if (path.endsWith("/collections/books")) data = collection;
    else if (path.endsWith("/test-cases")) data = mode === "draftQuery" ? [] : [saved];
    else if (path.endsWith("/test-briefs/confirm")) {
      submissions.push(route.request().postDataJSON());
      data = { conversation_id: workspace.id, action: {} };
    } else if (path.endsWith("/thread") || path.endsWith("/workspace")) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/conversations/thread" + (archived || brief ? "?tab=plan" : ""));
  return submissions;
}

test("an earlier candidate query cannot populate the current collection", async ({ page }) => {
  await openWorkspace(page, "draftQuery");
  const query = page.getByRole("region", { name: "Query results" });
  const current = page.getByRole("button", { name: "Current collection · 0" });
  const snapshot = page.getByRole("button", { name: "Query snapshot · 2" });
  await page.getByRole("tab", { name: "Query cases", exact: true }).click();
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(query).toContainText("0 matching cases");
  await expect(query).not.toContainText(batches[0].title);
  await snapshot.click();
  await expect(query.locator("summary")).toHaveCount(2);
  await expect(query.locator("summary").first()).toContainText("Candidate snapshot");
  await expect(query).toContainText(batches[0].title);
  await current.click();
  await expect(query).toContainText("0 matching cases");
  await page.getByRole("button", { name: "View results", exact: true }).click();
  await expect(snapshot).toHaveAttribute("aria-pressed", "true");
  await expect(query).toContainText(batches[1].title);
  await page.getByRole("tab", { name: "Case review", exact: true }).click();
  await page.getByRole("tab", { name: "Query cases", exact: true }).click();
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(query.locator("summary")).toHaveCount(0);
});

test("a historical query and the other workspace sections preserve the selected generation", async ({ page }) => {
  await openWorkspace(page);
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const results = page.getByRole("region", { name: "Candidate results" });
  const tree = page.getByRole("tree", { name: "Test plan tree" });
  const query = page.getByRole("region", { name: "Query results" });
  await expect(results).toContainText(batches[1].title);
  await page.getByRole("button", { name: /^Result history/ }).click();
  await page.getByRole("navigation", { name: "Task history" }).getByRole("button")
    .filter({ hasText: batches[0].title }).click();
  await expect(results).toContainText(batches[0].title);

  await tab("Query cases").click();
  await expect(query).toContainText("Renew an active loan");
  await expect(results).toBeHidden();
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  await expect(query).toBeHidden();
  await expect(tree.locator(".plan-point-name")).toHaveText([batches[0].point]);
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await expect(tree).toBeHidden();
  await expect(results).toContainText(batches[0].title);
  await expect(results).not.toContainText(batches[1].title);

  await tab("Quality").click();
  await expect(results).toBeHidden();
  await tab("Playlists").click();
  await expect(page.getByRole("region", { name: "Collection playlists" })).toBeVisible();
  await tab("Query cases").click();
  await expect(query).toBeVisible();
  await tab("Case review").click();
  await expect(results).toContainText(batches[0].title);
});

test("a Test plan deep link resolves the last adopted batch even when a query is newer", async ({ page }) => {
  await openWorkspace(page, "archived");
  await expect(page.getByRole("button", { name: "Test design" })).toHaveAttribute("aria-pressed", "true");
  const tree = page.getByRole("tree", { name: "Test plan tree" });
  await expect(tree.locator(".plan-point-name")).toHaveText([batches[1].point]);
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await expect(page.getByRole("region", { name: "Candidate results" })).toContainText(batches[1].title);
});

test("native plan submits only checked point IDs and never treats an empty selection as all", async ({ page }, info) => {
  const submissions = await openWorkspace(page, "draft");
  const tree = page.getByRole("tree", { name: "测试计划树" });
  const submit = page.getByRole("button", { name: /^确认范围并生成用例/ });
  await tree.getByRole("checkbox", { name: "纳入续借", exact: true }).uncheck();
  await expect(submit).toBeDisabled();
  await tree.getByRole("treeitem", { name: renewals[1] }).press("Space");
  await expect(tree.getByRole("treeitem", { name: /^续借 · REQ-1/ })).toHaveAttribute("aria-checked", "mixed");
  await expect(submit).toHaveText("确认范围并生成用例 · 1");
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  await page.getByRole("button", { name: "测试设计" }).click();
  await expect(tree.getByRole("checkbox", { name: "纳入" + renewals[1] })).toBeChecked();
  await page.screenshot({ path: info.outputPath("native-plan.png") });
  expect(submissions).toEqual([]);
  await submit.click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({ version: 2, selected_test_point_ids: ["P1"] })]);
});

test("a native draft opens its feature tree and waits for one explicit confirmation after a query", async ({ page }) => {
  const submissions = await openWorkspace(page, "draft");
  const plan = page.getByRole("button", { name: "测试设计" });
  const tree = page.getByRole("tree", { name: "测试计划树" });
  const confirm = page.getByRole("button", { name: /^确认.*生成(用例|候选)( · \d+)?$/ });
  await expect(plan).toHaveAttribute("aria-pressed", "true");
  const feature = tree.getByRole("treeitem", { name: /^借阅 ·/ }).getByRole("treeitem", { name: /^续借 · REQ-1/ });
  await expect(feature.locator(".plan-point-name")).toHaveText(renewals);
  await expect(page.getByRole("region", { name: "候选结果" })).toHaveCount(0);
  await expect(confirm).toHaveCount(1);
  await expect(confirm).toBeEnabled();
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  await expect(page.getByRole("region", { name: "查询结果" })).toContainText("Renew an active loan");
  await expect(tree).toBeHidden();
  await plan.click();
  await expect(feature.locator(".plan-point-name")).toHaveText(renewals);

  await page.getByRole("button", { name: "查看完整说明" }).click();
  const map = page.getByRole("region", { name: "测试规划脑图" });
  await map.getByLabel("搜索测试规划").fill(renewals[0]);
  await map.getByRole("button", { name: "续借", exact: true }).click();
  await expect(map.getByRole("button", { name: "生成选中范围（1）" })).toBeEnabled();
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: /^返回(用例|工作区|测试计划)$/ }).click();
  await expect(tree).toBeVisible();
  await expect(confirm).toHaveCount(1);
  expect(submissions).toEqual([]);
  await confirm.click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({ version: 2, selected_test_point_ids: ["P0"] })]);
});

test("an unresolved native brief shows blocking questions without a generation shortcut", async ({ page }) => {
  const submissions = await openWorkspace(page, "blocked");
  const plan = page.getByRole("region", { name: "测试设计" });
  await expect(plan.getByRole("tree", { name: "测试计划树" })).toBeVisible();
  await expect(plan).toContainText("续借上限是多少？");
  await expect(page.getByRole("button", { name: /^确认.*生成(用例|候选)( · \d+)?$/ })).toHaveCount(0);
  await plan.getByRole("button", { name: "查看完整说明" }).click();
  await expect(page.getByRole("button", { name: "确认规划并生成用例" })).toBeDisabled();
  expect(submissions).toEqual([]);
});

test("the tree only opens exact case revisions linked to the displayed plan", async ({ page }) => {
  await openWorkspace(page, "linked");
  const plan = page.getByRole("region", { name: "测试设计" });
  await plan.getByRole("button", { name: "用例", exact: true }).click();
  const cases = plan.getByRole("tree").locator('[data-kind="case"]');
  await expect(cases).toHaveCount(2);
  await expect(cases.nth(1)).toContainText("Previous revision");
  await expect(cases.nth(1)).toContainText("版本已变化");
  await expect(cases.nth(1).getByRole("button")).toHaveCount(0);
  await expect(plan).not.toContainText("From another plan");
  await cases.first().getByRole("button", { name: /Renew an active loan/ }).click();
  await expect(page.locator(".principle-inspector h2")).toHaveText("Renew an active loan");
});

test("a manual revision uses its latest scope in the tree and conversation", async ({ page }) => {
  const submissions = await openWorkspace(page, "edited");
  const tree = page.getByRole("tree", { name: "测试计划树" });
  await expect(page.getByRole("heading", { name: "测试范围 · V2" })).toBeVisible();
  await tree.getByRole("checkbox", { name: "纳入续借", exact: true }).uncheck();
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  const submit = page.getByRole("button", { name: /^确认 V2 并生成候选/ });
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "测试设计" }).click();
  await tree.getByRole("treeitem", { name: renewals[1] }).press("Space");
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "查询用例" }).click();
  await expect(submit).toHaveText("确认 V2 并生成候选 · 1");
  await submit.click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({ version: 2, selected_test_point_ids: ["P1"] })]);
});

test("non-executable points explain the exclusion and cannot be submitted", async ({ page }) => {
  const submissions = await openWorkspace(page, "ineligible");
  const tree = page.getByRole("tree", { name: "测试计划树" });
  await expect(tree).toContainText("续借期限待澄清");
  await expect(tree.getByRole("checkbox", { name: "纳入" + renewals[0] })).toHaveCount(0);
  await page.getByRole("button", { name: "确认范围并生成用例 · 1" }).click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({ selected_test_point_ids: ["P1"] })]);
});

test("the full brief keeps the tree selection in text view", async ({ page }) => {
  const submissions = await openWorkspace(page, "draft");
  await page.getByRole("checkbox", { name: "纳入" + renewals[0] }).uncheck();
  await page.getByRole("button", { name: "查看完整说明" }).click();
  await expect(page.getByRole("button", { name: "生成选中范围（1）" })).toBeEnabled();
  await page.getByRole("button", { name: "测试说明", exact: true }).click();
  await page.getByRole("button", { name: "确认规划并生成用例 · 1" }).click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({ selected_test_point_ids: ["P1"] })]);
});

for (const reuse of [true, false]) test(`reuse choice ${reuse} follows the current tree selection`, async ({ page }) => {
  const submissions = await openWorkspace(page, "reuse");
  const tree = page.getByRole("tree", { name: "测试计划树" });
  await tree.getByRole("checkbox", { name: "纳入" + renewals[1] }).uncheck();
  await expect(page.getByRole("button", { name: /^确认复用并生成/ })).toHaveCount(0);
  await tree.getByRole("checkbox", { name: "纳入" + renewals[0] }).uncheck();
  await tree.getByRole("checkbox", { name: "纳入" + renewals[1] }).check();
  const label = reuse ? "确认复用并生成" : "不复用，生成新用例";
  await page.getByRole("button", { name: label + " · 1" }).click();
  await expect.poll(() => submissions).toEqual([expect.objectContaining({
    selected_test_point_ids: ["P1"], reuse_confirmation: reuse ? "reuse" : "fresh",
  })]);
});

test("a blocked point requires explicit review before it becomes executable", async ({ page }) => {
  await openWorkspace(page, "ineligible");
  const saved: { content: { planning: { test_points: unknown[] } } }[] = [];
  await page.route("**/workspaces/thread/test-briefs", route => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: "test_brief_version_changed" } });
  });
  const tree = page.getByRole("tree", { name: "测试计划树" });
  await tree.getByTitle("查看规划详情").filter({ hasText: renewals[0] }).click();
  await page.getByText("编辑测试点", { exact: true }).click();
  const objective = "续借后到期日顺延七天";
  await page.getByLabel("核对后的测试目标").fill(objective);
  const submit = page.getByRole("button", { name: "保存规划新版本" });
  await expect(submit).toBeDisabled();
  await page.getByRole("checkbox", { name: /已复核测试目标/ }).check();
  await submit.click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0].content.planning.test_points[0]).toMatchObject({ id: "P0", executable: true, objective });
});
