// Automatic ports preserve content semantics and remain stable across display changes.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = mkdtempSync(join(tmpdir(), 'tdag-edge-anchors-'));
const bundle = join(temporary, 'edge-anchors.mjs');
let failures = 0;
const test = (name, run) => {
  try { run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`); }
};
const node = (id, x, y, width = 520, height = 240, data = {}) => ({
  id, position: { x, y }, measured: { width, height }, data,
});
const edge = (source = 'a', target = 'b', data = {}) => ({ id: `${source}-${target}`, source, target, data });
try {
  buildSync({ entryPoints: ['src/lib/edge-anchors.ts'], bundle: true, platform: 'node', format: 'esm',
    define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty' }, outfile: bundle, logLevel: 'silent' });
  const { resolveEdgeAnchors, createEdgeAnchorResolver, positionNodeAtConnectionEnd, sideAnchorOffset, handleSide } = await import(pathToFileURL(bundle).href);
  const sides = (result) => [result?.sourceSide, result?.targetSide];
  test('an aligned vertical chain remains bottom to top', () => {
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), [node('a', 0, 0), node('b', 0, 400)])), ['bottom', 'top']);
  });
  test('manual horizontal placement overrides the default vertical preference', () => {
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), [node('a', 0, 0), node('b', 680, 0)])), ['right', 'left']);
  });
  test('short and tall side-by-side cards share a near-top baseline', () => {
    const result = resolveEdgeAnchors(edge(), [node('a', 0, 40, 520, 80), node('b', 680, 40, 520, 900)]);
    assert.deepEqual(sides(result), ['right', 'left']);
    assert.equal(result.sourceAnchor.y, result.targetAnchor.y);
    assert.equal(result.sourceAnchor.y, 96);
    assert.ok(sideAnchorOffset(20) < 20);
  });
  test('reverse geometry mirrors faces without reversing source and target', () => {
    const e = edge('b', 'a', { isCrossLink: true });
    const before = structuredClone(e);
    assert.deepEqual(sides(resolveEdgeAnchors(e, [node('a', 0, 0), node('b', 680, 0)])), ['left', 'right']);
    assert.deepEqual(e, before);
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), [node('a', 0, 500), node('b', 0, 0)])), ['top', 'bottom']);
  });
  test('mixed horizontal and vertical chains resolve each connection independently', () => {
    const nodes = [node('a', 0, 0), node('b', 680, 0), node('c', 680, 500)];
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), nodes)), ['right', 'left']);
    assert.deepEqual(sides(resolveEdgeAnchors(edge('b', 'c'), nodes)), ['bottom', 'top']);
  });
  test('the skill-download screenshot uses the short bottom-to-left connection', () => {
    const nodes = [node('a', 686, 398, 328, 272), node('b', 1032, 788, 330, 234),
      node('neighbor', 680, 788, 330, 304)];
    const wire = { ...edge(), sourceHandle: 'out-right', targetHandle: 'in-left', data: { isCrossLink: true } };
    const snapshot = structuredClone(wire);
    const anchors = resolveEdgeAnchors(wire, nodes);
    assert.deepEqual(sides(anchors), ['bottom', 'left']);
    assert.deepEqual(anchors.sourceAnchor, { x: 850, y: 670 });
    assert.deepEqual(anchors.targetAnchor, { x: 1032, y: 844 });
    assert.deepEqual(wire, snapshot, 'automatic geometry must not edit context semantics or saved handles');
    assert.deepEqual(resolveEdgeAnchors(wire, [...nodes].reverse()), anchors, 'node order cannot select a different route');
  });
  test('diagonal pairs use mixed faces in all four quadrants', () => {
    const original = [node('a', 686, 398, 328, 272), node('b', 1032, 788, 330, 234),
      node('neighbor', 680, 788, 330, 304)];
    // Side ports stay near the header, so a vertical reflection changes their
    // relative offsets as well as the source/target quadrant.
    for (const [mx, my, expected] of [[1, 1, ['bottom', 'left']], [-1, 1, ['bottom', 'right']],
      [1, -1, ['right', 'bottom']], [-1, -1, ['left', 'bottom']]]) {
      const nodes = original.map(n => ({ ...n, position: {
        x: mx > 0 ? n.position.x : -n.position.x - n.measured.width,
        y: my > 0 ? n.position.y : -n.position.y - n.measured.height,
      } }));
      assert.deepEqual(sides(resolveEdgeAnchors(edge(), nodes)), expected);
    }
  });
  test('a covered port cannot win on endpoint distance alone', () => {
    const nodes = [node('a', 0, 0, 200, 200), node('b', 400, 400, 200, 200)];
    const blocker = node('obstacle', 60, 115, 200, 240);
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), nodes)), ['bottom', 'left']);
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), [...nodes, blocker])), ['right', 'top']);
    assert.deepEqual(resolveEdgeAnchors(edge(), [...nodes, { ...blocker, hidden: true }]), resolveEdgeAnchors(edge(), nodes));
    assert.deepEqual(resolveEdgeAnchors(edge(), [...nodes, { ...blocker, data: { stepKind: 'frame' } }]), resolveEdgeAnchors(edge(), nodes));
    assert.deepEqual(resolveEdgeAnchors(edge(), [...nodes, blocker], undefined, undefined, undefined, { avoidObstacles: false }),
      resolveEdgeAnchors(edge(), nodes));
  });
  test('unmounted ruler wires leave the correct tick for each appearance and track width', () => {
    const source = node('a', 10, 20, 200, 100, { stepKind: 'markdown', question: 'marked',
      highlights: [{ id: 'first', text: 'marked' }, { id: 'second', text: 'marked' }] });
    const nodes = [source, node('b', 600, 20)];
    const numberWidth = 17 * 8 / 12;
    const dashEnd = 10 + numberWidth + 1 + 12 * .45;
    for (const [id, y] of [['first', 63], ['second', 77]]) {
      const wire = { ...edge(), sourceHandle: `ruler/text//${id}/0` };
      assert.deepEqual(resolveEdgeAnchors(wire, nodes).sourceAnchor, { x: 210 + dashEnd, y });
      for (const [style, trackWidth, end] of [
        ['single-gradient', 6, dashEnd], ['number-line', 6, dashEnd], ['number', 6, 10 + numberWidth / 2 + 2.05],
        ['dual-track', 4, 22.72], ['dual-track', 6, 26.58], ['dual-track', 9, 32.37],
      ]) {
        const result = resolveEdgeAnchors(wire, nodes, undefined, undefined, undefined, undefined, undefined, { style, trackWidth });
        assert.ok(Math.abs(result.sourceAnchor.x - 210 - end) < 1e-6, style);
        assert.equal(result.sourceAnchor.y, y);
        assert.equal(result.sourceHandle, wire.sourceHandle);
      }
    }
  });
  test('fixed inputs collect conversation and file edges regardless of position or saved handle IDs', () => {
    const nodes = [node('a', 900, 600), node('b', 100, 50), node('file', 800, -350, 400, 250, { stepKind: 'file' })];
    const resolver = createEdgeAnchorResolver();
    const wires = [{ ...edge(), sourceHandle: 'branch', targetHandle: 'left' }, edge('file', 'b', { isCrossLink: true })];
    for (const layout of ['sidebar', 'top', 'dock']) {
      const expected = layout === 'top' ? ['bottom', 'top'] : ['right', 'left'];
      for (const wire of wires) {
        const anchors = resolver.resolve(wire, nodes, undefined, layout);
        assert.deepEqual(sides(anchors), expected);
        assert.deepEqual(anchors.targetAnchor, layout === 'top' ? { x: 360, y: 50 } : { x: 100, y: 106 });
      }
      assert.deepEqual(sides(resolver.resolve(edge('b', 'file'), nodes, undefined, layout)), expected);
    }
    assert.deepEqual(resolver.resolve(wires[0], nodes), resolveEdgeAnchors(wires[0], nodes));
  });
  test('new fixed-input cards stay anchored at the release point after the first measurement', () => {
    const source = node('a', 700, 500), child = node('b', 0, 0, 300, 150), end = { x: 203, y: 181 };
    const handles = [
      { id: 'in-top', x: 142, y: -5, width: 12, height: 12 },
      { id: 'in-left', x: -5, y: 48, width: 12, height: 12 },
    ];
    for (const layout of ['sidebar', 'top', 'dock']) {
      assert.deepEqual(positionNodeAtConnectionEnd(source, child, end, undefined, layout),
        layout === 'top' ? { x: 53, y: 181 } : { x: 203, y: 125 });
      assert.deepEqual(positionNodeAtConnectionEnd(source, child, end, handles, layout),
        layout === 'top' ? { x: 55, y: 186 } : { x: 208, y: 127 });
    }
  });
  test('dropping directly above a card at fractional zoom keeps a golden draft on the vertical axis', () => {
    const source = node('a', 0, 0, 420, 320);
    const end = { x: 210, y: -106.92306753305289 };
    for (const height of [420 / ((1 + Math.sqrt(5)) / 2), 260]) {
      const child = node('b', 0, 0, 420, height);
      const position = positionNodeAtConnectionEnd(source, child, end);
      assert.deepEqual(position, { x: 0, y: end.y - height });
    }
  });
  test('new automatic cards settle on the released port using the active route settings', () => {
    const source = node('a', 0, 0, 520, 240), child = node('b', 0, 0, 300, 150);
    for (const settings of [{ leadLength: 120, defaultRoute: 'orthogonal', avoidObstacles: false },
      { leadLength: 0, defaultRoute: 'curve', obstacleClearance: 64 }]) {
      for (const end of [{ x: 750, y: 400 }, { x: -320, y: 540 }, { x: 130, y: -330 }]) {
        const position = positionNodeAtConnectionEnd(source, child, end, undefined, undefined, undefined, settings);
        const anchors = resolveEdgeAnchors(edge(), [source, { ...child, position }], undefined, undefined, undefined, settings);
        assert.deepEqual(anchors.targetAnchor, end);
      }
    }
  });
  test('direction preference breaks ambiguous diagonal ties', () => {
    const nodes = [node('a', 0, 0, 112, 112), node('b', 400, 400, 112, 112)];
    const a = resolveEdgeAnchors(edge(), nodes, 'horizontal');
    const b = resolveEdgeAnchors(edge(), nodes, 'vertical');
    assert.ok(a && b);
    assert.equal(a.axis, 'horizontal');
    assert.equal(b.axis, 'vertical');
  });
  test('material cards accept both directions in automatic and fixed layouts, frames accept neither', () => {
    for (const kind of ['markdown', 'file', 'link']) {
      const nodes = [node('a', 0, 0, 350, 200, { stepKind: kind }), node('b', 600, 0)];
      assert.deepEqual(sides(resolveEdgeAnchors(edge(), nodes)), ['right', 'left']);
      assert.deepEqual(sides(resolveEdgeAnchors(edge('b', 'a'), nodes)), ['left', 'right']);
      for (const layout of ['top', 'sidebar', 'dock']) {
        assert.deepEqual(sides(resolveEdgeAnchors(edge('b', 'a'), nodes, undefined, undefined, layout)),
          layout === 'top' ? ['bottom', 'top'] : ['right', 'left']);
      }
    }
    const nodes = [node('a', 0, 0, 600, 400, { stepKind: 'frame' }), node('b', 800, 0)];
    assert.equal(resolveEdgeAnchors(edge(), nodes), null);
    assert.equal(resolveEdgeAnchors(edge('b', 'a'), nodes), null);
  });
  test('side-by-side map branches prefer centered side ports, including when a material card becomes a topic', () => {
    const resolver = createEdgeAnchorResolver();
    const material = { stepKind: 'markdown' }, topic = { ...material, mindMap: { color: '#7744dd' } };
    const cards = [node('a', 630, 80, 214, 62, material), node('b', 72, 300, 184, 52, material)];
    const topics = cards.map(card => ({ ...card, data: topic }));
    const wire = edge('a', 'b', { mindMap: true });
    assert.deepEqual(sides(resolver.resolve(wire, cards, undefined, 'top')), ['bottom', 'top']);
    const branch = resolver.resolve(wire, topics, undefined, 'top');
    assert.deepEqual(sides(branch), ['left', 'right']);
    assert.equal(branch.sourceAnchor.y, 111);
    assert.equal(branch.targetAnchor.y, 326);
    assert.deepEqual(resolver.resolve(wire, topics, undefined, 'top'), branch);
    const mixed = [cards[0], topics[1]];
    assert.equal(resolver.resolve(edge(), mixed, undefined, 'top').sourceSide, 'bottom');
    assert.equal(resolver.resolve(edge('b', 'a'), mixed, undefined, 'top').targetSide, 'top');
  });
  test('topic hierarchy allows short vertical, mirrored and mixed routes without changing context', () => {
    const topic = { stepKind: 'markdown', layoutDirection: 'horizontal', mindMap: { color: '#7744dd' } };
    const wire = { ...edge('a', 'b', { mindMap: true, isBidirectional: true }), sourceHandle: 'branch', targetHandle: 'left' };
    const original = structuredClone(wire);
    for (const mode of ['curve', 'orthogonal']) for (const layout of [undefined, 'sidebar', 'top']) {
      const resolver = createEdgeAnchorResolver();
      const a = node('a', 0, 0, 160, 90, topic);
      const resolve = (b, extra = []) => resolver.resolve(wire, [a, b, ...extra], undefined, layout, { defaultRoute: mode });
      const right = node('b', 370, 10, 110, 42, topic);
      const below = node('b', 25, 142, 110, 42, topic);
      assert.deepEqual(sides(resolve(right)), ['right', 'left']);
      assert.deepEqual(sides(resolve({ ...below, dragging: true })), ['right', 'left']);
      assert.deepEqual(sides(resolve(below)), ['bottom', 'top']);
      assert.deepEqual(sides(resolve(node('b', 25, -162, 110, 42, topic))), ['top', 'bottom']);
      assert.deepEqual(sides(resolve(node('b', -310, 5, 110, 42, topic))), ['left', 'right']);
      const diagonal = resolver.resolve(wire, [node('a', 0, 0, 160, 160, topic),
        node('b', 220, 260, 110, 42, topic), node('block', 170, 22, 40, 93)], undefined, layout, { defaultRoute: mode });
      assert.deepEqual(sides(diagonal), ['bottom', 'left']);
    }
    assert.deepEqual(wire, original);
  });
  test('text wrapping and unwrapping re-evaluate topic ports with unchanged stored positions', () => {
    const topic = { stepKind: 'markdown', mindMap: { color: '#7744dd' } };
    const wire = edge('a', 'b', { mindMap: true });
    // Shorter leads allow the facing pair to stay competitive in narrower gaps.
    for (const [x, settings] of [[260, undefined], [300, { leadLength: 28 }]]) {
      const resolver = createEdgeAnchorResolver();
      const resolve = height => sides(resolver.resolve(wire, [node('a', 0, 0, 160, height, topic),
        node('b', x, 260, 160, 40, topic)], undefined, undefined, settings));
      assert.deepEqual(resolve(38), ['right', 'left']);
      assert.deepEqual(resolve(180), ['bottom', 'left']);
      assert.deepEqual(resolve(38), ['right', 'left']);
    }
  });
  test('a shorter lead can open a mixed route on vertically offset cards', () => {
    const cards = [node('a', 120, 20, 360, 240), node('b', 420, 850, 360, 240)];
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), cards)), ['bottom', 'left']);
    assert.deepEqual(sides(resolveEdgeAnchors(edge(), cards, undefined, undefined, undefined, { leadLength: 28 })),
      ['bottom', 'top']);
  });
  test('automatic curves prefer an open quarter turn to squeezing through a shorter ten-unit gap', () => {
    const topic = { stepKind: 'markdown', mindMap: { color: '#7744dd' } };
    const nodes = [node('a', 0, 0, 160, 90, topic), node('b', 220, 210, 110, 42, topic), node('block', 170, 22, 40, 93)];
    for (const data of [{}, { isBidirectional: true }, { mindMap: true }]) {
      assert.deepEqual(sides(resolveEdgeAnchors(edge('a', 'b', data), nodes)), ['bottom', 'left']);
    }
  });
  test('missing nodes and self-links return no anchors', () => {
    assert.equal(resolveEdgeAnchors(edge(), []), null);
    assert.equal(resolveEdgeAnchors(edge('a', 'a'), [node('a', 0, 0)]), null);
  });
  test('legacy handle aliases remain geometry only', () => {
    assert.equal(handleSide('continue'), 'bottom'); assert.equal(handleSide('branch'), 'right');
    assert.equal(handleSide('in-left'), 'left'); assert.equal(handleSide('out-top'), 'top');
    const nodes = [node('a', 0, 0), node('b', 680, 0)];
    for (const data of [{}, { isCrossLink: true }, { }, { }]) {
      assert.deepEqual(sides(resolveEdgeAnchors(edge('a', 'b', data), nodes)), ['right', 'left']);
    }
  });
  test('body measurements cannot rotate a settled edge during semantic zoom', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 520, 800), node('b', 680, 300, 520, 300)];
    assert.equal(resolver.resolve(edge(), nodes).axis, 'horizontal');
    const compact = nodes.map(n => ({ ...n, measured: { width: 520, height: 80 } }));
    assert.equal(resolver.resolve(edge(), compact).axis, 'horizontal');
    assert.equal(resolver.resolve(edge(), compact).sourceAnchor.y, 56);
  });
  test('dragging keeps ports stable and release re-evaluates the final row', () => {
    const resolver = createEdgeAnchorResolver();
    const a = node('a', 0, 0), b = node('b', 0, 400);
    assert.equal(resolver.resolve(edge(), [a, b]).axis, 'vertical');
    const dragged = { ...b, position: { x: 680, y: 0 }, dragging: true };
    assert.equal(resolver.resolve(edge(), [a, dragged]).axis, 'vertical');
    assert.equal(resolver.resolve(edge(), [a, { ...dragged, dragging: false }]).axis, 'horizontal');
  });
  test('explicit direction changes invalidate remembered preference', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 200, 200), node('b', 400, 400, 200, 200)];
    assert.equal(resolver.resolve(edge(), nodes, 'vertical').axis, 'vertical');
    assert.deepEqual(resolver.resolve(edge(), nodes, 'horizontal'), resolveEdgeAnchors(edge(), nodes, 'horizontal'));
  });
  test('canvas resolver state is isolated and can be cleared or pruned', () => {
    const first = createEdgeAnchorResolver(), second = createEdgeAnchorResolver();
    const tall = [node('a', 0, 0, 520, 1200), node('b', 680, 1400, 520, 240)];
    assert.equal(first.resolve(edge(), tall).axis, 'vertical');
    const short = tall.map(n => ({ ...n, measured: { width: 520, height: 80 } }));
    assert.equal(first.resolve(edge(), short).axis, 'vertical');
    assert.equal(second.resolve(edge(), short).axis, 'horizontal');
    assert.deepEqual(second.resolve(edge(), short), resolveEdgeAnchors(edge(), short));
    first.clear();
    assert.deepEqual(first.resolve(edge(), short), resolveEdgeAnchors(edge(), short));
    first.prune([]);
    assert.deepEqual(first.resolve(edge(), tall), resolveEdgeAnchors(edge(), tall));
  });
  test('initial DOM measurement corrects the unmeasured fallback', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 100, 80), node('b', 180, 0, 100, 80)];
    resolver.resolve(edge(), nodes.map(({ measured, ...n }) => n));
    assert.deepEqual(resolver.resolve(edge(), nodes), resolveEdgeAnchors(edge(), nodes));
  });
  test('moving an obstacle re-evaluates otherwise stationary endpoints', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 200, 200), node('b', 400, 400, 200, 200), node('obstacle', 60, 115, 200, 240)];
    assert.deepEqual(sides(resolver.resolve(edge(), nodes)), ['right', 'top']);
    const moved = nodes.map(n => n.id === 'obstacle' ? { ...n, position: { x: -1000, y: 115 } } : n);
    assert.deepEqual(sides(resolver.resolve(edge(), moved)), ['bottom', 'left']);
  });
  test('explicit dimensions re-evaluate ports while cosmetic route controls do not', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 520, 1200), node('b', 680, 1400, 520, 240)];
    const first = resolver.resolve(edge(), nodes);
    const resized = nodes.map(n => ({ ...n, height: 80, measured: { width: 520, height: 80 } }));
    assert.notDeepEqual(sides(resolver.resolve(edge(), resized)), sides(first));
    assert.deepEqual(resolver.resolve(edge(), resized), resolveEdgeAnchors(edge(), resized));
    for (const curvature of [0, 0.5, 1]) {
      assert.deepEqual(resolver.resolve(edge(), resized, undefined, undefined, { curvature, endpointPerpendicularity: 1 - curvature }),
        resolveEdgeAnchors(edge(), resized));
    }
  });
  test('a resize commit followed by its DOM measurement re-evaluates the final geometry', () => {
    for (const field of ['height', 'overviewResizeHeight', 'styleHeight']) {
      const resolver = createEdgeAnchorResolver();
      const nodes = [node('a', 0, 0, 520, 1200), node('b', 680, 1400, 520, 240)];
      const before = resolver.resolve(edge(), nodes);
      const committed = nodes.map(n => field === 'height' ? { ...n, height: 80 }
        : field === 'overviewResizeHeight' ? { ...n, data: { ...n.data, overviewResizeHeight: 80 } }
          : { ...n, style: { height: '80px' } });
      assert.deepEqual(sides(resolver.resolve(edge(), committed)), sides(before), 'the old rendered dimensions are still in use');
      const measured = committed.map(n => ({ ...n, measured: { width: 520, height: 80 } }));
      const after = resolver.resolve(edge(), measured);
      assert.notDeepEqual(sides(after), sides(before));
      assert.deepEqual(after, resolveEdgeAnchors(edge(), measured), `${field}: the resize observer must finish the port decision`);
      const zoomed = measured.map((n, i) => ({ ...n, measured: nodes[i].measured }));
      assert.deepEqual(sides(resolver.resolve(edge(), zoomed)), sides(after), 'later semantic zoom must not be mistaken for another resize');
    }
  });
  test('a neighboring obstacle resize also waits for the resulting measured box', () => {
    const resolver = createEdgeAnchorResolver();
    const nodes = [node('a', 0, 0, 200, 200), node('b', 400, 400, 200, 200), node('obstacle', 60, 115, 200, 240)];
    assert.deepEqual(sides(resolver.resolve(edge(), nodes)), ['right', 'top']);
    const committed = nodes.map(n => n.id === 'obstacle' ? { ...n, height: 20 } : n);
    resolver.resolve(edge(), committed);
    const measured = committed.map(n => n.id === 'obstacle' ? { ...n, measured: { width: 200, height: 20 } } : n);
    assert.deepEqual(sides(resolver.resolve(edge(), measured)), ['bottom', 'left']);
  });
  test('candidate costs follow the effective edge, source and global route preference', () => {
    const nodes = [node('a', 0, 0, 200, 200), node('b', 120, 400, 200, 200)];
    const curved = resolveEdgeAnchors(edge(), nodes);
    const orthogonal = resolveEdgeAnchors(edge(), nodes, undefined, undefined, undefined, { defaultRoute: 'orthogonal' });
    assert.notDeepEqual(sides(curved), sides(orthogonal), 'the fixture must distinguish the two route costs');
    const sourceDefault = nodes.map(n => n.id === 'a' ? { ...n, data: { edgeRouteDefault: 'orthogonal' } } : n);
    assert.deepEqual(resolveEdgeAnchors(edge(), sourceDefault), orthogonal);
    assert.deepEqual(resolveEdgeAnchors(edge('a', 'b', { route: 'curve' }), sourceDefault), curved);
    const resolver = createEdgeAnchorResolver();
    assert.deepEqual(resolver.resolve(edge(), sourceDefault), orthogonal);
    assert.deepEqual(resolver.resolve(edge('a', 'b', { route: 'curve' }), sourceDefault), curved,
      'changing the saved route invalidates an otherwise stationary cached pair');
    assert.deepEqual(resolver.resolve(edge('a', 'b', { route: 'auto' }), sourceDefault), orthogonal);
  });
  test('the initial candidate search and cached display updates remain interactive for 200 edges', () => {
    const nodes = [], edges = [];
    for (let i = 0; i < 100; i++) {
      nodes.push(node(`s${i}`, 0, i * 500, 200, 80), node(`a${i}`, 900, i * 500, 200, 80),
        node(`b${i}`, 900, i * 500 + 200, 200, 80));
      for (const suffix of ['a', 'b']) edges.push(edge(`s${i}`, `${suffix}${i}`));
    }
    const byId = new Map(nodes.map(n => [n.id, n])), resolver = createEdgeAnchorResolver();
    let started = performance.now();
    const initial = edges.map(wire => resolver.resolve(wire, byId));
    const firstElapsed = performance.now() - started;
    started = performance.now();
    const cached = edges.map(wire => resolver.resolve(wire, byId));
    const cachedElapsed = performance.now() - started;
    assert.deepEqual(cached, initial);
    console.log(`  200 edge port pairs: ${firstElapsed.toFixed(1)}ms initial, ${cachedElapsed.toFixed(1)}ms cached`);
    assert.ok(firstElapsed < 1500, 'candidate selection must not build an all-canvas routing grid for each pair');
    assert.ok(cachedElapsed < 100, 'cached display updates must not repeat the path search');
  });
} finally {
  unlinkSync(bundle); rmdirSync(temporary);
}
if (failures) process.exitCode = 1;
