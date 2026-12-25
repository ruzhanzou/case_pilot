import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_CODEX_REAL_ACCEPTANCE !== "1", "Requires the live Codex model stack");
test.use({ trace: "off", video: "off", screenshot: "off", viewport: { width: 1440, height: 920 } });

async function lockerWorkspace(page: Page, info: TestInfo, scenario: "reference" | "coverage") {
  test.setTimeout(900_000);
  const origin = process.env.CASEPILOT_E2E_API_URL;
  if (!origin || !process.env.CASEPILOT_E2E_BASE_URL) {
    throw new Error("Set both live acceptance service URLs");
  }
  const api = origin.replace(/\/$/, "") + "/api/v1";
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), `POST ${path} returned ${response.status()}`).toBeTruthy();
    return response.json();
  };
  const get = async (path: string) => {
    const response = await page.request.get(api + path);
    expect(response.ok(), `GET ${path} returned ${response.status()}`).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: `live-${scenario}-${crypto.randomUUID()}@casepilot.test`,
    password: `Live-${crypto.randomUUID()}!`, display_name: scenario === "reference" ? "参考生成验收" : "补缺执行验收",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "智能取件柜" });
  const official = `/collections/${collection.id}/test-cases`;
  const original = await post(official, {
    title: "有效取件码打开柜门", module: "取件", priority: "P1",
    preconditions: ["包裹已入柜，取件码有效，柜门关闭"],
    steps: [{ action: "在取件柜输入有效取件码并点击确认", expected: "对应柜门打开" }],
  });
  const source = {
    id: original.id, current_revision_id: original.current_revision_id, title: original.title,
    module: original.module, priority: original.priority, preconditions: original.preconditions,
    steps: original.steps,
  };
  const { id } = await post("/conversations", { collection_id: collection.id });
  const chat = `/conversations/${id}`;
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench" + chat);
  await page.getByRole("switch", { name: "先确认测试点" }).click();
  const prompt = page.getByRole("textbox", { name: "对话消息", exact: true });
  const tools = page.getByRole("button", { name: "工具", exact: true });
  const flow = page.getByRole("region", { name: "用例操作" });
  await expect(prompt).toBeEnabled();
  const model = await page.getByLabel("生成模型", { exact: true }).locator("option:checked").innerText();
  const submit = async (phase: string, send: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === api + chat + "/messages",
        { timeout: 210_000 }),
      send(),
    ]);
    expect(response.ok(), `${phase} returned ${response.status()}`).toBeTruthy();
    const body = response.request().postDataJSON();
    const turn = await response.json();
    const agent = turn.assistant_message.metadata.workbench_agent;
    const receipts = agent.receipts.map((row: { tool: string }) => row.tool);
    await info.attach(phase, {
      contentType: "application/json",
      body: JSON.stringify({
        model, receipts, type: turn.action.type, status: agent.agent_turn_status,
        error: agent.error_code, usage: agent.completion?.codex_reported_usage,
      }),
    });
    expect(agent.agent_turn_status, agent.error_code ?? phase).toBe("completed");
    expect(turn.conversation_id).toBe(id);
    expect(body.codex_thread_version).toBe(0);
    return { body, action: turn.action, receipts };
  };
  return { user, collection, id, api, get, chat, official, source, prompt, tools, flow, submit };
}

