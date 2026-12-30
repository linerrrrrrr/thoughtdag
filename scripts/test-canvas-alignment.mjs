import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({ stdin: { contents: `
  export * from './src/lib/canvas-alignment';
  export * from './src/lib/canvas-alignment-scene';
  export * from './src/lib/canvas-resize-alignment';
  export * from './src/lib/node-geometry';
`, resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
bundle: true, write: false, format: 'esm', platform: 'node', loader: { '.css': 'text' },
define: { 'import.meta.env.VITE_API_BASE': '""', 'import.meta.env.DEV': 'false' } });
const {
  alignmentCandidates, alignmentGuides, alignmentInViewport, indexAlignmentObjects, sameAlignmentCoordinate, createResizeGesture,
  createResizeAlignment, movingWithChildren, translateMovingNodes, canvasNodePositions,
} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text + '\n//# sourceURL=alignment-test-bundle.mjs').toString('base64'));

const box = (x, y, width = 100, height = 120) => ({ x, y, width, height });
const object = (id, rect, frame = false) => ({ id, rect, frame });
const node = (id, width, height = 180, x = 0, y = 0, data = {}) => ({ id, width, height, position: { x, y }, type: 'thought',
  data: { question: id, response: '', responseIndex: 0, stepKind: 'markdown', ...data } });
const input = (x = 0, y = 0) => ({ x, y });
const scene = (objects, scale = 1, revision = 1) => ({ objects, index: indexAlignmentObjects(objects), scale, revision });
const left = (x, ...targets) => alignmentCandidates({ rect: box(x, 10, 40, 50) }, indexAlignmentObjects(targets), 1, {}).x[0];

test('G03, V02: 6/10 client-pixel thresholds and hysteresis at all zoom levels', () => {
  for (const scale of [.2, .25, .5, 1, 1.25, 2, 2.5]) {
    const target = object('target', box(0, 200, 1240));
    const index = indexAlignmentObjects([target]);
    const candidates = (dx, prior) => alignmentCandidates({ rect: box(dx / scale, 0, 160) }, index, scale, prior).x;
    assert.ok(candidates(5.9, {}).length);
    assert.ok(candidates(6, {}).length);
    assert.equal(candidates(6.1, {}).length, 0);
    const lock = candidates(5.9, {})[0];
    assert.ok(candidates(9.9, { x: lock })[0].locked);
    assert.ok(candidates(10, { x: lock })[0].locked);
    assert.equal(candidates(10.1, { x: lock }).length, 0);
  }
});

test('G04: ties are stable and only two supplemental references are drawn', () => {
  const candidates = ['d', 'b', 'a', 'c'].map((id, i) => object(id, box(99, 400 + 3 * i, 153)));
  assert.equal(left(100, ...candidates).target.id, 'a');
  assert.equal(left(100, ...candidates.toReversed()).target.id, 'a');
  const [line] = alignmentGuides({ x: left(100, ...candidates) }, box(99, 10, 40, 50), candidates, 1);
  assert.deepEqual(line.others.map(item => item.id), ['d', 'b']);
  assert.equal(alignmentGuides({ x: line }, box(100, 0), candidates, 1).length, 0);
});

test('G05/G06: descendants inherit one translation and untouched siblings keep their local positions', () => {
  const parent = node('parent', 200, 200, 100, -40);
  const middle = { ...node('middle', 100, 120, 30, 20), parentId: 'parent' };
  const child = { ...node('child', 70, 120, -10, 12), parentId: 'middle', hidden: true };
  const other = node('other', 80, 180, -30, -50);
  const nodes = [child, parent, middle, other];
  const ids = movingWithChildren(nodes, new Set(['parent', 'middle']));
  const moved = translateMovingNodes(nodes, ids, input(25, -15));
  const world = canvasNodePositions(moved);
  assert.deepEqual([...ids].sort(), ['child', 'middle', 'parent']);
  assert.deepEqual(world.get('child'), { x: 145, y: -23 });
  assert.equal(moved[0], child);
  assert.equal(moved[3], other);
  assert.equal(alignmentInViewport(box(511, 0), box(0, 0, 500, 500), 1), false);
});

