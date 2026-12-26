import { expect, test, type Page } from "@playwright/test";

const requirement =
  "为豆包 App 实时语音通话生成测试用例。范围：用户点击语音通话，首次请求麦克风权限；建立低延迟双向流式会话；说话时实时显示聆听、思考、回答状态并支持打断播报；支持听筒、扬声器、蓝牙和有线耳机切换；覆盖来电、闹钟、耳机插拔、切后台、锁屏、弱网、断网、抖动、重连与超时；结束后释放麦克风并按隐私策略保存文本摘要。验收阈值：首包音频不超过 800ms，端到端语音响应不超过 1500ms，重连不超过 3 秒，重复点击不创建多个会话。请覆盖正常、权限、异常、边界、性能、兼容性、稳定性与隐私场景。";
const apiUrl =
  process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000";

async function demoPause(page: Page, duration = 650) {
  if (process.env.CASEPILOT_E2E_VIDEO === "1") {
    await page.waitForTimeout(duration);
  }
}

test("doubao realtime voice requirement generates reviewed cases and hands off to management", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  const loginResponse = await page.request.post(
    `${apiUrl}/api/v1/auth/login`,
    {
      data: {
        email: "demo@casepilot.local",
        password: "CasePilot123!",
      },
    },
  );
  expect(loginResponse.ok()).toBeTruthy();
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "今天想测试什么？" }),
  ).toBeVisible();
  await demoPause(page);
  browserErrors.length = 0;

  const planSwitch = page.getByRole("switch", { name: "先确认测试点" });
  await expect(planSwitch).toBeEnabled();
  if (await planSwitch.getAttribute("aria-checked") !== "true") await planSwitch.click();
  await expect(planSwitch).toHaveAttribute("aria-checked", "true");
  const composer = page.getByLabel("写给 CasePilot");
  await composer.fill(requirement);
  await demoPause(page);
  await page.getByRole("button", { name: "发送" }).click();

  const destination = `验收集合-${Date.now()}`;
  const picker = page.locator(".conversation-collection-picker");
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder("或输入新集合名称").fill(destination);
  await picker.getByRole("button", { name: "确认并进入工作台" }).click();
  await expect(page.locator(".principle-canvas h1")).toHaveText(destination);
  const selection = page.getByRole("button", { name: "确认选择并生成候选", exact: true });
  await expect(selection).toBeEnabled({ timeout: 45_000 });
  await selection.click();
  const commitButton = page.getByRole("button", { name: "纳入正式集合" });
  await expect(commitButton).toBeVisible({ timeout: 120_000 });
  const results = page.getByRole("region", { name: "候选结果" });
  await expect(results.getByRole("button", { name: /已生成.*8/ })).toBeVisible();
  await expect(results.getByText(/授权后建立实时语音通话并满足时延阈值/).first()).toBeVisible();
  await expect(results.getByText(/弱网抖动后在 3 秒内恢复且不重复播报/).first()).toBeVisible();
  await demoPause(page);
  await commitButton.click();

  await page.getByRole("button", { name: "用例工作区", exact: true }).click();
  await expect(results.getByRole("button", { name: /已生成.*0/ })).toBeVisible();
  await expect(results.getByRole("button", { name: /已采纳.*8/ })).toBeVisible();
  await page.getByRole("button", { name: "用例资产管理" }).click();
  const collection = page.locator(".collection-item").filter({ hasText: destination });
  const link = page.getByRole("link", { name: destination, exact: true });
  await expect(collection.or(link)).toBeVisible();
  const tableView = await link.isVisible();
  if (tableView) {
    const row = page.getByRole("row").filter({ has: link });
    await expect(row.getByRole("cell", { name: "8", exact: true })).toBeVisible();
    await link.click();
  } else {
    await collection.click();
    await expect(collection).toContainText("8 条用例");
  }
  const activeCollection = page.getByRole("heading", { name: destination, exact: true });
  await expect(activeCollection).toBeVisible();
  const search = page.getByLabel("搜索用例资产", { exact: true });
  await search.fill("弱网抖动");
  await expect(
    page.getByRole("button", {
      name: /弱网抖动后在 3 秒内恢复且不重复播报/,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: /弱网抖动后在 3 秒内恢复且不重复播报/,
    })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "弱网抖动后在 3 秒内恢复且不重复播报",
    }),
  ).toBeVisible();
  await expect(page.getByText(/3 秒内完成重连/)).toBeVisible();
  await demoPause(page, 1200);

  await page.reload();
  await expect(activeCollection).toBeVisible();
  if (!tableView) await expect(collection).toHaveClass(/is-active/);
  await search.fill("释放资源");
  await expect(
    page.getByRole("button", {
      name: /结束通话后释放资源并按隐私策略保存摘要/,
    }),
  ).toBeVisible();
  await demoPause(page);

  expect(browserErrors).toEqual([]);
});
