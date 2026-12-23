import { expect, type Page } from "@playwright/test";

export async function openCaseView(page: Page, view: "list" | "map", scope: "collection" | "drafts" = "collection") {
  const section = scope === "drafts" ? /^(Candidate drafts|待采纳候选)$/ : /^(Test cases|测试用例)$/;
  const nav = page.locator(".principle-viewbar");
  const button = nav.getByRole("button", { name: scope === "drafts" ? /^(Case workspace|用例工作区)$/ : section });
  await expect(button).toBeVisible();
  if (scope === "drafts") {
    await expect(nav.getByRole("button", { name: section })).toHaveCount(0);
    if (!await page.getByRole("tablist", { name: section }).isVisible()) {
      if (await button.getAttribute("aria-pressed") !== "true") await button.click();
      const history = page.getByRole("button", { name: /^(Result history|历史结果)/ });
      if (await history.getAttribute("aria-expanded") !== "true") await history.click();
      await page.getByRole("navigation", { name: /^(Task history|历史任务)$/ })
        .getByRole("button", { name: /^(Browse all drafts|查看全部候选)$/ }).click();
    }
  } else if (await button.getAttribute("aria-pressed") !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const tab = page.getByRole("tablist", { name: section }).getByRole("tab", {
    name: view === "list" ? /^(Test case list|用例列表)$/ : /^(Mind map|用例脑图)$/,
  });
  if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}
