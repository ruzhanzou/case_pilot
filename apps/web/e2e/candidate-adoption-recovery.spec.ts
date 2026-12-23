import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";
import { expect, test, type Page } from "@playwright/test";
import { openCaseView } from "./open-case-view";
import type { ConversationDto } from "../lib/casepilot-api";

const api = (process.env.CASEPILOT_E2E_API_URL ?? "http://localhost:8000") + "/api/v1";

async function generateDrafts(page: Page) {
  const post = async (url: string, data: object) => {
    const response = await page.request.post(api + url, { data });
    expect(response.ok(), url + " " + response.status()).toBeTruthy();
    return response.json();
  };
  const user = await post("/auth/register", {
    email: crypto.randomUUID() + "@casepilot.test", password: crypto.randomUUID() + "Aa1!", display_name: "QA",
  });
  const collection = await post(`/spaces/${user.spaces[0].id}/collections`, { name: "候选入库回执" });
  const thread = await post("/conversations", { collection_id: collection.id });
  const read = async (): Promise<ConversationDto> =>
    (await page.request.get(api + "/conversations/" + thread.id)).json();
  const formal = async () =>
    (await page.request.get(api + "/collections/" + collection.id + "/test-cases")).json();
  await post(`/conversations/${thread.id}/messages`, {
    content: "为账号密码登录功能生成测试用例", intent_override: "CASE_GENERATE",
  });
  await expect.poll(async () => (await read()).context.phase).toBe("brief_review");
  const brief = (await read()).test_briefs.at(-1)!;
  await post(`/workspaces/${thread.id}/test-briefs/confirm`, { version: brief.version });
  await expect.poll(async () => (await read()).candidates.length).toBe(2);
  expect(await formal()).toEqual([]);
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  await page.goto("/workbench/conversations/" + thread.id);
  const results = page.getByRole("region", { name: "候选结果" });
  const choose = results.getByRole("button", { name: /^加入对话 · / }).first();
  const adopt = results.getByRole("button", { name: "纳入正式集合（2）" });
  await expect(adopt).toBeEnabled();
  return { thread, read, formal, choose, adopt };
}

test("生成和勾选不会入库，分批采纳后集合只显示已采纳的用例", async ({ page }) => {
  const { read, formal } = await generateDrafts(page);
  const [first, other] = (await read()).candidates;
  const rows = page.locator(".principle-case-row");
  await openCaseView(page, "list");
  await expect(rows).toHaveCount(0);
  await expect(page.locator(".case-view-count")).toContainText("0 条用例");
  await expect(page.locator(".principle-case-list")).toContainText("采纳候选后");
  await openCaseView(page, "list", "drafts");
  await expect(rows).toHaveCount(2);
  const saved = page.waitForResponse(response => response.request().method() === "PATCH" &&
    response.url().endsWith("/workspace-candidates/" + other.id));
  await page.locator(`[data-case-id="${other.id}"] .draft-choice`).getByRole("checkbox").last().uncheck();
  expect((await saved).ok()).toBe(true);
  expect(await formal()).toEqual([]);
  const committed = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url().endsWith("/candidates/commit"));
  await page.getByRole("button", { name: "采纳入库 1 条", exact: true }).click();
  const result = await committed;
  expect(result.ok()).toBe(true);
  const [adopted] = await result.json();
  expect(adopted.title).toBe(first.snapshot.title);
  expect(await formal()).toEqual([adopted]);
  await expect.poll(async () => (await read()).candidates.map(row => row.id)).toEqual([other.id]);
  await expect(page.getByText(/已采纳 1 条候选用例.*剩余 1 条待审阅/)).toBeVisible();
  await page.reload();
  await openCaseView(page, "list");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("data-case-id", adopted.id);
  await expect(page.locator(".case-view-count")).toContainText("1 条用例");
  await openCaseView(page, "map");
  await expect(page.locator(".case-map-node--case")).toHaveCount(1);
  await openCaseView(page, "list", "drafts");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("data-case-id", other.id);
  await expect(rows.locator(".draft-choice").getByRole("checkbox").last()).not.toBeChecked();
});

