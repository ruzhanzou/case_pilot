import assert from 'node:assert/strict';
import test from 'node:test';
import { splitCaseTitle } from '../lib/case-display';
import { buildPlanTree, previewSections, type TreePoint } from '../lib/workspace-plan-tree';

const shared = { key: 'case-a', label: 'LIB-01 · Return an available copy', state: 'formal' as const, target: 'saved' };
const points: TreePoint[] = [
  { key: 'P1', label: 'Return', feature: { key: 'F1', name: 'Loans / Reader', path: ['Loans', 'Reader'], requirements: ['R01'] }, cases: [shared] },
  { key: 'P2', label: 'Return', feature: { key: 'F2', name: 'Loans / Staff', path: ['Loans', 'Staff'] }, cases: [shared] },
  { key: 'P3', label: 'Renew', feature: { key: 'F1', name: 'Loans / Reader', path: ['Loans', 'Reader'], requirements: ['R01'] } },
  { key: 'P4', label: 'Return', feature: { key: 'F3', name: 'Catalog / Reader', path: ['Catalog', 'Reader'] } },
  { key: 'P5', label: 'Unassigned', detail: 'Legacy scenario' },
];

test('the tree keeps feature ownership, ungenerated points and repeated labels under their own parents', () => {
  const tree = buildPlanTree('Library', points);
  assert.equal(tree.count, 5);
  assert.deepEqual(tree.children.map(node => [node.label, node.count]), [['Loans', 3], ['Catalog', 1], ['Unassigned', 0]]);
  const [loans, catalog] = tree.children;
  const [reader, staff] = loans.children;
  assert.equal(reader.detail, 'R01');
  assert.deepEqual(reader.children.map(node => node.label), ['Return', 'Renew']);
  assert.notEqual(reader.id, catalog.children[0].id);
  assert.notEqual(reader.children[0].id, staff.children[0].id);
  assert.equal(reader.children[1].children.length, 0);
});

test('a case linked to two points remains independently navigable and searchable under both', () => {
  const tree = buildPlanTree('Library', points, '  ｌｉｂ-01 ');
  assert.equal(tree.count, 2);
  const edges = tree.children[0].children.map(branch => branch.children[0].children[0]);
  assert.notEqual(edges[0].id, edges[1].id);
  assert.deepEqual(edges.map(edge => edge.link?.target), ['saved', 'saved']);
});

test('search keeps matching ancestors and direct children without changing the plan', () => {
  assert.equal(buildPlanTree('Library', points, 'R01').count, 2);
  assert.equal(buildPlanTree('Library', points, 'Loans').count, 3);
  assert.equal(buildPlanTree('Library', points, 'return').count, 3);
  assert.equal(buildPlanTree('Library', points, 'Legacy').children[0].kind, 'point');
  assert.deepEqual(buildPlanTree('Library', points, 'missing').children, []);
  assert.equal(buildPlanTree('Library', points).count, 5);
  assert.equal(buildPlanTree('Library', []).count, 0);
});

test('branch focus intersects search by point key, including ungenerated points and repeated titles', () => {
  assert.deepEqual(buildPlanTree('Library', points, '', 'feature:F1').pointKeys, ['P1', 'P3']);
  assert.deepEqual(buildPlanTree('Library', points, 'return', 'feature:F1').pointKeys, ['P1']);
  assert.deepEqual(buildPlanTree('Library', points, 'return', 'module:["Loans"]').pointKeys, ['P1', 'P2']);
  assert.equal(buildPlanTree('Library', points, 'renew', 'feature:F2').count, 0);
  assert.deepEqual(buildPlanTree('Library', points).pointKeys, points.map(p => p.key));
});

test('only a complete, unique set of original headings can group chat scenarios', () => {
  const labels = ['BK-01 Borrow', 'BK-02 Return'];
  const original = '## Loans\n1. **BK-01 Borrow** · web\n## Returns\n- **BK-02 Return**';
  assert.deepEqual([...previewSections(original, labels)!], [[labels[0], 'Loans'], [labels[1], 'Returns']]);
  assert.equal(previewSections(original, [...labels, 'missing']), undefined);
  assert.equal(previewSections(original, [...labels, labels[0]]), undefined);
  assert.equal(previewSections(original + '\n2. **BK-01 Borrow**', labels), undefined);
  assert.equal(previewSections(original.replace('## Returns', ''), labels), undefined);
  assert.equal(previewSections('~~~md\n' + original + '\n~~~', labels), undefined);
  assert.deepEqual(splitCaseTitle(labels[0]), { code: 'BK-01', text: 'Borrow' });
  assert.deepEqual(splitCaseTitle('Borrow 2 books'), { code: '', text: 'Borrow 2 books' });
});
