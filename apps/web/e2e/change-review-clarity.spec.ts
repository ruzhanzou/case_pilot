import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1366, height: 900 }, video: 'on' });

async function openReview(page: Page, status: 'ready' | 'applied' | 'rejected', deleting = false, mixed = false) {
  const base = { title: 'Login succeeds', module: 'Login', priority: 'P1', case_type: '功能', tags: [], preconditions: ['Account ready'], steps: [{ action: 'Submit', expected: 'Success' }], source_refs: [] };
  const cases = [0, 1].map(i => ({ ...base, id: `case${i}`, case_key: `TC-${i}`, revision_number: 1, collection_ids: ['alpha'] }));
  const collection = { id: 'alpha', space_id: 'space', name: 'Review clarity', lifecycle_status: 'maintenance', case_count: 2, mind_map_notes: [] };
  const change = { id: 'change', status, items: cases.map((c, i) => ({ ref: c.id, target_type: 'formal', operation: 'modify', status: status === 'applied' && i === 0 ? 'applied' : status === 'ready' ? 'pending' : 'rejected', accepted_fields: status === 'applied' && i === 0 ? ['title'] : [], base_snapshot: c, proposed_snapshot: { ...c, title: 'Improved login', priority: 'P0' }, field_diff: [{ field: 'title', before: c.title, after: 'Improved login' }, { field: 'priority', before: 'P1', after: 'P0' }] })) };
  if (deleting) {
    for (const item of change.items) {
      item.operation = 'delete';
      item.field_diff = [{ field: 'delete', before: 'keep', after: 'delete' }];
    }
  }
  const intent = deleting ? 'CASE_DELETE' : 'CASE_MODIFY';
  const workspace = { id: 'workspace', space_id: 'space', collection_id: 'alpha', status: 'active', title: 'Review clarity', context: { phase: 'maintenance', active_view: 'plan' }, test_briefs: [], candidates: [], workflow_runs: [], messages: [{ id: 'answer', role: 'assistant', intent, status: status === 'ready' ? 'awaiting_confirmation' : 'completed', content: 'Review changes', metadata: { change_set_id: 'change', operation_id: 'operation' }, citations: [], target_case_ids: ['case0', 'case1'] }], operation_plan: { operations: [{ id: 'operation', intent, status: status === 'ready' ? 'awaiting_confirmation' : 'completed', related_change_set_id: 'change', target: {}, payload: {}, result: {} }] } };
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'en'));
  if (mixed) {
    change.items[1].field_diff = [];
    Object.assign(workspace.operation_plan.operations[0].result, { scope_versions: { case1: 'stale' } });
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/case-change-sets/change/apply')) {
      await route.fulfill({ status: 409, json: { detail: 'test_stop_after_capture' } });
      return;
    }
    let data: unknown = [];
    if (path.endsWith('/auth/me')) data = { id: 'user', display_name: 'QA', spaces: [{ id: 'space', name: 'Space', role: 'owner' }] };
    else if (path.endsWith('/generation-models')) data = { models: [{ id: 'auto', label: 'Auto' }], default_model_id: 'auto' };
    else if (path.endsWith('/spaces/space/collections')) data = [collection];
    else if (path.endsWith('/collections/alpha')) data = collection;
    else if (path.endsWith('/test-cases')) data = cases;
    else if (path.endsWith('/case-change-sets/change')) data = change;
    else if (/\/(workspaces|conversations)\//.test(path) || path.endsWith('/workspace')) data = workspace;
    await route.fulfill({ json: data });
  });
  await page.goto('/workbench/collections/alpha');
  await page.getByRole('button', { name: 'Case workspace', exact: true }).click();
  const review = page.locator('.collection-changes__review');
  await expect(review).toBeVisible();
  return review;
}

for (const status of ['ready', 'applied', 'rejected'] as const) {
  test(`review distinguishes suggestions from saved results: ${status}`, async ({ page }, info) => {
    const review = await openReview(page, status);
    const rows = review.locator('summary[data-review-item]');
    await expect(rows).toHaveCount(2);
    const selectedCount = review.getByRole('status').filter({ hasText: 'Selected' });
    const apply = review.getByRole('button', { name: 'Apply selected changes', exact: true });
    if (status === 'ready') {
      await expect(selectedCount).toHaveText('Selected 2 of 2 cases · 4 changes');
      await expect(review.locator('.collection-changes__toolbar .is-primary')).toHaveCount(1);
      await expect(review.getByRole('button', { name: 'Accept all remaining (2)' })).toBeVisible();
      await expect(page.locator('.principle-chat').getByRole('button', { name: /View case result|View result|Review changes/ })).toHaveCount(0);
      for (const row of await rows.all()) {
        await row.click();
        const fields = review.getByRole('checkbox');
        await expect(fields).toHaveCount(2);
        for (const box of await fields.all()) await box.uncheck();
        await page.keyboard.press('Escape');
      }
      await expect(selectedCount).toHaveText('Selected 0 of 2 cases · 0 changes');
      await expect(apply).toBeDisabled();
      await expect(review.getByRole('button', { name: /Accept all remaining/ })).toHaveCount(0);
      await rows.first().click();
      await review.getByRole('checkbox', { name: 'Title', exact: true }).check();
      await page.keyboard.press('Escape');
      await expect(selectedCount).toHaveText('Selected 1 of 2 cases · 1 changes');
      await expect(apply).toBeEnabled();
    } else {
      for (const [index, row] of (await rows.all()).entries()) {
        await row.click();
        const applied = status === 'applied' && index === 0;
        const drawer = review.locator('.collection-changes__items > details[open]');
        await expect(drawer.getByText('Applied result', { exact: true })).toHaveCount(applied ? 1 : 0);
        await expect(drawer.getByText('Unapplied suggestion', { exact: true })).toHaveCount(applied ? 1 : 2);
        await expect(drawer.getByRole('checkbox')).toHaveCount(2);
        for (const box of await drawer.getByRole('checkbox').all()) await expect(box).toBeDisabled();
        await expect(drawer.getByRole('checkbox', { name: 'Title', exact: true })).toBeChecked({ checked: applied });
        await page.keyboard.press('Escape');
      }
      await expect(apply).toHaveCount(0);
    }
    await rows.first().click();
    await page.screenshot({ path: info.outputPath(`${status}.png`), fullPage: true });
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(review).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    await page.screenshot({ path: info.outputPath(`${status}-1024.png`), fullPage: true });
  });
}

