import { expect, test, type Page } from "@playwright/test";
import { openCaseView } from "./open-case-view";

const apiUrl = process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000";

type SeededCase = { id: string; case_key: string; title: string; revision_number: number };
type AcceptanceCollection = { id: string; name: string; cases: SeededCase[] };

async function login(page: Page) {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/");
  await page.getByLabel("邮箱").fill("demo@casepilot.local");
  await page.getByLabel("密码").fill("CasePilot123!");
  await page.getByRole("button", { name: "登录并进入工作台" }).click();
  await expect(page.getByRole("heading", { name: /今天想测试什么|What would you like to test/i })).toBeVisible();
}

async function seedCollection(page: Page): Promise<AcceptanceCollection> {
  const token = Date.now();
  const accountResponse = await page.request.get(`${apiUrl}/api/v1/auth/me`);
  expect(accountResponse.ok()).toBeTruthy();
  const account = (await accountResponse.json()) as { spaces: { id: string }[] };
  const name = `用例修改端到端验收-${token}`;
  const collectionResponse = await page.request.post(
    `${apiUrl}/api/v1/spaces/${account.spaces[0].id}/collections`,
    { data: { name, description: "对话目标映射、差异审阅、应用与拒绝的隔离验收" } },
  );
  expect(collectionResponse.status()).toBe(201);
  const { id } = (await collectionResponse.json()) as { id: string };
  const cases: SeededCase[] = [];
  for (const [suffix, title] of [["A", "验证码登录成功"], ["B", "验证码过期提示"]] as const) {
    const created = await page.request.post(`${apiUrl}/api/v1/collections/${id}/test-cases`, {
      data: {
        case_key: `MOD-${token}-${suffix}`,
        title: `${title}-${token}`,
        module: "登录",
        priority: "P1",
        case_type: "功能验收",
        tags: ["修改验收"],
        preconditions: ["测试账号可用"],
        steps: [{ action: "输入手机号和短信验证码", expected: title }],
        source: "用例修改端到端验收",
        source_refs: [],
      },
    });
    expect(created.status()).toBe(201);
    cases.push((await created.json()) as SeededCase);
  }
  return { id, name, cases };
}

async function readCases(page: Page, collectionId: string): Promise<SeededCase[]> {
  const response = await page.request.get(`${apiUrl}/api/v1/collections/${collectionId}/test-cases`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as SeededCase[];
}

async function cleanup(page: Page, seeded: AcceptanceCollection | undefined) {
  if (!seeded) return;
  for (const item of seeded.cases) {
    await page.request.delete(`${apiUrl}/api/v1/test-cases/${item.id}`);
  }
  await page.request.delete(`${apiUrl}/api/v1/collections/${seeded.id}`);
}

test("未勾选目标时按用例编号映射，审阅拒绝后资产不变", async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await login(page);
  let seeded: AcceptanceCollection | undefined;
  try {
    seeded = await seedCollection(page);
    const [target, other] = seeded.cases;
    await page.goto(`/workbench/collections/${seeded.id}`);
    await expect(page.locator(".principle-workbench")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "对话消息" })).toBeEnabled();
    await expect(page.getByLabel("AI 修改目标")).toHaveCount(0);

    await page.getByRole("textbox", { name: "对话消息" }).fill(
      `请将用例 ${target.case_key} 的预期结果改为“登录成功并返回唯一会话标识”。`,
    );
    await page.getByRole("button", { name: "发送" }).click();
    await page.getByRole("button", { name: "确认修改并生成建议", exact: true }).click();
    const review = page.locator(".collection-changes__review");
    await expect(review).toBeVisible({ timeout: 180_000 });
    await expect(review).toContainText(target.title);
    await expect(review).not.toContainText(other.title);
    expect((await readCases(page, seeded.id)).find((item) => item.id === target.id)?.revision_number)
      .toBe(target.revision_number);

    const rejection = page.waitForResponse((response) =>
      response.url().includes("/case-change-sets/") && response.url().endsWith("/reject"),
    );
    await review.getByRole("button", { name: "取消变更" }).click();
    expect((await rejection).ok()).toBeTruthy();
    await expect(page.getByLabel("CasePilot 对话", { exact: true }).getByText("已拒绝本次修改，原用例内容保持不变。")).toBeVisible();
    await page.reload();
    await expect(page.locator('.collection-changes__review button').filter({ hasText: "采纳" })).toHaveCount(0);
    const after = await readCases(page, seeded.id);
    expect(after.find((item) => item.id === target.id)?.revision_number).toBe(target.revision_number);
    expect(after.find((item) => item.id === other.id)?.revision_number).toBe(other.revision_number);
    expect(pageErrors).toEqual([]);
  } finally {
    await cleanup(page, seeded);
  }
});

