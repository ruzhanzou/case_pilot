import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.use({ viewport: { width: 1600, height: 1000 } });

test("maintenance task restores scope across reload, map/list and report navigation", async ({ page }, testInfo) => {
  const collection = { id: "alpha", space_id: "space", name: "Payments", case_count: 3,
    lifecycle_status: "maintenance", mind_map_notes: [] };
  const cases = Array.from({ length: 3 }, (_, i) => ({
    id: `case${i}`, case_key: `TC-${i}`, title: `Scenario ${i}`, collection_ids: ["alpha"],
    module: i < 2 ? "支付/退款" : "账号/登录", priority: "P1", case_type: "功能", tags: [],
    current_revision_id: `rev${i}`, revision_number: 1, preconditions: ["Ready"],
    steps: [{ id: "step", action: "Submit", expected: "Pass" }], source: "manual", source_refs: [],
  }));
  let completed = false;
  let eventConnections = 0;
  let activeView = "list";
  let savedTargets: unknown;
  let locatedCase: unknown;
  const workspace = () => ({
    id: "workspace", space_id: "space", collection_id: "alpha", title: "Payments", status: "active",
    context: { phase: "maintenance", active_job_id: completed ? "" : "job", active_view: activeView,
      selected_targets: [{ label: "Existing selection", target: { kind: "case", case_ids: ["case0", "case2"] } }] },
    test_briefs: [], candidates: [],
    messages: [{ id: "answer", role: "assistant", intent: "CASE_REVIEW", status: completed ? "completed" : "running",
      content: completed ? "Review complete" : "Checking 2 cases", related_job_id: "job", citations: [],
      metadata: completed ? { operation_id: "operation", analysis_report: { summary: "Review complete", limitations: [], findings: [{ title: "Missing expected result", severity: "medium", case_refs: ["case1"], evidence: "No result was specified", recommendation: "Add the expected output" }] } } : { operation_id: "operation" } }],
    workflow_runs: [{ job_id: "job", message_id: "answer", operation: "knowledge_qa",
      status: completed ? "completed" : "running", stages: [], progress: completed ? 100 : 20 }],
    operation_plan: { status: completed ? "completed" : "running", operations: [{
      id: "operation", sequence: 0, intent: "CASE_REVIEW", status: completed ? "completed" : "running", related_job_id: "job",
      target: { resolved: true, case_ids: ["case0", "case1"], candidate_refs: [] }, payload: {}, result: {},
    }] },
  });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/events")) {
      eventConnections++;
      return route.fulfill({ contentType: "text/event-stream", body: 'event: context.prepared\ndata: {"progress":20}\n\n' });
    }
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", email: "test@example.com", display_name: "Tester",
      spaces: [{ id: "space", name: "Space", role: "owner" }] };
    else if (path === "/api/v1/generation-models") data = { models: [], default_model_id: "auto" };
    else if (path === "/api/v1/spaces/space/collections") data = [collection];
    else if (path === "/api/v1/collections/alpha") data = collection;
    else if (path === "/api/v1/collections/alpha/test-cases") data = cases;
    else if (path === "/api/v1/collections/alpha/references") data = { collection_id: "alpha", version: 0, sources: [] };
    else if (path.endsWith("/reference-context")) data = { selected_cases: [], sources: [], warnings: [] };
    else if (path.includes("generation-jobs")) data = { id: "job", status: completed ? "completed" : "running" };
    else if (path.endsWith("/workspace") || path.includes("/workspaces/") || path.includes("/conversations/")) {
      if (route.request().method() === "PATCH") {
        const change = route.request().postDataJSON();
        if (path.endsWith("/selection")) savedTargets = change.targets;
        if (change.selected_case_id) locatedCase = change.selected_case_id;
        activeView = change.active_view ?? activeView;
      }
      data = workspace();
    }
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/collections/alpha");
  await expect.poll(() => eventConnections).toBeGreaterThan(0);
  await expect(page.locator(".principle-case-row.is-ai-running")).toHaveCount(2);
  // A restored worker exposes Stop instead of an active send control.
  await expect(page.getByRole("button", { name: /Stop running task|停止运行中的任务/ })).toBeVisible();
  await expect(page.locator(".principle-composer button[type=submit]")).toHaveCount(0);
  await page.reload();
  await expect.poll(() => eventConnections).toBeGreaterThan(1);
  await expect(page.locator(".principle-case-row.is-ai-running")).toHaveCount(2);
  await openCaseView(page, "map");
  await expect(page.locator(".case-map-node--case.is-ai-running")).toHaveCount(2);
  completed = true;
  await page.reload();
  await expect(page.locator(".principle-composer textarea")).toBeEnabled();
  await page.getByRole("button", { name: /View plan in workspace|在工作区查看计划/ }).click();
  await page.getByRole("region", { name: /^(Case workspace|用例工作区)$/ })
    .getByRole("button", { name: "TC-1", exact: true }).click();
  const details = page.getByRole("dialog", { name: /Case details|用例详情/ });
  await expect(details.getByRole("heading", { name: "Scenario 1" })).toBeVisible();
  await details.getByRole("button", { name: /Locate case|定位用例/ }).click();
  await expect(page.locator('[data-id="case-case1"] .case-map-node')).toHaveClass(/is-selected/);
  await expect.poll(() => locatedCase).toBe("case1");
  expect(savedTargets).toBeUndefined();
  await page.screenshot({ path: testInfo.outputPath("analysis-report-location.png") });
  await page.getByRole("button", { name: /View plan in workspace|在工作区查看计划/ }).click();
  await page.getByRole("button", { name: /Use TC-1 in chat|在对话中选用 TC-1/ }).click();
  await expect.poll(() => savedTargets).toEqual([{ kind: "case", case_ids: ["case1"] }]);
  let submittedTargets: unknown;
  await page.route("**/conversations/workspace/messages", async (route) => {
    submittedTargets = route.request().postDataJSON().targets;
    await route.fulfill({ json: { conversation_id: "workspace", intent: "CASE_MODIFY", action: { type: "workbench_agent" }, operation_plan: null,
      user_message: { id: "followup", role: "user", content: "修改 TC-1 的预期结果", status: "completed", metadata: {}, citations: [] },
    } });
  });
  await page.locator(".principle-composer textarea").fill("修改 TC-1 的预期结果");
  await page.locator('.principle-composer button[type="submit"]').click();
  await expect.poll(() => submittedTargets).toEqual([{ kind: "case", case_ids: ["case1"] }]);
});

