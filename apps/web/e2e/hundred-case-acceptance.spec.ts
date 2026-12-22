import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
test.skip(process.env.CASEPILOT_REAL_ACCEPTANCE !== '1', 'Live model opt-in');
test.use({ viewport: { width: 1600, height: 1000 }, video: { mode: 'on', size: { width: 1600, height: 1000 } }, trace: 'off', actionTimeout: 30000 });
const dir = resolve(process.env.CASEPILOT_HUNDRED_OUTPUT ?? '../../artifacts/hundred-case-acceptance');
const api = `${process.env.CASEPILOT_E2E_API_URL}/api/v1`;
const model = process.env.CASEPILOT_HUNDRED_MODEL ?? 'doubao-seed-2.0-lite';

test('new conversation generates and incorporates exactly 100 cases', async ({ page }, info) => {
  test.setTimeout(3600000);
  mkdirSync(dir, { recursive: true });
  const records: unknown[] = [];
  const errors: string[] = [];
  const started = Date.now();
  let collectionId = '';
  let conversationId = process.env.CASEPILOT_RESUME_CONVERSATION ?? '';
  const save = () => writeFileSync(dir + '/result.json', JSON.stringify({ model, records, errors, conversationId, collectionId }, null, 2));
  const record = (state: string, data = {}) => {
    records.push({ elapsed: Math.round((Date.now() - started) / 1000), state, ...data });
    save();
  };
  const shot = async (name: string) => {
    await page.screenshot({ path: dir + '/' + name + '.png' });
    record(name);
  };
  page.on('pageerror', e => errors.push(e.name));
  await page.addInitScript(() => localStorage.setItem('casepilot.locale.v1', 'zh-CN'));
  const login = await page.request.post(`${api}/auth/login`, { data: { email: 'demo@casepilot.local', password: 'CasePilot123!' } });
  expect(login.ok()).toBe(true);
  const get = async (path: string) => {
    const response = await page.request.get(api + path);
    expect(response.ok(), 'API status ' + response.status()).toBe(true);
    return response.json();
  };
  const conversation = () => get('/conversations/' + conversationId);
  const readCases = () => get('/collections/' + collectionId + '/test-cases');
  const confirm = page.getByRole('button', { name: /^(确认选择并生成候选|确认规划并生成用例|确认范围并生成用例|确认并生成用例)$/ }).first();
  const confirmPlan = async () => {
    const deadline = Date.now() + 1200000;
    let previous = '';
    while (Date.now() < deadline) {
      const state = await conversation();
      const job = state.workflow_runs.at(-1);
      const progress = { phase: state.context.phase, status: job?.status, stage: job?.current_stage, stages: job?.stages.length, code: job?.error_code };
      if (JSON.stringify(progress) !== previous) {
        previous = JSON.stringify(progress);
        record('planning', progress);
      }
      if (['failed', 'cancelled'].includes(job?.status)) throw new Error('Planning ended with ' + job.status);
      if (state.context.phase === 'brief_review') break;
      await page.waitForTimeout(5000);
    }
    if (!await confirm.isVisible()) await page.getByRole('button', { name: '用例工作区', exact: true }).click();
    await expect(confirm).toBeEnabled({ timeout: 30000 });
    expect(await readCases()).toHaveLength(0);
    await shot('03-scope-awaiting-confirmation');
    await confirm.click();
    await shot('04-generating');
  };
  try {
    if (conversationId) {
      const resumed = await conversation();
      collectionId = resumed.collection_id;
      await page.goto('/workbench/conversations/' + conversationId);
      await expect(page.locator('.principle-workbench')).toBeVisible();
      if (process.env.CASEPILOT_RETRY_GENERATION === '1') {
        await shot('04c-rate-limit-retry');
        await page.getByRole('button', { name: '重试任务', exact: true }).click();
      } else if (process.env.CASEPILOT_RESTART_GENERATION === '1') {
        const stop = page.getByRole('button', { name: '结束任务', exact: true });
        if (await stop.isVisible()) await stop.click();
        await expect(confirm).toBeEnabled();
        await shot('04a-cancel-and-reconfirm');
        await confirm.click();
      } else if (['brief_drafting', 'brief_review'].includes(resumed.context.phase)) {
        await shot('02-resumed-planning');
        await confirmPlan();
      }
    } else {
      await page.goto('/workbench');
      await expect(page.getByRole('heading', { name: '今天想测试什么？' })).toBeVisible();
      const close = page.getByRole('button', { name: '关闭历史对话' }).last();
      if (await close.isVisible()) await close.click();
      await page.getByRole('combobox', { name: '生成模型' }).selectOption(model);
      await page.getByLabel('写给 CasePilot').fill('创建一份独立的「电商订单深度验收100条」用例集，一次生成恰好100条测试用例。测试对象为电商购物网站，10个模块每个10条：账号登录、商品搜索、商品详情、购物车、优惠券、订单提交、在线支付、订单取消、退款售后、订单查询。规则：密码8到20位，连续5次错误锁定30分钟；搜索词1到100字；购买数量1到99且不得超过库存；价格保留2位小数；优惠券满100减10且不可叠加；订单金额=商品总价-优惠+运费，满99包邮否则10元；未付款30分钟自动取消释放库存；支付回调幂等，重复请求不重复扣款；仅未发货订单可取消；收货后7天内可申请退款，金额不得超过实付；用户只能查看本人订单，列表每页20条。每个模块包含正常、异常、边界值及权限场景，100条标题和测试目标不重复，每条提供前置条件、操作步骤、明确可验证预期和优先级。仅生成候选，等待我确认后纳入正式集合。');
      await shot('01-new-conversation');
      const request = page.waitForResponse(response =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/messages'),
        { timeout: 360000 });
      await page.getByRole('button', { name: '发送', exact: true }).click();
      const sent = await request;
      record('message', { status: sent.status() });
      expect(sent.ok(), 'Message status ' + sent.status()).toBe(true);
      const clarify = page.getByRole('button', { name: '生成用例', exact: true });
      const picker = page.locator('.conversation-collection-picker');
      await expect(page.locator('.principle-workbench').or(clarify).or(picker).first()).toBeVisible({ timeout: 180000 });
      if (await clarify.isVisible()) { await clarify.click(); await expect(picker).toBeVisible(); }
      if (await picker.isVisible()) {
        await picker.locator('input').fill('电商订单深度验收100条-' + Date.now());
        await shot('02-confirm-new-collection');
        await picker.locator('button[type=submit]').click();
      }
      await expect(page.locator('.principle-workbench')).toBeVisible({ timeout: 180000 });
      const path = new URL(page.url()).pathname;
      conversationId = path.split('/conversations/')[1] || (await get('/collections/' + path.split('/collections/')[1] + '/workspace')).id;
      collectionId = (await conversation()).collection_id;
      await shot('02-request-started');
      await confirmPlan();
    }

    const end = Date.now() + 1200000;
    let previous = '';
    while (Date.now() < end) {
      const state = await conversation();
      const job = state.workflow_runs.at(-1);
      const count = state.candidates.filter((c: {status: string}) => c.status === 'candidate').length;
      const progress = { phase: state.context.phase, status: job?.status, stage: job?.current_stage, code: job?.error_code, count, preview: state.candidate_history?.length };
      if (JSON.stringify(progress) !== previous) {
        previous = JSON.stringify(progress);
        record('generation', progress);
      }
      if (['failed', 'cancelled'].includes(job?.status)) throw new Error('Generation ended with ' + job.status);
      if (count === 100 || job?.status === 'completed' && state.context.phase === 'candidate_review') break;
      await page.waitForTimeout(3500);
    }
    const state = await conversation();
    writeFileSync(dir + '/generated-state.json', JSON.stringify({ id: state.id, collection_id: collectionId }));
    expect(state.candidates.filter((c: {status: string}) => c.status === 'candidate')).toHaveLength(100);
    await page.getByRole('button', { name: '用例工作区', exact: true }).click();
    const results = page.getByRole('region', { name: '候选结果' });
    await expect(results.locator('summary[data-review-item]')).toHaveCount(100);
    const commit = results.getByRole('button', { name: '纳入正式集合（100）', exact: true });
    await expect(commit).toBeEnabled();
    expect(await readCases()).toHaveLength(0);
    await shot('05-hundred-candidates');
    await commit.click();
    await expect.poll(async () => (await readCases()).length, { timeout: 60000 }).toBe(100);
    await page.reload();
    await expect(page.locator('.principle-workbench')).toBeVisible();
    const cases = await readCases();
    expect(cases).toHaveLength(100);
    const unique = new Set(cases.map((c: {title:string}) => c.title)).size;
    const modules: Record<string, number> = {};
    for (const item of cases) modules[item.module] = (modules[item.module] ?? 0) + 1;
    record('persisted', { count: cases.length, unique, modules });
    expect(unique).toBe(100);
    await shot('06-persisted-hundred');
    expect(errors).toEqual([]);
    info.attachments.push({ name: 'evidence', path: dir + '/result.json', contentType: 'application/json' });
  } catch (error) {
    await shot('failure').catch(() => undefined);
    throw error;
  }
});
