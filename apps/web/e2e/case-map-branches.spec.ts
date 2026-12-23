import { expect, test } from '@playwright/test';
import { openCaseView } from './open-case-view';

for (const locale of ['en', 'zh-CN']) test(`display branches split a flat module without editing modules or selection (${locale})`, async ({ page }, info) => {
  const zh = locale === 'zh-CN';
  await page.setViewportSize(zh ? { width: 1366, height: 768 } : { width: 1460, height: 960 });
  await page.addInitScript(value => localStorage.setItem('casepilot.locale.v1', value), locale);
  const collection = { id: 'library', space_id: 'space', name: 'Book catalog', lifecycle_status: 'maintenance',
    case_count: 0, mind_map_notes: [] };
  const types = ['Functional', 'Navigation', 'Usability', 'Input validation', 'Lifecycle', 'Network',
    'Compatibility', 'Stability', 'Session', 'Privacy', 'Data isolation', 'Authorization', 'Exception', 'Permissions', 'Session'];
  const rows = types.map((type, position) => ({
    id: 'draft-' + position, generation_job_id: 'catalog', ref: 'codex-catalog-' + (position + 1),
    included: true, version: 1, position, status: 'candidate',
    snapshot: { title: 'Reserve a book · ' + type, module: 'Reservations', case_type: type, priority: 'P1',
      preconditions: [], tags: [], source_refs: [], steps: [{ action: 'Reserve a copy', expected: 'Copy reserved' }] },
  }));
  const workspace = { id: 'thread', collection_id: collection.id, space_id: 'space', status: 'active', title: collection.name,
    context: { active_view: 'list', phase: 'candidate_review' }, workflow_runs: [], test_briefs: [],
    candidates: rows, candidate_history: rows, messages: [{ id: 'generated', role: 'assistant', status: 'completed',
      intent: 'KNOWLEDGE_QA', citations: [], target_case_ids: [], content: 'Drafts ready',
      metadata: { codex_work: { type: 'generation', batch_id: 'catalog', mode: 'generate' } } }] };
  const selections: unknown[] = [];
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'user', display_name: 'QA', spaces: [{ id: 'space', name: 'Books', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { models: [], default_model_id: 'auto' };
    else if (path.endsWith('/collections')) data = [collection];
    else if (path.endsWith('/collections/library')) data = collection;
    else if (path.endsWith('/selection')) {
      selections.push(route.request().postDataJSON().targets);
      data = workspace;
    } else if (path.endsWith('/thread') || path.endsWith('/workspace')) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/conversations/thread');
  await openCaseView(page, 'list', 'drafts');
  await page.locator('[data-case-id="draft-6"] > button').first().click();
  await expect(page.locator('.principle-inspector')).toBeVisible();
  await page.locator('.principle-inspector').press('Escape');
  await expect(page.locator('.principle-inspector')).toBeHidden();
  await openCaseView(page, 'map', 'drafts');
  const map = page.locator('.case-mind-map');
  const groups = map.locator('.case-map-node--group');
  await expect(groups).toHaveCount(9);
  await expect(groups.getByRole('button')).toHaveCount(0);
  await expect(groups.locator('textarea')).toHaveCount(0);
  await expect(map.locator('.case-map-node--case')).toHaveCount(rows.length);
  await expect(map.locator('.case-map-node--module')).toHaveCount(1);
  await expect(map.locator('.react-flow__node[data-id="case-draft-6"] .case-map-node')).toHaveClass(/is-selected/);
  const fits = () => map.evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    const top = canvas.querySelector('.case-map-search')!.getBoundingClientRect().bottom;
    const bottom = canvas.querySelector('.case-map-controls')!.getBoundingClientRect().top;
    return [...canvas.querySelectorAll('.react-flow__node')].every(el => {
      const card = el.getBoundingClientRect();
      return card.top > top && card.bottom < bottom && card.left >= box.left && card.right <= box.right;
    });
  });
  const active = map.locator('.case-map-node--case.is-selected');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(map.locator('.case-map-controls span')).toHaveText('100%');
  await expect(active.locator('.case-map-priority')).toHaveText('P1');
  await expect(active.locator('.case-map-node__text')).toHaveCSS('font-size', '14px');
  const moduleCard = map.locator('.case-map-node--module');
  await expect.poll(async () => (await moduleCard.boundingBox())!.x - (await map.boundingBox())!.x).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('initial-branches.png') });
  const hide = map.getByRole('button', { name: zh ? '隐藏用例叶子节点' : 'Hide case leaves' });
  const show = map.getByRole('button', { name: zh ? '显示用例叶子节点' : 'Show case leaves' });
  await hide.click();
  await expect(moduleCard).toHaveCount(1);
  await expect(groups).toHaveCount(9);
  await expect(map.locator('.case-map-node--case, .case-map-node--detail')).toHaveCount(0);
  await expect.poll(fits).toBe(true);
  await page.screenshot({ path: info.outputPath('modules.png') });
  await show.click();
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(map.locator('.case-map-controls span')).toHaveText('100%');
  await active.locator('.case-map-node__text').click();
  await expect(page.locator('.principle-inspector')).toContainText(rows[6].snapshot.title);
  await page.locator('.principle-inspector').press('Escape');
  await expect(page.locator('.principle-inspector')).toBeHidden();
  expect(selections).toEqual([]);
  await map.getByRole('button', { name: zh ? '全局显示脑图' : 'Show entire mind map' }).click();
  await expect.poll(fits).toBe(true);
  const label = zh ? '数据保护' : 'Data protection';
  const category = groups.filter({ hasText: label });
  const family = groups.filter({ hasText: zh ? '会话与安全' : 'Sessions & security' });
  const selected = map.locator('.react-flow__node[data-id="case-draft-9"]');
  await expect(category).toBeInViewport({ ratio: 0.99 });
  expect((await category.boundingBox())!.x).toBeGreaterThan((await family.boundingBox())!.x);
  expect((await selected.boundingBox())!.x).toBeGreaterThan((await category.boundingBox())!.x);
  await page.screenshot({ path: info.outputPath('display-branches.png') });
  await category.click();
  const search = map.getByLabel(zh ? '搜索用例资产' : 'Search test cases');
  await search.fill(label);
  await expect(map.getByRole('status')).toHaveText('1 / 2');
  await expect(selected.locator('.case-map-node')).toHaveClass(/is-selected/);
  await search.press('ArrowDown');
  await expect(map.locator('.react-flow__node[data-id="case-draft-10"] .case-map-node')).toHaveClass(/is-selected/);
  expect(selections).toEqual([]);
  await expect(map.locator('.case-map-controls span')).toHaveText('100%');
  const expand = selected.getByRole('button', { name: /Expand the structure|展开.*结构节点/ });
  await expand.click();
  await expect(selected.locator('.case-map-node')).toHaveClass(/is-selected/);
  await expect(selected.locator('.case-map-node__meta')).not.toContainText('codex-');
  await expect(map.locator('.case-map-node--setup')).toContainText(zh ? '前置条件' : 'Preconditions');
  await hide.click();
  await expect(map.locator('.case-map-node--setup')).toHaveCount(0);
  await show.click();
  await expect(map.locator('.case-map-node--setup')).toContainText(zh ? '前置条件' : 'Preconditions');
  await selected.getByRole('button', { name: /Collapse the structure|收起.*结构节点/ }).click();
  expect(selections).toEqual([]);
  await moduleCard.getByRole('button', { name: /Show leaf cases|显示.*叶子用例/ }).dispatchEvent('click');
  await expect(map.locator('.case-map-node--detail')).toHaveCount(3 * rows.length);
  await moduleCard.locator('strong').dispatchEvent('click');
  await expect.poll(() => selections).toEqual([[{ kind: 'module', module: 'Reservations' }]]);
});
