import { expect, test, type Page } from "@playwright/test";

async function openWorkspace(page: Page, locale: "zh-CN" | "en" = "zh-CN", mode: "conflict" | "automatic" = "conflict") {
  await page.route("**/favicon.svg", route => route.fulfill({ status: 204 }));
  await page.addInitScript(language => localStorage.setItem("casepilot.locale.v1", language), locale);
  const collection = { id: "books", space_id: "space", name: "续借图书", lifecycle_status: "maintenance",
    case_count: 0, mind_map_notes: [] };
  const thread = { version: 6, active: true, shared: true };
  const workspace = {
    id: "thread", collection_id: collection.id, space_id: "space", status: "active", title: collection.name,
    context: { active_view: "list", phase: "maintenance", codex_thread: thread, draft_text: "", draft_revision: 0 },
    workflow_runs: [], test_briefs: [], candidates: [], candidate_history: [],
    messages: [{ id: "first", role: "user", status: "completed", content: "保留这条消息",
      metadata: {}, citations: [], target_case_ids: [], created_at: "2026-01-01T10:00:00Z" }],
  };
  const resets: unknown[] = [];
  const compactions: unknown[] = [];
  const sentVersions: number[] = [];
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "user", display_name: "QA",
      spaces: [{ id: "space", name: "Library", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { default_model_id: "auto",
      models: [{ id: "auto", provider: "Codex App Server", label: "Codex" }] };
    else if (path.endsWith("/collections")) data = [collection];
    else if (path.endsWith("/collections/books")) data = collection;
    else if (path.endsWith("/workspaces/thread/codex-thread/compact")) {
      compactions.push(request.postDataJSON());
      if (compactions.length === 1) return route.fulfill({ status: 502, json: { detail: "codex_thread_compaction_failed" } });
      data = workspace;
    } else if (path.endsWith("/workspaces/thread/codex-thread/reset")) {
      resets.push(request.postDataJSON());
      thread.version++;
      thread.active = false;
      data = workspace;
    } else if (path.endsWith("/conversations/thread/messages")) {
      sentVersions.push(request.postDataJSON().codex_thread_version);
      if (mode === "automatic") {
        const number = ++thread.version + 1;
        const reason = sentVersions.length === 1 ? "scope" : "recovery";
        const user = { ...workspace.messages[0], id: `user-${number}`, content: request.postDataJSON().content,
          created_at: `2026-01-01T10:0${sentVersions.length}:00Z`, metadata: { codex_thread_switch: { number, reason } } };
        const answer = { ...user, id: `reply-${number}`, role: "assistant", content: "已读取当前工作台。", metadata: {} };
        workspace.messages.push(user, answer);
        return route.fulfill({ json: { conversation_id: workspace.id, user_message: user, assistant_message: answer,
          intent: "SMALL_TALK", action: { type: "small_talk", status: "completed" }, operation_plan: null } });
      }
      if (sentVersions.length === 1) {
        thread.version++;
        thread.active = true;
        return route.fulfill({ status: 409, json: { detail: "codex_thread_version_conflict" } });
      }
      return route.fulfill({ status: 409, json: { detail: "codex_thread_busy" } });
    } else if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: "" });
    else if (path.endsWith("/thread") || path.endsWith("/workspace")) {
      const edit = request.postDataJSON();
      if (edit?.draft_text !== undefined) {
        workspace.context.draft_text = edit.draft_text;
        workspace.context.draft_revision++;
      }
      data = workspace;
    }
    await route.fulfill({ json: data });
  });

  await page.goto("/workbench/conversations/thread");
  return { resets, compactions, sentVersions };
}