test('G12: large and invalid coordinates never create a false relation', () => {
  for (const x of [0, 1e10, -1e10]) {
    assert.equal(sameAlignmentCoordinate(x, x + 5, 1), false);
    assert.equal(sameAlignmentCoordinate(x, x + Math.max(1, Math.abs(x)) * Number.EPSILON, 1), true);
    assert.equal(sameAlignmentCoordinate(x, x + .11, 1), false);
  }
  assert.equal(sameAlignmentCoordinate(1e16, 1e16 + 2, 1), false);
  assert.equal(sameAlignmentCoordinate(Infinity, Infinity, 1), false);
  assert.equal(sameAlignmentCoordinate(1, 1, NaN), false);
});

function gesture(nodes, main, edge, measure, pad) {
  const live = new Map(nodes.map(item => [item.id, item]));
  const engine = createResizeGesture(nodes, edge);
  const resize = createResizeAlignment(engine, live.get(main), input(), measure, pad);
  return { engine, resize, live, step: (dx, dy, targets) => resize.apply(live, input(dx, dy), input(dx, dy), input(dx, dy), targets) };
}

test('R01: fixed top/left opposite edges survive clamping and reject unreachable candidates', () => {
  const source = node('source', 160, 150, 60, 20);
  const { step } = gesture([source], 'source', 'top-left');
  const result = step(22, 40, scene([object('too-small', box(0, 53, 500, 150))]));
  const { node: resized, width, height } = result.sizes.get('source');
  assert.equal(resized.position.x + width, 220);
  assert.equal(resized.position.y + height, 170);
  assert.equal(height, 120);
  assert.ok(!result.guides.some(guide => guide.axis === 'y' && guide.value === 53));
  const left = gesture([node('source', 280, 180, 200, 200)], 'source', 'left');
  left.step(-26, 0);
  const snapped = left.step(0, 0, scene([object('left', box(170, 490, 300, 155))]));
  assert.equal(snapped.sizes.get('source').node.position.x, 170);
  assert.equal(snapped.guides[0].kind, 'position');
});

test('R02/R09/R12: unquantized samples clamp per member and keep same-frame reversals', () => {
  const a = node('a', 50), b = node('b', 200);
  for (const main of ['a', 'b']) {
    const { step } = gesture([a, b], main, 'right');
    const widths = result => [...result.sizes.values()].map(item => item.width);
    assert.deepEqual(widths(step(-100, 0, scene([]))), [1, 100]);
    assert.deepEqual(widths(step(10, 0, scene([]))), [11, 110]);
  }
});

test('R09: coalesced input shares a content measurement only within one event and width', () => {
  const card = node('a', 580, 380, 0, 0, { stepKind: undefined });
  const widths = [];
  let cap = 425;
  const { resize, live } = gesture([card], card.id, 'bottom-right', (_, width) => {
    widths.push(width);
    return cap;
  });
  const batch = resize.batch(live);
  const height = result => result.sizes.get(card.id).height;
  assert.equal(height(batch(input(0, 120), input(0, 120))), 425);
  assert.equal(height(batch(input(0, -11), input(0, -11))), 414, 'Reverse immediately from the capped height');
  assert.equal(height(batch(input(20, 1), input(20, 1))), 415);
  assert.deepEqual(widths, [undefined, 600], 'A new width requires a fresh wrapping measurement');
  cap = 530;
  assert.equal(height(resize.batch(live)(input(0, 40), input(0, 40))), 455);
  assert.deepEqual(widths, [undefined, 600, 600], 'The next event reads updated content');
});

test('R03/R11: holding a snapped shared dimension does not enlarge a peer at its minimum', () => {
  const a = node('a', 1), b = node('b', 100);
  const { step } = gesture([a, b], 'b', 'right');
  const reference = scene([object('edge', box(105, 400, 333))]);
  const widths = result => [...result.sizes.values()].map(item => item.width);
  assert.deepEqual(widths(step(4, 0, reference)), [6, 105]);
  assert.deepEqual(widths(step(-9, 0, reference)), [6, 105]);
  assert.equal(widths(step(-1.1, 0, reference))[1], 93.9);
});

