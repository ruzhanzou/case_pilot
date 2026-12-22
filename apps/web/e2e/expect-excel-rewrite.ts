import { expect, type Page } from "@playwright/test";

/** Rewrites from the shared Excel fixture show their precise origin in details. */
export async function expectExcelRewrite(page: Page) {
  const results = page.getByRole("region", { name: "候选结果" });
  const row = results.locator("summary[data-review-item]").filter({
    has: page.locator('.task-source-document[title*="旧版用例.xlsx"]'),
  });
  await expect(row.locator('[data-case-tag="reuse"]')).toHaveText("复用");
  await row.locator(".task-candidate-title").click();
  const source = page.getByRole("dialog", { name: "用例详情" }).getByTestId("case-source-details");
  const summary = source.locator("summary");
  await expect(summary).toContainText("旧版用例.xlsx");
  await expect(summary).toContainText("参考改写");
  await summary.click();
  await expect(source).toContainText("OLD-001");
}
