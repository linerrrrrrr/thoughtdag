import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  constrainLibraryPanels, libraryContainsPoint, libraryEdgeVelocity, libraryInsertionIndex, libraryListInsertionIndex, libraryNavPreference,
  libraryScrollportRect, previewLibraryPlacement, resizeLibraryPanel, sameLibraryGroups,
  type LibraryDragGroup, type LibraryPanelMetrics, type LibrarySlotRect,
} from '../src/lib/canvas-library-geometry.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < .00001, `${a} != ${b}`);
const cardWidth = 390, cardHeight = cardWidth * 16 / 25, gap = 16;
const slots = (ids: readonly string[], hidden: readonly string[], columns = 3, scale = 1): LibrarySlotRect[] => {
  const others = ids.filter(id => !hidden.includes(id));
  return ids.map((id, index) => ({ x: index % columns * (cardWidth + gap) * scale, y: Math.floor(index / columns) * (cardHeight + gap) * scale,
    width: cardWidth * scale, height: cardHeight * scale, otherIndex: others.indexOf(id) }));
};
const groups = (): LibraryDragGroup[] => [{ id: 'a', folderId: 'folder-a', ids: ['a', 'b', 'c', 'd', 'e'] }, { id: 'b', folderId: 'folder-b', ids: ['f', 'g'] }];
const metrics = (scale = .75, screenWidth = 1874): LibraryPanelMetrics => ({
  viewport: screenWidth / scale, peek: Math.max(16, Math.min(44, screenWidth * .03)), scale,
  cardWidth, insetStart: 40, insetEnd: 40, gap, scrollbar: 7,
  divider: 6, edge: 8, border: 1, compact: false, collapsed: false,
});

