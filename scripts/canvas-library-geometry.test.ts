import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  constrainLibraryPanels, libraryContainsPoint, libraryEdgeVelocity, libraryInsertionIndex, libraryListInsertionIndex, libraryPanelLimits,
  libraryScrollportRect, previewLibraryPlacement, resizeLibraryPanel, sameLibraryGroups, updateLibraryPanelPreference,
  type LibraryDragGroup, type LibraryPanelMetrics, type LibraryPanelPreferences, type LibrarySlotRect,
} from '../src/lib/canvas-library-geometry.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < .00001, `${a} != ${b}`);
const slots = (ids: readonly string[], hidden: readonly string[], columns = 3, scale = 1): LibrarySlotRect[] => {
  const others = ids.filter(id => !hidden.includes(id));
  return ids.map((id, index) => ({ x: index % columns * 370 * scale, y: Math.floor(index / columns) * 228 * scale,
    width: 353.333 * scale, height: 212 * scale, otherIndex: others.indexOf(id) }));
};
const groups = (): LibraryDragGroup[] => [{ id: 'a', folderId: 'folder-a', ids: ['a', 'b', 'c', 'd', 'e'] }, { id: 'b', folderId: 'folder-b', ids: ['f', 'g'] }];
const metrics = (scale = .75, screenWidth = 1874): LibraryPanelMetrics => ({
  viewport: screenWidth / scale, peek: Math.max(16, Math.min(44, screenWidth * .03)), scale,
  cardWidth: 227 * 5 / (3 * scale), insetStart: 40, insetEnd: 40, gap: 16, scrollbar: 7,
  divider: 6, edge: 8, border: 1, narrow: false, collapsed: false,
});