test("未勾选时先澄清当前用例编号，确认后只生成目标用例的新版本且脑图可见", async ({ page }) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await login(page);
  let seeded: AcceptanceCollection | undefined;
  try {
    seeded = await seedCollection(page);
    const [target, other] = seeded.cases;
    const updatedTitle = `${target.title}-会话唯一`;
    await page.goto(`/workbench/collections/${seeded.id}`);
    await expect(page.locator(".principle-workbench")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "对话消息" })).toBeEnabled();
    await expect(page.getByLabel("AI 修改目标")).toHaveCount(0);

    await page.getByRole("textbox", { name: "对话消息" }).fill(
      `请把当前用例的标题改为「${updatedTitle}」，并在预期结果中补充“只创建一个会话”。`,
    );
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.getByLabel("CasePilot 对话", { exact: true }).getByText("请指定要修改的模块、用例编号或选中用例。")).toBeVisible();
    await expect(page.getByRole("button", { name: "确认修改并生成建议" })).toHaveCount(0);
    expect((await readCases(page, seeded.id)).map(c => c.revision_number)).toEqual(
      seeded.cases.map(c => c.revision_number),
    );
    const input = page.locator(".principle-composer textarea");
    await input.fill(`只修改用例 ${target.case_key}，标题改为「${updatedTitle}」。`);
    await input.press("Enter");
    await page.getByRole("button", { name: "确认修改并生成建议", exact: true }).click();
    const review = page.locator(".collection-changes__review");
    await expect(review).toBeVisible({ timeout: 180_000 });
    await expect(review).toContainText(target.title);
    await expect(review).not.toContainText(other.title);
    await review.getByRole("button", { name: /一键采纳全部待审阅用例/ }).click();
    await expect(page.getByLabel("CasePilot 对话", { exact: true }).getByText("此变更已应用。")).toBeVisible({ timeout: 30_000 });
    const after = await readCases(page, seeded.id);
    expect(after.find((item) => item.id === target.id)?.title).toBe(updatedTitle);
    expect(after.find((item) => item.id === target.id)?.revision_number).toBeGreaterThan(target.revision_number);
    expect(after.find((item) => item.id === other.id)?.revision_number).toBe(other.revision_number);
    await openCaseView(page, "map");
    await expect(page.getByLabel(`${seeded.name} 用例脑图`).locator(".case-map-node--case")
      .filter({ hasText: updatedTitle })).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await cleanup(page, seeded);
  }
});

test("多个用例但没有可解析目标时要求选择，不修改正式资产", async ({ page }) => {
  test.setTimeout(60_000);
  await login(page);
  let seeded: AcceptanceCollection | undefined;
  try {
    seeded = await seedCollection(page);
    await page.goto(`/workbench/collections/${seeded.id}`);
    await expect(page.locator(".principle-workbench")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "对话消息" })).toBeEnabled();
    await page.getByRole("textbox", { name: "对话消息" }).fill("请把预期结果写得更明确。");
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.getByLabel("CasePilot 对话", { exact: true }).getByText("请指定要修改的模块、用例编号或选中用例。")).toBeVisible();
    await expect(page.locator(".collection-changes__review")).toHaveCount(0);
    const after = await readCases(page, seeded.id);
    expect(after.map((item) => item.revision_number)).toEqual(seeded.cases.map((item) => item.revision_number));
  } finally {
    await cleanup(page, seeded);
  }
});