for (const mode of ["取消选择并丢失回执", "保留选择并手动核对", "保留选择并联网自动核对"]) {
  test(`候选入库独立于改写选择，刷新后可继续，${mode}`, async ({ page }) => {
    const clear = mode === "取消选择并丢失回执";
    const { thread, read, formal, choose, adopt } = await generateDrafts(page);
    for (const selected of clear ? [true, false] : [true]) {
      const saved = page.waitForResponse(response =>
        response.request().method() === "PATCH" && response.url().endsWith("/selection"));
      await choose.click();
      expect((await saved).status()).toBe(200);
      await expect(choose).toHaveAttribute("aria-pressed", String(selected));
    }
    await page.reload();
    await expect(choose).toHaveAttribute("aria-pressed", String(!clear));
    await expect(adopt).toBeEnabled();
    const initial = await read();
    let posts = 0, unavailable = false;
    await page.route("**/conversations/" + thread.id, route =>
      unavailable ? route.abort("failed") : route.continue());
    await page.route("**/workspaces/*/candidates/commit", async route => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      expect(route.request().postDataJSON().candidate_versions).toEqual(
        Object.fromEntries(initial.candidates.map(row => [row.id, row.version])));
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      unavailable = !clear;
      await route.abort("failed");
    });
    await adopt.click();
    if (!clear) {
      const verify = page.getByRole("button", { name: "核对入库结果" });
      await expect(verify).toBeVisible();
      await expect(adopt).toBeDisabled();
      unavailable = false;
      if (mode === "保留选择并联网自动核对") {
        await page.context().setOffline(true);
        await page.context().setOffline(false);
      } else {
        await verify.click();
      }
    }
    await expect(page.getByText("已核实 2 条候选入库。")).toBeVisible();
    await expect(adopt).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(/已采纳 2 条候选用例.*剩余 0 条待审阅/)).toBeVisible();
    const current = await read();
    expect(current.candidates).toEqual([]);
    expect(current.messages.filter(m => m.metadata.action === "candidates_committed")).toHaveLength(1);
    expect(await formal()).toHaveLength(2);
    expect(posts).toBe(1);
    const actions = page.locator(".adoption-actions");
    await actions.getByText("查看本次 2 条").click();
    await expect(actions.getByRole("link")).toHaveCount(2);
    if (clear) await actions.screenshot({ path: test.info().outputPath("receipt.png") });
    if (clear) {
      const added = await page.request.post(api + "/collections/" + current.collection_id + "/test-cases/batch", {
        data: { cases: [{ title: "其他批次的用例", module: "账号", priority: "P2", case_type: "功能",
          steps: [{ action: "输入", expected: "成功" }], tags: [], preconditions: [] }] },
      });
      expect(added.ok()).toBe(true);
      const download = page.waitForEvent("download");
      const button = actions.getByRole("button", { name: "导出本批（2）" });
      await button.click();
      const workbook = XLSX.read(await readFile(await (await download).path()), { type: "buffer" });
      const rows = XLSX.utils.sheet_to_json<{ Test_Case_Name: string }>(workbook.Sheets["用例资产"]);
      expect(rows).toHaveLength(2);
      expect(rows.map(row => row.Test_Case_Name)).not.toContain("其他批次的用例");
      const saved = (await formal()).find((item: { title: string }) => item.title !== "其他批次的用例");
      const changed = await page.request.patch(api + "/test-cases/" + saved.id, {
        data: { base_revision_id: saved.current_revision_id, title: "正式修订已改变", steps: saved.steps },
      });
      expect(changed.ok()).toBe(true);
      await button.click();
      await expect(actions.getByRole("alert")).toContainText("本批用例已变更或移除");
    }
    await page.getByRole("button", { name: "查看正式集合" }).click();
    await expect(page).toHaveURL(new RegExp(`/cases/${current.collection_id}$`));
    await expect(page.locator(".case-table tbody tr")).toHaveCount(clear ? 3 : 2);
  });
}
