import { expect, test, type Page } from "@playwright/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

const api = process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000";
const scope = "/api/v1/spaces/first/access-tokens";
const mockSecret = "synthetic-access-token";

async function mockWorkspace(page: Page) {
  const account = { id: "user", display_name: "QA", email: "qa@example.test",
    spaces: [{ id: "first", name: "测试空间", role: "owner" }, { id: "second", name: "其他空间", role: "member" }] };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const json = path.endsWith("/auth/me") ? account
      : path.endsWith("/generation-models") ? { models: [], default_model_id: "auto" }
      : [];
    await route.fulfill({ json });
  });
}

test("mobile API settings scope, one-time display, copy fallback and workspace changes", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWorkspace(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }));
  const posts: unknown[] = [];
  await page.route("**" + scope, async route => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: { ...route.request().postDataJSON(), id: "tok", token: mockSecret,
        created_at: "2026-03-01T02:00:00Z", expires_at: "2026-03-08T02:00:00Z", last_used_at: null } });
    } else await route.fulfill({ json: [] });
  });
  await page.goto("/workbench");
  const entry = page.getByRole("button", { name: /QA · 开放接口/ });
  const spacePicker = page.getByLabel("切换质量空间");
  await expect(entry).toBeInViewport();
  await expect(spacePicker).not.toHaveCSS("font-size", "0px");
  await page.screenshot({ path: info.outputPath("settings-entry.png") });
  await entry.click();
  const dialog = page.getByRole("dialog", { name: "开放接口" });
  await expect(dialog).toContainText("测试空间");
  const submit = dialog.getByRole("button", { name: "创建令牌" });
  const days = dialog.getByLabel("有效期（天）");
  const generate = dialog.getByRole("checkbox", { name: "额外允许生成草稿" });
  await expect(generate).not.toBeChecked();
  await expect(days).toHaveValue("30");
  await dialog.getByLabel("令牌名称").fill("测试助手");
  await days.fill("366");
  await submit.click();
  expect(posts).toHaveLength(0);
  await days.fill("7");
  await generate.check();
  await dialog.getByText("接入 API 或 MCP").click();
  await expect(dialog).toContainText("/api/open/v1/catalog?kind=cases");
  await expect(dialog).toContainText("CASEPILOT_MCP_ENABLE_GENERATION=true");
  await expect(dialog.getByRole("link", { name: "打开 API 文档" })).toHaveAttribute("href", /\/docs$/);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("settings-mobile.png") });
  await submit.click();
  await expect(dialog.getByLabel("新令牌")).toHaveValue(mockSecret);
  await dialog.getByRole("button", { name: "复制令牌" }).click();
  await expect(dialog.getByText("请手动复制选中的令牌。")).toBeVisible();
  await page.evaluate(value => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text: string) => { if (text !== value) throw new Error(); } },
  }), mockSecret);
  await dialog.getByRole("button", { name: "复制令牌" }).click();
  await expect(dialog.getByRole("button", { name: "已复制" })).toBeVisible();
  expect(posts).toEqual([{ name: "测试助手", scopes: ["assets:read", "cases:generate"], expires_in_days: 7 }]);
  expect(await page.evaluate(value => [JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href]
    .every(item => !item.includes(value)), mockSecret)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  await spacePicker.selectOption("second");
  await entry.click();
  await expect(dialog).toContainText("其他空间");
  await expect(dialog.getByLabel("新令牌")).toHaveCount(0);
  await expect(dialog.getByText("当前空间暂无令牌。")).toBeVisible();
});

test("a lost creation response requires checking the list before another submission", async ({ page }) => {
  await mockWorkspace(page);
  let issued = 0;
  await page.route("**" + scope, async route => {
    if (route.request().method() === "POST") {
      issued++;
      return route.abort();
    }
    await route.fulfill({ json: issued ? [{ id: "lost", name: "只读访问", scopes: ["assets:read"],
      created_at: "2026-03-01T02:00:00Z", expires_at: "2026-04-01T02:00:00Z", last_used_at: null }] : [] });
  });
  await page.goto("/workbench");
  await page.getByRole("button", { name: /开放接口/ }).click();
  await page.getByLabel("令牌名称").fill("只读访问");
  const submit = page.getByRole("button", { name: "创建令牌" });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("未能确认创建结果");
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "刷新列表" }).click();
  await expect(page.getByRole("button", { name: "撤销 只读访问" })).toBeVisible();
  await expect(page.getByLabel("新令牌")).toHaveCount(0);
  expect(issued).toBe(1);
});

test.describe("isolated API", () => {
  test("sign in, issue a read-only token, reopen without the secret and revoke it", async ({ page }, info) => {
    const registration = await page.request.post(api + "/api/v1/auth/register", { data: {
      display_name: "QA", email: crypto.randomUUID() + "@casepilot.test", password: crypto.randomUUID() + "Aa1!",
    } });
    expect(registration.status()).toBe(201);
    const account = await registration.json();
    const path = api + "/api/v1/spaces/" + account.spaces[0].id + "/access-tokens";
    await page.goto("/workbench");
    const entry = page.getByRole("button", { name: /QA · API access/ });
    await entry.click();
    const dialog = page.getByRole("dialog", { name: "API access" });
    await expect(dialog.getByText("No tokens in this space.")).toBeVisible();
    await dialog.getByLabel("Token name").fill("Review assistant");
    await dialog.getByRole("button", { name: "Create token" }).click();
    await expect(dialog.getByRole("status")).toContainText("shown only once");
    // Use just the issued token, keeping the value out of test reports, traces and screenshots.
    const status = await dialog.getByLabel("New token").evaluate(async (node, origin) => {
      const token = (node as HTMLTextAreaElement).value;
      const response = await fetch(origin + "/api/open/v1/catalog?kind=cases", {
        credentials: "omit", redirect: "error", headers: { Authorization: "Bearer " + token },
      });
      return response.status;
    }, api);
    expect(status).toBe(200);
    await dialog.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(dialog.getByLabel("New token")).toHaveCount(0);
    const [metadata] = await (await page.request.get(path)).json();
    expect(Object.hasOwn(metadata, "token")).toBe(false);
    expect(metadata.last_used_at).toBeTruthy();
    expect(metadata.scopes).toEqual(["assets:read"]);
    expect(Date.parse(metadata.expires_at) - Date.parse(metadata.created_at)).toBeCloseTo(30 * 86400000, -4);
    await dialog.getByRole("button", { name: "Close" }).click();
    await entry.click();
    const revoke = dialog.getByRole("button", { name: "Revoke Review assistant" });
    await expect(revoke).toBeVisible();
    await expect(dialog.getByLabel("New token")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("settings-desktop.png") });
    await revoke.click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await revoke.click();
    await dialog.getByRole("button", { name: "Confirm revocation" }).click();
    await expect(dialog.getByText("No tokens in this space.")).toBeVisible();
    expect(await (await page.request.get(path)).json()).toEqual([]);
  });
});