test("手动选中用例后连续修改标题和优先级，工作区采纳最新的累计方案", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  const seeded = await seedCollection(page);
  try {
    const [target, other] = seeded.cases;
    await page.goto(`/workbench/collections/${seeded.id}`);
    await openCaseView(page, "list");
    await page.getByRole("checkbox", { name: `加入对话 · ${target.case_key}` }).check();
    const input = page.getByRole("textbox", { name: "对话消息" });
    const review = page.locator(".collection-changes__review");
    const apply = review.getByRole("button", { name: "应用已选修改" });
    for (const message of ["请把所选用例的标题改为「短信验证码校验通过」。", "将所选用例的优先级改为P2。"]) {
      await input.fill(message);
      await input.press("Enter");
      await page.getByRole("button", { name: "确认修改并生成建议", exact: true }).click();
      await expect(apply).toBeEnabled({ timeout: 45000 });
    }
    await expect(review).toContainText("2 项变更");
    expect((await readCases(page, seeded.id)).find(row => row.id === target.id)?.title).toBe(target.title);
    await apply.click();
    await expect.poll(async () => (await readCases(page, seeded.id)).find(row => row.id === target.id))
      .toMatchObject({ title: "短信验证码校验通过", priority: "P2", revision_number: 2 });
    expect((await readCases(page, seeded.id)).find(row => row.id === other.id)?.revision_number).toBe(other.revision_number);
  } finally {
    await cleanup(page, seeded);
  }
});

test("已符合要求的结果可以结束审阅且不新增修订", async ({ page }) => {
  test.setTimeout(100_000);
  await login(page);
  const seeded = await seedCollection(page);
  try {
    await page.goto(`/workbench/collections/${seeded.id}`);
    await openCaseView(page, "list");
    await page.getByRole("checkbox", { name: `加入对话 · ${seeded.cases[0].case_key}` }).check();
    const input = page.getByRole("textbox", { name: "对话消息" });
    await input.fill("将所选用例的优先级改为P1。");
    await input.press("Enter");
    await page.getByRole("button", { name: "确认修改并生成建议", exact: true }).click();
    const review = page.locator(".collection-changes");
    const accept = review.getByRole("button", { name: "采纳当前结果" });
    await expect(accept).toBeEnabled({ timeout: 45000 });
    await accept.click();
    await expect(review).toHaveAttribute("data-status", "applied");
    expect((await readCases(page, seeded.id)).map(row => row.revision_number)).toEqual([1, 1]);
  } finally {
    await cleanup(page, seeded);
  }
});

