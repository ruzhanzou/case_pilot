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
    } else if (path.endsWith("/conversations/old") || path.endsWith("/conversations/new-A")) json = {
      ...conversation("A", path.split("/").at(-1)!), context: { pending_attachments: [attachment] },
    };
    else if (path.endsWith("/attachments")) json = { source: { id: "source-A", space_id: "A", status: "processing" } };
    else if (path.endsWith("/messages")) return route.fulfill({ status: 409, json: { detail: "codex_thread_version_conflict" } });
    await route.fulfill({ json });
  });
}

for (const operation of ["upload", "remove", "failed upload"] as const) {
  test(`stale ${operation} cannot rebind the composer after a space switch`, async ({ page }) => {
    await mockWorkbench(page);
    const remove = operation === "remove";
    const pending = remove ? "**/attachments/doc-A" : "**/knowledge-sources/source-A";
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(pending, async route => {
      await held;
      if (operation === "failed upload") return route.fulfill({ status: 503, json: { detail: "旧操作失败" } });
      await route.fulfill({ json: remove ? conversation("A", "old") : { id: "source-A", space_id: "A", status: "ready" } });
    });
    await page.goto(remove ? "/workbench/conversations/old" : "/workbench");
    const started = page.waitForRequest(pending);
    const composer = page.locator(".new-conversation__composer");
    if (remove) await composer.getByRole("button", { name: "移除 readme.txt" }).click();
    else await composer.locator('input[type="file"]').setInputFiles({
      name: "readme.txt", mimeType: "text/plain", buffer: Buffer.from("test"),
    });
    await started;
    const space = page.locator(".management-space-switcher select");
    const destination = remove ? "A" : "B";
    const completed = page.waitForResponse(pending);
    try {
      await space.selectOption("B");
      await expect(page).toHaveURL(/\/workbench$/);
      await expect(composer).toBeVisible();
      if (remove) await space.selectOption("A");
      await expect(space).toHaveValue(destination);
      await composer.locator("textarea").fill("新空间的消息");
    } finally { release(); }
    await (await completed).finished();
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
    const create = page.locator(".principle-new-conversation");
    await create.click();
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
    await create.click();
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
