import { openCaseView } from "./open-case-view";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ConversationTarget } from "../lib/casepilot-api";

async function openBatch(page: Page, locale?: "en" | "zh-CN", contextEnabled = false, extraTitles: string[] = [], adoptedExample?: string) {
  if (locale) await page.addInitScript(value => localStorage.setItem("casepilot.locale.v1", value), locale);
  const collection = { id: "library", space_id: "space", name: "Library / Book reservations", lifecycle_status: "maintenance", case_count: 2, mind_map_notes: [] };
  const titles = [
    "Reserve an available book", "Join the waitlist for a book on loan", "Cancel an active reservation",
    "Reject duplicate reservations", "Notify the next reader when a book is returned", "Release an expired reservation",
    ...extraTitles,
  ];
  const history = titles.map((title, position) => ({
    id: "draft-" + position, ref: "codex-batch-" + (position + 1), generation_job_id: "batch",
    version: 1, position, included: true, status: position === 0 ? "incorporated" : "candidate",
    snapshot: { title, module: "Catalog / Reservations", priority: position === 1 ? "P0" : "P1", case_type: "Functional",
      ...(position === 5 ? { reference_cases: [{ ref: "asset:saved", version: "r1", label: "LIB-01" }] } : {}),
      preconditions: ["The reader is signed in."], steps: [{ action: title, expected: "The reservation list reflects the change." }],
      tags: [], source_refs: [
        { label: "用户本轮需求", locator: "conversation_message:71290c76-fcd9-47c8-842a-135698613eeb", excerpt: "Book reservations" },
        ...(position === 2 ? [{ label: "Library.pdf", locator: "Page 4", excerpt: "Cancellation" }] : []),
      ], test_point: "Reservation status in the reader's account" },
  }));
  const saved = { ...history[0].snapshot, id: "saved", case_key: "LIB-01", current_revision_id: "r1",
    collection_ids: ["library"], revision_number: 1, source: "manual" };
  // Only the historical draft retains the examples used for generation.
  if (adoptedExample) history[0].snapshot.reference_cases = [{ ref: "asset:example", version: "r2", label: adoptedExample }];
  const messages: Record<string, unknown>[] = [
    { id: "request", role: "user", content: "Generate test cases for book reservations and the waiting list." },
    { id: "generated", role: "assistant", content: `${titles.length} cases are ready for review.`, intent: "KNOWLEDGE_QA",
      metadata: { codex_work: { type: "generation", mode: "generate", batch_id: "batch" } } },
    { id: "committed", role: "assistant", content: `One case was adopted. ${titles.length - 1} drafts remain.`, intent: "CASE_GENERATE",
      target_case_ids: ["saved"], metadata: { action: "candidates_committed", collection_id: "library",
        adopted: [{ candidate_id: "draft-0", version: 1, case_id: "saved", revision_id: "r1" }] } },
  ].map(row => ({ status: "completed", citations: [], metadata: {}, target_case_ids: [], ...row }));
  const changes: ConversationTarget[][] = [];
  const requests: Record<string, unknown>[] = [];
  let selectionVersion = 0;
  const writes: string[] = [];
  const context: Record<string, unknown> = { phase: "candidate_review", active_view: "plan", context_build_enabled: contextEnabled };
  const workspace = { id: "thread", space_id: "space", collection_id: collection.id, title: collection.name, status: "active",
    messages, context, candidates: history.slice(1), candidate_history: history, workflow_runs: [], test_briefs: [] };
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA", spaces: [{ id: "space", name: "Library", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { models: [{ id: "auto", provider: "Codex App Server", label: "Auto" }], default_model_id: "auto" };
    else if (path.endsWith("/spaces/space/collections")) data = [collection];
    else if (path.endsWith("/collections/library")) data = collection;
    else if (path.endsWith("/test-cases")) data = [saved, { ...saved, id: "same-title", case_key: "LIB-02" }];
    else if (path.endsWith("/spaces/space/playlists")) data = [
      { id: "queue", space_id: "space", name: "Book smoke", source_collection_ids: ["library"], case_count: 1,
        cases: [{ case_id: saved.id, position: 0, available: true, test_case: saved }] },
      { id: "unrelated", space_id: "space", name: "Other collection", source_collection_ids: ["other"], case_count: 0, cases: [] },
    ];
    else if (path.endsWith("/thread/messages")) {
      const body = request.postDataJSON();
      requests.push(body);
      // The second message names a different draft after clearing the manual selection.
      const candidate = history[requests.length];
      candidate.snapshot.title = requests.length === 1 ? "Waitlist a checked-out book" : "Cancel a reservation online";
      candidate.version++;
      const { id, version, snapshot: { title }, ref } = candidate;
      const user = { ...messages[0], id: "user-" + id, content: body.content };
      const assistant = { ...messages[1], id: "reply-" + id, content: "Updated " + title, metadata: {
        codex_work: { type: "generation", mode: "rewrite", status: "awaiting_review",
          candidate_ids: [id], edits: [{ id, version, title }] },
        workbench_agent: { receipts: body.targets.length ? [] : [{ tool: "select_assets" }] },
      } };
      messages.push(user, assistant);
      context.workbench_selection = { schema_version: 1, version: ++selectionVersion,
        active_collection_id: "library", targets: [{ kind: "case", candidate_refs: [ref] }],
        items: [{ ref: "candidate:" + ref, kind: "candidate", version: String(version), candidate_ref: ref, label: title }] };
      data = { conversation_id: workspace.id, user_message: user, assistant_message: assistant,
        intent: "KNOWLEDGE_QA", action: { type: "generation", status: "awaiting_review" } };
    } else if (path.endsWith("/selection")) {
      const { targets } = request.postDataJSON();
      changes.push(targets);
      context.workbench_selection = { schema_version: 1, version: ++selectionVersion, active_collection_id: "library", targets,
        items: targets.length === 1 && targets[0].case_ids?.[0] === saved.id
          ? [{ ref: "asset:saved", kind: "asset", version: "r1", case_id: saved.id, label: saved.title }] : [] };
      data = workspace;
    } else if (path.endsWith("/workspace") || path.endsWith("/thread")) {
      if (request.method() === "PATCH") Object.assign(context, request.postDataJSON());
      data = workspace;
    }
    else if (request.method() !== "GET") writes.push(path);
    await route.fulfill({ json: data });
  });
  await page.goto("/workbench/collections/library");
  return { changes, writes, requests, context, history };
}

