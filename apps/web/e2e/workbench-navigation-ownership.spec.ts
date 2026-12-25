import { expect, test, type Page } from "@playwright/test";
import { openCaseView } from "./open-case-view";

test.use({ viewport: { width: 1530, height: 930 }, video: "off" });

const collection = { id: "books", space_id: "A", name: "图书借阅", lifecycle_status: "maintenance", case_count: 1, mind_map_notes: [] };
const source = {
  id: "one", case_key: "LIB-01", title: "预约图书", module: "预约", priority: "P1", case_type: "功能",
  tags: [], source_refs: [], preconditions: [], source: "manual", steps: [{ action: "提交预约", expected: "预约成功" }],
  current_revision_id: "r1", revision_number: 1, collection_ids: ["books"],
};
const conversation = (space: string, id: string) => ({
  id, space_id: space, title: id, status: "active", collection_id: null, context: {}, messages: [],
  test_briefs: [], candidates: [], workflow_runs: [], operation_history: [], operation_plan: null,
});

async function mockWorkbench(page: Page) {
  const workspace = {
    ...conversation("A", "bound"), collection_id: "books",
    context: {
      active_view: "list", phase: "maintenance", codex_thread: { shared: true, active: true, version: 2 },
      workbench_selection: {
        schema_version: 1, version: 3, active_collection_id: "books", changed_by: "user",
        targets: [{ kind: "case", case_ids: ["one"] }],
        items: [{ ref: "asset:one", kind: "asset", case_id: "one", version: "r1", label: source.title }],
      },
    },
    candidates: [{ id: "draft", ref: "codex-batch-1", generation_job_id: "batch", position: 0, version: 1,
      status: "candidate", included: true, snapshot: { ...source, title: "拒绝重复预约" } }],
    messages: [{ id: "receipt", role: "assistant", intent: "CASE_GENERATE", status: "completed", content: "已采纳",
      target_case_ids: ["one"], citations: [], metadata: { action: "candidates_committed", collection_id: "books",
        adopted: [{ candidate_id: "previous", version: 1, case_id: "one", revision_id: "r1" }] } }],
  };
  const attachment = { id: "doc-A", name: "readme.txt", status: "ready", mime_type: "text/plain", size: 4 };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let json: unknown = [];
    if (path.endsWith("/auth/me")) json = { id: "tester", display_name: "QA",
      spaces: ["A", "B"].map(id => ({ id, name: "Space " + id, role: "owner" })) };
    else if (path.endsWith("/generation-models")) json = { workbench_agent_enabled: true, default_model_id: "auto",
      models: [{ id: "auto", label: "Auto", provider: "Codex App Server" }] };
    else if (path.endsWith("/spaces/A/collections")) json = [collection];
    else if (path.endsWith("/test-cases")) json = [source];
    else if (path.endsWith("/bound")) json = workspace;
    else if (path.endsWith("/conversations/history")) json = {
      items: [{ id: "old", title: "另一条对话", updated_at: "2026-12-01T00:00:00Z" }], next_cursor: null,
    };
    else if (path.endsWith("/conversations")) {
      const space = request.postDataJSON().space_id;
      json = conversation(space, "new-" + space);
    } else if (path.endsWith("/conversations/new-B")) json = conversation("B", "new-B");
    else if (path.endsWith("/conversations/old") || path.endsWith("/conversations/new-A")) json = {
      ...conversation("A", path.split("/").at(-1)!), context: { pending_attachments: [attachment] },
    };
    else if (path.endsWith("/attachments")) json = { source: { id: "source-A", space_id: "A", status: "processing" } };
    else if (path.endsWith("/messages")) return route.fulfill({ status: 409, json: { detail: "codex_thread_version_conflict" } });
    await route.fulfill({ json });
  });
}

async function holdResponse(page: Page, pattern: string) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(pattern, async route => {
    await held;
    await route.fallback();
  }, { times: 1 });
  return {
    started: page.waitForRequest(pattern),
    async resume() {
      const response = page.waitForResponse(pattern);
      release();
      await (await response).finished();
    },
  };
}

const continueOperation = "**/conversation-operations/op/continue-in-new-conversation";
const destinationCases = "**/other/test-cases";