test("列表连续编辑、折叠暂存与脑图同步修改保留各自的字段", async ({ page }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await login(page);
  const seeded = await seedCollection(page);
  try {
    await page.goto(`/workbench/collections/${seeded.id}`);
    await openCaseView(page, "list");
    const rows = page.locator(".principle-case-row");
    const id = await rows.first().getAttribute("data-case-id");
    const otherId = await rows.nth(1).getAttribute("data-case-id");
    await rows.first().getByRole("button", { name: /^编辑 / }).click();
    const editor = page.locator(".case-workspace-editor");
    const title = editor.getByLabel("用例名称", { exact: true });
    await title.fill("登录校验");
    await page.getByRole("button", { name: "隐藏用例详情" }).click();
    await page.getByRole("button", { name: "显示用例详情" }).click();
    await expect(title).toHaveValue("登录校验");
    await openCaseView(page, "map");
    await page.getByRole("button", { name: "展开全部用例详情" }).click();
    const checkpoint = page.locator(`[data-id="case-${id}-validation"] textarea`);
    await checkpoint.fill("登录仅生成一个会话");
    await checkpoint.press("Enter");
    await expect.poll(async () => (await readCases(page, seeded.id)).find(row => row.id === id)?.revision_number).toBe(2);
    await openCaseView(page, "list");
    await editor.getByRole("button", { name: "保存并下一条" }).click();
    await expect(title).toHaveValue(seeded.cases.find(row => row.id === otherId)!.title);
    await title.fill("重新登录校验");
    await title.press("Control+s");
    await expect(editor).toHaveCount(0);
    const after = await readCases(page, seeded.id);
    expect(after.find(row => row.id === id)).toMatchObject({ title: "登录校验", revision_number: 3,
      steps: [{ expected: "登录仅生成一个会话" }] });
    expect(after.find(row => row.id === otherId)).toMatchObject({ title: "重新登录校验", revision_number: 2 });
  } finally {
    await cleanup(page, seeded);
  }
});

test("分批采纳后未勾选的用例仍可审阅并独立保存", async ({ page }) => {
  test.setTimeout(100_000);
  await login(page);
  const seeded = await seedCollection(page);
  try {
    await page.goto(`/workbench/collections/${seeded.id}`);
    await openCaseView(page, "list");
    for (const row of seeded.cases) {
      await page.getByRole("checkbox", { name: `加入对话 · ${row.case_key}` }).check();
    }
    const input = page.getByRole("textbox", { name: "对话消息" });
    await input.fill("将所选用例的优先级改为P2。");
    await input.press("Enter");
    await page.getByRole("button", { name: "确认修改并生成建议", exact: true }).click();
    const review = page.locator(".collection-changes__review");
    const apply = review.getByRole("button", { name: "应用已选修改" });
    await expect(apply).toBeEnabled({ timeout: 45000 });
    const search = review.getByLabel("按编号、标题或模块查找变更");
    await search.fill(seeded.cases[1].case_key);
    await review.getByRole("button", { name: "取消匹配项的全部变更" }).click();
    await search.clear();
    await expect(review).toContainText("已选 1/2 条");
    await apply.click();
    await expect(review).toContainText("待审阅 1 条");
    expect((await readCases(page, seeded.id)).find(row => row.id === seeded.cases[1].id)?.revision_number).toBe(1);
    await review.getByRole("button", { name: "选中匹配项的全部变更" }).click();
    await apply.click();
    await expect.poll(async () => (await readCases(page, seeded.id)).map(row => row.revision_number)).toEqual([2, 2]);
  } finally {
    await cleanup(page, seeded);
  }
});

test("脑图可直接新增无前置、两步共用一个校验点的正式用例", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await login(page);
  const seeded = await seedCollection(page);
  try {
    await page.goto(`/workbench/collections/${seeded.id}`);
    await openCaseView(page, "map");
    const add = page.getByRole("button", { name: `在${seeded.cases[0].title}后新增同模块用例` });
    await add.click();
    await page.locator(".case-map-node__add-menu").getByRole("button", { name: "新建用例" }).click();
    const editor = page.locator(".case-map-node__draft");
    await editor.getByLabel("新用例标题").fill("连续请求验证码");
    await editor.getByLabel("test_procedure").fill("输入手机号\n连续点击两次获取验证码");
    await editor.getByLabel("test_validation").fill("只发出一次验证码请求");
    await editor.getByRole("button", { name: "保存用例" }).click();
    await expect(editor).toHaveCount(0);
    const created = (await readCases(page, seeded.id)).find(row => row.title === "连续请求验证码");
    expect(created).toMatchObject({ preconditions: [],
      steps: [{ action: "输入手机号", expected: "只发出一次验证码请求" }, { action: "连续点击两次获取验证码", expected: "" }] });
    seeded.cases.push(created!);
  } finally {
    await cleanup(page, seeded);
  }
});
