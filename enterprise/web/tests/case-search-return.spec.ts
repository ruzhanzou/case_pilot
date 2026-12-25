import { expect, test } from "@playwright/test";

test.use({ video: "off" });
test("搜索用例后进入集合，返回时保留页签、关键词、分页，集合编号不误作过滤条件", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const collection = { id: "suite", name: "验收用例", space_id: "space", case_count: 2, fr_numbers: ["FR-102"],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-03T00:00:00Z", mind_map_notes: [], lifecycle_status: "maintenance" };
  const cases = ["取消预约", "确认提交"].map((title, i) => ({
    title, id: `tc${i}`, case_key: `CASE-${i}`, collection_ids: ["suite"], module: "操作",
    priority: "P1", case_type: "功能", preconditions: [], tags: [], steps: [], current_revision_id: `rev${i}`, revision_number: 1,
  }));
  const responses: Record<string, unknown> = {
    "/auth/me": { id: "tester", display_name: "甲", spaces: [{ id: "space", name: "测试空间", role: "owner" }] },
    "/spaces/space/collections": [collection], "/collections/suite": collection, "/collections/suite/test-cases": cases,
    "/generation-models": { models: [{ id: "auto", label: "Auto" }], default_model_id: "auto" },
    "/collections/suite/workspace": {
      id: "thread", space_id: "space", collection_id: "suite", status: "active", context: {},
      messages: [], test_briefs: [], candidates: [], workflow_runs: [], operation_history: [],
    },
  };
  await page.route("**/api/v1/**", route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/extensions/case-relations/collections")) {
      const offset = Number(searchParams.get("offset"));
      const firstPage = searchParams.get("q") === "取消预约" && !offset;
      return route.fulfill({ json: { total: searchParams.get("q") === "取消预约" ? 31 : 1,
        items: firstPage ? Array.from({ length: 30 }, (_, i) => ({ ...collection, id: `old-${i}`, name: `其他集合 ${i}` })) : [collection] } });
    }
    return route.fulfill({ json: responses[pathname.slice("/api/v1".length)] ?? [] });
  });
  await page.goto("/cases/views/fr");
  const search = page.getByRole("searchbox");
  await search.fill("取消预约");
  await page.getByRole("button", { name: "下一页" }).click();
  const row = page.getByRole("link", { name: "验收用例" });
  await row.click();
  const casesSearch = page.getByLabel("搜索用例资产", { exact: true });
  await expect(casesSearch).toHaveValue("取消预约");
  await expect(page.locator(".case-table tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "进入/继续工作区" }).click();
  await page.getByRole("button", { name: "返回用例集合" }).click();
  await expect(casesSearch).toHaveValue("取消预约");
  await page.getByRole("button", { name: "返回用例资产" }).click();
  await expect(page.getByRole("tab", { name: "FR" })).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue("取消预约");
  await expect(page.locator(".case-pagination")).toContainText("31–31 / 31");
  await search.fill("FR-102");
  await expect(page.locator(".case-pagination")).toContainText("1–1 / 1");
  await row.click();
  await expect(page.locator(".case-table tbody tr")).toHaveCount(2);
  await expect(casesSearch).toHaveValue("");
});