test('R04: the chosen axis of the main object does not consume the peer’s natural direction', () => {
  const a = node('a', 100, 400, 0, 0, { lockAspectRatio: true });
  const b = node('b', 400, 160, 500, 0, { lockAspectRatio: true });
  const { step } = gesture([a, b], 'a', 'bottom-right');
  const result = step(20, 20, scene([object('edge', box(123, 900, 240, 130))]));
  assert.equal(result.sizes.get('a').width, 123);
  assert.equal(result.sizes.get('b').height, 180);
  assert.equal(result.sizes.get('b').width, 450);
});

test('R05/G11: repeated +1 advances the raw intent beyond the locked release range', () => {
  const { step } = gesture([node('a', 500)], 'a', 'right');
  const target = scene([object('edge', box(510, 600, 240))]);
  assert.equal(step(8, 0, target).sizes.get('a').width, 510);
  let result;
  for (let i = 0; i < 20; i++) result = step(1, 0, target);
  assert.equal(result.sizes.get('a').width, 528);
  assert.equal(result.guides.length, 0);
});

test('R06/G10: stationary retoggle reuses the exact relation; stale target geometry clears it', () => {
  const { step, resize } = gesture([node('a', 100)], 'a', 'right');
  const first = scene([object('a1', box(104, 450, 180)), object('a2', box(109, 600, 240))]);
  assert.equal(step(0, 0, first).sizes.get('a').width, 104);
  resize.rebase(first.revision);
  assert.equal(step(0, 0, first).guides[0].target.id, 'a1');
  assert.equal(step(0, 0, first).sizes.get('a').width, 104);
  const moved = scene([object('a1', box(105, 450, 180))], 1, 2);
  assert.deepEqual(resize.validate(moved, box(0, 0, 104, 180)), []);
  assert.equal(resize.sizes.get('a').width, 104);
  assert.equal(step(1, 0, moved).sizes.get('a').width, 105);
});

test('R07: a pad rail never changes an inactive dimension', () => {
  const { step } = gesture([node('a', 110, 160)], 'a', 'bottom-right', undefined, true);
  const result = step(10, 0, scene([object('edge', box(123, 161, 260, 220))]));
  assert.equal(result.sizes.get('a').width, 123);
  assert.equal(result.sizes.get('a').height, 160);
  assert.ok(!result.guides.some(guide => guide.axis === 'y'));
});

test('R10: a resize trial is independent of preceding projections', () => {
  const a = node('a', 370, 400, 0, 0, { stepKind: undefined, lockAspectRatio: true });
  const live = new Map([[a.id, a]]), geometry = createResizeGesture([a], 'bottom-right');
  const measure = (_id, width) => width > 390 ? 415 : 460;
  const trial = dx => geometry.project(geometry.initial, live, dx, 20, input(90, 3), measure);
  const original = structuredClone(a);
  const first = trial(65);
  trial(-30); trial(100);
  assert.deepEqual(trial(65), first);
  assert.deepEqual(a, original);
  assert.equal(geometry.initial.get('a').node, a);
});

test('R13: an infeasible existing ratio uses the shared dimension correction', () => {
  const a = node('a', 360, 800, 0, 0, { stepKind: undefined, lockAspectRatio: true });
  const { step } = gesture([a], 'a', 'right', () => 500);
  const result = step(-5, 0, scene([object('edge', box(355, 900))]));
  assert.deepEqual([result.sizes.get('a').width, result.sizes.get('a').height], [360, 500]);
  assert.equal(result.guides.length, 0);
});

test('S01–S03: equal dimensions are type-matched and conflicting proportional constraints resolve once', () => {
  const a = node('a', 100, 200, 25, 40, { lockAspectRatio: true });
  const { step } = gesture([a], 'a', 'bottom-right');
  const result = step(9, 18, scene([
    object('width', box(700, 300, 110, 308)), object('height', box(900, 400, 241, 221)),
    object('frame', box(900, 600, 109, 218), true),
  ]));
  const { width, height } = result.sizes.get('a');
  assert.ok(Math.abs(height - width * 2) < 1e-8);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].kind, 'size');
  assert.notEqual(result.guides[0].target.id, 'frame');
});
