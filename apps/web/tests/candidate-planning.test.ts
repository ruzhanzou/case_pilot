import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DraftPoint } from '../components/candidate-point-links';
import { candidateBrief, casePointText, codexTestPoints, pointCaseGroups } from '../lib/candidate-planning';
import type { ConversationDto, WorkspaceCandidateDto } from '../lib/casepilot-api';
import { I18nProvider } from '../lib/i18n';

test('candidate links stay on their generation version even when IDs are reused in a new brief', () => {
  const conversation = { messages: [{ related_job_id: 'job', metadata: { brief_version: 1 } }], test_briefs: [{ version: 1 }, { version: 2 }] } as unknown as ConversationDto;
  assert.equal(candidateBrief(conversation, { generation_job_id: 'job' } as WorkspaceCandidateDto)?.version, 1);
  assert.equal(candidateBrief(conversation, { generation_job_id: 'missing' } as WorkspaceCandidateDto), undefined);
  assert.equal(candidateBrief(conversation, { generation_job_id: null } as WorkspaceCandidateDto), undefined);
});

const batch = '98765432-1234-4321-8123-0123456789ab';
const preview = { collection_id: 'books', case_count: 2, points: ['预约图书 · Web', '取消预约 · Android'] };
const work = { type: 'generation', batch_id: batch, candidate_ids: ['first', 'second'] };
const messages = [
  { id: 'source', role: 'assistant', status: 'completed', metadata: { chat_preview: preview } },
  { id: 'receipt', role: 'assistant', status: 'completed', metadata: { preview_message_id: 'source', codex_work: work } },
] as unknown as ConversationDto['messages'];
const draft = {
  id: 'second', ref: 'codex-987654321234432181230123456789ab-2', generation_job_id: batch, version: 1, position: 11,
  snapshot: {
    title: '取消预约', steps: [{ action: '确认', expected: '库存恢复' }],
    source_refs: [{ locator: 'conversation_message:source', label: '对话草案', excerpt: '节选' }],
  },
} as WorkspaceCandidateDto;

test('legacy preview points follow the original batch through revisions', () => {
  const edited = { ...draft, id: 'revision', version: 2, snapshot: { ...draft.snapshot, title: '新版标题' } };
  const point = codexTestPoints(messages, edited);
  assert.equal(codexTestPoints(messages, draft), preview.points[1]);
  assert.equal(point, preview.points[1]);
  const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(DraftPoint, { candidate: edited, point })));
  assert.match(html, /Original test point.*取消预约 · Android/);
  assert.doesNotMatch(html, /预约图书|新版标题|库存恢复|节选/);
});

test('explicit points take precedence over the preview', () => {
  for (const [fields, expected] of [
    [{ test_point: '独立测试点' }, '独立测试点'],
    [{ coverage_point: '覆盖缺口' }, '覆盖缺口'],
    [{ test_point_ids: ['TP-1'] }, 'TP-1'],
  ] as const) {
    assert.equal(codexTestPoints(messages, { ...draft, snapshot: { ...draft.snapshot, ...fields } } as WorkspaceCandidateDto), expected);
  }
});

test('ordinary drafts, mismatched lineage and incomplete previews supply no fallback point', () => {
  const [source, receipt] = messages;
  for (const history of [
    [source, { ...receipt, metadata: { codex_work: work } }],
    [source, { ...receipt, metadata: { preview_message_id: 'source', codex_work: { ...work, batch_id: 'other' } } }],
    [{ ...source, role: 'user' as const }, receipt],
    [{ ...source, metadata: { chat_preview: { ...preview, points: ['一条'] } } }, receipt],
    [{ ...source, metadata: { chat_preview: { ...preview, collection_id: undefined } } }, receipt],
    [receipt],
  ]) assert.equal(codexTestPoints(history, draft), '');
  for (const row of [
    { ...draft, id: 'first' }, { ...draft, ref: 'codex-other-2' }, { ...draft, id: 'unknown' },
    { ...draft, snapshot: { ...draft.snapshot, source_refs: [{ ...draft.snapshot.source_refs[0], locator: 'conversation_message:other' }] } },
  ]) assert.equal(codexTestPoints(messages, row), '');
});