test("chat references persist and can remove a single grouped target without changing adoption", async ({ page }, info) => {
  await page.setViewportSize({ width: 1520, height: 928 });
  const { context, changes, writes } = await openBatch(page, "zh-CN");
  context.workbench_selection = { schema_version: 1, version: 0, active_collection_id: "library",
    targets: [{ kind: "case", case_ids: ["saved"], candidate_refs: ["codex-batch-2", "codex-batch-3"] }],
    items: [] };
  await page.reload();
  const refs = page.getByRole("region", { name: "对话引用" });
  await expect(refs.getByRole("listitem")).toHaveCount(3);
  await expect(refs).toContainText("LIB-01");
  await expect(refs).toContainText("Join the waitlist");
  const results = page.getByTestId("workspace-case-sources");
  const included = results.locator('summary input[type=checkbox]:checked');
  await expect(included).toHaveCount(5);
  await page.locator(".principle-composer").screenshot({ path: info.outputPath("references.png") });
  await refs.getByRole("button", { name: /移除引用 · 候选 2 / }).click();
  await expect.poll(() => changes.at(-1)).toEqual([{kind: "case", case_ids: ["saved"], candidate_refs: ["codex-batch-3"]}]);
  await expect(results.getByRole("button", { name: "加入对话 · 候选 2" })).toHaveAttribute("aria-pressed", "false");
  await expect(included).toHaveCount(5);
  await page.reload();
  await expect(refs.getByRole("listitem")).toHaveCount(2);
  await expect(refs).not.toContainText("Join the waitlist");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(refs).toBeVisible();
  expect(await refs.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await refs.getByRole("button", { name: "清空对话引用" }).click();
  await expect.poll(() => changes.at(-1)).toEqual([]);
  await expect(refs).toHaveCount(0);
  context.workbench_selection = { schema_version: 1, version: 2, active_collection_id: "library",
    targets: [{ kind: "case", case_ids: [], candidate_refs: [] }], items: [] };
  await page.reload();
  await expect(page.locator(".principle-composer textarea")).toBeVisible();
  await expect(refs).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("an explicit point redesign in chat binds the latest version and rejects unknown IDs", async ({ page }) => {
  const { context } = await openBatch(page, "zh-CN");
  context.designs = [{ version: 3, status: "confirmed", origin: "generate", covered: 0, total: 1,
    points: [{ id: "TP-04", module: "预约", objective: "避免重复预约", trigger: "连续提交", expected: "只有一条预约",
      platform: "Web", kind: "功能", risk: "P1", question: "", executable: true, source: "generate",
      version_source: 3, status: "missing", candidates: [], formal: [] }] }];
  await page.reload();
  const requests: Record<string, unknown>[] = [];
  await page.route("**/conversations/thread/messages", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: "test_brief_version_changed" } });
  });
  const input = page.locator(".principle-composer textarea");
  await input.fill("重新设计 TP-99");
  await input.press("Enter");
  await expect(page.getByText(/请在最新测试设计中核对测试点编号/).first()).toBeVisible();
  expect(requests).toHaveLength(0);
  await input.fill("重新设计 TP-04");
  await input.press("Enter");
  await expect.poll(() => requests[0]).toMatchObject({
    workbench_action: "generate", redesign: {version: 3, point_id: "TP-04"},
  });
  expect(requests[0].content).toContain("避免重复预约");
});

test("design list and map share the reviewed scope but never change adoption or AI selection", async ({ page }) => {
  await page.setViewportSize({ width: 1670, height: 960 });
  const { context, changes, writes, requests } = await openBatch(page, "en");
  const base = {
    module: "Library", platform: "Web", kind: "Functional", risk: "P1", question: "",
    trigger: "Reserve a book", expected: "Reservation recorded", executable: true,
    source: "generate", version_source: 1, status: "missing", candidates: [], formal: [],
  };
  const points = [
    { ...base, id: "TP-01", objective: "Reserve an available book", risk: "P0" },
    { ...base, id: "TP-02", objective: "Join a waiting list" },
    { ...base, id: "TP-03", objective: "Check limits", executable: false, question: "Maximum?" },
  ];
  context.designs = [{ version: 1, status: "draft", origin: "generate", points, covered: 0, total: 2 }];
  await page.reload();
  const design = page.getByRole("button", { name: "Test design", exact: true });
  await expect(design).toHaveAttribute("aria-pressed", "true");
  const panel = page.getByRole("region", { name: "Test design", exact: true });
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const confirm = panel.getByRole("button", { name: /^Confirm and generate/ });
  await panel.getByRole("checkbox", { name: "TP-01" }).uncheck();
  await button("Mind map").click();
  const tree = panel.getByRole("tree");
  await expect(tree.locator('[data-kind=point]')).toHaveCount(3);
  await expect(tree.getByRole("treeitem", { name: /^TP-01/ })).toHaveAttribute("aria-checked", "false");
  await expect(tree.getByRole("checkbox", { name: /TP-03/ })).toHaveCount(0);
  await tree.getByRole("treeitem", { name: /^TP-02/ }).press("Enter");
  await expect(panel.locator("aside")).toContainText("Join a waiting list");
  await expect(confirm).toHaveText("Confirm and generate (1)");
  await button("Filters").click();
  await panel.getByRole("combobox", { name: "Risk" }).selectOption("P0");
  await expect(tree.locator('[data-kind=point]')).toHaveCount(1);
  await button("Select visible").click();
  await expect(button("Generate all checked (2)")).toBeVisible();
  await button("Clear visible").click();
  await button("List").click();
  await expect(panel.getByRole("combobox", { name: "Risk" })).toHaveValue("P0");
  await panel.getByRole("combobox", { name: "Risk" }).selectOption("");
  await expect(panel.getByRole("checkbox", { name: "TP-02" })).toBeChecked();
  await expect(panel.locator("aside")).toContainText("Join a waiting list");
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await design.click();
  await expect(confirm).toHaveText("Confirm and generate (1)");
  expect([changes, writes, requests]).toEqual([[], [], []]);
});

