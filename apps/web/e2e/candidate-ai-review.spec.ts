import { expect, test } from "@playwright/test";
import { openCaseView } from "./open-case-view";
import type { CandidateAIReviewDto } from "../lib/casepilot-api";

test("AI checks are opt-in, versioned, read-only and independent of adoption", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const collection = { id: "login", space_id: "space", name: "登录候选", lifecycle_status: "maintenance", case_count: 0, mind_map_notes: [] };
  const candidates = ["old", "new"].map((id, position) => ({
    id, ref: `TC-${id}`, version: 1, generation_job_id: `job-${id}`, status: "candidate",
    included: id === "new", position, updated_at: "", snapshot: {
      id: `TC-${id}`, title: `登录验证 ${id}`, module: "登录", priority: "P1", case_type: "功能",
      preconditions: ["账号可用"], steps: [{ action: "登录", expected: "成功" }], tags: [], source_refs: [],
    },
  }));
  const workspace = {
    id: "workspace", space_id: "space", collection_id: collection.id, status: "active", title: collection.name,
    context: { phase: "candidate_review", active_view: "plan" }, test_briefs: [], candidates, candidate_history: candidates, workflow_runs: [],
    generation_reviews: Object.fromEntries(candidates.map(({ generation_job_id }) => [generation_job_id, {
      generation_job_id, ai_review_available: true, authority: "server_generation_job", independent_quality_verified: false,
      structural_passed: true, grounding_status: "unverified", issues: [], status: "pending_manual",
    }])),
    messages: candidates.map(({ id, generation_job_id }) => ({
      id: `msg-${id}`, role: "assistant", intent: "CASE_GENERATE", status: "completed", content: `${id}候选已生成`,
      related_job_id: generation_job_id, metadata: { operation_id: `op-${id}` }, target_case_ids: [], citations: [],
      created_at: id === "old" ? "2026-10-15" : "2026-10-16",
    })),
    operation_plan: { operations: candidates.map(({ id, generation_job_id }, sequence) => ({
      id: `op-${id}`, sequence, intent: "CASE_GENERATE", status: "completed", related_job_id: generation_job_id,
      target: {}, payload: {}, result: { candidate_ids: [id] },
    })) },
  };

  const submitted: { id: string; version: number }[][] = [];
  let job: CandidateAIReviewDto | null = null;
  let writes = 0;
  let offline = false;
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = { id: "account", display_name: "QA", spaces: [{ id: "space", name: "Space", role: "owner" }] };
    else if (path.endsWith("/generation-models")) data = { models: [], default_model_id: "auto" };
    else if (path.endsWith("/spaces/space/collections")) data = [collection];
    else if (path.endsWith("/collections/login")) data = collection;
    else if (path.endsWith("/conversations/workspace/candidate-reviews/latest")) {
      if (offline) return route.fulfill({ status: 503, json: { detail: "internal_error" } });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(job) });
    } else if (path.endsWith("/conversations/workspace/candidate-reviews")) {
      const targets = route.request().postDataJSON().candidates;
      submitted.push(targets);
      job = {
        id: "review", created_at: new Date(Date.now() - 60000).toISOString(),
        status: "running", error_code: null, total_count: targets.length, reviewed_count: 0,
        candidates: targets.map((target: { id: string }) => ({ ...target, ref: `TC-${target.id}` })), results: [],
      };
      data = job;
    } else if (path.endsWith("/generation-jobs/review/cancel") && job) {
      job.status = "cancelled";
      data = job;
    } else if (path.endsWith("/candidates/commit") || path.includes("/workspace-candidates/")) writes++;
    else if (/\/(workspaces|conversations)\//.test(path) || path.endsWith("/workspace")) data = workspace;
    await route.fulfill({ json: data });
  });

  await page.goto("/workbench/collections/login");
  const result = page.getByTestId("workspace-case-sources");
  const controls = page.getByTestId("candidate-ai-review");
  const quality = page.getByRole("tab", { name: "质量" });
  await expect(controls).not.toBeVisible();
  await quality.click();
  await expect(controls).toContainText("未审阅");
  expect(submitted).toHaveLength(0);
  await controls.getByRole("button", { name: "AI 审阅本批（1）" }).click();
  await expect(controls).toContainText("AI 审阅中 · 0/1");
  await expect(controls).toContainText(/已用 \d+ 秒/);
  expect(submitted).toEqual([[{ id: "new", version: 1 }]]);
  await page.getByRole("tab", { name: "用例审阅" }).click();
  await expect(result.getByRole("button", { name: "对话修改 TC-new" })).toBeEnabled();
  await expect(result.getByRole("button", { name: "纳入正式集合（1）" })).toBeEnabled();
  await quality.click();
  await controls.getByRole("button", { name: "取消审阅" }).click();
  await expect(controls).toContainText("AI 审阅已取消");

  await openCaseView(page, "list", "drafts");
  await controls.getByRole("button", { name: "AI 审阅全部（2）" }).click();
  await expect(controls).toContainText("AI 审阅中 · 0/2");
  expect(submitted.at(-1)).toEqual([{ id: "old", version: 1 }, { id: "new", version: 1 }]);
  await expect(page.getByRole("button", { name: "采纳入库 1 条" })).toBeEnabled();
  Object.assign(job!, { status: "failed", error_code: "provider_temporarily_unavailable" });
  await expect(controls).toContainText("AI 审阅失败 · 模型暂不可用");
  await controls.getByRole("button", { name: /重试 AI 审阅/ }).click();
  await expect(controls).toContainText("AI 审阅中 · 0/2");
  Object.assign(job!, {
    status: "completed", reviewed_count: 2,
    results: candidates.map(({ id, ref, version }) => ({
      id, ref, version, grounding_status: id === "new" ? "model_reviewed" : "not_needed",
      issues: [{ code: id === "new" ? "unsupported_assertion" : "semantic_mismatch", message: `${id} 预期有误`, severity: "warning" }],
    })),
  });
  await controls.getByRole("button", { name: /审阅结果 2\/2/ }).click();
  await expect(page.locator(".candidate-ai-report")).toContainText("TC-old · V1");
  await expect(page.locator(".candidate-ai-report")).toContainText("语义不符 · old 预期有误");
  await expect(page.locator(".candidate-ai-report")).toContainText("预期依据不足 · new 预期有误");
  await expect(page.locator(".candidate-ai-report")).toContainText("已核对需求依据 1 条");
  await page.screenshot({ path: info.outputPath("ai-review.png") });

  workspace.context.active_view = "map";
  const completed = job! as CandidateAIReviewDto;
  job = {
    ...completed, total_count: 1, reviewed_count: 1, candidates: completed.candidates.slice(0, 1),
    results: completed.results.slice(0, 1), prior_results: completed.results.slice(1),
  };
  await page.reload();
  await openCaseView(page, "map", "drafts");
  await controls.getByRole("button", { name: /审阅结果 2\/2/ }).click();
  await expect(page.locator(".candidate-ai-report")).toContainText("new 预期有误");
  candidates[0].version++;
  offline = true;
  await page.reload();
  await openCaseView(page, "map", "drafts");
  await expect(controls).toContainText("读取审阅状态失败");
  offline = false;
  await controls.getByRole("button", { name: "重试读取状态" }).click();
  await expect(controls).toContainText("已修改候选需重新审阅");
  await controls.getByRole("button", { name: /审阅结果 1\/2/ }).click();
  await expect(page.locator(".candidate-ai-report")).toContainText("new 预期有误");
  await expect(page.locator(".candidate-ai-report")).not.toContainText("old 预期有误");
  expect(submitted).toHaveLength(3);
  expect(writes).toBe(0);
});