test('requirement and primary feature own points only in the generation brief, including uncovered points', () => {
  const plan = {
    feature_points: ['登录', '支付'].map((name, id) => ({ id: 'F' + id, name, module: '账号', requirement_refs: ['R' + id] })),
    test_points: ['P1', 'P2', 'P3'].map(id => ({ id, title: '验证 ' + id, feature_point_ids: ['F0', 'F1'], primary_feature_id: 'F1' })),
  };
  const conversation = {
    messages: [1, 2].map(version => ({ related_job_id: 'j' + version, metadata: { brief_version: version } })),
    test_briefs: [1, 2].map(version => ({ version, content: { planning: plan } })),
  } as unknown as ConversationDto;
  const rows = [
    { id: 'a', ref: 'A', generation_job_id: 'j1', snapshot: { test_point_ids: ['P1', 'P2', 'P2', 'other'] } },
    { id: 'b', ref: 'B', generation_job_id: 'j1', snapshot: { test_point_ids: ['P1'] } },
    { id: 'c', ref: 'C', generation_job_id: 'j2', snapshot: { test_point_ids: ['P2'] } },
    { id: 'd', ref: 'codex-d', generation_job_id: 'j3', snapshot: { test_point_ids: ['P1'] } },
  ] as WorkspaceCandidateDto[];
  const groups = pointCaseGroups(conversation, rows, conversation.test_briefs[0]);
  assert.deepEqual(groups.map(group => group.candidates.map(row => row.id)), [['a', 'b'], ['a'], []]);
  assert.deepEqual(groups[0].feature, { key: 'F1', name: '账号 / 支付', path: ['账号', '支付'], requirements: ['R1'] });
  assert.equal(casePointText(conversation, rows[0]), '验证 P1 / 验证 P2');
});

test('draft briefs retain same-title points and tolerate missing legacy features and modules', () => {
  const test_points = [{ id: 'P1', title: '短信校验', feature_point_ids: ['F1'] }, { id: 'P2', title: '短信校验' }];
  const conversation = { messages: [], test_briefs: [
    { version: 1, content: { planning: { test_points } } },
    { version: 2, content: { planning: { test_points, feature_points: [{ id: 'F1', name: '账号' }] } } },
    { version: 3, content: { planning: { test_points, feature_points: [{ id: 'F1', module: ' 账号 / 设置 ', name: '验证/找回' }] } } },
  ] } as unknown as ConversationDto;
  const [legacy, noModule, nested] = conversation.test_briefs.map(brief => pointCaseGroups(conversation, [], brief));
  assert.deepEqual(legacy.map(point => point.key), ['brief:1:P1', 'brief:1:P2']);
  assert.ok(legacy.every(point => !point.feature && !point.candidates.length));
  assert.deepEqual(noModule[0].feature?.path, ['账号']);
  assert.equal(noModule[1].feature, undefined);
  assert.deepEqual(nested[0].feature?.path, ['账号', '设置', '验证／找回']);
});

test('module paths stay distinct from explicit feature names and from other same-name branches', () => {
  const conversation = { messages } as ConversationDto;
  const rows = [
    { module: ' 订单 // 支付 ' }, { module: '订单/支付' }, { module: '会员/支付' },
    { module: '新位置', test_feature: ' 订单 / 支付 ' }, { module: ' / ' },
    { module: '新位置', test_feature: '支付/提交退款', test_module_path: ['支付', '提交退款'] },
    { module: '支付/查询退款', test_feature: '支付/查询退款', test_module_path: ['支付', '查询退款'] },
    { module: '支付/实验', test_feature: 'A/B' },
  ].map((fields, index) => ({
    ...draft, id: String(index), ref: 'codex-' + index,
    snapshot: { ...draft.snapshot, ...fields, test_point: '提交' },
  }));
  const points = pointCaseGroups(conversation, rows);
  assert.equal(new Set(points.map(point => point.key)).size, rows.length);
  assert.deepEqual(points.map(point => point.feature?.path),
    [['订单', '支付'], ['订单', '支付'], ['会员', '支付'], ['订单 / 支付'], undefined,
      ['支付', '提交退款'], ['支付', '查询退款'], ['A/B']]);
  assert.equal(points[0].feature?.key, points[1].feature?.key);
  assert.notEqual(points[0].feature?.key, points[2].feature?.key);
  assert.notEqual(points[0].feature?.key, points[3].feature?.key);
});

