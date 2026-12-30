import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { rulerPositions, canvasRulerTicks } from './src/lib/ruler-ports.ts';
  export { rulerPreset, OVERVIEW_RULER_STYLES } from './src/lib/ruler-design.ts';
  export { projectRuler, rulerRoom } from './src/lib/ruler-zoom.ts';
  export { readingBand } from './src/lib/ruler-gradient.ts';
` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false });
const { rulerPositions, canvasRulerTicks, rulerPreset, OVERVIEW_RULER_STYLES, projectRuler, rulerRoom, readingBand } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const chapters = fractions => fractions.map((fraction, i) => ({ id: 'ch' + i, chapter: { kind: 'chapter' }, fraction }));
const near = (x, y) => assert.ok(Math.abs(x - y) < .00001, `${x} vs ${y}`);
const positions = result => result.ticks.map(t => t.top);
const light = rulerPreset('single-gradient');
const distributed = { ...light, fillRange: true };
const anchors = chapters([.1, .4, .8]);
const measured = new Map(anchors.map((c, i) => [c.id, [215, 376, 548][i]]));
const rows = [100, 215, 376, 548, 700].map(top => ({ top, length: .7 }));
const body = { from: 100, to: 700 };
const project = d => rulerPositions(anchors, 900, 'single-gradient', measured, d, rows, body);
const filled = project(distributed);
assert.deepEqual(positions(filled).map(y => +y.toFixed(3)), [176.817, 414.56, 668.547]);
for (const fillRange of [false, true]) {
  const style = { ...light, fillRange, lines: false };
  const baseline = project(style);
  for (const reading of [true, false]) {
    const composed = project({ ...style, lines: true, reading });
    assert.deepEqual(positions(composed), positions(baseline));
    assert.deepEqual(composed.chapterSpans, baseline.chapterSpans);
    assert.deepEqual(composed.lines.slice(1, 4).map(l => l.top), positions(baseline));
  }
}
const marginalia = rulerPreset('marginalia');
const book = chapters([0, .5, .75, .875]);
book.push({ id: 'ref', fraction: 240050 / 480000 });
const flat = rulerPositions(book, 240, 'single-gradient', undefined, light);
const notes = rulerPositions(book, 240, 'marginalia', undefined, marginalia, [], { from: 0, to: 240 });
assert.deepEqual(flat.chapterSpans.map(s => s.bottom - s.top), [120,60,30,30]);
assert.deepEqual(notes.chapterSpans, flat.chapterSpans);
near(notes.project(120.025), 120.025);
const shared = notes.ticks.find(t => t.members?.some(m => m.id === 'ref'));
near(shared.top, 120);
assert.deepEqual(shared.members.map(m => m.id), ['ch1', 'ref']);
near(readingBand(marginalia, 240, notes, 5).pivot(.5), 120);
assert.deepEqual(canvasRulerTicks(book, 240, 'marginalia'), notes.ticks);
const crowded = [...book, ...[.51,.52,.53,.54,.55].map((fraction,i) =>
  ({ id:'section' + i, fraction, chapter:{ kind:'section' } }))];
const packed = rulerPositions(crowded, 240, 'marginalia', undefined, marginalia);
assert.deepEqual(packed.chapterSpans, notes.chapterSpans);
assert.deepEqual(packed.ticks, canvasRulerTicks(crowded, 240, 'marginalia'));
const cluster = packed.ticks.find(t => t.mark.id === 'ch1');
assert.deepEqual(cluster.members.map(m => m.id), ['ch1', 'ref', 'section0', 'section1', 'section2', 'section3', 'section4']);
assert.ok(packed.ticks.every((t,i) => (!i || t.top > packed.ticks[i-1].top) && t.top < 240));
for (const marks of [[], chapters([.5]), chapters([0,0,.8,1])]) {
  const extent = rulerPositions(marks, 240, 'single-gradient', undefined, light);
  assert.equal(extent.active, true);
  const curve = Array.from({ length: 241 }, (_, i) => extent.project(i));
  assert.ok(curve.every((y, i) => Number.isFinite(y) && (!i || curve[i - 1] <= y)));
  const band = readingBand(light, 240, extent, marks.length);
  assert.ok(band.at(0) < band.at(1));
  near(band.pivot(0), 0);
  near(band.pivot(1), 240);
}
const partial = rulerPositions(anchors, 900, 'single-gradient', measured, light);
const soft = readingBand(light, 900, partial, 3);
near(soft.pivot(0), 215);
near(soft.pivot(1), 548);
assert.ok(soft.at(0) < 215 && soft.at(1) + soft.length > 548);
console.log('PASS fixed body projection, proportional chapter spans, cue endpoints, empty rulers and offscreen handles');

const card = (id, x, y) => ({ id, position: { x, y }, width: 300, height: 150, data: {} });
const owner = { ...card('a', 40, 15), measured: { width: 320, height: 120 } };
const neighbors = [card('below', 368, 135), card('above', 369, -135),
  { ...card('frame', 362, 15), data: { stepKind: 'frame' } },
  { ...card('hidden', 362, 15), hidden: true }, owner];
const horizontal = [...neighbors, card('last', 860, 5), card('b', 464, 134)];
assert.equal(rulerRoom(neighbors, owner), Infinity);
assert.equal(rulerRoom(horizontal, owner), 104);
assert.equal(rulerRoom([...neighbors, card('b', 408, -134)], owner), 48);
assert.equal(rulerRoom([...neighbors, card('b', 360, 16)], owner), 0);
assert.equal(rulerRoom([...neighbors, card('b', 359, 16)], owner), 0, 'A partially overlapping card leaves no clear gutter');
assert.equal(rulerRoom([...horizontal, card('inside', 59, 16)], owner), 104);
assert.equal(rulerRoom(horizontal, owner), 104, 'Each geometry snapshot keeps its own clearance');

const defaultDesign = Object.freeze(rulerPreset('number-line'));
for (const [zoom, label] of [[.04, 'ticks'], [.22, 'ticks'], [.25, 'number'], [.32, 'number'], [.4, 'dash'], [1, 'dash']]) {
  const current = projectRuler(defaultDesign, 2, 'compact', zoom, 104);
  assert.equal(current.drawing.mark, label);
  near(current.drawing.nodeGap * current.scale, 10);
  const full = projectRuler(defaultDesign, 2, undefined, zoom, 104);
  assert.equal(full.drawing, defaultDesign);
  assert.equal(full.scale, 1);
}
near(projectRuler(defaultDesign, 2, 'summary', .25, 104, .5).scale, 1 / Math.sqrt(.32));
assert.equal(projectRuler(defaultDesign, 2, 'compact', .25, 48).drawing.mark, 'ticks');
assert.equal(projectRuler(defaultDesign, 3, 'compact', .25, 104).drawing.mark, 'ticks');
for (const style of OVERVIEW_RULER_STYLES) {
  for (const design of [rulerPreset(style), { ...rulerPreset(style, 9), nodeGap: 32, numberSize: 18 }]) {
    const saved = structuredClone(design);
    for (const room of [0, 12, 48, 72, 80, 104, 128, Infinity]) {
      for (const zoom of [.04, .16, .25, .32, .4, .65, 1, 2]) {
        const result = projectRuler(design, 2, 'compact', zoom, room);
        const right = result.outer * result.scale;
        const left = result.drawing.nodeGap * result.scale;
        assert.ok(Number.isFinite(right) && right >= left && left >= 0);
        assert.equal(right > 0, room > 0, style + ' retains ink wherever there is space');
        assert.ok(right <= room - left + 1e-6, JSON.stringify({ style, zoom, room, right, left }));
        if (room * zoom >= 12) assert.ok((room - right) * zoom >= 7 - 1e-6);
      }
    }
    assert.deepEqual(design, saved, 'Changing detail leaves saved preferences intact');
  }
}
console.log('PASS zoomed ruler detail, neighboring cards, custom presets and narrow gutters');