async function openCrossCollectionRequest(page: Page) {
  await mockWorkbench(page);
  const destination = { ...collection, id: "other", name: "空间 A 的其他集合" };
  const current = {
    ...conversation("A", "bound"), collection_id: collection.id, context: { active_view: "list", phase: "maintenance" },
    messages: [{ id: "cross", role: "assistant", intent: "CASE_MODIFY", status: "completed", content: "跨集合变更",
      target_case_ids: [], citations: [], metadata: {
        action: "new_conversation_required", operation_id: "op", requested_collection_id: destination.id,
      } }],
  };
  const fresh = { ...current, id: "fresh", collection_id: destination.id, messages: [] };
  await page.route("**/spaces/A/collections", route => route.fulfill({ json: [collection, destination] }));
  await page.route("**/api/v1/conversations/bound", route => route.fulfill({ json: current }));
  await page.route("**/api/v1/conversations/fresh", route => route.fulfill({ json: fresh }));
  await page.route(continueOperation, route => route.fulfill({ json: fresh }));
  await page.route(destinationCases, route => route.fulfill({
    json: [{ ...source, collection_ids: [destination.id], title: "空间 A 专属用例" }],
  }));
  await page.goto("/workbench/conversations/bound");
  await expect(page.getByRole("button", { name: "新建对话并打开该集合" })).toBeVisible();
}

test("cross-collection continuation publishes the destination only after its cases load", async ({ page }) => {
  await openCrossCollectionRequest(page);
  const cases = await holdResponse(page, destinationCases);
  await page.getByRole("button", { name: "新建对话并打开该集合" }).click();
  await cases.started;
  try {
    await expect(page).toHaveURL(/\/workbench\/conversations\/bound$/);
    await expect(page.locator(".management-stage")).not.toContainText("空间 A 专属用例");
  } finally { await cases.resume(); }
  await expect(page).toHaveURL(/\/workbench\/conversations\/fresh$/);
  await expect(page.locator(".management-stage")).toContainText("空间 A 专属用例");
});

test("a continuation for the wrong space is rejected without switching conversations", async ({ page }) => {
  await openCrossCollectionRequest(page);
  await page.route(continueOperation, route => route.fulfill({
    json: { ...conversation("B", "wrong-space"), collection_id: "other" },
  }));
  await page.getByRole("button", { name: "新建对话并打开该集合" }).click();
  await expect(page.locator(".management-banner-error")).toContainText("目标集合已变化");
  await expect(page).toHaveURL(/\/workbench\/conversations\/bound$/);
  await expect(page.locator(".management-space-switcher select")).toHaveValue("A");
});

for (const [step, pattern] of [
  ["continuation", continueOperation], ["destination cases", destinationCases],
  ["cancellation", "**/conversation-operations/op/cancel"],
] as const) {
  test(`late ${step} cannot reopen the previous space`, async ({ page }) => {
    await openCrossCollectionRequest(page);
    const request = await holdResponse(page, pattern);
    const button = step === "cancellation" ? "取消本次操作" : "新建对话并打开该集合";
    await page.getByRole("button", { name: button }).click();
    await request.started;
    const space = page.locator(".management-space-switcher select");
    const composer = page.locator(".new-conversation__composer");
    try {
      await space.selectOption("B");
      await expect(page).toHaveURL(/\/workbench$/);
      await composer.locator("textarea").fill("B 空间的新消息");
    } finally { await request.resume(); }
    await page.waitForLoadState("networkidle");
    await expect(space).toHaveValue("B");
    await expect(page).toHaveURL(/\/workbench$/);
    await expect(page.locator(".management-stage")).not.toContainText("空间 A 专属用例");
    await expect(composer.locator("textarea")).toHaveValue("B 空间的新消息");
    await expect(composer.locator('button[type="submit"]')).toBeEnabled();
  });
}

