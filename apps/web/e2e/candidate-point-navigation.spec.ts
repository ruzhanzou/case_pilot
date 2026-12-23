import { openCaseView } from './open-case-view';
import { expect, test } from '@playwright/test';

for (const width of [1280, 768]) test(`candidate navigation preserves version and reuse provenance at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  const collection = { id: 'alpha', space_id: 'space', name: '局部重新生成', lifecycle_status: 'maintenance', case_count: 0, mind_map_notes: [] };
  const candidates = ['old', 'new'].map((id, position) => ({ id, ref: `TC-${id}`, version: 1, position, generation_job_id: `job-${id}`, status: 'candidate', included: true, updated_at: '', snapshot: { id: `TC-${id}`, title: `${id}用例`, module: '登录', priority: 'P1', case_type: '功能', preconditions: ['账号可用'], steps: [{ action: '登录', expected: '成功' }], tags: [], source_refs: [], test_point_ids: ['P1'] } }));
  const workspace = {
    id: 'workspace', space_id: 'space', collection_id: 'alpha', status: 'active', title: collection.name,
    context: { phase: 'candidate_review', active_view: 'plan' }, test_briefs: [1, 2].map(version => ({ id: `brief-${version}`, version, status: 'confirmed', source_operation_id: null, markdown_content: '', content: { test_object: '登录', scope: [], open_questions: [], planning: { feature_points: [{ id: 'F1', name: '登录', module: '账号' }], test_points: [{ id: 'P1', title: version === 1 ? '原始登录测试点' : '新版登录测试点', objective: '验证登录', feature_point_ids: ['F1'] }, { id: 'P2', title: '未覆盖测试点', objective: '验证失败', feature_point_ids: ['F1'] }], reuse: { strategy: 'regression', source_count: 1, decisions: [{ point_id: 'P1', action: 'reuse', reason: '核心流程不变', source: { label: '历史Excel', locator: 'Sheet1第2行', snapshot: { title: '登录', preconditions: [], steps: [] } } }] } } } })), candidates, candidate_history: candidates, workflow_runs: [],
    messages: ['old', 'new'].map(id => ({ id: `message-${id}`, role: 'assistant', intent: 'CASE_GENERATE', status: 'completed', content: `${id}候选生成完成`, related_job_id: `job-${id}`, target_case_ids: [], citations: [], metadata: { brief_version: 1, operation_id: `operation-${id}` }, created_at: id === 'old' ? '2026-10-15' : '2026-10-16' })),
    operation_plan: { operations: ['old', 'new'].map((id, sequence) => ({ id: `operation-${id}`, sequence, intent: 'CASE_GENERATE', status: 'completed', related_job_id: `job-${id}`, target: {}, payload: {}, result: { candidate_ids: [id] } })) },
  };
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/candidates/commit')) {
      await route.fulfill({ status: 409, json: { detail: 'test_stop_after_capture' } }); return;
    }
    if (path.endsWith('/auth/me')) data = { id: 'account', display_name: 'QA', spaces: [{ id: 'space', name: 'Space', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { models: [], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (/\/(workspaces|conversations)\//.test(path) || path.endsWith('/workspace')) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  if (width === 768) {
    const results = page.getByRole('button', { name: '结果与审阅', exact: true });
    await results.click();
    await expect(results).toHaveAttribute('aria-pressed', 'true');
  }
  const result = page.locator('.task-result-cases');
  await expect(result).toContainText('new用例');
  await expect(result).not.toContainText('old用例');
  await expect(result.locator('summary[data-review-item]').first()).toContainText('关联测试点 1 个');
  await result.locator('summary[data-review-item]').first().click();
  const pointLinks = result.getByRole('region', { name: '候选关联测试点' });
  await expect(pointLinks).toContainText('直接复用');
  expect((await pointLinks.boundingBox())!.height).toBeLessThan(60);
  await pointLinks.locator('summary').click();
  await expect(pointLinks).toContainText('历史Excel / Sheet1第2行');
  await pointLinks.locator('summary').click();
  await page.screenshot({ path: `../../output/point-relations-compact/candidate-${width}.png`, fullPage: true });
  await pointLinks.getByRole('button', { name: 'V1 · 原始登录测试点' }).click();
  const detail = page.getByRole('complementary', { name: '测试点详情' });
  await expect(detail).toContainText('原始登录测试点');
  await expect(page.getByLabel('测试点覆盖概览')).toContainText('待补齐 1 个测试点');
  await detail.getByRole('button', { name: 'TC-new · new用例', exact: true }).click();
  const reverse = page.getByRole('region', { name: '候选关联测试点' }).last();
  await expect(reverse).toContainText('原始登录测试点');
  await reverse.getByRole('button', { name: 'V1 · 原始登录测试点' }).click();
  await expect(detail).toContainText('原始登录测试点');
  await detail.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: `../../output/point-relations-20261016/candidate-navigation-${width}.png`, fullPage: true });
  await page.getByLabel('测试说明版本', { exact: true }).selectOption('2');
  await expect(detail).toContainText('新版登录测试点');
  await expect(detail.getByRole('region', { name: '关联候选用例' })).toContainText('候选用例（0）');
  await expect(page.getByLabel('测试点覆盖概览')).toContainText('待补齐 2 个测试点');
});

test('Codex candidates show their own test points, notes and source while reviewing and filtering', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  const collection = { id: 'alpha', space_id: 'space', name: '待办事项', lifecycle_status: 'maintenance', case_count: 0, mind_map_notes: [] };
  const candidates = [
    { title: '切换为已完成', test_point: '仅显示已勾选的任务', reference_excel: true },
    { title: '取消勾选', test_point_ids: ['TP-1'], reference_cases: [{ ref: 'candidate:1', version: '1', label: '完成状态切换' }] },
    { title: '重新加载', test_point_ids: ['TP-1'] },
    { title: '历史候选' },
  ].map((item, index) => ({
    id: String(index), ref: 'codex-' + index, generation_job_id: 'job-' + index, version: index === 1 ? 2 : 1,
    position: index % 2, status: 'candidate', included: true, updated_at: '',
    snapshot: { ...item, module: '筛选', priority: 'P1', case_type: '功能', preconditions: [], tags: [],
      steps: [{ action: '查看列表', expected: '可见两条记录' }], source_refs: [
        { label: '规则.md', locator: '筛选', excerpt: 'R1 仅展示目标状态任务' },
        { label: '规则.md', locator: '计数', excerpt: 'R2 仅统计未完成任务' },
        { label: '列表.png', locator: 'screenshot_model_observation', excerpt: 'Model-observed visible UI only: Active 页签' },
        ...(index === 0 ? [{ label: '示例.xlsx', locator: 'Sheet1', excerpt: '示例标题' }] : []),
      ] },
  }));
  const workspace = {
    id: 'workspace', space_id: 'space', collection_id: 'alpha', status: 'active', title: collection.name,
    context: { phase: 'candidate_review', active_view: 'list' }, test_briefs: [], candidates, workflow_runs: [],
    messages: ['取消后从已完成列表移除', '刷新保留原状态'].map((objective, index) => ({
      id: 'msg-' + index, role: 'assistant', intent: 'KNOWLEDGE_QA', status: 'completed', content: '候选已生成',
      target_case_ids: [], citations: [], metadata: { codex_work: { type: 'generation', batch_id: 'job-' + (index + 1),
        review_notes: index ? [] : ['请核对取消前的状态'], phase_review: { test_points: { 'TP-1': { objective } } } } },
    })),
  };
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'account', display_name: 'QA', spaces: [{ id: 'space', name: 'Space', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { models: [{ id: 'auto', label: 'Auto', provider: 'Codex App Server' }], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (path.endsWith('/workspace') || /\/(workspaces|conversations)\//.test(path)) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  await openCaseView(page, 'list', 'drafts');
  const rows = page.locator('.principle-case-row');
  const detail = page.locator('.principle-inspector');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('仅显示已勾选的任务');
  await expect(rows.nth(1)).toContainText('生成时测试点 TP-1 · 取消后从已完成列表移除');
  await expect(rows.nth(2)).toContainText('TP-1 · 刷新保留原状态');
  await expect(rows.last().locator('.draft-point')).toHaveCount(0);
  await expect(rows.last()).not.toContainText(/末步预期|可见两条记录/);
  await page.screenshot({ path: info.outputPath('point-list.png'), animations: 'disabled' });
  await rows.last().getByRole('button').first().click();
  await expect(detail.getByRole('region', { name: '预期结果' })).toContainText('可见两条记录');
  await page.keyboard.press('Escape');
  await expect(page.locator('.principle-case-area > .task-generation-notes')).toHaveCount(0);
  await page.getByRole('button', { name: '用例工作区', exact: true }).click();
  await page.getByRole('tab', { name: '质量' }).click();
  const quality = page.getByRole('tabpanel', { name: '质量' });
  const other = quality.locator('.quality-other-batches > summary');
  if (await other.isVisible()) await other.click();
  const notice = quality.getByTestId('candidate-review-notice').filter({ hasText: '请核对取消前的状态' });
  await expect(notice.locator('summary').first()).toContainText('1 条待核对说明');
  await expect(notice.getByText('请核对取消前的状态')).toBeVisible();
  await openCaseView(page, 'list', 'drafts');
  await rows.first().getByRole('button').first().click();
  await expect(detail).toContainText('Excel 参考生成');
  await expect(detail).toContainText('仅显示已勾选的任务');
  const sources = detail.getByTestId('case-source-details');
  await expect(sources.locator('summary')).toContainText('规则.md · 列表.png · 示例.xlsx');
  await sources.locator('summary').click();
  await expect(sources.getByText('R2 仅统计未完成任务')).toBeVisible();
  await expect(sources).toContainText('列表.png · 截图识别');
  await expect(sources).not.toContainText('screenshot_model_observation');
  await page.keyboard.press('ArrowDown');
  await expect(detail).toContainText('参考已有用例');
  await expect(sources.locator('summary')).toContainText('1 条参考用例');
  if (!await sources.getByText('完成状态切换').isVisible()) await sources.locator('summary').click();
  await expect(sources.getByText('完成状态切换')).toBeVisible();
  await expect(detail).toContainText('取消后从已完成列表移除');
  await expect(detail).not.toContainText('原规划不可用');
  await page.screenshot({ path: info.outputPath('points.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox', { name: '搜索用例' }).fill('TP-1 刷新');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('重新加载');
  await expect(rows.first().locator('.principle-case-row__key')).toHaveCount(0);
  await page.getByRole('searchbox', { name: '搜索用例' }).fill('候选 3');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('重新加载');
  await expect(rows.first().getByRole('checkbox', { name: '勾选待采纳' })).toBeChecked();
  await expect(rows.first().getByRole('checkbox', { name: '加入对话 · 重新加载' })).not.toBeChecked();
  await expect(page.getByRole('button', { name: '仅纳入筛选内勾选项（1）' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '纳入全部勾选（4）' })).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: '筛选外另有 3 条勾选项' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 840 });
  await page.getByRole('button', { name: '结果与审阅', exact: true }).click();
  await expect(rows.first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('points-mobile.png') });
});