test('the drawer applies only checked fields of one case and never sends empty acceptance', async ({ page }) => {
  const review = await openReview(page, 'ready');
  await review.locator('summary[data-review-item]').first().click();
  const drawer = review.getByRole('dialog');
  await drawer.getByRole('checkbox', { name: 'Priority' }).uncheck();
  const title = drawer.getByRole('checkbox', { name: 'Title' });
  await title.uncheck();
  await expect(drawer.getByRole('button', { name: 'Apply checked changes to this case (0)' })).toBeDisabled();
  await title.check();
  const applied = page.waitForRequest('**/case-change-sets/change/apply');
  await drawer.getByRole('button', { name: 'Apply checked changes to this case (1)' }).click();
  expect((await applied).postDataJSON()).toEqual({ review_refs: ['case0'], accepted_fields: { case0: ['title'] } });
});

test('full selection omits unchanged rows and a stale unrelated version does not block submission', async ({ page }) => {
  const review = await openReview(page, 'ready', false, true);
  await review.locator('summary[data-review-item]').last().click();
  await expect(review.getByRole('dialog').getByRole('button', { name: /Apply|Discard/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const applied = page.waitForRequest('**/case-change-sets/change/apply');
  await review.getByRole('button', { name: 'Accept all remaining (1)' }).click();
  expect((await applied).postDataJSON()).toEqual({ review_refs: ['case0'], accepted_fields: { case0: ['title', 'priority'] } });
});

test('discard remains a separate decision for just the open case', async ({ page }) => {
  const review = await openReview(page, 'ready');
  await review.locator('summary[data-review-item]').last().click();
  const discard = page.waitForRequest('**/case-change-sets/change/apply');
  await review.getByRole('button', { name: 'Discard this suggestion' }).click();
  expect((await discard).postDataJSON()).toEqual({ review_refs: ['case1'], accepted_fields: { case1: [] } });
});

for (const allChecked of [false, true]) {
  test(`filtered review applies ${allChecked ? 'all explicitly checked cases' : 'matching cases only'} with their checked fields`, async ({ page }) => {
    const review = await openReview(page, 'ready');
    const search = review.getByLabel('Find changes by case or module');
    await search.fill('no matches');
    await expect(review.getByRole('button', { name: 'Apply checked matches only (0)' })).toBeDisabled();
    await search.fill('TC-1');
    await review.locator('summary[data-review-item]').click();
    await review.getByRole('checkbox', { name: 'Title' }).uncheck();
    await page.keyboard.press('Escape');
    await expect(review.getByRole('button', { name: /Accept all remaining/ })).toHaveCount(0);
    const primary = review.getByRole('button', { name: 'Apply checked matches only (1)' });
    await expect(primary).toHaveClass(/is-primary/);
    const applied = page.waitForRequest('**/case-change-sets/change/apply');
    await (allChecked ? review.getByRole('button', { name: 'Apply all checked (2)' }) : primary).click();
    expect((await applied).postDataJSON()).toEqual(allChecked
      ? { review_refs: ['case0', 'case1'], accepted_fields: { case0: ['title', 'priority'], case1: ['priority'] } }
      : { review_refs: ['case1'], accepted_fields: { case1: ['priority'] } });
  });
}

test('filtered deletion still requires explicit confirmation and excludes hidden cases', async ({ page }) => {
  const review = await openReview(page, 'ready', true);
  await review.getByLabel('Find changes by case or module').fill('TC-1');
  await review.locator('summary[data-review-item]').click();
  await expect(review.getByRole('dialog').getByRole('button', { name: /Apply|Discard/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(review.getByRole('button', { name: /Apply all|Accept all/ })).toHaveCount(0);
  const confirm = review.getByRole('button', { name: 'Confirm deletion of checked matches (1)' });
  await expect(confirm).toHaveClass(/is-danger/);
  const applied = page.waitForRequest('**/case-change-sets/change/apply');
  await confirm.click();
  expect((await applied).postDataJSON()).toEqual({ review_refs: ['case1'], accepted_fields: { case1: ['delete'] } });
});
