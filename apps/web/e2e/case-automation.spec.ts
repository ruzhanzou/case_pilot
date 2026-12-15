import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";
const robot = '[role="img"][aria-label="自动化用例"]';

test("collection and execution show automation metadata from their own case revision", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(api + path, { data });
    expect(response.ok(), `${path}: ${response.status()}`).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: `case-automation-${Date.now()}@casepilot.test`,
    display_name: "Automation QA", password: "CasePilot123!",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "登录验证" });
  const path = `/collections/${collection.id}`;
  const info = "suite: auth\nentry: tests/sign_in.py::test_valid";
  const steps = [{ action: "提交", expected: "显示结果" }];
  const [bound] = await post(`${path}/test-cases/batch`, { cases: [
    { title: "已绑定脚本", steps },
    { title: "导入的脚本", steps, import_fields: { automation_info: info } },
    { title: "自动化类型", steps, automation_type: "automated" },
    { title: "手动检查", steps, import_fields: { automation_info: "  \n " } },
  ] });
  const binding = {
    creator: "Automation Owner", git: "https://example.test/qa.git", branch: "main",
    commit: "a".repeat(40), case_name: "tests/login.py::test_success",
    create_time: "2026-09-10T09:00:00Z", update_time: "2026-09-17T10:00:00Z",
  };
  const another = { ...binding, case_name: "tests/login.py::test_expired" };
  const upload = `/test-cases/${bound.id}/automation-cases/upload`;
  await post(upload, [binding, another]);
  const run = await post(`${path}/execution-runs`, {
    description: "Automation snapshot", assignee_ids: [user.id],
  });

  const checkRows = async (rows: Locator) => {
    await expect(rows).toHaveCount(4);
    for (const title of ["已绑定脚本", "导入的脚本", "自动化类型"]) {
      await expect(rows.filter({ hasText: title }).locator(robot)).toBeVisible();
    }
    await expect(rows.filter({ hasText: "手动检查" }).locator(robot)).toHaveCount(0);
  };
  const checkBindings = async (details: Locator) => {
    await expect(details).toBeVisible();
    await expect(details.locator("dl")).toHaveCount(2);
    for (const value of [binding.case_name, another.case_name, binding.creator, binding.git, binding.branch, binding.commit,
      binding.create_time.slice(0, 19), binding.update_time.slice(0, 19)]) {
      await expect(details).toContainText(value);
    }
    expect(await details.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  };
  await page.goto(`/cases/${collection.id}`);
  const libraryRows = page.locator(".case-table tbody tr");
  await checkRows(libraryRows);
  const identifier = libraryRows.filter({ hasText: "已绑定脚本" }).locator("code");
  expect(await identifier.evaluate(code => {
    const range = document.createRange();
    range.selectNodeContents(code.lastChild!);
    const text = range.getBoundingClientRect();
    const icon = code.querySelector("svg")!.getBoundingClientRect();
    return icon.right <= text.left && icon.bottom > text.top && icon.top < text.bottom;
  })).toBe(true);
  const libraryDetails = page.locator(".case-detail .case-automation-details");
  await libraryRows.getByText("已绑定脚本").click();
  await checkBindings(libraryDetails);
  await expect(page.locator(".case-detail .automation-badge")).toHaveText("已绑定 2 个脚本");
  await page.screenshot({ path: testInfo.outputPath("collection.png") });
  await libraryRows.getByText("导入的脚本").click();
  await expect(libraryDetails.locator("pre")).toHaveJSProperty("textContent", info);
  await expect(libraryDetails.locator("dl")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("import.png") });
  await libraryRows.getByText("手动检查").click();
  await expect(libraryDetails).toHaveCount(0);
  await expect(page.locator(".case-detail").locator(robot)).toHaveCount(0);

  await page.goto(`/workbench/collections/${collection.id}`);
  await page.getByRole("button", { name: "用例列表", exact: true }).click();
  const workspaceRows = page.locator(".principle-case-row");
  await checkRows(workspaceRows);
  await workspaceRows.getByText("已绑定脚本").click();
  await checkBindings(page.locator(".principle-inspector .case-automation-details"));
  await page.screenshot({ path: testInfo.outputPath("workbench.png") });
  await page.getByRole("button", { name: "用例脑图", exact: true }).click();
  const node = page.locator(`.react-flow__node[data-id="case-${bound.id}"]`);
  await page.getByRole("button", { name: "折叠所有用例" }).click();
  await expect(node.locator(".case-map-node__actions").locator(robot)).toBeInViewport({ ratio: 1 });
  await expect(node.locator("textarea")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("mind-map.png") });
  await page.getByRole("button", { name: "展开全部用例详情" }).click();
  await expect(node.locator(".automation-badge")).toHaveText("已绑定自动化");

  await post(`/spaces/${user.spaces[0].id}/playlists`, {
    name: "登录回归", case_ids: [bound.id], source_collection_ids: [collection.id],
  });
  await page.goto("/playlists");
  const playlist = page.locator(".playlist-details");
  await expect(playlist.locator("summary").locator(robot)).toBeVisible();
  await playlist.locator("summary").click();
  await checkBindings(playlist.locator(".case-automation-details"));

  // Changing the live case must not remove the bindings frozen into the run.
  await post(upload, []);
  await page.goto(`/cases/${collection.id}`);
  await expect(libraryRows).toHaveCount(4);
  await expect(libraryRows.filter({ hasText: "已绑定脚本" }).locator(robot)).toHaveCount(0);
  await page.goto(`/executions/tasks/${run.id}`);
  const queue = page.locator(".execution-queue__item");
  await checkRows(queue);
  const openDetails = page.getByRole("button", { name: "用例详情", exact: true });
  const snapshot = page.getByRole("dialog", { name: "用例详情" }).locator(".case-automation-details");
  await queue.filter({ hasText: "已绑定脚本" }).click();
  await openDetails.click();
  await checkBindings(snapshot);
  await page.screenshot({ path: testInfo.outputPath("task.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await checkBindings(snapshot);
  await page.screenshot({ path: testInfo.outputPath("task-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press("Escape");
  await queue.filter({ hasText: "导入的脚本" }).click();
  await openDetails.click();
  await expect(snapshot).toContainText(info);
});