test('3→4 across rows uses the hidden slot row and stays stable on a stationary pointer', () => {
  let ids = ['a', 'b', 'c', 'd', 'e'];
  for (let pass = 0; pass < 10; pass++) {
    const other = ids.filter(id => id !== 'c');
    const at = libraryInsertionIndex({ x: 650, y: 390 }, slots(ids, ['c']));
    assert.equal(at, 4); other.splice(at, 0, 'c'); ids = other;
  }
  assert.deepEqual(ids, ['a', 'b', 'd', 'e', 'c']);
});
test('4→5 wraps with a one-item final row without oscillating', () => {
  let ids = ['a', 'b', 'c', 'd', 'e'];
  for (let pass = 0; pass < 10; pass++) {
    const other = ids.filter(id => id !== 'd');
    const at = libraryInsertionIndex({ x: 200, y: 390 }, slots(ids, ['d'], 4));
    assert.equal(at, 4); other.splice(at, 0, 'd'); ids = other;
  }
  assert.deepEqual(ids, ['a', 'b', 'c', 'e', 'd']);
});
test('reverse motion returns to the front and the bottom empty row stays at the end', () => {
  const ids = ['b', 'c', 'd', 'e', 'a'];
  assert.equal(libraryInsertionIndex({ x: 10, y: 90 }, slots(ids, ['a'])), 0);
  assert.equal(libraryInsertionIndex({ x: 20, y: 900 }, slots(ids, ['a'])), 4);
  assert.equal(libraryInsertionIndex({ x: 20, y: -30 }, slots(ids, ['a'])), 0);
});
test('a complete hidden row uses the next real item rather than the preceding row', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const layout = slots(ids, ['d', 'e', 'f']);
  assert.equal(libraryInsertionIndex({ x: 20, y: 330 }, layout), 3);
  assert.equal(libraryInsertionIndex({ x: 900, y: 330 }, layout), 3);
});
test('one-column, partially filled and empty grids share the same insertion contract', () => {
  assert.equal(libraryInsertionIndex({ x: 400, y: 330 }, slots(['a', 'b', 'c'], ['a'], 1)), 1);
  assert.equal(libraryInsertionIndex({ x: 900, y: 330 }, slots(['a', 'b', 'c', 'd'], ['b'])), 3);
  assert.equal(libraryInsertionIndex({ x: 400, y: 300 }, []), 0);
});
test('screen-pixel geometry is invariant under 0.75 and 1.25 UI density', () => {
  for (const scale of [.75, 1, 1.25]) {
    assert.equal(libraryInsertionIndex({ x: 650 * scale, y: 390 * scale }, slots(['a', 'b', 'c', 'd', 'e'], ['c'], 3, scale)), 4);
  }
});
test('directory insertion follows vertical row centers and remains stable over the hidden source slot', () => {
  let ids = ['a', 'b', 'c', 'd'];
  for (let pass = 0; pass < 10; pass++) {
    const others = ids.filter(id => id !== 'b');
    const layout = ids.map((id, index) => ({ x: 0, y: index * 32, width: 240, height: 32, otherIndex: others.indexOf(id) }));
    const at = libraryListInsertionIndex(98, layout);
    assert.equal(at, 2); others.splice(at, 0, 'b'); ids = others;
  }
  assert.deepEqual(ids, ['a', 'c', 'b', 'd']);
});
test('directory insertion supports reverse motion, the final row and empty folders at each UI density', () => {
  for (const scale of [.75, 1, 1.25]) {
    const ids = ['a', 'c', 'b', 'd'], others = ids.filter(id => id !== 'b');
    const layout = ids.map((id, index) => ({ x: 180 * scale, y: index * 32 * scale,
      width: 240 * scale, height: 32 * scale, otherIndex: others.indexOf(id) }));
    assert.equal(libraryListInsertionIndex(5 * scale, layout), 0);
    assert.equal(libraryListInsertionIndex(125 * scale, layout), 3);
    assert.equal(libraryListInsertionIndex(25 * scale, []), 0);
    assert.equal(libraryListInsertionIndex(25 * scale, [{ ...layout[0], otherIndex: -1 }]), 0);
  }
});
test('preview changes only ID projections, produces anchor intent and leaves catalog data untouched', () => {
  const original = groups(), originalText = JSON.stringify(original);
  const catalog = [{ id: 'c', name: 'Canvas', folderId: 'folder-a', createdAt: 10, updatedAt: 20 }];
  const result = previewLibraryPlacement(original, 'c', 'b', 1)!;
  assert.deepEqual(result.groups.map(group => group.ids), [['a', 'b', 'd', 'e'], ['f', 'c', 'g']]);
  assert.deepEqual(result.intent, { projectId: 'c', folderId: 'folder-b', targetId: 'g', placement: 'before' });
  assert.equal(JSON.stringify(original), originalText);
  assert.deepEqual(catalog, [{ id: 'c', name: 'Canvas', folderId: 'folder-a', createdAt: 10, updatedAt: 20 }]);
});
test('last slot anchors after a real ID; empty-folder drop has an explicit end intent', () => {
  assert.deepEqual(previewLibraryPlacement(groups(), 'c', 'b', 100)?.intent,
    { projectId: 'c', folderId: 'folder-b', targetId: 'g', placement: 'after' });
  const empty = [{ id: 'empty', folderId: null, ids: [] }];
  assert.deepEqual(previewLibraryPlacement(empty, 'c', 'empty', 0)?.intent,
    { projectId: 'c', folderId: null, targetId: null, placement: 'end' });
});
test('flat placement preserves membership and missing groups cannot create an implicit destination', () => {
  const flat = [{ id: 'all', folderId: undefined, ids: ['a', 'b', 'c'] }];
  const result = previewLibraryPlacement(flat, 'a', 'all', 2)!;
  assert.deepEqual(result.groups[0].ids, ['b', 'c', 'a']); assert.equal(result.intent.folderId, undefined);
  assert.equal(previewLibraryPlacement(flat, 'a', 'missing', 0), null);
});
test('equivalent arrays do not cancel a gesture; changed order or destination does', () => {
  assert.equal(sameLibraryGroups(groups(), groups()), true);
  assert.equal(sameLibraryGroups(groups(), previewLibraryPlacement(groups(), 'c', 'b', 1)!.groups), false);
  const changed = groups(); changed[0].folderId = 'changed'; assert.equal(sameLibraryGroups(groups(), changed), false);
});
test('scrollport converts client offsets once and excludes scrollbars and the viewport outside', () => {
  const rect = libraryScrollportRect({ x: 100, y: 50, width: 600, height: 500 },
    { left: 1, top: 2, width: 790, height: 650 }, .75, { width: 650, height: 800 });
  assert.deepEqual(rect, { x: 100.75, y: 51.5, width: 549.25, height: 487.5 });
  assert.equal(libraryContainsPoint(rect, { x: 649, y: 200 }), true);
  assert.equal(libraryContainsPoint(rect, { x: 650, y: 200 }), false);
  assert.equal(libraryContainsPoint(rect, { x: 100, y: 200 }), false);
  assert.equal(libraryEdgeVelocity(-1, 0, 500), 0); assert.equal(libraryEdgeVelocity(501, 0, 500), 0);
  assert.equal(libraryEdgeVelocity(5, 0, 500), -13); assert.equal(libraryEdgeVelocity(495, 0, 500), 13);
  assert.equal(libraryEdgeVelocity(250, 0, 500), 0);
});

