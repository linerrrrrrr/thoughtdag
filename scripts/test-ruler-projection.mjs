import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { rulerPositions, canvasRulerTicks } from './src/lib/ruler-ports.ts';
  export { rulerPreset } from './src/lib/ruler-design.ts';
  export { readingBand } from './src/lib/ruler-gradient.ts';
` }, bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false });
const { rulerPositions, canvasRulerTicks, rulerPreset, readingBand } =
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