test("distinct same-label points open the matching draft or exact adopted revision", async ({ page }) => {
  await openBatch(page, "en");
  const term = "Reservation status in the reader's account";
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  const panel = page.getByRole("region", { name: "Test design" });
  await expect(panel.locator(".plan-point-name")).toHaveText(Array(6).fill(term));
  await panel.locator('[data-kind="point"] > [data-card] > button[data-action]').filter({ hasText: term }).first().click();
  await panel.getByRole("button", { name: /LIB-01 · Reserve an available book/ }).click();
  await expect(page.locator(".principle-inspector h2")).toHaveText("Reserve an available book");
  await expect(page.locator(".principle-inspector .draft-point")).toContainText(term);
  await page.locator(".workbench-case-filter").getByRole("searchbox").fill(term);
  await expect(page.locator('[data-case-id="saved"] .draft-point')).toContainText(term);
  await expect(page.locator('[data-case-id="same-title"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  await panel.getByRole("button", { name: "Cases", exact: true }).click();
  await panel.getByRole("button", { name: /Join the waitlist for a book on loan/ }).click();
  await expect(page.getByRole("tablist", { name: "Candidate drafts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Case workspace", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".principle-inspector h2")).toHaveText("Join the waitlist for a book on loan");
  await expect(page.locator('[data-case-id="saved"]')).toHaveCount(0);
});

test("plan tree levels, search and keyboard navigation stay local to the selected batch", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { changes, writes } = await openBatch(page, "en");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  const panel = page.getByRole("region", { name: "Test design" });
  const tree = panel.getByRole("tree", { name: "Test plan tree" });
  const search = panel.getByRole("searchbox", { name: "Search test plan" });
  const points = tree.locator('[data-kind="point"]');
  const cases = tree.locator('[data-kind="case"]');
  await expect(points).toHaveCount(6);
  await expect(cases).toHaveCount(0);
  await panel.getByRole("button", { name: "Features", exact: true }).click();
  await expect(points).toHaveCount(0);
  const branch = tree.getByRole("treeitem", { name: /^Reservations ·/ });
  await branch.press("ArrowRight");
  await expect(points).toHaveCount(6);
  await page.keyboard.press("ArrowRight");
  await expect(points.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(cases).toHaveCount(1);
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await tab("Quality").click();
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  await expect(cases).toHaveCount(1);
  await panel.getByRole("button", { name: "Cases", exact: true }).click();
  await expect(cases).toHaveCount(6);
  await search.fill("not-in-library");
  await expect(panel.getByText("No matching test points.")).toBeVisible();
  await search.fill("expired");
  await expect(points).toHaveCount(1);
  await expect(cases).toContainText("Release an expired reservation");
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await tab("Query cases").click();
  await page.getByRole("button", { name: "Test design", exact: true }).click();
  await expect(search).toHaveValue("expired");
  await search.clear();
  await expect(points).toHaveCount(6);
  await expect(cases).toHaveCount(0);
  expect(changes).toEqual([]);
  expect(writes).toEqual([]);
});

test("a laptop fits eight full rows in case review and the list, even while editing in the inspector", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const { changes, writes } = await openBatch(page, "en", false, [
    "Change the pickup branch", "Confirm a pickup", "Check the reservation limit",
    "Send a pickup reminder", "Leave the waiting list", "Show a pickup deadline",
    "Block a suspended account", "Filter by branch", "Sort by pickup date",
  ]);
  const expectEightRows = async (rows: Locator, count: number) => {
    await expect(rows).toHaveCount(count);
    // Intersection accounts for clipping inside the scrollable results pane.
    await expect(rows.first()).toBeInViewport({ ratio: 0.99 });
    await expect(rows.nth(7)).toBeInViewport({ ratio: 0.99 });
  };
  const review = page.getByRole("region", { name: "Candidate results" });
  const summaries = review.locator("summary[data-review-item]");
  await expectEightRows(summaries, 15);
  const width = await review.evaluate(node => node.clientWidth);
  await summaries.first().locator("strong").click();
  const detail = page.getByRole("dialog", { name: "Case details" });
  await expect(detail).toBeVisible();
  const position = await detail.boundingBox();
  for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowDown");
  await expect(detail.locator("h2")).toHaveText("Send a pickup reminder");
  await expect(summaries.nth(9)).toBeInViewport({ ratio: 0.99 });
  expect(await detail.boundingBox()).toEqual(position);
  await page.keyboard.press("Escape");
  await expect(summaries.nth(9)).toBeFocused();
  expect(await review.evaluate(node => node.clientWidth)).toBe(width);
  const chat = page.getByRole("textbox", { name: "Conversation message" });
  await page.getByRole("button", { name: "Hide conversation" }).click();
  await expect(chat).toBeHidden();
  await expect(page.getByRole("button", { name: "Show conversation" })).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => review.evaluate(node => node.clientWidth)).toBeGreaterThan(width);
  await review.getByRole("button", { name: "Edit in chat codex-batch-2" }).click();
  await expect(chat).toBeFocused();
  await expect.poll(() => changes[0]).toEqual([{ kind: "case", candidate_refs: ["codex-batch-2"] }]);

  await openCaseView(page, "list", "drafts");
  const rows = page.locator(".principle-case-row");
  await expectEightRows(rows, 14);
  const draft = rows.filter({ hasText: "Join the waitlist" });
  await expect(draft.locator(".draft-point")).toBeVisible();
  await expect(draft).not.toContainText(/Draft \d+ · v\d+/);
  await expect(page.locator(".principle-case-area > .task-generation-notes")).toHaveCount(0);
  expect(await draft.evaluate(row => {
    const title = row.querySelector("strong")!.getBoundingClientRect();
    const point = row.querySelector(".draft-point")!.getBoundingClientRect();
    return point.left === title.left && point.top > title.bottom;
  })).toBe(true);
  const selection = draft.getByRole("checkbox", { name: /Add to chat/ });
  await expect(selection).toBeChecked();
  await draft.getByRole("button", { name: /^Edit / }).click();
  await expect(page.locator(".principle-inspector").getByLabel("Title", { exact: true })).toBeEditable();
  for (const icon of await page.locator(".principle-viewbar button svg").all()) await expect(icon).toBeVisible();
  await expectEightRows(rows, 14);
  await selection.uncheck();
  await expect.poll(() => changes.at(-1)).toEqual([]);
  await expect(draft.getByRole("checkbox", { name: /Include/ })).toBeChecked();
  expect(writes).toEqual([]);
});

test("the case list submits only the checked matches with their versions", async ({ page }) => {
  await openBatch(page, "en");
  const submitted: unknown[] = [];
  await page.route("**/workspaces/thread/candidates/commit", route => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: { code: "candidate_evidence_conflict", candidate_ids: ["draft-2"] } } });
  });
  await openCaseView(page, "list", "drafts");
  const search = page.locator(".workbench-case-filter").getByRole("searchbox");
  await search.fill("no such draft");
  await expect(page.getByRole("button", { name: "Add checked matches only (0)" })).toBeDisabled();
  await search.fill("Cancel an active reservation");
  await expect(page.getByRole("button", { name: "Add all checked to collection (5)" })).toBeEnabled();
  await page.getByRole("button", { name: "Add checked matches only (1)" }).click();
  await expect.poll(() => submitted).toMatchObject([{ expected_collection_id: "library", candidate_ids: ["draft-2"], candidate_versions: { "draft-2": 1 } }]);
  await expect(page.getByText(/整批未入库.*Cancel an active reservation/)).toBeVisible();
});