test("live Codex uses a formal example and adopts only the twice-renamed candidate", async ({ page }, info) => {
  const { get, chat, official, source, prompt, tools, flow, submit } = await lockerWorkspace(page, info, "reference");
  await prompt.fill("请在当前集合检索正式用例「有效取件码打开柜门」，列出匹配项供我引用。");
  await tools.click();
  const search = await submit("search", () => flow.getByRole("button", { name: /^检索已有/ }).click());
  expect(search.body.workbench_action).toBe("search");
  const matches = page.getByRole("region", { name: "查询结果" });
  await expect(matches).toContainText(source.title);
  await matches.getByRole("button", { name: "仅引用此条", exact: true }).click();
  await expect(prompt).toBeFocused();
  const initialTitle = "过期取件码拒绝开柜";
  await prompt.fill(
    "请读取选中的正式用例作为格式参考，保留原件。只设计一个新测试点和一条候选，" +
    `标题为「${initialTitle}」。包裹已入柜，取件码已过期，柜门关闭。` +
    "用户在取件柜输入该过期取件码并点击确认后，屏幕显示错误码 E731，柜门保持关闭。" +
    "只验证这一次提交，不增加其他场景，先提交测试设计供我确认。",
  );
  await tools.click();
  await flow.getByLabel("本次新增").selectOption("1");
  const plan = await submit("reference", () => flow.getByRole("button", { name: /^参考生成/ }).click());
  expect(plan.body).toMatchObject({ workbench_action: "reference", requested_case_count: 1 });
  expect(plan.action).toMatchObject({
    type: "test_design", status: "awaiting_confirmation", version: 1, point_count: 1,
  });
  const design = page.getByRole("region", { name: "设计版本" });
  const confirm = design.getByRole("button", { name: /^生成候选用例 \(1\)/ });
  await expect(confirm).toBeEnabled();
  expect((await get(chat)).candidates).toHaveLength(0);
  expect(await get(official)).toMatchObject([source]);
  await page.screenshot({ path: info.outputPath("reference-design.png"), animations: "disabled" });
  await confirm.click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".task-result-cases summary[data-review-item]")).toHaveCount(1);
  const { candidates } = await get(chat);
  expect(candidates).toHaveLength(1);
  const [draft] = candidates;
  expect(draft).toMatchObject({
    version: 1, included: true, snapshot: {
      title: initialTitle, design_version: 1, test_point_ids: [expect.any(String)],
      reference_cases: [{ ref: "asset:" + source.id, version: source.current_revision_id }],
    },
  });
  const steps: { action: string; expected: string }[] = draft.snapshot.steps;
  expect(steps.map(step => step.action).join(" ")).toMatch(/输入.*取件码.*确认/);
  const results = steps.map(step => step.expected).join(" ");
  expect(results).toContain("E731");
  expect(results).toMatch(/柜门.*(关闭|未打开|不打开|未开启|不开启)/);

  await openCaseView(page, "list", "drafts");
  const candidate = page.locator(".draft-choice").getByLabel(/加入对话/);
  await candidate.check();
  const references = page.getByRole("region", { name: "对话引用" });
  await expect(references).toContainText(source.title);
  await expect(references).toContainText(initialTitle);
  await references.getByRole("button", { name: "仅引用候选" }).click();
  await expect(references).not.toContainText(source.title);
  await expect(references).toContainText(initialTitle);
  await expect(candidate).toBeChecked();

  const titles = ["过期取件码提交后柜门保持关闭", "过期取件码显示E731且柜门保持关闭"];
  for (const [index, title] of titles.entries()) {
    const version = index + 2;
    const change = `仅原位修改已选中的这一条候选用例，把标题精确改为「${title}」。` +
      "保留其余所有字段和步骤，不新增候选，不修改正式用例。";
    await prompt.fill(change);
    const edit = await submit(`revision-${version}`, () => prompt.press("Enter"));
    expect(edit.body).toMatchObject({
      content: change, targets: [{ kind: "case", case_ids: [], candidate_refs: [draft.ref] }],
    });
    expect(edit.body).not.toHaveProperty("workbench_action");
    expect(edit.receipts).toEqual(expect.arrayContaining(["query_candidates", "revise_case_drafts"]));
    expect(edit.action).toMatchObject({
      mode: "rewrite", status: "awaiting_review", candidate_ids: [draft.id],
      edits: [{ id: draft.id, version, changed_fields: ["title"], title }],
    });
    await expect(candidate).toHaveAccessibleName("加入对话 · " + title);
    await expect(candidate).toBeChecked();
    const current = await get(chat);
    expect(current.context.codex_thread).toMatchObject({ active: true, version: 0 });
    expect(current.candidates).toHaveLength(1);
    expect(current.candidates[0]).toMatchObject({ id: draft.id, ref: draft.ref, version });
    expect(current.candidates[0].snapshot).toEqual({ ...draft.snapshot, title, last_edit: "rewrite" });
    expect(await get(official)).toMatchObject([source]);
  }

  await tools.click();
  await flow.getByRole("button", { name: "核对入库" }).click();
  await expect(flow).toContainText(titles[1]);
  await page.screenshot({ path: info.outputPath("reference-v3.png"), animations: "disabled" });
  const [commit] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/candidates/commit")),
    flow.getByRole("button", { name: /^确认入库/ }).click(),
  ]);
  expect(commit.ok(), `Adoption returned ${commit.status()}`).toBeTruthy();
  expect(commit.request().postDataJSON()).toMatchObject({
    candidate_ids: [draft.id], candidate_versions: { [draft.id]: 3 },
  });
  const adopted = await commit.json();
  expect(adopted).toHaveLength(1);
  expect(adopted[0].id).not.toBe(source.id);
  expect(adopted[0]).toMatchObject({ title: titles[1], steps });
  await expect(candidate).toHaveCount(0);
  await page.reload();
  await expect(prompt).toBeEnabled();
  expect((await get(chat)).candidates).toHaveLength(0);
  const rows = await get(official);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining(source),
    expect.objectContaining({
      id: adopted[0].id, current_revision_id: adopted[0].current_revision_id,
      title: titles[1], steps: adopted[0].steps,
    }),
  ]));
});

