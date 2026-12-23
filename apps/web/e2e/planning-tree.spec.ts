import { expect, test } from '@playwright/test';

for (const width of [1280, 390]) test(`long planning branches stay readable and navigable at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 720 });
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  const collection = { id: 'alpha', space_id: 'space', name: '交易', lifecycle_status: 'maintenance', case_count: 0, mind_map_notes: [] };
  const points = Array.from({ length: 100 }, (_, index) => ({
    id: `P${index}`, scenario: '提交验证码', objective: '校验通过',
    title: `验证项 #${index} ${index % 10 ? '验证通过' : '多次提交相同验证码时允许首次通过且后续请求提示已失效'}`,
    feature_point_ids: index === 99 ? ['F0'] : ['F0', 'F1'], primary_feature_id: index % 2 ? 'F0' : 'F1',
  }));
  const content = { test_object: '交易验证', test_objective: '覆盖身份与支付验证', open_questions: [], planning: {
    feature_points: ['登录', '支付'].map((name, i) => ({
      id: `F${i}`, name, module: `交易/收银台/验证/${name}`, description: '', requirement_refs: [`REQ-${i}`],
    })),
    test_points: points,
    ...(width === 390 ? { reuse: { strategy: 'regression', source_count: 0, decisions: [] } } : {}),
  } };
  const workspace = {
    id: 'workspace', space_id: 'space', collection_id: 'alpha', status: 'active', context: { phase: 'brief_review', active_view: 'plan' },
    messages: [], candidates: [], workflow_runs: [], operation_history: [], operation_plan: null,
    test_briefs: [{ id: 'brief', version: 1, status: 'draft', content, markdown_content: '# 交易', created_at: new Date().toISOString() }],
  };
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'account', display_name: 'QA', spaces: [{ id: 'space', name: 'Space', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { models: [], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (path.endsWith('/planning-reviews')) data = [];
    else if (path.includes('/workspaces/') || path.includes('/conversations/') || path.endsWith('/workspace')) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  if (width < 768) await page.getByRole('button', { name: '结果与审阅', exact: true }).click();
  const map = page.getByRole('region', { name: '测试规划脑图' });
  const canvas = map.locator('.test-planning-canvas');
  const level = map.getByLabel('规划展开层级');
  const leaves = canvas.locator('.react-flow__node[data-id^="point:"]');
  await expect(canvas.getByRole('button', { name: '支付', exact: true })).toBeInViewport();
  await expect(leaves).toHaveCount(0);
  await level.selectOption('3');
  await expect(canvas.getByRole('button', { name: '提交验证码', exact: true })).toHaveCount(2);
  await level.selectOption('5');
  await expect(leaves).toHaveCount(100);
  await expect.poll(() => leaves.evaluateAll(nodes => {
    const rows = nodes.map(node => ({ id: node.getAttribute('data-id'), rect: node.getBoundingClientRect() }))
      .sort((a, b) => a.rect.top - b.rect.top);
    return rows.every(({ id, rect }, i) => id === `point:P${(i % 50) * 2 + Math.floor(i / 50)}`
      && (!i || rect.top > rows[i - 1].rect.bottom));
  })).toBe(true);
  const zoom = () => canvas.locator('.react-flow__viewport').evaluate(node => new DOMMatrixReadOnly(getComputedStyle(node).transform).a);
  const initialZoom = await zoom();
  expect(initialZoom).toBeGreaterThanOrEqual(0.8);
  await expect(leaves.first()).toBeInViewport({ ratio: 0.99 });
  await page.screenshot({ path: info.outputPath('long-tree.png') });
  await canvas.hover();
  await page.mouse.wheel(0, 900);
  await expect(leaves.first()).not.toBeInViewport();
  expect(await zoom()).toBeCloseTo(initialZoom);
  const currentId = await leaves.evaluateAll(nodes => {
    const pane = nodes[0].closest('.test-planning-canvas')!.getBoundingClientRect();
    return nodes.find(node => {
      const rect = node.getBoundingClientRect();
      return rect.top > pane.top && rect.bottom < pane.bottom;
    })?.getAttribute('data-id');
  });
  const current = canvas.locator(`[data-id="${currentId}"]`);
  await current.getByRole('button', { name: /查看复用依据/ }).click();
  await expect(current).toBeInViewport({ ratio: 0.99 });
  await map.getByLabel('关闭测试点详情').click();
  await expect(current).toBeInViewport({ ratio: 0.99 });
  await map.getByLabel('搜索测试规划').fill('req-1');
  await expect(leaves).toHaveCount(99);
  await map.getByLabel('搜索测试规划').fill('验证项 #98 ');
  await expect(leaves).toHaveCount(1);
  await expect(leaves.first()).toBeInViewport({ ratio: 0.99 });
  await expect(canvas.getByRole('button', { name: '登录', exact: true })).toHaveCount(0);
  await leaves.first().getByRole('button', { name: /查看复用依据/ }).click();
  const detail = map.getByRole('complementary', { name: '测试点详情' });
  await expect(detail).toContainText('业务场景 · 提交验证码');
  const paths = detail.getByLabel('功能与需求').locator('p');
  await expect(paths).toHaveCount(2);
  await expect(paths.first()).toContainText('主功能 · 交易 / 收银台 / 验证 / 支付');
  await expect(paths.first()).not.toContainText('支付 / 支付');
  await expect(paths.first()).toContainText('需求依据 · REQ-1');
  await expect(paths.last()).toContainText('关联功能 · 交易 / 收银台 / 验证 / 登录');
  await expect(paths.last()).toContainText('需求依据 · REQ-0');
  if (width === 390) await expect(detail).toContainText('建议：待判断');
  await expect(leaves.first()).toBeInViewport({ ratio: 0.99 });
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath('tree-detail.png') });
  await detail.getByLabel('关闭测试点详情').click();
  await map.getByLabel('返回全局').click();
  await expect(leaves).toHaveCount(0);
});