test("only checked matches are committed by the filtered action, independently of AI selection", async ({ page }) => {
  await openBatch(page, "en");
  const batch = page.getByTestId("workspace-case-sources");
  const submitted: unknown[] = [];
  await page.route("**/workspaces/thread/candidates/commit", route => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: "candidate_version_conflict" } });
  });
  await batch.getByRole("button", { name: "Add to chat · Draft 2" }).click();
  const search = batch.getByRole("searchbox");
  await search.fill("no such draft");
  await expect(batch.getByRole("button", { name: "Add checked matches only (0)" })).toBeDisabled();
  await search.fill("Cancel an active reservation");
  await expect(batch.getByRole("button", { name: "Add all checked to collection (5)" })).toBeEnabled();
  await batch.getByRole("button", { name: "Add checked matches only (1)" }).click();
  await expect.poll(() => submitted).toMatchObject([{ candidate_ids: ["draft-2"], candidate_versions: { "draft-2": 1 } }]);
  await expect(batch.getByRole("button", { name: "Add all checked to collection (5)" })).toBeEnabled();
  await batch.getByRole("checkbox", { name: "Include codex-batch-3" }).uncheck();
  await expect(batch.getByRole("button", { name: "Add checked matches only (0)" })).toBeDisabled();
  await expect(batch.getByRole("button", { name: "Add all checked to collection (4)" })).toBeEnabled();
  expect(submitted).toHaveLength(1);
});