test('phase IDs and gap IDs are local to their batch or report and retain one-to-many links', () => {
  const conversation = { messages: ['a', 'b'].map(batch_id => ({
    role: 'assistant', status: 'completed', metadata: { codex_work: {
      type: 'generation', batch_id, phase_review: { test_points: {
        'TP-1': { objective: '已提交' }, 'TP-2': { objective: '已取消' },
      } },
    } },
  })) } as unknown as ConversationDto;
  const rows = ['a', 'a', 'b'].map((generation_job_id, index) => ({
    ...draft, id: 'id' + index, generation_job_id, ref: 'codex-' + index,
    snapshot: { ...draft.snapshot, module: '人工分类', test_feature: '提交预约',
      test_point_ids: index ? ['TP-1'] : ['TP-1', 'TP-2'] },
  }));
  const groups = pointCaseGroups(conversation, rows);
  assert.deepEqual(groups.map(group => group.candidates.length), [2, 1, 1, 0]);
  assert.equal(groups[0].feature?.name, '提交预约');
  assert.equal(groups[0].label, groups[2].label);
  const gaps = rows.map(row => ({ ...row, snapshot: {
    ...row.snapshot, coverage_report_id: row.generation_job_id, coverage_point: '预约成功', coverage_gap: 'G1',
  } }));
  assert.deepEqual(pointCaseGroups(conversation, gaps).map(group => group.candidates.length), [2, 1]);
});

test('confirmed phase points group once by ID even when titles match and candidates arrive in reverse order', () => {
  const conversation = { messages: [{ role: 'assistant', metadata: { codex_work: {
    ...work, design_version: 2, phase_review: { design_version: 2, test_points: {
      'TP-1': { objective: '退款' }, 'TP-2': { objective: '退款' }, 'TP-10': { objective: '支付超时' },
    } },
  } } }] } as unknown as ConversationDto;
  const rows = ['TP-10', 'TP-2', 'TP-1', 'TP-1'].map((id, index) => ({
    ...draft, id: String(index), ref: 'codex-' + index,
    snapshot: { ...draft.snapshot, test_point: index ? '退款' : '支付超时', test_point_ids: [id] },
  }));
  assert.equal(codexTestPoints(conversation.messages, rows[0]), 'TP-10 · 支付超时');
  const groups = pointCaseGroups(conversation, rows);
  assert.deepEqual(groups.map(group => [group.label, group.candidates.map(row => row.id)]), [
    ['TP-1 · 退款', ['2', '3']], ['TP-2 · 退款', ['1']], ['TP-10 · 支付超时', ['0']],
  ]);
});

test('legacy design receipts cannot override the approved snapshot with a colliding phase ID', () => {
  const conversation = { messages: [{ role: 'assistant', metadata: { codex_work: {
    ...work, design_version: 1, phase_review: { test_points: {
      'TP-1': { objective: '退款' }, 'TP-10': { objective: '支付超时' },
    } },
  } } }] } as unknown as ConversationDto;
  const row = { ...draft, snapshot: { ...draft.snapshot, test_point: '退款', test_point_ids: ['TP-10'] } };
  assert.equal(codexTestPoints(conversation.messages, row), 'TP-10 · 退款');
  const groups = pointCaseGroups(conversation, [row]);
  assert.deepEqual(groups.map(group => [group.label, group.candidates.length]), [['TP-10 · 退款', 1]]);
});
