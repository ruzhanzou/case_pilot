import { expect, test } from "@playwright/test";

const api = `${process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000"}/api/v1`;

test.skip(process.env.CASEPILOT_E2E_ENTERPRISE_EXAMPLE !== "1", "Requires the example and a disposable DB");

test("execution tasks connect the workbench, sidebar, scoped API and original run page", async ({ page }) => {
  const registered = await page.request.post(`${api}/auth/register`, {
    data: {
      display_name: "Extension test",
      email: `extension-${crypto.randomUUID()}@casepilot.test`,
      password: "CasePilot123!",
    },
  });
  expect(registered.status()).toBe(201);
  const account = await registered.json();
  const space = `${api}/spaces/${account.spaces[0].id}`;
  const [collection] = await (await page.request.get(`${space}/collections`)).json();
  const source = `${api}/collections/${collection.id}`;
  const saved = await page.request.post(`${source}/test-cases`, {
    data: { title: "Login", module: "Auth", steps: [{ action: "Sign in", expected: "Home" }] },
  });
  expect(saved.ok()).toBeTruthy();
  const run = await page.request.post(`${source}/execution-runs`, {
    data: { description: "Extension smoke test", assignee_ids: [account.id] },
  });
  expect(run.ok()).toBeTruthy();
  const { id } = await run.json();
  const task = page.getByRole("link", { name: "Extension smoke test" });
  const sidebar = page.getByRole("navigation", { name: "Main navigation" });

  await page.goto("/workbench");
  await page.locator(".management-topbar").getByRole("button", { name: "Execution tasks" }).click();
  await expect(page).toHaveURL(/\/excutiontask$/);
  await expect(task).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/workbench$/);
  await sidebar.getByRole("button", { name: "Execution tasks" }).click();
  await expect(task).toBeVisible();

  await page.goto(`/workbench/collections/${collection.id}`);
  const filtered = page.waitForResponse(response => response.url() ===
    `${space}/extensions/execution-tasks?collection_id=${collection.id}` && response.request().method() === "GET");
  await page.locator(".principle-canvas").getByRole("button", { name: "Execution tasks" }).click();
  expect((await filtered).status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`/excutiontask/${collection.id}$`));
  await page.reload();
  await expect(task).toBeVisible();
  await page.getByRole("button", { name: "Show all tasks in this space" }).click();
  await expect(page).toHaveURL(/\/excutiontask$/);
  await task.click();
  await expect(page).toHaveURL(new RegExp(`/executions/tasks/${id}$`));
  await expect(page.locator(".execution-workspace")).toBeVisible();
});
