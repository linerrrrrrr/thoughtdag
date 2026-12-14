#!/usr/bin/env node
// Marquee containment is measured, inclusive, and independent of retired metadata.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'tdag-selection-'));
const output = join(temporary, 'selection.mjs');
let passed = 0, failed = 0;
function test(name, run) {
  try { run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
}
try {
  await build({ entryPoints: [join(root, 'src/lib/canvas-selection.ts')], bundle: true, platform: 'node', format: 'esm', outfile: output,
    logLevel: 'silent', loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' } });
  const { enclosedSelection: enclosed, fittedSelectionBounds, partitionSpatialSelection, resolveCanvasSelection, resolveSelectionGeometry, regionCandidates, targetIds, layoutSelectionIds, selectionDisplacement } = await import(pathToFileURL(output).href);
  const node = (id, x, y, extra = {}) => ({ id, type: 'thought', position: { x, y }, width: 200, height: 100, data: {}, ...extra });
  const rect = (x, y, width, height) => ({ x, y, width, height });
  test('a marquee follows a shared translation and releases on unrelated geometry edits', () => {
    const original = [node('a', 10, 20), node('b', 100, 200)];
    const moved = [node('a', 15, 18), node('b', 105, 198)];
    assert.deepEqual(selectionDisplacement(original, moved, ['a', 'b']), { x: 5, y: -2 });
    assert.deepEqual(selectionDisplacement(moved, original, ['a', 'b']), { x: -5, y: 2 });
    assert.equal(selectionDisplacement(original, [moved[0], original[1]], ['a', 'b']), null);
    assert.equal(selectionDisplacement(original, [original[0], moved[1]], ['a']), null);
    assert.equal(selectionDisplacement(original, [{ ...moved[0], width: 250 }, moved[1]], ['a', 'b']), null);
  });
  test('sizing captured members and undoing it preserve the original range until the next query', () => {
    const original = [node('a', 10, 20), node('b', 250, 40)];
    const range = rect(0, 0, 230, 150);
    const members = enclosed(original, range);
    assert.deepEqual(members, ['a']);
    const resized = [{ ...original[0], width: 450, height: 320 }, original[1]];
    assert.deepEqual(selectionDisplacement(original, resized, members), { x: 0, y: 0 });
    assert.deepEqual(selectionDisplacement(resized, original, members), { x: 0, y: 0 });
    assert.deepEqual(selectionDisplacement(resized, original, [], { resizeIds: members }), { x: 0, y: 0 });
    assert.equal(selectionDisplacement(original, [{ ...original[0], position: { x: 15, y: 20 } }, original[1]],
      [], { resizeIds: members }), null);
    assert.deepEqual(enclosed(resized, range), []);
    assert.deepEqual(enclosed(resized, { ...range, width: 500, height: 400 }), ['a', 'b']);
    assert.equal(selectionDisplacement(original, [original[0], { ...original[1], width: 300 }], members), null);
  });
  test('leading edges keep the marquee fixed when selected nodes reach different limits', () => {
    const before = [node('a', 50, 50), node('b', 300, 100)];
    const after = before.map((n, i) => ({
      ...n, position: { x: n.position.x + i * 20, y: n.position.y + 15 },
      width: n.width - i * 20, height: n.height - 15,
    }));
    const members = ['a', 'b'];
    assert.deepEqual(selectionDisplacement(before, after, members), { x: 0, y: 0 });
    assert.deepEqual(selectionDisplacement(after, before, members), { x: 0, y: 0 });
    const overview = { ...before[0], position: { x: before[0].position.x, y: before[0].position.y + 10 },
      data: { ...before[0].data, overviewResizeHeight: 90 } };
    assert.deepEqual(selectionDisplacement(before, [overview, before[1]], members), { x: 0, y: 0 });
    assert.deepEqual(selectionDisplacement([overview, before[1]], before, members), { x: 0, y: 0 });
  });
  test('touching or intersecting a card never selects it', () => {
    const nodes = [node('a', 100, 100)];
    assert.deepEqual(enclosed(nodes, rect(0, 0, 150, 150)), []);
    assert.deepEqual(enclosed(nodes, rect(0, 0, 100, 100)), []);
    assert.deepEqual(enclosed(nodes, rect(100, 100, 199, 100)), []);
  });
  test('exact full bounds select the card inclusively', () => {
    assert.deepEqual(enclosed([node('a', 100, 100)], rect(100, 100, 200, 100)), ['a']);
  });
  test('marquee uses visible measured footprints rather than stored work size', () => {
    const nodes = [node('a', 100, 100, { measured: { width: 300, height: 180 } })];
    assert.deepEqual(enclosed(nodes, rect(100, 100, 200, 100)), []);
    assert.deepEqual(enclosed(nodes, rect(100, 100, 300, 180)), ['a']);
  });
  test('retired metadata never enlarges the marquee selection', () => {
    const nodes = [node('a', 100, 100, { data: { canvasGroupId: 'g' } }), node('b', 500, 100, { data: { canvasGroupId: 'g' } })];
    assert.deepEqual(enclosed(nodes, rect(100, 100, 200, 100)), ['a']);
    assert.deepEqual(enclosed(nodes, rect(100, 100, 600, 100)), ['a', 'b']);
  });
  test('additive marquee preserves its baseline without toggling overlapping objects', () => {
    const nodes = [node('a', 100, 100), node('b', 500, 100)];
    assert.deepEqual(enclosed(nodes, rect(500, 100, 200, 100), ['a']), ['a', 'b']);
    assert.deepEqual(enclosed(nodes, rect(100, 100, 200, 100), ['a']), ['a']);
    assert.deepEqual(enclosed(nodes, rect(900, 100, 200, 100), ['a']), ['a']);
  });
  test('additive baseline preserves exact members and omits deleted IDs', () => {
    const nodes = [node('a', 100, 100, { data: { canvasGroupId: 'g' } }), node('b', 500, 100, { data: { canvasGroupId: 'g' } })];
    assert.deepEqual(enclosed(nodes, rect(900, 900, 50, 50), ['a', 'a', 'missing']), ['a']);
  });
  test('hidden and non-selectable objects cannot newly enter the marquee', () => {
    const nodes = [node('a', 0, 0, { hidden: true }), node('b', 0, 0, { selectable: false }), node('c', 0, 0)];
    assert.deepEqual(enclosed(nodes, rect(0, 0, 200, 100)), ['c']);
  });
  test('retired metadata never enlarges a frame selection', () => {
    const nodes = [node('f', 0, 0, { data: { stepKind: 'frame', canvasGroupId: 'g' } }), node('a', 500, 0, { data: { canvasGroupId: 'g' } })];
    assert.deepEqual(enclosed(nodes, rect(0, 0, 200, 100)), ['f']);
  });
  const frame = (id, x, y, width, height) => node(id, x, y, { width, height, data: { stepKind: 'frame' } });
  test('fitted outlines use the same screen gap for picked cards, frames and mixed objects', () => {
    const card = node('card', 400, 100, { measured: { width: 300, height: 160 } });
    const group = frame('frame', -100, 80, 320, 900);
    assert.equal(fittedSelectionBounds([group], 1), undefined);
    for (const zoom of [.25, .4, 1, 2]) {
      const gap = 8 / zoom;
      const expected = rect(-100 - gap, 80 - gap, 800 + gap * 2, 900 + gap * 2);
      assert.deepEqual(fittedSelectionBounds([card, group], zoom), expected);
      assert.deepEqual(fittedSelectionBounds([group, frame('other', 400, 100, 300, 160)], zoom), expected);
      assert.deepEqual(fittedSelectionBounds([card, node('other', -100, 80, { width: 320, height: 900 })], zoom), expected);
    }
  });
  test('commands and properties receive the same eligible objects in a mixed selection', () => {
    const card = node('a', 0, 0);
    const group = frame('frame', 0, 0, 400, 300);
    const edge = { id: 'link', selected: true };
    const nodes = [card, group, node('hidden', 0, 0, { hidden: true }), node('locked', 0, 0, { selectable: false })];
    const edges = [edge, { id: 'other' }, { ...edge, id: 'hidden-link', hidden: true }, { ...edge, id: 'locked-link', selectable: false }];
    const selection = resolveCanvasSelection(nodes, edges, [...nodes.map(item => item.id), 'deleted'], null);
    assert.deepEqual(selection, { nodes: [card], frames: [group], edges: [edge], hasSelectionContext: true });
    const candidates = regionCandidates({ nodeIds: ['a', 'hidden', 'locked'], frameIds: ['frame'], edgeIds: ['link'] }, nodes, edges);
    const joint = targetIds(candidates, 'spatial');
    assert.deepEqual(joint, ['a', 'frame']);
    assert.deepEqual(resolveCanvasSelection(nodes, edges, joint, 'spatial'), { ...selection, edges: [] });
  });
  test('an empty marquee target keeps its scope until the region is cleared', () => {
    const nodes = [node('a', 0, 0)];
    const empty = { nodes: [], frames: [], edges: [], hasSelectionContext: true };
    for (const target of ['nodes', 'edges', 'frames', 'spatial']) {
      assert.deepEqual(resolveCanvasSelection(nodes, [], [], target), empty);
    }
    assert.deepEqual(resolveCanvasSelection(nodes, [], ['a'], 'edges'), empty);
    assert.deepEqual(resolveCanvasSelection(nodes, [], [], null), { ...empty, hasSelectionContext: false });
  });
  const nodeMarquee = (nodes, bounds) => ({
    rect: bounds, ...partitionSpatialSelection(nodes, enclosed(nodes, bounds)), edgeIds: [],
  });
  test('marquee movement uses complete captured spatial objects, while sizing and manual picks keep their own scope', () => {
    const outer = frame('outer', 0, 0, 700, 500), inner = frame('inner', 30, 40, 350, 200);
    const partial = frame('partial', 600, 60, 400, 300), card = node('card', 45, 65);
    const nodes = [outer, inner, partial, card];
    const region = nodeMarquee(nodes, rect(0, 0, 740, 520));
    const move = [card, outer, inner];
    assert.deepEqual(resolveSelectionGeometry(nodes, ['card'], region, 'nodes'), { move, resize: [card] });
    assert.deepEqual(resolveSelectionGeometry(nodes, ['card', ...region.frameIds], region, 'spatial'), { move, resize: move });
    assert.deepEqual(resolveSelectionGeometry(nodes, region.frameIds, region, 'frames'), { move: [outer, inner], resize: [outer, inner] });
    assert.deepEqual(resolveSelectionGeometry(nodes, [], region, 'edges'), { move: [], resize: [] });
    assert.deepEqual(resolveSelectionGeometry(nodes, ['card'], null, 'nodes'), { move: [card], resize: [card] });
    const insideOnly = nodeMarquee(nodes, rect(40, 60, 210, 110));
    assert.deepEqual(resolveSelectionGeometry(nodes, ['card'], insideOnly, 'nodes'), { move: [card], resize: [card] });
    const changed = [card, node('outer', 0, 0), { ...inner, selectable: false }, partial];
    assert.deepEqual(resolveSelectionGeometry(changed, ['card'], region, 'nodes'), { move: [card], resize: [card] });
  });
  test('a retained marquee only offers surviving candidates of the original type', () => {
    const region = { rect: rect(0, 0, 500, 400), nodeIds: ['a', 'removed'], frameIds: ['changed'], edgeIds: ['one', 'hidden'] };
    const nodes = [node('a', 0, 0), node('changed', 20, 20), frame('new', 0, 0, 400, 300)];
    const edges = [{ id: 'one' }, { id: 'new' }, { id: 'hidden', hidden: true }];
    assert.deepEqual(regionCandidates(region, nodes, edges), { nodes: ['a'], frames: [], edges: ['one'] });
  });
  test('layout includes only complete frames from a matching node marquee, even with reversed selection order', () => {
    const nodes = [frame('inside', 0, 0, 400, 380), frame('nested', 30, 40, 330, 270), frame('partial', 500, 0, 1200, 400),
      frame('empty', 0, 430, 320, 200), node('a', 100, 100), node('b', 550, 100)];
    const region = nodeMarquee(nodes, rect(0, 0, 850, 700));
    assert.deepEqual(region.frameIds, ['inside', 'nested', 'empty']);
    const selected = [...region.nodeIds].reverse();
    const ids = layoutSelectionIds(nodes, selected, 'nodes', region);
    assert.deepEqual([...ids].sort(), ['a', 'b', 'empty', 'inside', 'nested']);
    assert.deepEqual(selected, ['b', 'a'], 'layout scope must not mutate the visible node selection');
    assert.deepEqual(region.nodeIds, ['a', 'b']);
  });
  test('layout keeps frames with hidden or non-selectable members fixed', () => {
    const nodes = [frame('first', 0, 0, 600, 500), node('a', 60, 80), node('hidden', 80, 250, { hidden: true }),
      frame('second', 800, 0, 600, 500), node('b', 850, 80), node('locked', 850, 250, { selectable: false })];
    const region = nodeMarquee(nodes, rect(0, 0, 1500, 500));
    assert.deepEqual(region.frameIds, ['first', 'second']);
    assert.deepEqual(layoutSelectionIds(nodes, region.nodeIds, 'nodes', region), ['a', 'b']);
  });
  test('manual, changed and non-node selections keep their explicit layout scope', () => {
    const nodes = [frame('f', 0, 0, 900, 700), node('a', 100, 80), node('b', 450, 200), node('other', 1200, 100)];
    const region = nodeMarquee(nodes, rect(0, 0, 900, 700));
    assert.deepEqual(layoutSelectionIds(nodes, ['a', 'b'], 'nodes', null), ['a', 'b']);
    for (const ids of [['a'], ['a', 'b', 'other'], ['a', 'other']]) {
      assert.deepEqual(layoutSelectionIds(nodes, ids, 'nodes', region), ids);
    }
    for (const target of ['frames', 'edges']) {
      assert.deepEqual(layoutSelectionIds(nodes, region.nodeIds, target, region), region.nodeIds);
    }
    assert.deepEqual(layoutSelectionIds(nodes, ['f'], 'frames', region), ['f']);
  });
  test('obsolete frame candidates cannot add a deleted frame or an ordinary card to layout', () => {
    const nodes = [frame('f', 0, 0, 600, 500), node('a', 100, 100)];
    const region = nodeMarquee(nodes, rect(0, 0, 700, 600));
    const card = node('f', 60, 60);
    for (const current of [[nodes[1]], [card, nodes[1]]]) {
      assert.deepEqual(layoutSelectionIds(current, region.nodeIds, 'nodes', region), ['a']);
    }
  });
} finally {
  unlinkSync(output);
  rmdirSync(temporary);
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
