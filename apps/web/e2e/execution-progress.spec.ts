import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const now = new Date().toISOString();
  const members = [
    { account_id: "a", display_name: "甲", role: "owner", email: "a@example.com", created_at: now },
    { account_id: "b", display_name: "乙", role: "member", email: "b@example.com", created_at: now },
  ];
  const collection = { id: "suite", space_id: "space", name: "回归", lifecycle_status: "maintenance", case_count: 3, mind_map_notes: [] };
  const active = {
    id: "run", collection_id: "suite", collection_name: "回归", playlist_id: null,
    source_type: "collection", source_name: "回归", source_collection_count: 1,
    description: "登录验证", status: "active", creator_name: "甲", can_manage: true,
    assignee_ids: ["a", "b"], assignee_names: ["甲", "乙"], contributor_names: ["甲", "乙"],
    created_at: now, last_activity_at: now, completed_at: null,
  };
  const records = ["not_run", "failed", "blocked"].map((status, i) => {
    const member = members[i === 2 ? 1 : 0];
    return {
      id: `record-${i}`, status, completed_step_ids: [], actual_result: "", defect_ref: "",
      assignee_id: member.account_id, assignee_name: member.display_name, can_edit: i !== 2,
      updated_by_name: i ? member.display_name : null, updated_at: now,
      test_case: { id: `case-${i}`, case_key: `CASE-${i}`, collection_ids: ["suite"], current_revision_id: `rev-${i}`,
        revision_number: 1, title: `登录方式 ${i}`, module: "登录", priority: "P1", case_type: "功能", tags: [],
        preconditions: [], steps: [{ id: "step", action: "登录", expected: "进入首页" }], source: "manual", source_refs: [] },
    };
  });
  const runs = [
    { ...active, total_count: 3, not_run_count: 1, passed_count: 0, failed_count: 1, blocked_count: 1, skipped_count: 0 },
    { ...active, id: "pending", description: "注册验证", assignee_ids: ["b"], assignee_names: ["乙"], contributor_names: [],
      total_count: 1, not_run_count: 1, passed_count: 0, failed_count: 0, blocked_count: 0, skipped_count: 0 },
    { ...active, id: "closed", description: "注销验证", status: "completed", completed_at: now,
      assignee_ids: ["a"], assignee_names: ["甲"], contributor_names: ["甲"],
      total_count: 1, not_run_count: 0, passed_count: 0, failed_count: 0, blocked_count: 0, skipped_count: 1 },
  ];
  const responses: Record<string, unknown> = {
    "/auth/me": { id: "a", display_name: "甲", spaces: [{ id: "space", name: "测试空间", role: "owner" }] },
    "/spaces/space/collections": [collection],
    "/collections/suite": collection,
    "/spaces/space/members": members,
    "/spaces/space/execution-runs": runs,
    "/execution-runs/run": { ...active, creator_id: "a", records },
  };
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname.slice("/api/v1".length);
    return route.fulfill({ json: responses[path] ?? [] });
  });
  await page.goto("/executions");
});

test("列表按用例数汇总进度，组合筛选后保留匹配任务的全部记录", async ({ page }) => {
  const summary = page.getByRole("group", { name: "任务进度汇总" });
  const cards = page.locator(".execution-task-card__open");
  await expect(summary).toContainText("已执行 3 / 5");
  await expect(summary).toContainText("60%");
  await expect(summary).toContainText("2 名参与成员");
  await expect(cards.filter({ hasText: "注册验证" })).toContainText("乙");
  const active = page.getByRole("group", { name: "按任务状态筛选" }).getByRole("button", { name: /执行中/ });
  await active.click();
  await expect(summary).toContainText("已执行 2 / 4");
  await page.getByLabel("按参与成员筛选").selectOption("a");
  await expect(cards).toHaveCount(1);
  await page.getByLabel("按执行进度筛选").selectOption("finished");
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导出 Excel" })).toBeDisabled();
  await page.getByLabel("按执行进度筛选").selectOption("partial");
  await page.getByLabel("按执行结果筛选").selectOption("passed");
  await expect(cards).toHaveCount(0);
  await page.getByLabel("按执行结果筛选").selectOption("failed");
  await expect(summary).toContainText("已执行 2 / 3");
  await page.getByLabel("搜索任务").fill("注册");
  await expect(cards).toHaveCount(0);
  await page.getByLabel("搜索任务").fill("登录");
  await cards.click();
  await page.getByRole("button", { name: "返回任务列表" }).click();
  await expect(active).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("按执行结果筛选")).toHaveValue("failed");
  await expect(page.getByLabel("搜索任务")).toHaveValue("登录");
  await page.getByRole("button", { name: "清空筛选" }).click();
  await expect(cards).toHaveCount(3);
  await expect(summary).toContainText("已执行 3 / 5");
});

test("详情筛选只改变队列与范围进度，保留整项任务进度和当前草稿", async ({ page }) => {
  await page.locator(".execution-task-card__open").filter({ hasText: "登录验证" }).click();
  const notes = page.getByRole("textbox", { name: /^实际结果/ });
  await notes.fill("待复测");
  await page.getByLabel("按执行人筛选").selectOption("mine");
  const summary = page.getByRole("region", { name: "用例筛选" }).getByRole("status");
  await expect(summary).toContainText("已执行 1 / 2");
  const failed = page.getByRole("group", { name: "按执行状态筛选" }).getByRole("button", { name: /不通过/ });
  await failed.click();
  await expect(failed).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("已执行 1 / 1");
  const queue = page.getByRole("button", { name: /CASE-\d/ });
  await expect(queue).toHaveCount(1);
  await expect(queue).toContainText("CASE-1");
  await expect(page.locator(".execution-progress")).toContainText("2 / 3");
  await expect(notes).toHaveValue("待复测");
  await page.getByRole("button", { name: "添加条件" }).click();
  await page.getByLabel("条件 1 值").fill("登录方式 2");
  await expect(queue).toHaveCount(0);
  await page.getByRole("button", { name: "清空筛选" }).click();
  await expect(queue).toHaveCount(3);
  await expect(notes).toHaveValue("待复测");
});

test("筛选已执行用例时，结束任务仍检查整项任务的未执行数", async ({ page }) => {
  await page.locator(".execution-task-card__open").filter({ hasText: "登录验证" }).click();
  const failed = page.getByRole("group", { name: "按执行状态筛选" }).getByRole("button", { name: /不通过/ });
  await failed.click();
  const dialog = page.waitForEvent("dialog");
  const end = page.getByRole("button", { name: "结束任务" }).click();
  const prompt = await dialog;
  await prompt.dismiss();
  await end;
  expect(prompt.message()).toContain("仍有 1 条用例未执行");
  await failed.click();
  await expect(page.locator(".execution-queue__item")).toHaveCount(3);
});
