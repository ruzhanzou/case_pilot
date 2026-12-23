import test from 'node:test';
import assert from 'node:assert/strict';
import { caseMapBranches, caseMapHints } from '../lib/case-map-branches';
import type { ConversationDto, WorkspaceCandidateDto } from '../lib/casepilot-api';

const en = (english: string) => english;
const zh = (_english: string, chinese: string) => chinese;
const cases = (...types: string[]) => types.map((case_type, i) => ({ id: String(i), case_type }));

test('case types reduce a shallow fan-out to two useful levels and keep each original case once', () => {
  const items = cases('Functional', 'Navigation', 'Input validation', 'Usability', 'Network', 'Lifecycle', 'Compatibility', 'Stability',
    'Privacy', 'Data isolation', 'Session', 'Authorization', 'Domain-specific');
  const { branches, leaves } = caseMapBranches('Books', items, undefined, en);
  assert.deepEqual(branches.filter(branch => !branch.parent).map(branch => branch.count), [4, 4, 4]);
  assert.equal(branches.filter(branch => branch.depth === 2).length, 6);
  assert.deepEqual(leaves.map(leaf => leaf.row.id).sort(), items.map(item => item.id).sort());
  assert.deepEqual(leaves.map(leaf => leaf.row.case_type).slice(0, 4), ['Functional', 'Input validation', 'Navigation', 'Usability']);
  assert.deepEqual(leaves.find(leaf => leaf.row.case_type === 'Privacy')?.labels, ['Sessions & security', 'Data protection']);
  assert.equal(leaves.at(-1)?.parent, undefined);
  assert.ok(leaves.every(leaf => items.includes(leaf.row)));
  for (const branch of branches.filter(branch => branch.parent)) {
    assert.equal(leaves.filter(leaf => leaf.parent === branch.id).length, branch.count);
  }
});

test('localizable branches use exact type labels without guessing from the title or arbitrary tags', () => {
  const items = cases('安全测试', '数据隔离', 'network test', '稳定性');
  const { branches } = caseMapBranches('Library', items, undefined, zh);
  assert.deepEqual(branches.map(branch => branch.title), ['会话与安全', '稳定性与兼容性']);
  assert.equal(caseMapBranches('Store', cases('Card', 'Cash', 'Finance', 'Network'), undefined, zh).branches.length, 0);
  assert.equal(caseMapBranches('Library', cases('Security', 'Security', 'Security'), undefined, zh).branches.length, 0);
  const custom = caseMapBranches('Store', cases('Card', 'Cash', 'Card', 'Cash'), undefined, zh);
  assert.deepEqual(custom.branches.map(branch => branch.title), ['Card', 'Cash']);
});

test('real paths take priority, no duplicate A/B label, and no synthetic fourth module', () => {
  const items = cases('Privacy', 'Privacy', 'Stability', 'Stability');
  const hints = new Map(items.map(item => [item.id, { feature: 'A/B' }]));
  const flat = caseMapBranches('Store', items, hints, en);
  assert.equal(flat.branches[0].title, 'A/B');
  assert.equal(flat.branches[0].count, 4);
  assert.equal(flat.branches.length, 3);
  const deep = caseMapBranches('Store/A／B', items, hints, en);
  assert.ok(deep.branches.every(branch => branch.depth === 1 && branch.title !== 'A/B'));
  assert.equal(caseMapBranches('Store/Index/Title', items, hints, en).branches.length, 0);
  assert.notEqual(flat.branches[0].id, caseMapBranches('Other', items, hints, en).branches[0].id);
});

test('feature ownership stays on the generation brief and ambiguous candidate owners remain unassigned', () => {
  const first = { version: 1, content: { planning: {
    feature_points: [{ id: 'F1', name: 'Fee' }, { id: 'F2', name: 'Loan' }],
    test_points: [{ id: 'P0', feature_point_ids: ['F1', 'F2'], primary_feature_id: 'F2' },
      { id: 'P1', feature_point_ids: ['F1'] }],
  } } };
  const conversation = {
    messages: [{ related_job_id: 'old', metadata: { brief_version: 1 } }],
    test_briefs: [first, { version: 2, content: { planning: { feature_points: [], test_points: [] } } }],
  } as unknown as ConversationDto;
  const draft = { id: 'd', generation_job_id: 'old', ref: 'TC-1', snapshot: { test_point_ids: ['P0'] } } as WorkspaceCandidateDto;
  const ambiguous = { ...draft, id: 'ambiguous', snapshot: { ...draft.snapshot, test_point_ids: ['P0', 'P1'] } };
  const adopted = { ...draft, ref: 'codex-batch-1', snapshot: { ...draft.snapshot, test_feature: 'Renew' } };
  const hints = caseMapHints(conversation, [draft, ambiguous], new Map([['asset', adopted]]), new Map());
  assert.equal(hints.get('d')?.feature, 'Loan');
  assert.equal(hints.get('ambiguous')?.feature, undefined);
  assert.equal(hints.get('asset')?.feature, 'Renew');
});

test('only a platform corroborated by its source point can split otherwise identical rows', () => {
  const items = cases('Functional', 'Functional', 'Functional', 'Functional');
  const drafts = items.map((item, index) => ({
    id: item.id, snapshot: { tags: [index < 2 ? 'Web' : 'Mobile'] },
  })) as WorkspaceCandidateDto[];
  const points = new Map(drafts.map(draft => [draft.id, draft.snapshot.tags[0] + ' · Scenario']));
  const hints = caseMapHints(null, drafts, new Map(), points);
  assert.deepEqual(caseMapBranches('Library', items, hints, en).branches.map(branch => branch.title), ['Web', 'Mobile']);
  const unknown = caseMapHints(null, drafts, new Map(), new Map());
  assert.equal(caseMapBranches('Library', items, unknown, en).branches.length, 0);
});
