import { expect, test, type Page } from '@playwright/test';
import { openCaseView } from './open-case-view';
import { mkdirSync } from 'node:fs';
const evidence = '../../artifacts/deep-acceptance-2026-10-07/controlled';
test.use({ viewport: { width: 1600, height: 1000 }, video: 'on', trace: 'on' });
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

async function setup(page: Page, kind: 'failed' | 'ambiguous' | 'no_changes' | 'incomplete' | 'discarded' | 'history' | 'pending_edit' | 'applied_no_changes', agentEnabled?: boolean) {
  const calls: string[] = [];
  const discarded = kind === 'discarded';
  const snapshot = { title: '登录成功', module: '账号登录', priority: 'P1', case_type: '功能', tags: [], preconditions: [], steps: [{action: '提交凭据', expected: '进入首页'}] };
  const titles = discarded ? [snapshot.title, '重新登录后同步数据', '退出登录后清除会话'] : [snapshot.title];
  const cases = titles.map((title, index) => ({
    ...snapshot, title, id: index ? `case${index}` : 'case', case_key: `TC-${index + 1}`, current_revision_id: 'rev', revision_number: 1,
  }));
  const collection = { id: 'alpha', space_id: 'space', name: '任务边界验收 · 受控场景', lifecycle_status: 'maintenance', case_count: cases.length, mind_map_notes: [] };
  let status = discarded ? 'cancelled' : kind === 'failed' ? 'failed' : kind === 'ambiguous' ? 'awaiting_intent' : 'completed';
  let intent = kind === 'ambiguous' ? 'UNRESOLVED' : kind === 'history' ? 'CASE_QUERY' : 'CASE_MODIFY';
  let view = 'plan'; let created = false;
  const hasNoChanges = kind === 'no_changes' || kind === 'incomplete' || kind === 'applied_no_changes';
  const payload = discarded ? { rewrite_draft: { requirements: '重新生成所有用例' } } : {};
  const operation = () => ({ id: 'operation', source_message_id: 'request', sequence: 0, intent, status, confidence: 1, target: {}, payload, result: hasNoChanges ? { no_changes: true } : {}, related_job_id: null, related_change_set_id: hasNoChanges || discarded ? 'change' : null, created_at: '2026-10-07T01:00:00Z' });
  const workspace = () => ({ id: 'workspace', space_id: 'space', collection_id: 'alpha', context: { phase: 'maintenance', active_view: view, active_mutation_task_id: kind === 'pending_edit' ? 'operation' : null }, candidates: [], test_briefs: [], workflow_runs: [],
    messages: [{ id: 'request', role: 'user', content: '请处理这组用例', intent, status: 'completed', metadata: {}, citations: [], target_case_ids: [] }, { id: 'answer', role: 'assistant', content: status === 'failed' ? '任务处理失败，请重试' : status === 'awaiting_intent' ? '请确认你要执行的操作' : kind === 'no_changes' ? '无需修改，原用例已经满足要求' : kind === 'incomplete' ? '本轮修改未完成' : '回答已完成', intent, status, metadata: { operation_id: 'operation', ...(hasNoChanges ? { change_set_id: 'change' } : {}) }, citations: [], target_case_ids: [] }, ...(created ? [{ id: 'new-answer', role: 'assistant', content: '找到一条用例', intent: 'CASE_QUERY', status: 'completed', metadata: { operation_id: 'new-operation' }, citations: [], target_case_ids: [] }] : [])],
    operation_history: [operation(), ...(created ? [{ ...operation(), id: 'new-operation', intent: 'CASE_QUERY', result: { query_cases: [{ ...snapshot, id: 'case', case_key: 'TC-1' }] }, created_at: '2026-10-07T02:00:00Z' }] : [])], operation_plan: { operations: [operation()] },
  });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname; let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'user', display_name: '验收员', spaces: [{ id: 'space', name: '验收空间', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { workbench_agent_enabled: agentEnabled, models: [{ id: 'auto', label: '受控响应' }], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (path.endsWith('/collections/alpha/test-cases')) data = cases;
    else if (path.endsWith('/case-change-sets/change')) data = {
      id: 'change', instruction: discarded ? '重新生成所有用例' : '补充注销验证',
      status: discarded ? 'rejected' : kind === 'applied_no_changes' ? 'applied' : 'no_changes',
      items: cases.map((item, index) => ({
        ref: item.id, target_type: 'formal', operation: 'modify', base_snapshot: item, proposed_snapshot: item, field_diff: [],
        ...(kind === 'incomplete' || (discarded && index < 2) ? { quality: { passed: false, issues: ['步骤不足'] } } : {}),
      })),
    };
    else if (path.endsWith('/resume') || path.endsWith('/confirm-intent')) { calls.push(path); status = 'completed'; intent = route.request().postDataJSON()?.intent ?? intent; data = { intent, action: {}, operation_plan: { operations: [operation()] } }; }
    else if (path.endsWith('/messages') && route.request().method() === 'POST') { created = true; data = { intent: 'CASE_QUERY', action: { type: 'case_query' }, operation_plan: { current_operation_id: 'new-operation', operations: [{ ...operation(), id: 'new-operation' }] } }; }
    else if (path.includes('/workspaces/') || path.includes('/conversations/') || path.endsWith('/workspace')) { if (route.request().method() === 'PATCH') view = route.request().postDataJSON().active_view ?? view; data = workspace(); }
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  return { calls };
}

test('failed task releases input and retries the same history entry', async ({ page }) => {
  const s = await setup(page, 'failed'); await expect(page.locator('.principle-composer textarea')).toBeEnabled();
  await page.screenshot({ path: `${evidence}/01-failed.png`, fullPage: true });
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.case-task-detail > header')).toContainText('Completed');
  await expect(page.locator('.case-task-history > button')).toHaveCount(1); expect(s.calls).toHaveLength(1);
  await page.screenshot({ path: `${evidence}/02-retried.png`, fullPage: true });
});

test('intent clarification offers every supported intent in conversation', async ({ page }) => {
  await setup(page, 'ambiguous'); const choices = page.locator('.conversation-intent-confirmation');
  await expect(choices.getByRole('button')).toHaveCount(9);
  await page.screenshot({ path: `${evidence}/03-intent-clarification.png`, fullPage: true });
  await openCaseView(page, 'list');
  await choices.getByRole('button', { name: 'Query test cases', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Case workspace', exact: true })).toHaveClass(/is-active/);
  await expect(page.locator('.case-task-detail > header')).toContainText('Completed');
});

test('no-change result releases input and is not labeled as an unapplied historical proposal', async ({ page }) => {
  await setup(page, 'no_changes'); await expect(page.locator('.case-task-detail')).toContainText('No changes needed');
  const review = page.getByRole('tabpanel', { name: 'Case review' });
  await review.locator('summary[data-review-item]').filter({ hasText: 'Unchanged' }).click();
  await expect(review.getByRole('dialog')).toContainText('Requirements already met — case unchanged');
  await expect(review.getByRole('dialog')).not.toContainText('Historical proposal — not applied');
  await page.keyboard.press('Escape');
  await expect(page.locator('.case-task-detail')).toContainText('without changing cases or creating revisions');
  await expect(page.locator('.case-task-detail')).not.toContainText('Historical proposal — not applied');
  await expect(page.locator('.case-task-detail').getByRole('button', { name: 'Apply selected changes' })).toHaveCount(0);
  await expect(page.locator('.principle-composer textarea')).toBeEnabled();
  await page.screenshot({ path: `${evidence}/04-no-changes.png`, fullPage: true });
});

test('incomplete no-change result only offers retry or discard', async ({ page }) => {
  await setup(page, 'incomplete'); const detail = page.locator('.case-task-detail');
  await expect(detail).toContainText('cannot be accepted as this result');
  await expect(detail.getByRole('button', { name: 'Accept current result' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Refine this result' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Prepare retry instruction' })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Discard incomplete result' })).toBeVisible();
  await detail.getByRole('button', { name: 'Prepare retry instruction' }).click();
  await expect(page.locator('.principle-composer textarea')).toContainText('Retry the incomplete edit');
});

test('discarded edits group review status, affected count and retry action without overflow', async ({ page }, info) => {
  await page.setViewportSize({ width: 1410, height: 680 });
  await setup(page, 'discarded');
  const detail = page.locator('.case-task-detail');
  await expect(detail.getByText('Not applied', { exact: true })).toBeVisible();
  await expect(detail.getByText('重新生成所有用例', { exact: false })).toBeVisible();
  const badge = detail.getByText('Discarded', { exact: true });
  const count = detail.getByText('3 affected cases');
  const notice = detail.getByRole('status').filter({ hasText: '2 cases did not complete' });
  const retry = detail.getByRole('button', { name: 'Prepare retry instruction' });
  for (const element of [badge, count, notice, retry]) await expect(element).toBeVisible();
  for (const [a, b] of [[badge, count], [notice, retry]]) {
    const first = (await a.boundingBox())!;
    const second = (await b.boundingBox())!;
    expect(first.x + first.width).toBeLessThanOrEqual(second.x);
    expect(Math.abs(first.y + first.height / 2 - second.y - second.height / 2)).toBeLessThan(2);
  }
  await page.screenshot({ path: info.outputPath('discarded-review.png') });
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(retry).toBeInViewport();
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await retry.click();
  await expect(page.locator('.principle-composer textarea')).toHaveValue(/Retry the incomplete edit for case, case1\./);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  await page.reload();
  await page.getByRole('button', { name: '结果与审阅' }).click();
  await expect(detail.getByText('修改要求：重新生成所有用例')).toBeVisible();
  await expect(detail.getByRole('button', { name: '填写重试指令' })).toBeInViewport();
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('discarded-mobile.png') });
});

test('new task replaces selected historical detail and opens workspace', async ({ page }) => {
  await setup(page, 'history');
  await page.getByRole('button', { name: /Result history/ }).click();
  await page.locator('.case-task-history > button').click();
  await openCaseView(page, 'list');
  await page.locator('.principle-composer textarea').fill('查询账号登录用例'); await page.locator('.principle-composer button[type="submit"]').click();
  await expect(page.getByRole('button', { name: 'Case workspace', exact: true })).toHaveClass(/is-active/);
  await expect(page.locator('.case-task-detail > header')).toContainText('Query results');
  await expect(page.locator('.case-task-history > button')).toHaveCount(2);
  const result = page.getByRole('region', { name: 'Query results' });
  await expect(result).toContainText('登录成功');
  await expect(page.locator('#case-message-new-answer')).toContainText('Found 1 cases');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Case workspace', exact: true })).toHaveClass(/is-active/);
  await expect(result).toContainText('TC-1');
  await page.screenshot({ path: `${evidence}/05-auto-focus.png`, fullPage: true });
});


test('query results keep a direct link to the open edit without accepting it', async ({ page }) => {
  const { calls } = await setup(page, 'pending_edit');
  const header = page.locator('.case-task-detail > header');
  await expect(header).toContainText('Awaiting confirmation');
  const input = page.locator('.principle-composer textarea');
  await input.fill('只查询账号登录用例');
  await input.press('Enter');
  await expect(page.getByRole('region', { name: 'Query results' })).toContainText('TC-1');
  const notice = page.getByTestId('active-mutation-task-notice');
  await notice.getByRole('button', { name: 'Go to workstation review' }).click();
  await expect(header).toContainText('Awaiting confirmation');
  await expect(notice).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('accepted no-change result states completion without claiming an unapplied proposal', async ({ page }) => {
  await setup(page, 'applied_no_changes');
  const detail = page.locator('.case-task-detail');
  const review = page.getByRole('tabpanel', { name: 'Case review' });
  await review.locator('summary[data-review-item]').filter({ hasText: 'Unchanged' }).click();
  await expect(review.getByRole('dialog')).toContainText('Accepted — no case changes needed');
  await expect(review.getByRole('dialog')).not.toContainText('Historical proposal — not applied');
  await page.keyboard.press('Escape');
  await expect(detail).not.toContainText('Historical proposal — not applied');
  await expect(detail.getByRole('button', { name: 'Accept current result' })).toHaveCount(0);
  await expect(page.locator('.principle-composer textarea')).toBeEnabled();
});


for (const enabled of [false, true]) {
  test(`in-flight query uses ${enabled ? 'live agent events' : 'ordinary request feedback'}`, async ({ page }) => {
    await setup(page, 'history', enabled);
    let streams = 0;
    await page.route('**/agent-runs/*/events?**', route => {
      streams++;
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'event: workbench.activity\ndata: {"sequence":1,"type":"model_started"}\n\n',
      });
    });
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/conversations/*/messages', async route => {
      await hold;
      await route.fallback();
    });
    const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/messages'));
    const input = page.locator('.principle-composer textarea');
    await input.fill('查询账号登录用例');
    await input.press('Enter');
    const thinking = page.getByTestId('scope-thinking');
    const live = page.getByRole('region', { name: 'Live agent progress' });
    try {
      await sent;
      if (enabled) {
        await expect(live).toContainText('Model working');
        await expect(live.getByRole('button', { name: 'Stop agent run' })).toBeEnabled();
        await expect(thinking).toHaveCount(0);
      } else {
        await expect(thinking).toContainText('Understanding your request');
        await expect(live).toHaveCount(0);
        expect(streams).toBe(0);
      }
    } finally {
      release();
    }
    await expect(page.getByRole('region', { name: 'Query results' })).toContainText('TC-1');
    await expect(thinking).toHaveCount(0);
    await expect(live).toHaveCount(0);
  });
}
