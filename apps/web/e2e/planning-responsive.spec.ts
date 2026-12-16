import { expect, test } from '@playwright/test';



for (const strategy of ["fresh", "change"]) for (const width of [1280, 1024, 768, 390]) test(`planning controls remain usable at ${width}px with ${strategy}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 720 });
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  const collection = { id: 'alpha', space_id: 'space', name: '登录', lifecycle_status: 'maintenance', case_count: 0, mind_map_notes: [] };
  const content = { test_object: '登录系统', test_objective: '校验登录', open_questions: [], planning: {
    coverage_review: { warnings: ['coverage_not_assessed'], batches: [] },
    feature_points: [0, 1].map(i => ({ id: `F${i}`, name: `验证码规则${i}`, module: '登录', description: '', requirement_refs: [] })),
    test_points: Array.from({ length: 15 }, (_, i) => `验证码规则${i}`).map((title, i) => ({ id: `P${i}`, title, scenario: '提交验证码', objective: title, feature_point_ids: [`F${i % 2}`] })),
  } };
  Object.assign(content.planning, { reuse: { strategy, decisions: [], user_choices: {}, summary: {}, source_count: 0 } });
  const workspace = { id: 'workspace', space_id: 'space', collection_id: 'alpha', status: 'active', context: { phase: 'brief_review', active_view: 'plan' }, messages: [], candidates: [], workflow_runs: [], operation_history: [], operation_plan: null,
    test_briefs: [{ id: 'brief', version: 1, status: width === 390 ? 'confirmed' : 'draft', content, markdown_content: '# 登录', created_at: new Date().toISOString() }] };
  const submissions: { selected_test_point_ids: string[] }[] = [];
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'account', display_name: 'QA', spaces: [{ id: 'space', name: 'Space', role: 'owner' }] };
    else if (path.endsWith('/planning-reviews')) data = [];
    else if (path.endsWith('/generation-models')) data = { models: [], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (path.endsWith('/test-briefs/confirm')) {
      submissions.push(route.request().postDataJSON());
      data = { conversation_id: 'workspace', action: {} };
    } else if (path.includes('/workspaces/') || path.includes('/conversations/') || path.endsWith('/workspace')) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  if (width <= 768) {
    const results = page.getByRole('button', { name: '结果与审阅', exact: true });
    await results.click();
    await expect(results).toHaveAttribute('aria-pressed', 'true');
  }
  const map = page.getByRole('region', { name: '测试规划脑图' });
  await expect(map).toBeVisible();
  if (width === 390) await expect(page.getByText('测试说明待确认', { exact: true })).toHaveCount(0);
  await expect(map.locator('.planning-retrieval-report')).toHaveCount(0);
  const canvas = map.locator('.test-planning-canvas');
  const brief = page.getByRole('region', { name: '测试规划工作区' });
  const visibleHeight = await canvas.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const pane = el.closest('.principle-brief')!.getBoundingClientRect();
    return Math.min(rect.bottom, pane.bottom, innerHeight) - Math.max(rect.top, pane.top, 0);
  });
  expect(visibleHeight).toBeGreaterThanOrEqual(300);
  const review = brief.getByLabel('模型覆盖建议，待独立复核');
  await expect(review).not.toHaveAttribute('open');
  await expect(review.locator('summary')).toContainText('暂无检查项');
  await review.locator('summary').click();
  await expect(review.getByText(/尚未提出覆盖检查项/)).toBeVisible();
  await review.locator('summary').click();
  const scope = map.locator('.planning-consumption-summary');
  await expect(scope).not.toHaveAttribute('open');
  await scope.locator('summary').click();
  await expect(scope.getByText(/纳入 15 个测试点/)).toBeVisible();
  await expect(scope.getByText('本次未载入历史用例。')).toBeVisible();
  await scope.locator('summary').click();
  const guidance = page.locator('.principle-brief-strategy');
  await expect(guidance).not.toHaveAttribute('open');
  expect((await guidance.boundingBox())!.height).toBeLessThan(45);
  await guidance.locator('summary').click();
  await expect(guidance.getByText(/点击测试点/)).toBeVisible();
  await guidance.locator('summary').click();
  const toolbar = page.locator('.principle-brief-toolbar');
  expect((await toolbar.boundingBox())!.height).toBeLessThan(150);
  await toolbar.getByText('更多', { exact: true }).click();
  await expect(toolbar.getByRole('button', { name: '复制', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: '下载 .md', exact: true })).toBeVisible();
  await toolbar.getByText('更多', { exact: true }).click();
  await expect(toolbar.getByRole('button', { name: width === 390 ? '按当前选择再次生成候选' : '确认选择并生成候选', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(page.getByRole('button', { name: /Inspect source and adjust|查看依据与调整/ })).toHaveCount(0);
  expect(await brief.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  const briefBox = (await brief.boundingBox())!;
  const toolbarBox = (await toolbar.boundingBox())!;
  expect(toolbarBox.y).toBeGreaterThanOrEqual(briefBox.y);
  await map.getByText('待补齐 15 个测试点', { exact: true }).click();
  await map.getByLabel('测试点覆盖概览').getByRole('button', { name: '验证码规则0', exact: true }).click();
  const detail = map.getByRole('complementary', { name: '测试点详情' });
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: '关闭测试点详情' }).click();
  await expect(detail).toHaveCount(0);
  await map.getByText('待补齐 15 个测试点', { exact: true }).click();
  await toolbar.scrollIntoViewIfNeeded();
  expect((await canvas.boundingBox())!.height).toBeGreaterThanOrEqual(visibleHeight);
  await page.screenshot({ path: info.outputPath('planning.png'), fullPage: true });
});
