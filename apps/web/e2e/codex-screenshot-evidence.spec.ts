import { expect, test } from "@playwright/test";

test.skip(process.env.CASEPILOT_CODEX_IMAGE_BROWSER_ACCEPTANCE !== "1", "Requires Codex vision");
test.use({ video: "off" });

test("upload a screenshot and generate a cited, uncommitted draft through the workbench", async ({ page }) => {
  test.setTimeout(300_000);
  const api = process.env.CASEPILOT_E2E_API_URL;
  expect(api).toBeTruthy();
  const marker = `ORION PANEL ${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const fixture = await page.context().newPage();
  await fixture.setContent(`<section style="width: 850px; padding: 36px; background: #e8eef5">
    <h1>Recording details</h1>
    <p style="font: bold 46px sans-serif; padding: 48px; background: white">${marker}</p>
  </section>`);
  const png = await fixture.locator("section").screenshot();
  await fixture.close();

  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const account = await post<{ spaces: { id: string }[] }>("/auth/register", {
    email: `codex-vision-${crypto.randomUUID()}@casepilot.test`, password: "CasePilot123!",
    display_name: "Codex Vision Acceptance",
  });
  const cid = (await post<{ id: string }>(`/spaces/${account.spaces[0].id}/collections`, {
    name: "截图生成验收",
  })).id;
  const wid = (await post<{ id: string }>("/conversations", { collection_id: cid })).id;
  await page.goto(`/workbench/conversations/${wid}`);
  const composer = page.locator(".principle-composer");
  const file = composer.locator("input[type=file]");
  await expect(file).toBeEnabled({ timeout: 60_000 });
  await file.setInputFiles({ name: "synthetic-panel.png", mimeType: "image/png", buffer: png });
  const submit = composer.locator("button[type=submit]");
  await composer.locator("textarea").fill(
    "只生成一条可见性用例：要求页面显示截图中白色区域的完整英文标签。先检查截图并引用准确的截图证据，不要猜文字，不要正式入库。",
  );
  await expect(submit).toBeEnabled({ timeout: 60_000 });
  await submit.click();
  const activity = page.locator(".workbench-agent-activity").last();
  await expect(activity).toBeVisible({ timeout: 150_000 });
  await activity.locator("summary").click();
  await expect(activity.getByText("检查截图", { exact: true }).first()).toBeVisible();
  const state = await (await page.request.get(`${api}/api/v1/conversations/${wid}`)).json();
  expect(state.candidates, state.messages.at(-1)?.content).toHaveLength(1);
  const draft = state.candidates[0].snapshot;
  expect(draft.source_refs).toEqual(expect.arrayContaining([expect.objectContaining({
    label: "synthetic-panel.png", locator: "screenshot_model_observation",
    excerpt: expect.stringContaining(marker),
  })]));
  expect(draft.steps.some((step: { expected: string }) => step.expected.includes(marker))).toBeTruthy();
  const official = await (await page.request.get(`${api}/api/v1/collections/${cid}/test-cases`)).json();
  expect(official).toHaveLength(0);
});
