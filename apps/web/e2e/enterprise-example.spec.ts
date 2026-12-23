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
  const action = page.locator(".principle-canvas").getByRole("button", { name: "Execution tasks" });
  await expect(action).toBeEnabled();
  // Exercise the slot shape of a second, text-only extension without installing a private module.
  await action.evaluate(button => {
    const adjacent = document.createElement("button");
    adjacent.type = "button";
    adjacent.textContent = "Extra workspace action";
    button.parentElement!.insertBefore(adjacent, button.nextSibling);
  });
  const filtered = page.waitForResponse(response => response.url() ===
    `${space}/extensions/execution-tasks?collection_id=${collection.id}` && response.request().method() === "GET");
  await action.click();
  await expect(page).toHaveURL(new RegExp(`/excutiontask/${collection.id}$`));
  expect((await filtered).status()).toBe(200);
  await page.reload();
  await expect(task).toBeVisible();
  await page.getByRole("button", { name: "Show all tasks in this space" }).click();
  await expect(page).toHaveURL(/\/excutiontask$/);
  await task.click();
  await expect(page).toHaveURL(new RegExp(`/executions/tasks/${id}$`));
  await expect(page.locator(".execution-workspace")).toBeVisible();
});

test("extension actions only receive confirmed revisions during save, rollback and reload", async ({ page }) => {
  const registration = await page.request.post(`${api}/auth/register`, { data: {
    display_name: "Selection test", email: `scope-${crypto.randomUUID()}@casepilot.test`,
    password: "CasePilot123!",
  } });
  expect(registration.status()).toBe(201);
  const account = await registration.json();
  const space = `${api}/spaces/${account.spaces[0].id}`;
  const [collection] = await (await page.request.get(`${space}/collections`)).json();
  for (const key of ["A", "B"]) {
    const saved = await page.request.post(`${api}/collections/${collection.id}/test-cases`, {
      data: { case_key: key, title: `Example ${key}`, module: "Auth",
        steps: [{ action: "Sign in", expected: "Home" }] },
    });
    expect(saved.ok()).toBe(true);
  }
  const thread = await (await page.request.post(`${api}/conversations`, {
    data: { collection_id: collection.id },
  })).json();
  await page.goto(`/workbench/conversations/${thread.id}`);
  const action = page.locator(".principle-canvas").getByRole("button", { name: "Execution tasks" });
  await expect(action).toBeEnabled();
  const first = page.getByRole("checkbox", { name: "Add to chat · A", exact: true });
  const second = page.getByRole("checkbox", { name: "Add to chat · B", exact: true });
  await first.check();
  const confirmed = async () => {
    await expect(action).toBeEnabled();
    await expect(action).toHaveAttribute("data-selection-version", "1");
    await expect(action).toHaveAttribute("data-selection-count", "1");
    await expect(first).toBeChecked();
    await expect(second).not.toBeChecked();
  };
  await confirmed();
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const url = `${api}/workspaces/${thread.id}/selection`;
  await page.route(url, async route => {
    await delayed;
    await route.fulfill({ status: 503, json: { detail: "selection_save_unavailable" } });
  }, { times: 1 });
  const pending = page.waitForRequest(url);
  await second.check();
  await pending;
  try {
    await expect(action).toBeDisabled();
    await expect(action).toHaveAttribute("aria-busy", "true");
    await expect(action).toHaveAttribute("data-selection-count", "0");
    expect(await action.getAttribute("data-selection-version")).toBeNull();
  } finally {
    release();
  }
  await confirmed();
  await page.reload();
  await confirmed();

  await first.uncheck();
  const cleared = async () => {
    await expect(action).toBeEnabled();
    await expect(action).toHaveAttribute("data-selection-version", "2");
    await expect(action).toHaveAttribute("data-selection-count", "0");
    await expect(first).not.toBeChecked();
    await expect(second).not.toBeChecked();
  };
  await cleared();
  await page.reload();
  await cleared();
});