test('shared collection deep link selects its space instead of the account default', async ({ page }) => {
  const personal = { id: 'personal-cases', space_id: 'personal', name: 'Private default', case_count: 0, lifecycle_status: 'maintenance', mind_map_notes: [] };
  const shared = { id: 'shared-cases', space_id: 'shared', name: 'Shared team cases', case_count: 0, lifecycle_status: 'maintenance', mind_map_notes: [] };
  const openedWorkspaces: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = {
      id: 'member', email: 'member@example.com', display_name: 'Member',
      spaces: [{ id: 'personal', name: 'Personal space', role: 'owner' }, { id: 'shared', name: 'Team space', role: 'member' }],
    };
    else if (path.endsWith('/generation-models')) data = { models: [], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/personal/collections')) data = [personal];
    else if (path.endsWith('/spaces/shared/collections')) data = [shared];
    else if (path.endsWith('/collections/shared-cases')) data = shared;
    else if (path.endsWith('/collections/personal-cases')) data = personal;
    else if (path.endsWith('/workspace')) {
      openedWorkspaces.push(path);
      data = { id: 'shared-conversation', space_id: 'shared', collection_id: shared.id,
        title: 'Shared team cases', status: 'active', context: { phase: 'maintenance' },
        messages: [], test_briefs: [], candidates: [], workflow_runs: [], operation_history: [], operation_plan: null };
    }
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/shared-cases');
  await expect(page.getByRole('heading', { name: shared.name, exact: true })).toBeVisible();
  await expect.poll(() => openedWorkspaces.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/workbench\/collections\/shared-cases$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: shared.name, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/workbench\/collections\/shared-cases$/);
  expect(openedWorkspaces.every(path => path.endsWith('/collections/shared-cases/workspace'))).toBe(true);
});
