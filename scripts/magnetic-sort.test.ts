import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listInsertionIndex, placementIndex, previewPlacement, sameGroups, type MagneticGroup,
} from '../src/lib/magnetic-sort/geometry.ts';
import { adjacentTodoSlot, moveTodo } from '../src/lib/todo-sort.ts';

const rows = [
  { id: 'first', ids: ['a', 'b', 'c'] },
  { id: 'second', ids: ['d', 'e'] },
  { id: 'empty', ids: [] },
];

test('the same placement works in a flat list, a nested list and an empty group', () => {
  const original = structuredClone(rows);
  for (const source of rows) for (const itemId of source.ids) for (const dest of rows) {
    const remaining = dest.ids.filter(id => id !== itemId);
    for (let index = 0; index <= remaining.length; index++) {
      const { groups, intent } = previewPlacement(rows, itemId, dest.id, index)!;
      assert.equal(placementIndex(dest.ids, intent), index);
      assert.equal(groups.find(g => g.id === dest.id)?.ids[index], itemId);
      assert.equal(groups.flatMap(g => g.ids).filter(id => id === itemId).length, 1);
      assert.equal(sameGroups(rows, groups), source === dest && source.ids[index] === itemId);
    }
  }
  assert.deepEqual(rows, original);
  assert.equal(previewPlacement(rows, 'a', 'missing', 0), null);
  const pending = previewPlacement(rows, 'a', 'second', 1)!;
  assert.equal(placementIndex(['d'], pending.intent), -1, 'Do not append after a deleted neighbor');
});

test('a stationary pointer over the hidden slot keeps the same insertion index at different zooms', () => {
  for (const scale of [.37, .75, 1, 1.8]) {
    const slots = [0, -1, 1].map((otherIndex, i) => ({
      x: 0, y: [0, 30, 130][i] * scale, width: 100 * scale, height: [30, 100, 42][i] * scale, otherIndex,
    }));
    for (const y of [30, 53, 84, 129]) assert.equal(listInsertionIndex(y * scale, slots), 1);
  }
});

const original = [
  { id: 'A', title: 'A', items: [
    { id: 'a', title: 'A1', detail: 'proof', done: true, refs: [{ fileId: 'pdf', page: 6 }] },
    { id: 'b', title: 'A2', done: false },
  ] },
  { id: 'B', title: 'B', folded: true, items: [{ id: 'c', title: 'B1', done: false }] },
  { id: 'C', title: 'C', items: [] },
];

test('task placement matches the ID preview and carries completion, description and references', () => {
  const groups: MagneticGroup[] = original.map(g => ({ id: g.id, ids: g.items.map(i => i.id) }));
  const pick = { kind: 'item', id: 'a' } as const;
  for (const dest of groups) for (let i = 0; i <= dest.ids.length; i++) {
    const { groups: preview, intent } = previewPlacement(groups, pick.id, dest.id, i)!;
    const next = moveTodo(original, pick, { groupId: dest.id, index: placementIndex(dest.ids, intent) });
    assert.deepEqual(next.map(g => g.items.map(i => i.id)), preview.map(g => g.ids));
    const group = next.find(g => g.id === dest.id)!;
    assert.equal(group.items.find(row => row.id === pick.id), original[0].items[0]);
    assert.ok(!group.folded);
  }
  assert.equal(original[1].folded, true);
  assert.equal(moveTodo(original, pick, { groupId: 'A', index: 0 }), original);
  assert.equal(moveTodo(original, pick, { groupId: 'gone', index: 0 }), original);
});

test('keyboard order crosses groups and keeps group contents intact', () => {
  const item = { kind: 'item', id: 'b' } as const, group = { kind: 'group', id: 'B' } as const;
  const down = adjacentTodoSlot(original, item, 1)!;
  assert.deepEqual(down, { groupId: 'B', index: 0 });
  const moved = moveTodo(original, item, down);
  assert.deepEqual(adjacentTodoSlot(moved, item, -1), { groupId: 'A', index: 1 });
  const reordered = moveTodo(original, group, adjacentTodoSlot(original, group, -1)!);
  assert.deepEqual(reordered, [original[1], original[0], original[2]]);
  assert.equal(reordered[0], original[1]);
  assert.equal(adjacentTodoSlot(reordered, group, -1), undefined);
});