test("a new shared Thread keeps history and drafts, and stale sends require manual retry", async ({ page }, info) => {
  const { resets, compactions, sentVersions } = await openWorkspace(page);
  const prompt = page.getByRole("textbox", { name: "对话消息" });
  const notice = page.locator(".workbench-thread");
  await prompt.fill("调整续借上限");
  const compact = page.getByRole("button", { name: "压缩 Thread" });
  const modal = page.getByRole("dialog");
  await expect(notice).toContainText("共享 Thread #7");
  await expect(notice).not.toContainText("轮对话片段");
  await page.screenshot({ path: info.outputPath("active.png") });
  await compact.click();
  await expect(modal).toHaveAccessibleName(/压缩.*#7/);
  await expect(modal).toContainText("细节");
  await expect(modal.getByRole("button", { name: "取消" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(compact).toBeFocused();
  expect(compactions).toHaveLength(0);
  await compact.click();
  await modal.getByRole("button", { name: "确认压缩" }).click();
  await expect(notice.getByRole("alert")).toContainText("压缩失败");
  expect(compactions).toHaveLength(1);
  await compact.click();
  await modal.getByRole("button", { name: "确认压缩" }).click();
  await expect(notice.getByRole("status")).toContainText("已压缩");
  expect(compactions).toEqual(Array(2).fill({ base_version: 6, expected_collection_id: "books" }));
  await expect(prompt).toHaveValue("调整续借上限");
  const reset = page.getByRole("button", { name: "新建 Thread" });
  await reset.click();
  await expect(modal).toContainText(/20 轮对话片段.*5 个可用附件.*索引/);
  await expect(modal).toContainText("所有成员");
  await page.screenshot({ path: info.outputPath("switch-confirmation.png") });
  await modal.getByRole("button", { name: "取消" }).click();
  expect(resets).toHaveLength(0);
  await reset.click();
  await modal.getByRole("button", { name: "新建并切换" }).click();
  await expect(notice.getByRole("status")).toContainText("已切换到 Thread #8");
  await expect(notice).toContainText("共享 Thread #8");
  await expect(notice).toContainText("待启用");
  await page.screenshot({ path: info.outputPath("switched.png") });
  await expect(compact).toBeDisabled();
  expect(resets).toEqual([{ base_version: 6, expected_collection_id: "books" }]);
  await expect(page.getByText("保留这条消息", { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue("调整续借上限");
  await prompt.press("Enter");
  await expect(notice.getByRole("alert")).toContainText("已更新");
  await expect(notice).toContainText("共享 Thread #9");
  await expect(prompt).toHaveValue("调整续借上限");
  expect(sentVersions).toEqual([7]);
  await prompt.press("Enter");
  await expect(notice.getByRole("alert")).toContainText("稍后重试");
  await expect(prompt).toHaveValue("调整续借上限");
  expect(sentVersions).toEqual([7, 8]);
});

test("automatic Thread changes appear before the corresponding user messages and survive reload", async ({ page }, info) => {
  const { sentVersions } = await openWorkspace(page, "zh-CN", "automatic");
  const prompt = page.getByRole("textbox", { name: "对话消息" });
  const thread = page.locator(".workbench-thread");
  const messages = page.locator(".principle-messages");
  const labels = ["已切换到 Thread #8 · 工作区设置或可用资料已变化", "已切换到 Thread #9 · 原线程中断后自动恢复"];
  for (const [index, label] of labels.entries()) {
    await prompt.fill(index ? "请继续" : "请核对可用资料");
    await prompt.press("Enter");
    await expect(thread.getByRole("status")).toHaveText(label);
    await expect(thread).toContainText(`共享 Thread #${index + 8}`);
    const boundary = messages.getByText(label, { exact: true });
    await expect(boundary).toBeVisible();
    expect(await boundary.evaluate(node => node.nextElementSibling?.id)).toBe(`case-message-user-${index + 8}`);
    await expect(prompt).toBeEnabled();
  }
  expect(sentVersions).toEqual([6, 7]);
  await page.screenshot({ path: info.outputPath("automatic-thread-changes.png") });
  await page.reload();
  await expect(thread).toContainText("共享 Thread #9");
  await expect(thread.getByRole("status")).toHaveCount(0);
  for (const label of labels) await expect(messages.getByText(label, { exact: true })).toHaveCount(1);
});

test("Thread controls and confirmation fit a narrow phone and a short landscape window", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { resets } = await openWorkspace(page, "en");
  const notice = page.locator(".workbench-thread");
  const modal = page.getByRole("dialog");
  await expect(notice).toContainText("Shared Thread #7");
  await expect(notice).toBeInViewport();
  expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("mobile.png") });
  await notice.getByRole("button", { name: "New Thread" }).click();
  await expect(modal).toHaveAccessibleName(/new Thread/i);
  for (const [width, height] of [[320, 640], [650, 320]]) {
    await page.setViewportSize({ width, height });
    await expect(modal).toBeInViewport({ ratio: 1 });
    await expect(modal.getByRole("button", { name: "Create and switch" })).toBeInViewport({ ratio: 1 });
    expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`dialog-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  expect(resets).toHaveLength(0);
});