test('the collection reserves four cards, three gaps and its own chrome before adding navigation', () => {
  const m = metrics(.75, 1680);
  const widths = constrainLibraryPanels(undefined, m);
  near(widths.nav * m.scale, 288);
  assert.equal(widths.narrow, false);
  assert.equal(widths.columns, 4);
  assert.equal(widths.panel, widths.nav + m.divider + 4 * m.cardWidth + 3 * m.gap + 80 + 7 + 8 + 1);
  assert.ok(widths.panel < m.viewport - m.peek);
});

test('directory drags move the outer boundary by exactly the same distance at every density', () => {
  for (const scale of [.75, 1, 1.25]) {
    const m = { ...metrics(scale, 2600), insetStart: 34.175, insetEnd: 34.175 };
    const initial = constrainLibraryPanels(undefined, m);
    for (const delta of [-48, 1, 27.125, 48]) {
      const next = resizeLibraryPanel(initial, delta, m);
      near((next.nav - initial.nav) * scale, delta);
      near((next.panel - initial.panel) * scale, delta);
      assert.equal(next.columns, 4);
    }
  }
});

test('collapsing and reopening removes only the directory and separator even with a saved width', () => {
  const m = metrics();
  for (const preferred of [undefined, 310, 400, 9000]) {
    const expanded = constrainLibraryPanels(preferred, m);
    const collapsed = constrainLibraryPanels(preferred, { ...m, collapsed: true });
    near(collapsed.panel, expanded.panel - expanded.nav - m.divider);
    assert.equal(collapsed.columns, 4);
    assert.equal(collapsed.narrow, false);
    assert.deepEqual(constrainLibraryPanels(collapsed.nav, m), expanded);
  }
});

test('only a valid directory preference survives the previous two-boundary layout', () => {
  const m = metrics();
  for (const panelWidth of [0, 40, 750, 9000]) {
    const saved = { navWidth: 400, panelWidth };
    assert.deepEqual(constrainLibraryPanels(libraryNavPreference(saved), m), constrainLibraryPanels(400, m));
    assert.deepEqual(constrainLibraryPanels(libraryNavPreference({ panelWidth }), m), constrainLibraryPanels(undefined, m));
    assert.deepEqual(saved, { navWidth: 400, panelWidth });
  }
  for (const value of [undefined, null, {}, { navWidth: '320' }, { navWidth: -1 }, { navWidth: Infinity }]) {
    assert.equal(libraryNavPreference(value), undefined);
  }
});