test("source and text filters limit bulk inclusion without changing AI targets or adopting", async ({ page }, info) => {
  await page.setViewportSize({ width: 1422, height: 800 });
  const { changes, writes } = await openBatch(page, "en");
  const sent: unknown[] = [];
  await page.route("**/workspaces/thread/candidates/inclusion", async route => {
    expect(route.request().method()).toBe("PATCH");
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  const batch = page.locator(".task-result-cases");
  const rows = batch.locator("summary[data-review-item]");
  const bulk = batch.getByRole("group", { name: "Drafts for adoption" });
  const select = bulk.getByRole("button", { name: /^Select / });
  const exclude = bulk.getByRole("button", { name: /^Exclude / });
  const target = batch.getByRole("button", { name: "Add to chat · Draft 2" });
  await expect(select).toBeDisabled();
  await target.click();
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await rows.nth(1).locator("strong").click();
  const drawer = page.getByRole("dialog", { name: "Case details" });
  await expect(drawer.getByTestId("case-source-details")).toBeVisible();
  await expect(drawer.locator(".task-source-badge")).toHaveCount(0);
  await expect(rows.nth(1).locator(".task-source-badge")).toHaveText("Generated");
  await page.screenshot({ path: info.outputPath("review-sources.png"), animations: "disabled" });
  await exclude.click();
  await expect(batch.locator(".task-included-count")).toContainText("0 / 5");
  await expect(drawer.getByRole("checkbox")).not.toBeChecked();
  await expect(exclude).toBeDisabled();
  const all = { "draft-1": 1, "draft-2": 1, "draft-3": 1, "draft-4": 1, "draft-5": 1 };
  expect(sent).toEqual([{ expected_collection_id: "library", candidate_versions: all, included: false }]);
  await select.click();
  await expect(batch.locator(".task-included-count")).toContainText("5 / 5");
  await expect(drawer.getByRole("checkbox")).toBeChecked();
  await page.keyboard.press("Escape");
  await batch.getByRole("button", { name: "Add filter" }).click();
  await batch.getByLabel("Filter 1 field").selectOption({ label: "Source" });
  const source = batch.getByLabel("Filter 1 value");
  await source.selectOption({ label: "Generated" });
  await expect(rows).toHaveCount(5);
  await expect(rows.locator(".task-source-badge")).toHaveText(Array(5).fill("Generated"));
  await batch.getByRole("searchbox").fill("an a");
  await expect(rows).toHaveCount(2);
  await expect(exclude).toHaveText("Exclude matches");
  await exclude.click();
  await expect(batch.locator(".task-included-count")).toContainText("4 / 5");
  expect(sent[2]).toEqual({ expected_collection_id: "library", candidate_versions: { "draft-2": 1 }, included: false });
  await batch.getByRole("searchbox").clear();
  await source.selectOption({ label: "From examples" });
  await expect(rows).toHaveCount(1);
  await expect(rows.locator(".task-source-badge")).toHaveText("From examples");
  await expect(rows.getByRole("checkbox")).toBeChecked();
  await source.selectOption({ label: "Excel reference" });
  await expect(rows).toHaveCount(0);
  await expect(select).toBeDisabled();
  await expect(exclude).toBeDisabled();
  await batch.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(6);
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await expect(rows.nth(2).getByRole("checkbox")).not.toBeChecked();
  await expect(rows.nth(3).getByRole("checkbox")).toBeChecked();
  await expect(rows.nth(4).getByRole("checkbox")).toBeChecked();
  expect(changes).toHaveLength(1);
  expect(sent).toHaveLength(3);
  expect(writes).toEqual([]);
});

test("a failed bulk change keeps all checkboxes and the current draft unchanged", async ({ page }) => {
  await openBatch(page, "zh-CN");
  await page.route("**/workspaces/thread/candidates/inclusion", route =>
    route.fulfill({ status: 409, json: { detail: "candidate_version_conflict" } }));
  const batch = page.locator(".task-result-cases");
  await batch.getByRole("button", { name: "全部排除" }).click();
  await expect(page.getByText(/候选版本或范围已变化/).first()).toBeVisible();
  await expect(batch.locator("summary input:checked")).toHaveCount(5);
  await expect(batch.getByRole("button", { name: "全选", exact: true })).toBeDisabled();
  await expect(batch.getByRole("button", { name: "全部排除" })).toBeEnabled();
});

test("Generate, Adopted and Reuse filter the batch independently of selection and adoption", async ({ page }, info) => {
  await page.setViewportSize({ width: 1560, height: 950 });
  const { changes, writes } = await openBatch(page, "en");
  const batch = page.locator(".task-result-cases");
  const tags = batch.getByRole("group", { name: "Filter by case tag" });
  const rows = batch.locator("summary[data-review-item]");
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(1).locator(".task-source-document")).toHaveCount(0);
  await expect(rows.nth(2).locator(".task-source-document")).toHaveText("Library.pdf / Page 4");
  await expect(rows.nth(2).locator(".task-source-document")).toHaveAttribute("title", "Library.pdf / Page 4");
  await expect(tags.getByRole("button")).toHaveCount(4);
  await expect(tags.getByRole("button", { name: /Generate.*4/ })).toBeVisible();
  await expect(tags.getByRole("button", { name: /Adopted.*1/ })).toBeVisible();
  await expect(tags.getByRole("button", { name: /Reuse.*1/ })).toBeVisible();
  await rows.nth(1).getByRole("button", { name: "Add to chat · Draft 2" }).click();
  await expect.poll(() => changes[0]).toEqual([{ kind: "case", candidate_refs: ["codex-batch-2"] }]);
  await expect(rows.nth(1).locator(".task-source-badge")).toHaveText("Generated");
  await expect(rows.nth(1).getByRole("button", { name: "Add to chat · Draft 2" })).toHaveAttribute("aria-pressed", "true");
  await expect(batch.locator('[data-case-tag="select"]')).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await rows.nth(1).locator("strong").click();
  const detail = page.getByRole("dialog", { name: "Case details" });
  await expect(detail.locator("h2")).toHaveText("Join the waitlist for a book on loan");
  await rows.nth(2).locator("strong").click();
  await expect(detail.locator("h2")).toHaveText("Cancel an active reservation");
  const results = (await batch.boundingBox())!;
  expect(results.x + results.width).toBeLessThanOrEqual((await detail.boundingBox())!.x);
  await page.screenshot({ path: info.outputPath("workspace.png"), animations: "disabled" });
  const resizeErrors: string[] = [];
  page.on("pageerror", error => resizeErrors.push(error.message));
  await page.setViewportSize({ width: 1260, height: 950 });
  await expect.poll(() => detail.evaluate(node => node.matches(":modal"))).toBe(false);
  await expect.poll(async () => {
    const list = (await batch.boundingBox())!;
    return list.x + list.width <= (await detail.boundingBox())!.x;
  }).toBe(true);
  await page.setViewportSize({ width: 1100, height: 950 });
  await expect.poll(() => detail.evaluate(node => node.matches(":modal"))).toBe(true);
  await page.setViewportSize({ width: 1560, height: 950 });
  await expect.poll(() => detail.evaluate(node => node.matches(":modal"))).toBe(false);
  await tags.getByRole("button", { name: /Adopted/ }).click();
  await expect(detail).toHaveCount(0);
  expect(resizeErrors).toEqual([]);
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('[data-case-origin="generate"]')).toBeVisible();
  await expect(rows.getByRole("checkbox")).toHaveCount(0);
  await rows.getByRole("button", { name: "Add to chat · LIB-01" }).click();
  await expect.poll(() => changes[1]?.at(-1)).toEqual({ kind: "case", case_ids: ["saved"] });
  await tags.getByRole("button", { name: /Reuse.*1/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Release an expired reservation");
  await expect(rows.locator(".task-source-badge")).toHaveText("From examples");
  await expect(batch.locator(".task-hidden-targets")).toContainText("2 in chat · 2 outside these results");
  await expect(batch.getByRole("button", { name: /collection \(5\)/ })).toBeEnabled();
  await expect(batch).toContainText("4 cases outside");
  await tags.getByRole("button", { name: /All.*6/ }).click();
  await batch.getByRole("searchbox").fill("LIB-01");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Reserve an available book");
  await batch.getByRole("searchbox").fill("waitlist");
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(page.getByRole("dialog")).toContainText("1 / 1");
  await page.keyboard.press("Escape");
  await batch.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(6);
  await page.reload();
  await expect(rows.getByRole("button", { name: /Add to chat · /, pressed: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Test cases", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Test case list" })).toHaveAttribute("aria-selected", "true");
  const list = page.locator(".principle-case-list");
  await expect(list.locator(".principle-case-row")).toHaveCount(2);
  await expect(list.locator('[data-case-tag="adopted"]')).toHaveCount(1);
  await expect(list.getByRole("checkbox", { name: "Add to chat · LIB-01" })).toBeChecked();
  await expect(page.locator(".workbench-case-filter").getByRole("status")).toContainText("1 in chat");
  await expect(list.locator(".draft-choice")).toHaveCount(0);
  await openCaseView(page, "list", "drafts");
  await expect(list.locator(".principle-case-row")).toHaveCount(5);
  await expect(list.locator('[data-case-tag="adopted"]')).toHaveCount(0);
  await expect(list.locator('[data-case-tag="reuse"]')).toHaveCount(1);
  await expect(list.locator('[data-case-tag="select"]')).toHaveCount(0);
  await expect(list.getByRole("checkbox", { name: /Add to chat · Join the waitlist/ })).toBeChecked();
  await expect(page.locator(".workbench-case-filter").getByRole("status")).toContainText("1 in chat");
  await page.locator(".workbench-case-filter").getByRole("button", { name: /Reuse/ }).click();
  await expect(list.locator(".principle-case-row")).toHaveCount(1);
  await expect(list).toContainText("Release an expired reservation");
  await page.getByRole("button", { name: "Test cases", exact: true }).click();
  await page.locator(".workbench-case-filter").getByRole("button", { name: /Adopted/ }).click();
  await expect(list.locator('[data-case-origin="generate"]')).toBeVisible();
  await list.getByRole("button", { name: /Reserve an available book/ }).click();
  await expect(page.locator(".principle-inspector h2")).toHaveText("Reserve an available book");
  await expect(page.locator('.principle-inspector [data-case-origin="generate"]')).toBeVisible();
  await expect(list.locator(".draft-choice")).toHaveCount(0);
  expect(changes).toHaveLength(2);
  expect(writes).toEqual([]);
});

test("adopted cases retain their source and examples in review, list and mobile details", async ({ page }, info) => {
  const { writes } = await openBatch(page, "en", false, [], "LIB-09 · Overnight pickup");
  const review = page.locator(".task-result-cases");
  const adopted = review.locator('summary[data-review-item]').filter({ hasText: "Reserve an available book" });
  await expect(adopted.locator('[data-case-tag="adopted"]')).toBeVisible();
  await expect(adopted.locator('[data-case-origin="reuse"]')).toBeVisible();
  await adopted.locator("strong").click();
  await expect(page.getByRole("dialog").locator('[data-case-origin="reuse"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test cases", exact: true }).click();
  const list = page.locator(".principle-case-list");
  const row = list.locator('[data-case-id="saved"]');
  await expect(row.locator(".task-source-document")).toHaveText("Source · LIB-09 · Overnight pickup");
  await expect(row.locator('[data-source="examples"]')).toHaveText("From examples", { timeout: 3000 });
  await expect(page.locator(".workbench-case-filter").getByRole("button", { name: /Reuse.*0/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath("origins.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Results & review" }).click();
  await page.locator(".workbench-case-filter").getByRole("button", { name: /Adopted.*1/ }).click();
  await expect(list.locator(".principle-case-row")).toHaveCount(1);
  await expect(row.locator('[data-case-tag="adopted"]')).toBeInViewport();
  await expect(row.locator('[data-case-origin="reuse"]')).toBeInViewport();
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await row.getByTestId("case-source-details").locator("summary").click();
  await expect(row.getByTestId("case-source-details").getByText("LIB-09 · Overnight pickup", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("origins-mobile.png"), animations: "disabled" });
  await row.locator("strong").click();
  const source = page.locator(".principle-inspector").getByTestId("case-source-details");
  await source.locator("summary").click();
  await expect(source.getByText("LIB-09 · Overnight pickup")).toBeVisible();
  expect(writes).toEqual([]);
});

test("closing the workspace from a collapsed conversation restores chat and keeps the active tab and draft choices", async ({ page }) => {
  await page.setViewportSize({ width: 1560, height: 950 });
  const { changes, requests } = await openBatch(page, "en");
  const chat = page.getByRole("textbox", { name: "Conversation message" });
  const divider = page.getByRole("separator", { name: "Resize conversation panel" });
  const review = page.getByRole("region", { name: "Candidate results" });
  const include = review.getByRole("checkbox", { name: "Include codex-batch-3" });
  const plan = page.getByRole("button", { name: "Test design", exact: true });
  await include.uncheck();
  await review.getByRole("searchbox").fill("Cancel");
  await chat.fill("Keep this unsent draft");
  await plan.click();
  await page.getByRole("button", { name: "Hide conversation" }).click();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Close workspace", exact: true }).click();

  await expect(chat).toBeVisible();
  await expect(chat).toHaveValue("Keep this unsent draft");
  await expect(page.locator(".principle-canvas")).toBeHidden();
  await expect(divider).toBeHidden();
  await expect.poll(() => page.locator(".principle-chat").evaluate(node =>
    node.clientWidth / node.parentElement!.clientWidth)).toBeGreaterThan(0.98);
  await page.getByRole("button", { name: "Open workspace", exact: true }).click();
  await expect(divider).toBeVisible();
  await expect(chat).toBeVisible();
  await expect(chat).toHaveValue("Keep this unsent draft");
  await expect(plan).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Case workspace", exact: true }).click();
  await expect(review.getByRole("searchbox")).toHaveValue("Cancel");
  await expect(include).toBeVisible();
  await expect(include).not.toBeChecked();
  expect(changes).toHaveLength(0);
  expect(requests).toHaveLength(0);
});

test("mobile results navigation reopens the workspace after closing it without losing the conversation draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBatch(page, "en");
  const chat = page.getByRole("textbox", { name: "Conversation message" });
  const results = page.getByRole("button", { name: "Results & review", exact: true });
  const close = page.getByRole("button", { name: "Close workspace", exact: true });
  await expect(page.locator(".principle-messages")).toContainText("Generate test cases for book reservations");
  await chat.fill("Keep this mobile draft");
  await results.click();
  await expect(close).toBeInViewport();
  await close.click();
  await expect(chat).toBeVisible();
  await expect(chat).toHaveValue("Keep this mobile draft");
  await expect(results).toHaveAttribute("aria-pressed", "false");
  await results.click();
  await expect(results).toHaveAttribute("aria-pressed", "true");
  await expect(chat).toBeHidden();
  await expect(page.getByRole("region", { name: "Candidate results" })).toBeVisible();
  await expect(close).toBeInViewport();
});

test("workspace tabs separate the review, plan, quality notes, search and collection playlists", async ({ page }) => {
  await page.setViewportSize({ width: 1560, height: 950 });
  const { changes, writes } = await openBatch(page, "en");
  const tabs = page.getByRole("tablist", { name: "Case workspace" });
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
  const sections = page.getByRole("navigation", { name: "Workbench sections" });
  await expect(sections.getByRole("button")).toHaveText(["Test cases 2", "Test design", "Case workspace", "Uploaded files", "Context"], { useInnerText: true });
  await expect(tabs.getByRole("tab")).toHaveText(["Case review", "Quality", "Query cases", "Playlists"], { useInnerText: true });
  await expect(tab("Case review")).toHaveAttribute("aria-selected", "true");
  const results = page.getByRole("region", { name: "Candidate results" });
  await expect(results.getByTestId("candidate-review-notice")).toHaveCount(0);
  await results.getByRole("button", { name: /Adopted.*1/ }).click();
  await results.getByRole("searchbox").fill("LIB-01");
  await tab("Case review").press("ArrowLeft");
  await expect(tab("Playlists")).toBeFocused();
  await sections.getByRole("button", {name: "Test design"}).click();
  await expect(page.getByRole("region", {name: "Test design"})).toContainText("Reservation status in the reader's account");
  await expect(tabs).toBeHidden();
  await expect(results).not.toBeVisible();
  await sections.getByRole("button", {name: "Case workspace"}).click();
  await tab("Quality").click();
  await expect(page.getByTestId("candidate-review-notice")).toBeVisible();
  await tab("Quality").press("ArrowRight");
  await expect(tab("Query cases")).toBeFocused();
  const query = page.getByRole("region", { name: "Query results" });
  await query.getByRole("searchbox").fill("LIB-01");
  await expect(query.locator("tbody tr")).toHaveCount(1);
  await expect(query).toContainText("Reserve an available book");
  await tab("Query cases").press("End");
  await expect(tab("Playlists")).toBeFocused();
  const playlists = page.getByRole("region", { name: "Collection playlists" });
  await playlists.getByText("Book smoke").click();
  await expect(playlists).toContainText("Reserve an available book");
  await expect(playlists).not.toContainText("Other collection");
  await expect(playlists.getByRole("button", { name: /Preview playlist/ })).toHaveCount(0);
  expect(changes).toHaveLength(0);
  await tab("Playlists").press("Home");
  await expect(tab("Case review")).toBeFocused();
  await expect(results.getByRole("searchbox")).toHaveValue("LIB-01");
  await expect(results.getByRole("button", { name: /Adopted.*1/ })).toHaveAttribute("aria-pressed", "true");
  await results.getByRole("button", { name: "Add to chat · LIB-01" }).click();
  await expect.poll(() => changes[0]).toEqual([{ kind: "case", case_ids: ["saved"] }]);
  await tab("Playlists").click();
  await playlists.getByRole("button", { name: "Preview playlist (1)" }).click();
  await expect(page.getByRole("textbox", { name: "Playlist name" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("the mobile map has separate view tabs and unobstructed search and fullscreen actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBatch(page, "en");
  await page.getByRole("button", { name: "Results & review", exact: true }).click();
  const nav = page.locator(".principle-viewbar");
  await nav.getByRole("button", { name: "Test cases", exact: true }).click();
  const tab = page.getByRole("tab", { name: "Mind map", exact: true });
  await tab.click();
  const search = page.locator(".case-map-search");
  const fullscreen = page.getByRole("button", { name: "Enter mind map fullscreen" });
  await expect(search).toBeVisible();
  await expect(fullscreen).toBeInViewport();
  expect(await nav.locator("div").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect((await search.boundingBox())!.x + (await search.boundingBox())!.width).toBeLessThan((await fullscreen.boundingBox())!.x);
  await expect(page.locator(".principle-case-area > .task-generation-notes")).toHaveCount(0);
});

test("narrow source filters support reuse and editing the requested draft", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { changes, writes } = await openBatch(page, "zh-CN");
  await page.getByRole("button", { name: "结果与审阅" }).click();
  const batch = page.locator(".task-result-cases");
  const tags = batch.getByRole("group", { name: "按用例标签筛选" });
  await tags.getByRole("button", { name: /复用/ }).click();
  await expect(batch.locator("summary[data-review-item]")).toHaveCount(1);
  await expect(batch.locator(".task-source-badge")).toHaveText("参考已有用例");
  await tags.getByRole("button", { name: /已生成/ }).click();
  await expect(batch.locator("summary[data-review-item]")).toHaveCount(4);
  expect(await batch.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.getByRole("tablist", { name: "用例工作区" }).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile.png"), animations: "disabled" });
  await page.getByRole("button", { name: "测试设计" }).click();
  const plan = page.getByRole("region", { name: "测试设计" });
  await plan.getByRole("button", { name: "用例", exact: true }).click();
  await expect(plan.locator('[data-kind="case"]')).toHaveCount(6);
  expect(await plan.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile-plan.png"), animations: "disabled" });
  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await page.getByRole("tab", { name: "Playlists" }).click();
  await expect(page.getByText("Book smoke")).toBeVisible();
  await page.getByRole("tab", { name: "用例审阅" }).click();
  await expect(tags.getByRole("button", { name: /已生成/ })).toHaveAttribute("aria-pressed", "true");
  await batch.getByRole("button", { name: "对话修改 codex-batch-3" }).click();
  await expect(page.getByRole("textbox", { name: "对话消息" })).toBeFocused();
  await expect(page.getByRole("region", { name: "对话引用" })).toContainText("Cancel an active reservation");
  await expect.poll(() => changes).toEqual([[{ kind: "case", candidate_refs: ["codex-batch-3"] }]]);
  expect(writes).toEqual([]);
});

test("natural-language edits keep the open review and sync the latest draft with and without a selection", async ({ page }, info) => {
  await page.setViewportSize({ width: 1560, height: 950 });
  const { requests, changes, writes } = await openBatch(page, "en", true);
  const batch = page.locator(".task-result-cases");
  const rows = batch.locator("summary[data-review-item]");
  const chat = page.getByRole("textbox", { name: "Conversation message" });
  const placeholder = await chat.getAttribute("placeholder");
  const detail = page.getByRole("dialog", { name: "Case details" });
  const instruction = "Rename this draft to Waitlist a checked-out book";
  await chat.fill(instruction);
  await batch.getByRole("button", { name: /Generate.*4/ }).click();
  await rows.first().locator("strong").click();
  await detail.getByRole("button", { name: "Edit in chat" }).click();
  await expect(chat).toBeFocused();
  await expect(chat).toHaveValue(instruction);
  await expect(chat).toHaveAttribute("placeholder", placeholder!);
  await expect(page.getByRole("region", { name: "Chat references" })).toContainText("Join the waitlist");
  await expect(page.getByRole("button", { name: /^Rewrite/ })).toHaveCount(0);
  await chat.press("Enter");
  await expect(detail.locator("h2")).toHaveText("Waitlist a checked-out book");
  await expect(detail).toContainText("V2");
  await expect(rows.first()).toContainText("Waitlist a checked-out book");
  await expect(rows.nth(1)).toContainText("Cancel an active reservation");
  await expect(rows).toHaveCount(4);
  await expect(rows.first().locator(".task-source-badge")).toHaveText("Generated");
  await expect(rows.first().getByRole("button", { name: "Add to chat · Draft 2" })).toHaveAttribute("aria-pressed", "true");
  await expect(chat).toHaveValue("");
  expect(requests[0]).toMatchObject({ content: instruction, selection_version: 1,
    targets: [{ kind: "case", candidate_refs: ["codex-batch-2"] }] });
  expect(requests[0]).not.toHaveProperty("workbench_action");
  await page.screenshot({ path: info.outputPath("revised.png"), animations: "disabled" });

  await batch.getByRole("searchbox").fill("Cancel");
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("button", { name: "Add to chat · Draft 3" }).click();
  const hiddenTargets = batch.locator(".task-hidden-targets");
  await expect(hiddenTargets).toContainText("2 in chat · 1 outside these results");
  await hiddenTargets.getByRole("button", { name: "Clear references" }).click();
  await expect(hiddenTargets).toHaveCount(0);
  await expect(batch.getByRole("button", { name: /collection \(5\)/ })).toBeEnabled();
  await batch.getByRole("searchbox").clear();
  await rows.first().locator("strong").click();
  const second = "Rename Cancel an active reservation to Cancel a reservation online";
  await chat.fill(second);
  await chat.press("Enter");
  await expect(rows.nth(1)).toContainText("Cancel a reservation online");
  await expect(detail.locator("h2")).toHaveText("Cancel a reservation online");
  await expect(detail).toContainText("V2");
  await expect(page.getByRole("region", { name: "Chat references" })).toContainText("Cancel a reservation online");
  await detail.getByRole("button", { name: "Previous case" }).click();
  await expect(detail.locator("h2")).toHaveText("Waitlist a checked-out book");
  await expect(rows.nth(1).getByRole("button", { name: "Add to chat · Draft 3" })).toHaveAttribute("aria-pressed", "true");
  await expect(rows.first().getByRole("button", { name: "Add to chat · Draft 2" })).toHaveAttribute("aria-pressed", "false");
  await expect(rows.nth(1).locator(".task-source-badge")).toHaveText("Generated");
  await expect(rows.first().locator(".task-source-badge")).toHaveText("Generated");
  expect(changes.at(-1)).toEqual([]);
  expect(requests[1]).toMatchObject({ content: second, selection_version: 4, targets: [] });
  expect(requests[1]).not.toHaveProperty("workbench_action");
  await page.getByRole("button", { name: "View updated draft" }).last().click();
  await expect(page.locator(".principle-inspector h2")).toHaveText("Cancel a reservation online");
  await page.reload();
  await expect(page.getByRole("tablist", { name: "Candidate drafts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Case workspace", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("checkbox", { name: "Add to chat · Cancel a reservation online" })).toBeChecked();
  await expect(chat).toHaveValue("");
  expect(writes).toEqual([]);
});

test("current collection query, list and map exclude pending drafts after partial adoption", async ({ page }) => {
  await page.setViewportSize({ width: 1560, height: 950 });
  await openBatch(page, "en");
  await page.getByRole("tab", { name: "Query cases", exact: true }).click();
  const query = page.getByRole("region", { name: "Query results" });
  await expect(query.locator("tbody tr")).toHaveCount(2);
  await expect(query).not.toContainText("Join the waitlist");
  await query.getByRole("searchbox").fill("Draft 2");
  await expect(query.locator("tbody tr")).toHaveCount(0);
  await query.getByRole("searchbox").fill("LIB-02");
  await expect(query.locator("tbody tr")).toHaveCount(1);
  await query.getByRole("button", { name: "Locate case" }).click();
  await expect(page.locator(".principle-inspector")).toContainText("LIB-02");
  const rows = page.locator(".principle-case-row");
  await expect(rows).toHaveCount(2);
  await expect(page.locator(".case-view-count")).toContainText("2 test cases");
  await expect(page.locator(".draft-choice")).toHaveCount(0);
  await page.getByRole("tab", { name: "Mind map", exact: true }).click();
  await expect(page.locator(".case-map-node--case")).toHaveCount(2);
  await expect(page.locator(".case-mind-map")).not.toContainText("Join the waitlist");
  await openCaseView(page, "list", "drafts");
  await expect(rows).toHaveCount(5);
  await page.locator(".workbench-case-filter").getByRole("searchbox").fill("Draft 2");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Join the waitlist");
});

test.describe("workspace display language", () => {
  test.use({ locale: "zh-CN", viewport: { width: 1560, height: 950 } });

  test("new case defaults use the display language", async ({ page }) => {
    await openBatch(page);
    await page.goto("/cases/library");
    const editor = page.getByRole("dialog");
    await page.getByRole("button", { name: "New case", exact: true }).first().click();
    await expect(editor.getByLabel("Case type", { exact: true })).toHaveValue("Functional");
    await expect(editor.getByLabel("Source", { exact: true })).toHaveValue("Manual");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator(".language-switcher").click();
    await page.getByRole("button", { name: "新建用例", exact: true }).first().click();
    await expect(editor.getByLabel("用例类型", { exact: true })).toHaveValue("功能");
    await expect(editor.getByLabel("来源", { exact: true })).toHaveValue("人工创建");
  });

  test("English by default, with the user's explicit choice retained across reloads", async ({ page }, info) => {
    await openBatch(page);
    const language = page.locator("html");
    const changeLanguage = page.locator(".language-switcher");
    await expect(page.getByRole("tab", { name: "Case review", exact: true })).toBeVisible();
    await expect(language).toHaveAttribute("lang", "en");
    await page.getByRole("button", { name: "Edit Draft 2", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Case details" });
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Join the waitlist for a book on loan");
    await expect(editor.getByRole("button", { name: "Save and edit next" })).toBeEnabled();
    await expect(editor).toContainText("Current request");
    await page.screenshot({ path: info.outputPath("candidate-editor-en.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Results & review" }).click();
    await page.getByRole("button", { name: "Edit Draft 2", exact: true }).click();
    await expect(editor.getByRole("button", { name: "Save and edit next" })).toBeInViewport();
    await page.screenshot({ path: info.outputPath("mobile-candidate-editor-en.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1560, height: 950 });
    await changeLanguage.click();
    await expect(language).toHaveAttribute("lang", "zh-CN");
    await page.reload();
    await expect(page.getByRole("tab", { name: "用例审阅", exact: true })).toBeVisible();
    await expect(language).toHaveAttribute("lang", "zh-CN");
    await changeLanguage.click();
    await expect(language).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("tab", { name: "Case review", exact: true })).toBeVisible();
    await expect(language).toHaveAttribute("lang", "en");
  });
});

test("grouped references outside the current collection retain their individual titles", async ({ page }) => {
  const { context, writes } = await openBatch(page, "en");
  context.workbench_selection = {
    schema_version: 1, version: 2, active_collection_id: "library",
    targets: [{ kind: "case", case_ids: ["a", "b"], candidate_refs: [] }],
    items: [
      { kind: "asset", ref: "asset:b", case_id: "b", version: "r2", label: "Reserve in person" },
      { kind: "asset", ref: "asset:a", case_id: "a", version: "r1", label: "Reserve online" },
    ],
  };
  await page.reload();
  const refs = page.getByRole("region", { name: "Chat references" });
  await expect(refs.getByRole("listitem")).toHaveText(["CaseReserve online", "CaseReserve in person"], { timeout: 3000 });
  await expect(refs.getByRole("button", { name: /Remove from chat.*Reserve online/ })).toBeVisible();
  expect(writes).toEqual([]);
});

test("Reuse groups adapted, directly reused and example-based drafts while preserving each source", async ({ page }) => {
  const { history } = await openBatch(page, "en");
  for (const [position, action, label] of [[1, "modify", "修改参考 · LIB-02"], [2, "reuse", "复用 · LIB-03"]] as const) {
    const locator = "asset:source-" + position;
    history[position].ref = "plan-" + position;
    history[position].snapshot.source_refs = [{ label, locator, excerpt: JSON.stringify({ source_key: locator, action }) }];
  }
  history[5].snapshot.reference_cases!.push({ ref: "asset:next", version: "r2", label: "LIB-04" });
  await page.reload();
  const review = page.locator(".task-result-cases");
  await review.getByRole("button", { name: /Reuse.*3/ }).click();
  const rows = review.locator("summary[data-review-item]");
  await expect(rows).toHaveCount(3);
  await expect(rows.locator('[data-source="adapted"]')).toHaveText("Adapted");
  await expect(rows.locator('[data-source="reuse"]')).toHaveText("Reused");
  await expect(rows.locator('[data-source="examples"]')).toHaveText("From examples");
  const examples = rows.filter({ hasText: "From examples" }).locator(".task-source-document");
  await expect(examples).toHaveText("2 reference cases");
  await expect(examples).toHaveAttribute("title", /LIB-01.*LIB-04/);
});