test('3→4 across rows uses the hidden slot row and stays stable on a stationary pointer', () => {
  let ids = ['a', 'b', 'c', 'd', 'e'];
  for (let pass = 0; pass < 10; pass++) {
    const other = ids.filter(id => id !== 'c');
    const at = libraryInsertionIndex({ x: 600, y: 330 }, slots(ids, ['c']));
    assert.equal(at, 4); other.splice(at, 0, 'c'); ids = other;
  }
  assert.deepEqual(ids, ['a', 'b', 'd', 'e', 'c']);
});
test('4→5 wraps with a one-item final row without oscillating', () => {
  let ids = ['a', 'b', 'c', 'd', 'e'];
  for (let pass = 0; pass < 10; pass++) {
    const other = ids.filter(id => id !== 'd');
    const at = libraryInsertionIndex({ x: 180, y: 335 }, slots(ids, ['d'], 4));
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
    assert.equal(libraryInsertionIndex({ x: 600 * scale, y: 330 * scale }, slots(['a', 'b', 'c', 'd', 'e'], ['c'], 3, scale)), 4);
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
test('three-card default includes all logical insets, scrollbar and both independent boundary tracks', () => {
  const m = metrics(), widths = constrainLibraryPanels({}, m);
  near(widths.nav * m.scale, 288);
  assert.equal(widths.panel, Math.ceil(288 / m.scale + m.divider + m.cardWidth * 3 + m.gap * 2 + 80 + 7 + 8 + 1));
  assert.equal(libraryPanelLimits(widths, m).panel.default, widths.panel);
  assert.ok(widths.panel * m.scale < 1874 - 300);
});
test('nav gesture keeps the outer boundary still and its later reset fits three cards beside the current nav', () => {
  const m = metrics(), initial = constrainLibraryPanels({}, m);
  const next = resizeLibraryPanel(initial, 'nav', 48, m);
  near(next.nav * m.scale, 336); assert.equal(next.panel, initial.panel);
  const reset = libraryPanelLimits(next, m).panel.default;
  assert.equal(reset, initial.panel + 48 / m.scale);
  const expanded = resizeLibraryPanel(next, 'panel', (reset - next.panel) * m.scale, m);
  assert.equal(expanded.nav, next.nav); assert.equal(expanded.panel, reset);
  assert.ok(expanded.panel - expanded.nav - m.divider - 80 - 7 - 8 - 1 >= m.cardWidth * 3 + m.gap * 2);
});
test('shrinking navigation keeps the live outer width within accessible limits without freezing that width as a default', () => {
  const m = metrics(), initial = constrainLibraryPanels({}, m);
  const narrower = resizeLibraryPanel(initial, 'nav', -48, m);
  assert.equal(narrower.panel, initial.panel);
  const bounds = libraryPanelLimits(narrower, m).panel;
  assert.equal(bounds.max, initial.panel);
  assert.equal(bounds.default, initial.panel - 48 / m.scale);
  const reset = resizeLibraryPanel(narrower, 'panel', (bounds.default - narrower.panel) * m.scale, m);
  assert.equal(reset.panel, bounds.default);
  assert.equal(reset.nav, narrower.nav);
  const oversizedSaved = constrainLibraryPanels({ nav: narrower.nav, panel: 9000 }, m);
  assert.equal(oversizedSaved.panel, bounds.default, 'A stored width cannot raise the responsive three-card maximum');
});
test('outer resize bounds preserve a full card and metadata while limiting to the viewport CSS peek', () => {
  const m = metrics(), initial = constrainLibraryPanels({}, m);
  const narrow = resizeLibraryPanel(initial, 'panel', -10000, m), bounds = libraryPanelLimits(initial, m);
  assert.equal(narrow.panel, bounds.panel.min); assert.equal(narrow.nav, initial.nav);
  assert.ok(narrow.panel - initial.nav - m.divider - 80 - 7 - 8 - 1 >= m.cardWidth);
  assert.equal(resizeLibraryPanel(initial, 'panel', 10000, m).panel, bounds.panel.max);
  const smaller = metrics(.75, 1000), visible = constrainLibraryPanels({}, smaller);
  near(visible.panel, 1000 / .75 - 30);
});
test('sidebar max preserves a complete card at minimum panel width; saved widths clamp without rewriting metadata', () => {
  const m = metrics(), initial = constrainLibraryPanels({ nav: 224 / .75, panel: 50 }, m);
  const resized = resizeLibraryPanel(initial, 'nav', 5000, m);
  assert.ok(resized.nav - initial.nav < 1); assert.equal(resized.panel, initial.panel);
  const maximum = constrainLibraryPanels({ nav: 9000, panel: 9000 }, m); near(maximum.nav * .75, 360);
  assert.equal(maximum.panel, libraryPanelLimits(maximum, m).panel.max);
});
test('drawer and collapsed nav remove their track from panel geometry; tiny screens obey viewport', () => {
  const m = { ...metrics(.75, 375), narrow: true, edge: 0, insetStart: 12, insetEnd: 12 };
  const widths = constrainLibraryPanels({}, m);
  assert.equal(widths.panel, 375 / .75 - 16); assert.equal(libraryPanelLimits(widths, m).panel.min, widths.panel);
  const wide = metrics(), collapsed = constrainLibraryPanels({}, { ...wide, collapsed: true });
  assert.ok(collapsed.panel < constrainLibraryPanels({}, wide).panel - 380);
});

test('reset after a page-zoom viewport change returns to three columns when the CSS viewport grows again', () => {
  // Captured in the browser: the 1874px viewport needs 2029 logical pixels;
  // at a 1562px CSS viewport the smaller media-query card needs only 1927.
  // Persisting the latter as a reset value left two columns after zoom-out.
  const wide = { ...metrics(), scrollbar: 4 };
  const zoomed = { ...metrics(.75, 1562), cardWidth: 212 * 5 / (3 * .75),
    insetStart: 39.05, insetEnd: 39.05, scrollbar: 4 };
  const before = constrainLibraryPanels({}, wide), during = constrainLibraryPanels({}, zoomed);
  assert.equal(before.panel, 2029); assert.equal(during.panel, 1927);
  const legacy = { nav: before.nav, panel: during.panel };
  assert.equal(constrainLibraryPanels(legacy, wide).panel, 1927, 'Existing manual dimensions stay manual until explicitly reset');
  const reset = updateLibraryPanelPreference(legacy, 'panel');
  assert.deepEqual(reset, { nav: before.nav });
  assert.deepEqual(constrainLibraryPanels(reset, zoomed), during);
  assert.deepEqual(constrainLibraryPanels(reset, wide), before);
  assert.deepEqual(legacy, { nav: before.nav, panel: 1927 }, 'Reset does not rewrite the prior saved object');
});

test('saving the sidebar alone does not freeze the outer default across viewport, collapse and density changes', () => {
  const wide = metrics(), initial = constrainLibraryPanels({}, wide);
  const dragged = resizeLibraryPanel(initial, 'nav', 48, wide);
  const preferred = updateLibraryPanelPreference({}, 'nav', dragged.nav);
  assert.deepEqual(preferred, { nav: dragged.nav });
  for (const nextMetrics of [wide, metrics(.75, 1280), { ...wide, collapsed: true }, metrics(1), metrics(1.25), wide]) {
    const resolved = constrainLibraryPanels(preferred, nextMetrics);
    assert.equal(resolved.panel, libraryPanelLimits(resolved, nextMetrics).panel.default);
  }
  assert.deepEqual(preferred, { nav: dragged.nav }, 'Responsive constraints never become stored preferences');
});

test('resetting one boundary preserves an intentional two-column width and reset works when pixels already match', () => {
  const m = metrics(), initial = constrainLibraryPanels({}, m);
  const manual = resizeLibraryPanel(initial, 'panel', -250, m);
  const saved = updateLibraryPanelPreference({ nav: initial.nav }, 'panel', manual.panel);
  const navReset = updateLibraryPanelPreference(saved, 'nav');
  assert.deepEqual(navReset, { panel: manual.panel });
  assert.equal(constrainLibraryPanels(navReset, m).panel, manual.panel);
  const atDefault: LibraryPanelPreferences = { nav: initial.nav, panel: initial.panel };
  const panelReset = updateLibraryPanelPreference(atDefault, 'panel');
  assert.equal(constrainLibraryPanels(panelReset, m).panel, initial.panel);
  assert.equal(Object.hasOwn(panelReset, 'panel'), false, 'Equal reset geometry still clears manual mode');
  assert.deepEqual(updateLibraryPanelPreference(panelReset, 'nav'), {});
});