test("the global new conversation button starts fresh instead of restoring the last workspace", async ({ page }) => {
  await mockWorkbench(page);
  await page.goto("/workbench/conversations/bound");
  await expect(page.locator(".workbench-thread")).toBeVisible();
  await page.getByRole("button", { name: "空间知识库", exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge$/);

  const start = page.getByRole("button", { name: "新建对话", exact: true });
  await expect(start).toBeInViewport();
  const box = (await start.boundingBox())!;
  expect(page.viewportSize()!.width - box.x - box.width).toBeLessThanOrEqual(32);
  expect(page.viewportSize()!.height - box.y - box.height).toBeLessThanOrEqual(32);
  await start.click();
  await expect(page).toHaveURL(/\/workbench$/);
  const prompt = page.locator(".new-conversation__landing textarea");
  await expect(prompt).toBeFocused();
  await prompt.fill("未发送的内容");
  await expect(start).toHaveCount(0);
  await expect(page.locator(".new-conversation__examples")).toHaveCount(0);
  await page.reload();
  await expect(prompt).toHaveValue("未发送的内容");
  await page.locator(".management-space-switcher select").selectOption("B");
  await expect(prompt).toHaveValue("");
  await page.locator(".management-space-switcher select").selectOption("A");
  await expect(prompt).toHaveValue("未发送的内容");
  await prompt.clear();
  await expect(page.locator(".new-conversation__examples")).toBeVisible();
});

test("the global new conversation button leaves the mobile send button reachable", async ({ page }) => {
  await mockWorkbench(page);
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/workbench/conversations/bound");
  const send = page.locator(".principle-composer .chat-send");
  await page.locator(".principle-composer textarea").fill("测试消息");
  await send.click({ trial: true });
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(page).toHaveURL(/\/workbench$/);
  await expect(page.locator(".new-conversation__landing textarea")).toHaveValue("");
});

test("a late history lookup cannot replace a newly reset blank composer", async ({ page }) => {
  await mockWorkbench(page);
  await page.goto("/workbench");
  await page.locator(".new-conversation__history").click();
  const request = await holdResponse(page, "**/api/v1/conversations/old");
  await page.getByRole("button", { name: /另一条对话/ }).click();
  await request.started;
  const composer = page.locator(".new-conversation__composer textarea");
  try {
    await page.locator(".conversation-history-new").click();
    await composer.fill("本次新对话输入");
  } finally { await request.resume(); }
  await page.waitForLoadState("networkidle");
  await expect(composer).toHaveValue("本次新对话输入");
  await expect(page).toHaveURL(/\/workbench$/);
});

for (const success of [true, false]) {
  test(`sidebar restores an unbound chat after a detached send returns ${success ? 200 : 409}`, async ({ page }) => {
    await mockWorkbench(page);
    const user = { id: "m1", role: "user", content: "第一条消息", status: "completed", metadata: {} };
    const assistant = { ...user, id: "m2", role: "assistant", content: "服务端回复" };
    const path = "**/api/v1/conversations/new-A";
    if (success) {
      await page.route(`${path}/messages`, route => route.fulfill({
        json: { user_message: user, assistant_message: assistant, action: { type: "answer" } },
      }));
    }
    await page.goto("/workbench");
    const composer = page.locator(".new-conversation__composer");
    const request = await holdResponse(page, `${path}/messages`);
    await composer.locator("textarea").fill(user.content);
    await composer.locator('button[type="submit"]').click();
    await request.started;
    try {
      await page.getByRole("button", { name: "空间知识库", exact: true }).click();
      await expect(page).toHaveURL(/\/knowledge$/);
      await expect(composer).toHaveCount(0);
    } finally { await request.resume(); }
    await page.route(path, route => route.fulfill({
      json: { ...conversation("A", "new-A"), messages: success ? [user, assistant] : [] },
    }));
    const refresh = page.waitForResponse(path);
    await page.getByRole("button", { name: "AI 用例工作台", exact: true }).click();
    await refresh;
    await expect(page).toHaveURL(/\/workbench\/conversations\/new-A$/);
    await expect(page.locator(".new-conversation__message--user")).toHaveCount(success ? 1 : 0);
    if (success) await expect(page.locator(".new-conversation__messages")).toContainText(assistant.content);
    await expect(page.locator(".management-banner-error")).toHaveCount(0);
    await expect(composer.locator("textarea")).toHaveValue(success ? "" : user.content);
    await composer.locator("textarea").fill("下一条消息");
    await expect(composer.locator('button[type="submit"]')).toBeEnabled();
  });
}

test("a late failed send cannot clear a newer pending message or its busy state", async ({ page }) => {
  await mockWorkbench(page);
  await page.goto("/workbench");
  const composer = page.locator(".new-conversation__composer");
  const submit = composer.locator('button[type="submit"]');
  const first = await holdResponse(page, "**/conversations/new-A/messages");
  await composer.locator("textarea").fill("旧消息");
  await submit.click();
  await first.started;
  await page.locator(".management-space-switcher select").selectOption("B");
  const second = await holdResponse(page, "**/conversations/new-B/messages");
  await composer.locator("textarea").fill("新消息");
  await submit.click();
  await second.started;
  try {
    await first.resume();
    await composer.locator("textarea").fill("下一条");
    await expect(page.locator(".new-conversation__message--user")).toHaveText("新消息");
    await expect(page.locator(".management-banner-error")).toHaveCount(0);
    await expect(submit).toBeDisabled();
  } finally { await second.resume(); }
  await expect(submit).toBeEnabled();
  await expect(composer.locator("textarea")).toHaveValue("新消息\n下一条");
  await expect(page).toHaveURL(/\/workbench\/conversations\/new-B$/);
  await page.reload();
  await expect(composer.locator("textarea")).toHaveValue("新消息\n下一条");
});

for (const operation of ["upload", "remove", "failed upload"] as const) {
  test(`stale ${operation} cannot rebind the composer after a space switch`, async ({ page }) => {
    await mockWorkbench(page);
    const remove = operation === "remove";
    const pending = remove ? "**/attachments/doc-A" : "**/knowledge-sources/source-A";
    await page.route(pending, async route => {
      if (operation === "failed upload") return route.fulfill({ status: 503, json: { detail: "旧操作失败" } });
      await route.fulfill({ json: remove ? conversation("A", "old") : { id: "source-A", space_id: "A", status: "ready" } });
    });
    await page.goto(remove ? "/workbench/conversations/old" : "/workbench");
    const request = await holdResponse(page, pending);
    const composer = page.locator(".new-conversation__composer");
    if (remove) await composer.getByRole("button", { name: "移除 readme.txt" }).click();
    else await composer.locator('input[type="file"]').setInputFiles({
      name: "readme.txt", mimeType: "text/plain", buffer: Buffer.from("test"),
    });
    await request.started;
    const space = page.locator(".management-space-switcher select");
    const destination = remove ? "A" : "B";
    try {
      await space.selectOption("B");
      await expect(page).toHaveURL(/\/workbench$/);
      await expect(composer).toBeVisible();
      if (remove) await space.selectOption("A");
      await expect(space).toHaveValue(destination);
      await composer.locator("textarea").fill("新空间的消息");
    } finally { await request.resume(); }
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".management-banner-error")).toHaveCount(0);
    await expect(composer).not.toContainText("readme.txt");
    const sent = page.waitForRequest("**/messages");
    await composer.locator('button[type="submit"]').click();
    expect((await sent).url()).toContain(`/conversations/new-${destination}/messages`);
  });
}

