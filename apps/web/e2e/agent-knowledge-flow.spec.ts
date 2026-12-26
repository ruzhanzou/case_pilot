import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

const demoPause = async (page: Page) => {
  if (process.env.CASEPILOT_E2E_VIDEO === "1") {
    await page.waitForTimeout(700);
  }
};

test("knowledge clarification candidate review and formal revision survive refresh", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/");
  await page.getByLabel("邮箱").fill("demo@casepilot.local");
  await page.getByLabel("密码").fill("CasePilot123!");
  await page.getByRole("button", { name: "登录并进入工作台" }).click();
  await expect(
    page.getByRole("heading", { name: "今天想测试什么？" }),
  ).toBeVisible();
  await demoPause(page);
  browserErrors.length = 0;

  await page.getByRole("button", { name: "空间知识库" }).click();
  await expect(page.getByRole("heading", { name: "空间知识库" })).toBeVisible();
  const sourceName = `Playwright 支付需求 ${Date.now()}`;
  await page.getByLabel("来源名称").fill(sourceName);
  await page.locator('input[type="file"]').setInputFiles(
    path.resolve(
      "../agent/tests/fixtures/blocking-payment-requirement.md",
    ),
  );
  await page.getByRole("button", { name: "上传并建立索引" }).click();
  const sourceCard = page
    .locator("article.knowledge-source")
    .filter({ hasText: sourceName });
  await expect(sourceCard.getByText("可检索")).toBeVisible();
  await demoPause(page);

  await page.getByRole("button", { name: "AI 用例工作台" }).click();
  await expect(
    page.getByRole("heading", { name: "今天想测试什么？" }),
  ).toBeVisible();
  const planSwitch = page.getByRole("switch", { name: "先确认测试点" });
  await expect(planSwitch).toBeEnabled();
  if (await planSwitch.getAttribute("aria-checked") !== "true") await planSwitch.click();
  await expect(planSwitch).toHaveAttribute("aria-checked", "true");
  const landingComposer = page.getByLabel("写给 CasePilot");
  await landingComposer.fill("请生成测试用例");
  await page.getByRole("button", { name: "发送" }).click();

  const destination = `验收集合-${Date.now()}`;
  const picker = page.locator(".conversation-collection-picker");
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder("或输入新集合名称").fill(destination);
  await picker.getByRole("button", { name: "确认并进入工作台" }).click();
  await expect(page.locator(".principle-canvas h1")).toHaveText(destination);
  const plan = page.getByRole("region", { name: "测试规划工作区" });
  await expect(plan).toContainText("尚未明确测试对象", { timeout: 45000 });
  await expect(plan.getByRole("button", { name: "确认规划并生成用例" })).toBeDisabled();
  const message = page.getByRole("textbox", { name: "对话消息" });
  await message.fill("测试对象是支付文档中的订单支付成功流程。目标用户为已登录商户，订单状态变为 paid 且可查询即为成功。");
  await message.press("Enter");
  await expect(page.getByRole("heading", { name: "测试范围 · V2" })).toBeVisible({ timeout: 45_000 });
  const selection = page.getByRole("button", { name: "确认范围并生成用例", exact: true });
  await expect(selection).toBeEnabled({ timeout: 45_000 });
  await selection.click();
  const commitButton = page.getByRole("button", { name: "纳入正式集合" });
  await expect(commitButton).toBeVisible({ timeout: 120_000 });
  const results = page.getByRole("region", { name: "候选结果" });
  const firstCandidate = results.locator(".task-candidate-title").first();
  await expect(firstCandidate).toBeVisible();
  const title = (await firstCandidate.innerText()).replace(/^\d+\.\s*/, "").trim();
  expect(title).not.toBe("");
  await demoPause(page);
  await commitButton.click();
  await expect(page.getByText(/已采纳 [1-9]\d* 条候选用例.*剩余 0 条待审阅/)).toBeVisible();
  await page.getByRole("button", { name: "查看正式集合" }).click();
  await expect(page).toHaveURL(/\/cases\/[^/]+$/);
  const row = page.getByRole("row").filter({ hasText: title });
  await expect(row.getByRole("cell", { name: "V1", exact: true })).toBeVisible();
  await row.getByRole("button").click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/cases\/[^/]+\/[^/]+$/);
  await demoPause(page);

  await page.reload();
  await expect(page).toHaveURL(/\/cases\/[^/]+\/[^/]+$/);
  await expect(row.getByRole("cell", { name: "V1", exact: true })).toBeVisible();
  const drawer = page.getByRole("complementary", { name: "用例详情" });
  await expect(drawer.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await demoPause(page);
  expect(browserErrors).toEqual([]);
});
