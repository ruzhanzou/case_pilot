import { expect, type Page } from "@playwright/test";

export async function openCaseView(page: Page, view: "list" | "map") {
  const section = /^(Test cases|测试用例)$/;
  const button = page.locator(".principle-viewbar").getByRole("button", { name: section });
  if (await button.getAttribute("aria-pressed") !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const tab = page.getByRole("tablist", { name: section }).getByRole("tab", {
    name: view === "list" ? /^(Test case list|用例列表)$/ : /^(Mind map|用例脑图)$/,
  });
  if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}