test('the directory is clamped to its screen bounds or available room without narrowing the grid', () => {
  const wide = metrics();
  const initial = constrainLibraryPanels(undefined, wide);
  const min = resizeLibraryPanel(initial, -5000, wide), max = resizeLibraryPanel(initial, 5000, wide);
  near(min.nav * wide.scale, 224);
  near(max.nav * wide.scale, 360);
  near(max.panel - min.panel, max.nav - min.nav);
  const smaller = metrics(.75, 1570);
  const cramped = constrainLibraryPanels(max.nav, smaller);
  assert.equal(cramped.narrow, false);
  assert.equal(cramped.columns, 4);
  assert.equal(cramped.nav, cramped.navMax);
  assert.ok(cramped.nav < max.nav);
  near(cramped.panel, smaller.viewport - smaller.peek);
  near(cramped.panel - cramped.nav, initial.panel - initial.nav);
  assert.deepEqual(resizeLibraryPanel(cramped, 100, smaller), cramped);
});

test('the drawer starts when four cards and the minimum directory no longer fit', () => {
  const m = metrics();
  const right = constrainLibraryPanels(undefined, { ...m, collapsed: true }).panel;
  const exact = { ...m, viewport: right + m.divider + 224 / m.scale + m.peek };
  const docked = constrainLibraryPanels(undefined, exact);
  assert.equal(docked.narrow, false);
  near(docked.nav, docked.navMin);
  const drawer = constrainLibraryPanels(undefined, { ...exact, viewport: exact.viewport - 1 });
  assert.equal(drawer.narrow, true);
  assert.equal(drawer.columns, 4);
  assert.equal(drawer.panel, right);
  assert.deepEqual(resizeLibraryPanel(drawer, 40, exact), drawer);
});

test('a constrained collection follows viewport changes and recovers the same saved desktop layout', () => {
  const wide = metrics(), small = metrics(.75, 1050);
  const preferred = 400;
  const desktop = constrainLibraryPanels(preferred, wide);
  const medium = constrainLibraryPanels(preferred, { ...metrics(.75, 1400), insetStart: 35, insetEnd: 35 });
  assert.equal(medium.narrow, true);
  assert.equal(medium.columns, 4);
  const drawer = constrainLibraryPanels(preferred, small);
  assert.equal(drawer.narrow, true);
  assert.equal(drawer.columns, 3);
  near(drawer.panel, small.viewport - small.peek);
  assert.equal(constrainLibraryPanels(undefined, { ...small, collapsed: true }).panel, drawer.panel);
  assert.equal(constrainLibraryPanels(preferred, metrics(.75, 870)).columns, 2);
  assert.deepEqual(constrainLibraryPanels(preferred, wide), desktop);
});

test('compact pages use the full viewport and keep at least one card even on a tiny screen', () => {
  for (const [width, columns] of [[220, 1], [375, 1], [500, 1], [520, 1], [626, 1], [627, 2], [670, 2]]) {
    const m = { ...metrics(.75, width), compact: true, edge: 0, border: 0, insetStart: 16, insetEnd: 16 };
    const drawer = constrainLibraryPanels(undefined, m);
    assert.equal(drawer.narrow, true);
    assert.equal(drawer.panel, m.viewport);
    assert.equal(drawer.columns, columns);
  }
});

test('column count admits a track only once the card, gap and measured scrollbar all fit', () => {
  const m = metrics();
  for (const columns of [2, 3, 4]) {
    const viewport = m.peek + 80 + m.edge + m.border + m.scrollbar + columns * m.cardWidth + (columns - 1) * m.gap;
    assert.equal(constrainLibraryPanels(undefined, { ...m, viewport }).columns, columns);
    assert.equal(constrainLibraryPanels(undefined, { ...m, viewport: viewport - .25 }).columns, columns - 1);
  }
});