for (const draft of [false, true]) {
  test(`leaving an edited ${draft ? "draft" : "official case"} requires explicit discard`, async ({ page }) => {
    await mockWorkbench(page);
    await page.goto("/workbench/conversations/bound");
    await openCaseView(page, "list", draft ? "drafts" : "collection");
    await page.getByRole("button", { name: draft ? "编辑 拒绝重复预约" : "编辑 LIB-01", exact: true }).click();
    const field = page.locator(".principle-inspector").getByLabel(draft ? "标题" : "用例名称", { exact: true });
    await field.fill("保留未保存的编辑");
    const dialogs: string[] = [];
    page.on("dialog", async dialog => {
      dialogs.push(dialog.type());
      if (dialogs.length === 5) await dialog.accept();
      else await dialog.dismiss();
    });
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    expect(dialogs).toEqual(["confirm"]);
    await expect(field).toHaveValue("保留未保存的编辑");
    await page.locator(".management-space-switcher select").selectOption("B");
    await expect(page.locator(".management-space-switcher select")).toHaveValue("A");
    await page.locator(".principle-canvas-actions").getByRole("button", { name: "历史对话" }).click();
    await page.getByRole("button", { name: /另一条对话/ }).click();
    expect(dialogs).toHaveLength(3);
    await expect(field).toHaveValue("保留未保存的编辑");
    await page.getByRole("button", { name: "查看正式集合" }).click();
    expect(dialogs).toHaveLength(4);
    await expect(field).toHaveValue("保留未保存的编辑");
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    await expect(page.locator(".new-conversation__composer")).toBeVisible();
    expect(dialogs).toHaveLength(5);
  });
}

test("sidebar Workbench keeps the bound selection and shared Thread on a stale send", async ({ page }) => {
  await mockWorkbench(page);
  await page.goto("/workbench/conversations/bound");
  const refs = page.getByRole("region", { name: "对话引用", exact: true });
  await expect(refs).toBeVisible();
  await expect(page.locator(".workbench-thread")).toContainText("#3");
  await page.locator(".management-nav nav button.is-active").click();
  await expect(refs).toBeVisible();
  await page.getByRole("button", { name: "空间知识库", exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge$/);
  await page.getByRole("button", { name: "AI 用例工作台", exact: true }).click();
  await expect(page).toHaveURL(/\/workbench\/conversations\/bound$/);
  const chat = page.locator(".new-conversation__composer textarea, .principle-composer textarea");
  await chat.fill("解释所选用例");
  const sent = page.waitForRequest("**/messages");
  await chat.press("Enter");
  const post = await sent;
  expect(post.url()).toContain("/conversations/bound/messages");
  expect(post.postDataJSON()).toMatchObject({
    codex_thread_version: 2, selection_version: 3, targets: [{ kind: "case", case_ids: ["one"] }],
  });
  await expect(refs).toBeVisible();
  await expect(chat).toHaveValue("解释所选用例");
});
