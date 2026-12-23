import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutPlanningTree } from '../lib/planning-tree';

test('interleaved branches stay together in source order and reserve space for wrapped labels', () => {
  const { positions, height } = layoutPlanningTree([
    ['root', { parent: null, level: 0 }],
    ['A', { parent: 'root', level: 1 }],
    ['A1', { parent: 'A', level: 2 }],
    ['B', { parent: 'root', level: 1 }],
    ['B1', { parent: 'B', level: 2 }],
    ['A2', { parent: 'A', level: 2 }],
  ], new Map([['A1', 114], ['B', 114]]));
  const y = (id: string) => positions.get(id)!.y;
  assert.ok(y('A1') + 114 < y('A2'));
  assert.ok(y('A2') + 66 < y('B'));
  assert.equal(y('B') + 114 / 2, y('B1') + 66 / 2);
  assert.equal(y('A') + 66 / 2, (y('A1') + y('A2') + 66) / 2);
  assert.equal(y('root') + 66 / 2, height / 2);
  assert.equal(height, y('B') + 114);
});

test('one hundred short labels keep a compact tree without dropping any points', () => {
  const points = Array.from({ length: 100 }, (_, i) => [String(i), { parent: 'root', level: 1 }] as [string, { parent: string; level: number }]);
  const { positions, height } = layoutPlanningTree([['root', { parent: null, level: 0 }], ...points], new Map());
  assert.equal(positions.size, 101);
  assert.equal(positions.get('0')?.y, 0);
  assert.equal(positions.get('99')!.y + 66, height);
  assert.ok(height < 8000);
});