test("live Codex fills only the missing point and pins its adoption to an unstarted manual task", async ({ page }, info) => {
  const { user, collection, id, api, get, chat, official, source, prompt, tools, flow, submit } =
    await lockerWorkspace(page, info, "coverage");
  const byButton = (name: RegExp) => flow.getByRole("button", { name });
  const space = "/spaces/" + user.spaces[0].id;
  const turns: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url() === api + chat + "/messages") {
      turns.push(request.postDataJSON().workbench_action);
    }
  });
  await prompt.fill(
    "仅分析这两条独立需求的覆盖情况，检索当前集合全部正式用例并逐条读取步骤和预期。" +
    "请分别给出两个测试点的覆盖判定和理由，先不生成候选。" +
    "① 包裹已入柜，柜门关闭。输入有效取件码并点击确认，对应柜门打开。" +
    "② 包裹已入柜，柜门关闭。输入过期取件码并点击确认，屏幕显示 E731，柜门保持关闭。",
  );
  await tools.click();
  const analysis = await submit("coverage", () => byButton(/^分析覆盖/).click());
  expect(analysis.body.workbench_action).toBe("coverage");
  expect(analysis.receipts).toContain("analyze_coverage");
  expect(analysis.action).toMatchObject({
    type: "coverage", status: "completed", report: {
      collection_id: collection.id, observed_count: 1, partial_search: false,
      sources: [{ ref: "asset:" + source.id, version: source.current_revision_id, details: true }],
    },
  });
  const report = analysis.action.report;
  expect(report.points).toHaveLength(2);
  const covered = report.points.find((point: { status: string }) => point.status === "covered");
  const missing = report.points.find((point: { status: string }) => point.status === "missing");
  expect(covered).toMatchObject({ refs: ["asset:" + source.id] });
  expect(covered.point + covered.reason).toMatch(/有效.*(开启|开柜|打开|开门)/);
  expect(missing).toBeDefined();
  expect(missing.point + missing.reason).toContain("过期");
  expect(missing.point + missing.reason).toContain("E731");
  await expect(page.getByRole("button", { name: "测试设计" })).toHaveAttribute("aria-pressed", "true");
  await tools.click();
  await expect(flow.locator('[data-status="covered"]')).toHaveText("已覆盖");
  await expect(flow.locator('[data-status="missing"]')).toHaveText("缺失");
  await page.screenshot({ path: info.outputPath("coverage-report.png"), animations: "disabled" });
  const plan = await submit("fill-gaps", () => byButton(/^补充生成 · 1$/).click());
  expect(plan.body).toMatchObject({ workbench_action: "fill_gaps", coverage_report_id: report.id });
  expect(plan.action).toMatchObject({
    type: "test_design", status: "awaiting_confirmation", version: 1, point_count: 1,
  });
  const design = page.getByRole("region", { name: "设计版本" });
  const confirm = design.getByRole("button", { name: /^生成候选用例 \(1\)/ });
  await expect(confirm).toBeEnabled();
  await page.reload();
  await expect(confirm).toBeEnabled();
  await expect(design).toContainText("覆盖补充");
  const refreshed = await get(chat);
  expect(refreshed.context.codex_flows[collection.id].coverage).toEqual(report);
  // Both explicit shortcuts use their own restricted tools and leave the chat thread untouched.
  expect(refreshed.context.codex_thread).toMatchObject({ active: false, version: 0 });
  await expect(page.getByRole("button", { name: "压缩 Thread", exact: true })).toBeDisabled();
  expect(refreshed.candidates).toEqual([]);
  expect(await get(official)).toMatchObject([source]);
  await page.screenshot({ path: info.outputPath("gap-design-reloaded.png"), animations: "disabled" });
  await confirm.click();
  await expect(page.getByRole("tab", { name: "用例审阅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".task-result-cases summary[data-review-item]")).toHaveCount(1);
  const { candidates } = await get(chat);
  expect(candidates).toHaveLength(1);
  const [draft] = candidates;
  expect(draft).toMatchObject({
    version: 1, included: true, snapshot: {
      coverage_gap: missing.id, coverage_point: missing.point, coverage_report_id: report.id,
      design_version: 1, test_point_ids: [expect.any(String)],
      source_refs: expect.arrayContaining([expect.objectContaining({
        locator: "conversation_message:" + report.message_id,
      })]),
    },
  });
  const steps: { action: string; expected: string }[] = draft.snapshot.steps;
  expect([...draft.snapshot.preconditions, ...steps.map(step => step.action)].join(" ")).toContain("过期");
  expect(steps.map(step => step.action).join(" ")).toMatch(/输入.*取件码.*确认/);
  const expected = steps.map(step => step.expected).join(" ");
  expect(expected).toContain("E731");
  expect(expected).toMatch(/柜门.*(关闭|未打开|不打开|未开启|不开启)/);

  const send = async (path: string, click: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === api + path),
      click(),
    ]);
    expect(response.ok(), `POST ${path} returned ${response.status()}`).toBeTruthy();
    return response.json();
  };
  await tools.click();
  await byButton(/^核对入库$/).click();
  await expect(flow).toContainText(draft.snapshot.title);
  await expect(flow).toContainText("E731");
  expect(await get(official)).toMatchObject([source]);
  const workspace = "/workspaces/" + id;
  const adopted = await send(workspace + "/candidates/commit", () => byButton(/^确认入库 · 1$/).click());
  expect(adopted).toMatchObject([{ title: draft.snapshot.title, steps }]);
  const version = {
    id: adopted[0].id, current_revision_id: adopted[0].current_revision_id, title: draft.snapshot.title,
  };
  expect(version.id).not.toBe(source.id);
  const pins = [{ case_id: version.id, revision_id: version.current_revision_id }];
  const playlistName = "取件码过期回归";
  const taskName = "过期取件码手工验证";
  const approve = async (kind: "playlist" | "execute_task", click: () => Promise<void>) => {
    const list = kind === "playlist";
    const proposal = await send(workspace + (list ? "/playlist-proposals" : "/task-proposals"), click);
    expect(proposal).toMatchObject({
      kind, source: "workbench", status: "pending", execution_started: false,
      requires_confirmation: true, payload: { cases: pins }, preview: [{ ...pins[0], title: version.title }],
    });
    const card = page.getByRole("region", { name: list ? "创建 Playlist" : "创建执行任务", exact: true });
    await expect(card.getByRole("listitem")).toHaveText([version.title + " · v1"]);
    await expect(card).toContainText("不启动执行");
    if (list) expect(await get(space + "/playlists")).toEqual([]);
    expect(await get(space + "/execution-runs")).toEqual([]);
    const created = await send(workspace + "/codex-execution-proposals/" + proposal.id + "/confirm",
      () => card.getByRole("button", { name: "确认创建" }).click());
    expect(created).toMatchObject({
      kind, status: "created", case_count: 1, execution_started: false, revision_pins: pins, proposal_id: proposal.id,
    });
    return created;
  };
  await tools.click();
  await byButton(/^用上次入库用例创建 Playlist · 1$/).click();
  await page.getByLabel("Playlist 名称", { exact: true }).fill(playlistName);
  const playlist = await approve("playlist", () => page.getByRole("button", { name: "预览 Playlist" }).click());
  expect(await get("/playlists/" + playlist.resource_id)).toMatchObject({
    name: playlistName, source_collection_ids: [collection.id],
    cases: [{ case_id: version.id, available: true, test_case: version }],
  });
  const cards = page.locator(".flow-receipts");
  await expect(cards).toContainText(playlistName);
  await tools.click();
  await flow.getByLabel("任务描述").fill(taskName);
  const task = await approve("execute_task", () => byButton(/^预览执行任务/).click());
  expect(task).toMatchObject({ assigned_to: user.id, record_status: "not_run" });
  await expect(cards).toContainText(taskName);
  await page.reload();
  await cards.getByText(taskName).click();
  await expect(page.locator(".execution-header h1")).toHaveText(taskName);
  await expect(page.locator(".execution-queue__item")).toHaveCount(1);
  await expect(page.locator(".execution-queue__item")).toContainText(version.title);
  await expect(page.locator(".execution-queue__status--not_run")).toHaveText("未执行");
  expect(await get("/execution-runs/" + task.resource_id)).toMatchObject({
    creator_id: user.id, assignee_ids: [user.id], description: taskName, completed_at: null,
    source_type: "playlist", source_name: playlistName, playlist_id: playlist.resource_id,
    records: [{
      test_case: version, status: "not_run", assignee_id: user.id,
      completed_step_ids: [], actual_result: "", defect_ref: "",
    }],
  });
  const rows = await get(official);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([expect.objectContaining(source), expect.objectContaining(version)]));
  expect(turns).toEqual(["coverage", "fill_gaps"]);
  await page.screenshot({ path: info.outputPath("manual-task-not-run.png"), animations: "disabled" });
});
