// Exercise saved text and PDF highlights through the real canvas and its SVG edges.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { checkRulerSpacing } from './fixtures/overview-ruler-spacing.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = 'local-tests/overview-ruler';
const numberedTip = 10 + 17 * 8 / 12 + 1 + 12 * .45;
await mkdir(output, { recursive: true });
const { context, close } = await documentBrowser(appUrl, {
  executablePath, viewport: { width: 1780, height: 1120 }, locale: 'zh-CN', reducedMotion: 'reduce',
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.setDefaultNavigationTimeout(60000);
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage*', route => route.fulfill({ status: 404 }));
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { providers: [], models: [], topics: [], sessions: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const marks = id => card(id).locator('[data-overview-ruler] [data-overview-ruler-mark]');
const mark = (id, handle) => marks(id).and(page.locator(`[data-overview-ruler-mark="${handle}"]`));
async function chooseRuler(style, trackWidth = 6) {
  await page.evaluate(async next => (await import('/src/lib/overview-ruler-style.ts')).setRulerAppearance(next),
    { style, trackWidth });
  await page.waitForFunction(({ style, trackWidth }) => {
    const ruler = document.querySelector('[data-id="note"] [data-overview-ruler]');
    if (ruler?.dataset.rulerStyle !== style) return false;
    const scale = parseFloat(ruler.style.getPropertyValue('--ruler-drawing-scale'));
    return Math.abs(parseFloat(ruler.style.getPropertyValue('--ruler-track-width')) - trackWidth * scale) < .01;
  }, { style, trackWidth });
}
const ready = () => page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated(),
  undefined, { timeout: 60000 });
const camera = async zoom => {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 45, y: 45, zoom }, { duration: 0 }), zoom);
  await page.waitForFunction(zoom => {
    const world = document.querySelector('.react-flow__viewport');
    return world && Math.abs(new DOMMatrix(getComputedStyle(world).transform).a - zoom) < .001;
  }, zoom);
};
const graph = () => page.evaluate(() => ({
  ids: window.__store.getState().nodes.map(node => node.id),
  edges: window.__rf.getEdges().map(({ id, source, target, sourceHandle }) => ({ id, source, target, sourceHandle })),
}));

// A two-unit stripe projects to less than one screen pixel. Check its
// combined coverage across the two columns it can touch as the camera pans.
async function checkReadingEdge(ruler) {
  const band = ruler.locator('[data-reading-band]');
  const saved = await page.evaluate(() => window.__rf.getViewport());
  const zoom = .45;
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), { zoom, x: 100 + i / 10, y: 120 });
    await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
    const { right, center } = await band.evaluate(el => {
      const box = el.getBoundingClientRect();
      return { right: el.closest('[data-overview-ruler]').parentElement.getBoundingClientRect().right,
        center: box.top + box.height / 2 };
    });
    // The default 10-unit gap includes three units for the leading edge.
    const clip = { x: Math.floor(right + 7 * zoom), y: Math.floor(center) - 1, width: 2, height: 3 };
    const image = pngPixels(await page.screenshot({ clip, scale: 'css' }));
    let ink = 0;
    for (let y = 0; y < 3; y++) for (let x = 0; x < 2; x++) {
      const [r, , b] = image.color(x, y);
      ink += b - r;
    }
    samples.push(Math.round(ink / 3));
  }
  await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), saved);
  // Sky blue has a blue-red difference of 151. The pale fill alone
  // contributes at most 36 per column and must not pass this check.
  assert.ok(Math.min(...samples) > 100, 'Reading edge lost during a fractional pan: ' + samples);
  console.log('PASS reading edge coverage at 45% zoom:', samples.join(', '));
}

async function checkTrackRange(id, selector, { requireScroll = true, trackContent = false, fillRange = false } = {}) {
  const result = await card(id).locator('.overview-ruler').evaluate((ruler, selector) => {
    const shell = ruler.parentElement;
    const pane = shell.querySelector(selector);
    const scrollable = !!pane?.clientHeight && pane.scrollHeight > pane.clientHeight + 1
      && /auto|scroll/.test(getComputedStyle(pane).overflowY);
    const outer = shell.getBoundingClientRect();
    const inset = 8 * window.__rf.getZoom();
    const full = [outer.top + inset, outer.bottom - inset];
    const box = pane?.getBoundingClientRect();
    const zoom = scrollable ? box.height / pane.offsetHeight : 0;
    const top = scrollable ? box.top + pane.clientTop * zoom : full[0];
    const bottom = scrollable ? top + pane.clientHeight * zoom : full[1];
    const edges = [ruler, ...ruler.querySelectorAll('[data-ruler-lane]')].map(el => {
      const rect = el.getBoundingClientRect();
      return [rect.top, rect.bottom];
    });
    const ticks = [...ruler.querySelectorAll('[data-overview-ruler-mark]')].map(el => {
      const rect = el.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    return { top, bottom, full, scrollable, edges, ticks };
  }, selector);
  const { top, bottom, full, edges, ticks } = result;
  if (requireScroll) assert.ok(result.scrollable, id + ' needs a scrolling ' + selector);
  const [axis, ...lanes] = edges;
  const [axisTop, axisBottom] = fillRange ? full : [top, bottom];
  assert.ok(Math.abs(axis[0] - axisTop) <= 1 && Math.abs(axis[1] - axisBottom) <= 1,
    id + ' marks must match the selected range ' + JSON.stringify(result));
  const [start, end] = trackContent ? [top, bottom] : full;
  assert.ok(lanes.length && lanes.every(([a, b]) => Math.abs(a - start) <= 1 && Math.abs(b - end) <= 1),
    id + ' physical tracks ' + JSON.stringify(result));
  assert.ok(ticks.length && ticks.every(y => y >= axisTop - 1 && y <= axisBottom + 1));
  // A pending camera reveal can translate the whole node during the scroll.
  // Check both end positions relative to the node, at the same zoom.
  return edges.map(pair => pair.map(y => y - full[0]));
}

function measureRuler(element) {
  const tick = element.getBoundingClientRect();
  const ruler = element.closest('[data-overview-ruler]');
  const node = ruler.parentElement.getBoundingClientRect();
  const track = ruler.querySelector('[data-overview-ruler-track]').getBoundingClientRect();
  const x = tick.left + tick.width / 2, y = tick.top + tick.height / 2;
  const axis = ruler.getBoundingClientRect();
  const portY = axis.top + axis.height * parseFloat(element.style.top) / 100;
  const hits = (x, y) => element.contains(document.elementFromPoint(x, y));
  const offsets = Array.from({ length: 181 }, (_, i) => i - 90);
  return {
    kind: element.dataset.rulerKind,
    verticalOffset: y - portY,
    geometry: { width: tick.width, height: tick.height, trackWidth: track.width,
      start: tick.left - node.right, end: tick.right - node.right },
    centerReceivesPointer: hits(x, y),
    hitWidth: offsets.filter(dx => hits(x + dx, y)).length,
    hitHeight: offsets.filter(dy => hits(x, y + dy)).length,
  };
}

function assertHitTarget(metrics) {
  assert.ok(metrics.centerReceivesPointer, 'The colored stripe must receive its own pointer events');
  // Sampling whole screen pixels can change the count by one at either end.
  assert.ok(metrics.hitWidth >= Math.max(16, metrics.geometry.width) - 1 && metrics.hitHeight >= 13,
    'The pointer target includes the complete visible stripe and stays at least 16 × 14 screen pixels: ' + JSON.stringify(metrics));
}

function measureRulerPalette(marks) {
  const flow = marks[0].closest('.react-flow');
  const canvas = getComputedStyle(flow.querySelector('.react-flow__background')).backgroundColor;
  const track = getComputedStyle(marks[0].parentElement.querySelector('[data-overview-ruler-track]')).backgroundColor;
  const texture = [...flow.querySelectorAll('.react-flow__background pattern > :is(path, circle)')]
    .map(el => el.localName === 'circle' ? getComputedStyle(el).fill : getComputedStyle(el).stroke);
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function luminance(...layers) {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of layers) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(byte => {
      const v = byte / 255;
      return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }
  const backdrops = [luminance(canvas), luminance(canvas, ...texture), luminance(canvas, track)];
  return Object.fromEntries(marks.map(mark => {
    const color = getComputedStyle(mark).backgroundColor;
    const ink = luminance(color);
    const contrast = backdrops.map(bg => (Math.max(ink, bg) + .05) / (Math.min(ink, bg) + .05));
    return [mark.dataset.rulerKind, { color, contrast }];
  }));
}

// Track live paint, not just the final camera. A deferred correction would
// otherwise pass every static zoom sample, including the endpoints.
async function checkWheelProjection(ordinaryId, selectedId, sectionId) {
  await page.evaluate(({ ordinaryId, selectedId }) => {
    window.__ui.getState().setWheelPans(false);
    const store = window.__store.getState();
    store.setEdges(store.edges.map(edge => ({ ...edge, selected: edge.id === selectedId,
      style: edge.id === ordinaryId ? { ...edge.style, strokeWidth: 3 } : edge.style })));
  }, { ordinaryId, selectedId });
  await camera(1);
  await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
  const pane = await page.evaluate(() => {
    for (let x = 710; x < 880; x += 10) for (let y = 220; y < 410; y += 10) {
      if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return { x, y };
    }
  });
  assert.ok(pane);
  await page.mouse.move(pane.x, pane.y);
  const probe = await page.evaluateHandle(({ ordinaryId, selectedId, sectionId }) => {
    const flow = document.querySelector('.react-flow');
    const world = flow.querySelector('.react-flow__viewport');
    const node = flow.querySelector('.react-flow__node[data-id="note"]');
    const edge = id => flow.querySelector(`[data-graph-edge="${id}"]`);
    const stroke = path => path.computedStyleMap().get('stroke-width').to('px').value * path.getScreenCTM().a;
    const sample = { frames: [] };
    const measure = () => {
      const zoom = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
      const tick = kind => node.querySelector(`[data-ruler-kind="${kind}"]`).getBoundingClientRect().height;
      const port = node.querySelector(`[data-overview-ruler-mark="${sectionId}"]`).getBoundingClientRect();
      const wire = edge(ordinaryId).querySelector('.react-flow__edge-path');
      const tip = wire.getPointAtLength(0).matrixTransform(wire.getScreenCTM());
      const css = getComputedStyle(flow);
      const layout = Number(css.getPropertyValue('--canvas-node-control-scale'));
      sample.frames.push({ zoom, time: performance.now(), pending: flow.hasAttribute('data-reading-zoom-pending'),
        track: node.querySelector('[data-overview-ruler-track]').getBoundingClientRect().width,
        chapter: tick('chapter'), section: tick('section'), highlight: tick('highlight'),
        ordinary: stroke(wire), selected: stroke(edge(selectedId).querySelector('.react-flow__edge-path')),
        hit: stroke(edge(ordinaryId).querySelector('.react-flow__edge-interaction')),
        gap: Math.hypot(tip.x - port.right, tip.y - port.top - port.height / 2),
        divider: Number(css.getPropertyValue('--canvas-conversation-divider')) * layout * zoom,
        sample: Number(css.getPropertyValue('--canvas-conversation-sample')) * layout * zoom });
      sample.id = requestAnimationFrame(measure);
    };
    measure();
    return sample;
  }, { ordinaryId, selectedId, sectionId });
  try {
    for (const [delta, steps] of [[120, 12], [-120, 15]]) {
      for (let i = 0; i < steps; i++) await page.mouse.wheel(0, delta);
      await page.waitForFunction(({ probe, delta }) => {
        const last = probe.frames.at(-1);
        if (delta > 0 ? last.zoom > .22 : last.zoom < 1.2) return false;
        const motion = probe.frames.findLast(frame => frame.pending);
        return motion && !last.pending && motion.zoom === last.zoom && last.time - motion.time >= 300;
      }, { probe, delta });
    }
    const frames = await probe.evaluate(probe => probe.frames);
    const zooms = new Set(frames.filter(f => f.pending).map(f => f.zoom));
    assert.ok(zooms.size >= 8 && [...zooms].filter(z => z < .32).length >= 3, 'Sample motion below the former minimum');
    for (const frame of frames) {
      const z = frame.zoom;
      const divider = Math.min(8 / 7, Math.max(6 / 7, z ** .2)) * Math.min(1, z / .32);
      for (const [key, value] of Object.entries({ track: 2 * z, chapter: .56 * z, section: .72 * z, highlight: 1.56 * z,
        ordinary: 3 * z, selected: 2.5 * z, hit: Math.max(14, 20 * z), divider, sample: 1 })) {
        assert.ok(Math.abs(frame[key] - value) < .025, `${key} expected ${value} in ${JSON.stringify(frame)}`);
      }
      assert.ok(frame.gap < 2, 'The wire must stay attached to its section tick: ' + JSON.stringify(frame));
    }
    console.log('PASS wheel and stop, frames:', frames.length, 'moving zooms:', zooms.size,
      'range:', Math.min(...zooms), Math.max(...zooms), 'max endpoint error:', Math.max(...frames.map(f => f.gap)));
  } finally {
    await probe.evaluate(probe => cancelAnimationFrame(probe.id));
    await probe.dispose();
  }
}

async function drag(source, destination) {
  const box = await source.boundingBox();
  assert.ok(box, 'The rendered highlight handle has a hit area');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 20 });
  await page.mouse.up();
}

async function waitForWire(source, handle, target) {
  const result = await page.waitForFunction(({ source, handle, target }) =>
    window.__rf.getEdges().find(edge => edge.source === source && edge.sourceHandle === handle
      && (!target || edge.target === target)), { source, handle, target });
  const { id, target: targetId } = await result.jsonValue();
  await result.dispose();
  return { id, target: targetId };
}

async function assertWireAtMark(edgeId, sourceId, handle) {
  const endpoint = ({ edgeId, sourceId, handle, inspect }) => {
    const path = document.querySelector(`.react-flow__edge[data-id="${edgeId}"] .react-flow__edge-path`);
    const node = document.querySelector(`.react-flow__node[data-id="${sourceId}"]`);
    const mark = node?.querySelector(`[data-overview-ruler-mark="${handle}"]`);
    if (!path || !mark || !path.getScreenCTM()) return false;
    const p = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    const box = mark.getBoundingClientRect();
    if (inspect) return { wire: [p.x, p.y], mark: box.toJSON(), path: path.getAttribute('d'),
      markers: [...node.querySelectorAll('[data-overview-ruler-mark]')].map(el => [
        el.dataset.handleid, el.getBoundingClientRect().toJSON(), el.style.left,
      ]),
      liveHandles: window.__rf.getInternalNode(sourceId)?.internals.handleBounds?.source,
      edge: window.__rf.getEdges().find(edge => edge.id === edgeId) };
    return Math.abs(p.x - box.right) < 2 && Math.abs(p.y - (box.top + box.height / 2)) < 2;
  };
  const args = { edgeId, sourceId, handle };
  try { await page.waitForFunction(endpoint, args); }
  catch (error) {
    console.error(args, JSON.stringify(await page.evaluate(endpoint, { ...args, inspect: true })));
    throw error;
  }
}

const firstLine = '调查发现，沿河路段的积水消退较慢。';
const lastLine = '下次暴雨后，应优先复查沿河路段。';
const pdf = await PDFDocument.create();
pdf.addPage([420, 560]).drawText('Trace this PDF passage.', { x: 30, y: 480, size: 16 });
pdf.addPage([420, 560]).drawText('A second document page.', { x: 30, y: 480, size: 16 });
const content = Buffer.from(await pdf.save()).toString('base64');

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await ready();
  await page.evaluate(({ firstLine, lastLine, content }) => {
    const middle = Array.from({ length: 24 }, (_, i) =>
      `观测点 ${i + 1} 记录了降雨结束后的路面水深。`);
    const text = [firstLine, ...middle, lastLine].join('\n\n');
    const make = (id, x, y, width, height, data) => ({
      id, type: 'thought', position: { x, y }, width, height, dragHandle: '.drag-handle',
      data: { question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [], ...data },
    });
    const nodes = [
      make('note', 100, 70, 480, 300, { stepKind: 'markdown', displayName: '沿河路段调查笔记', question: text }),
      make('file', 100, 460, 480, 470, { stepKind: 'file', attachments: [
        { id: 'original', type: 'application/pdf', name: '现场观测记录.pdf', size: content.length,
          content, extractedText: 'Trace this PDF passage.', numPages: 2 },
      ] }),
      make('target', 850, 150, 470, 360, { displayName: '复查计划', question: '哪些路段需要优先复查？',
        response: '下次暴雨后，先复查沿河路段，再比较各观测点的积水消退时间。',
        responses: ['下次暴雨后，先复查沿河路段，再比较各观测点的积水消退时间。'] }),
    ];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full'); ui.setReaderMode('full');
  }, { firstLine, lastLine, content });
  const span = card('file').locator('[data-page="1"] .tdag-textlayer span').first();
  await span.waitFor();
  await camera(1);
  assert.equal(await marks('note').count(), 0);
  assert.equal(await marks('file').count(), 0);

  await page.evaluate(() => window.__ui.getState().setReaderNodeId('note'));
  const reader = page.locator('[data-material-reader]');
  await reader.locator('[data-highlighter-toggle]').first().click();
  // Highlight in reverse reading order to distinguish source positions from creation order.
  const highlights = [];
  for (const passage of [lastLine, firstLine]) {
    const textNode = reader.locator('[data-reader-highlight-content] p').filter({ hasText: passage });
    await textNode.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    });
    const saved = await page.waitForFunction(text =>
      window.__store.getState().nodes.find(node => node.id === 'note').data.highlights.find(mark => mark.text === text), passage);
    highlights.push((await saved.jsonValue()).id);
    await saved.dispose();
  }
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await reader.waitFor({ state: 'detached' });
  const markdownMarks = await marks('note').evaluateAll(elements => elements.map(el => ({
    handle: el.dataset.overviewRulerMark, y: el.getBoundingClientRect().top,
  })).sort((a, b) => a.y - b.y));
  assert.equal(markdownMarks.length, 2);
  const defaultRuler = card('note').locator('[data-overview-ruler]');
  assert.equal(await defaultRuler.getAttribute('data-ruler-style'), 'number-line');
  assert.equal(await defaultRuler.locator('[data-reading-band]').count(), 0);
  assert.equal(await card('file').locator('[data-reading-band]').count(), 0);
  assert.equal(await defaultRuler.getAttribute('data-ruler-composed'), null);
  assert.equal(await defaultRuler.locator('[data-ruler-lane]').count(), 1);
  await checkTrackRange('note', '[data-content-body]');
  assert.deepEqual(await card('note').locator('[data-content-body] mark.highlight-mark').allTextContents(), [firstLine, lastLine]);
  assert.ok(markdownMarks[1].y - markdownMarks[0].y > 24, 'Beginning and end of the document are distinguishable');
  const [early, late] = markdownMarks.map(item => item.handle);
  const earlyHighlight = highlights[1];
  const target = await card('target').boundingBox();
  const destination = { x: target.x + target.width / 2, y: target.y + target.height * 0.4 };
  const wires = [];
  for (const handle of [early, late]) {
    await drag(mark('note', handle), destination);
    const wire = await waitForWire('note', handle, 'target');
    await assertWireAtMark(wire.id, 'note', handle);
    wires.push(wire);
  }
  assert.notEqual(wires[0].id, wires[1].id);
  assert.equal(await reader.count(), 0, 'Dragging to a node must not open the material reader');
  console.log('PASS two highlights link independently to the same target');

  const earlyMark = mark('note', early);
  // Enabling the optional reading cue widens the backdrop without moving the wire.
  const initialMetrics = await earlyMark.evaluate(measureRuler);
  assertHitTarget(initialMetrics);
  await chooseRuler('single-gradient');
  await defaultRuler.locator('[data-reading-band]').waitFor();
  assert.equal(await defaultRuler.getAttribute('data-ruler-reading'), 'luminance');
  const gradientMetrics = await earlyMark.evaluate(measureRuler);
  assertHitTarget(gradientMetrics);
  assert.ok(gradientMetrics.geometry.trackWidth > initialMetrics.geometry.trackWidth);
  assert.ok(Math.abs(gradientMetrics.geometry.end - initialMetrics.geometry.end) < .1);
  await checkReadingEdge(defaultRuler);
  await chooseRuler('number-line');
  await card('note').locator('[data-overview-ruler]:not([data-ruler-reading])').waitFor();
  assert.equal(await defaultRuler.locator('[data-reading-band]').count(), 0);
  await assertWireAtMark(wires[0].id, 'note', early);
  const baseline = initialMetrics.geometry;
  assert.ok(Math.abs(baseline.width - 15) < .1 && Math.abs(baseline.height - 1.56) < .02,
    'The visible highlight measures 15 × 1.56 px at 100%');
  assert.ok(Math.abs(baseline.start - (numberedTip - 15)) < .1 && Math.abs(baseline.end - numberedTip) < .1,
    'The highlight ends at the numbered column tip: ' + JSON.stringify(baseline));
  await chooseRuler('number');
  await assertWireAtMark(wires[0].id, 'note', early);
  const connected = await earlyMark.evaluate(el => [el.hasAttribute('data-ruler-linked'),
    getComputedStyle(el).backgroundImage, getComputedStyle(el).borderRadius, el.getBoundingClientRect().height]);
  assert.deepEqual(connected.slice(0, 3), [true, 'none', '0px']);
  assert.ok(Math.abs(connected[3] - 1.41) < .02);
  await chooseRuler('number-line');
  const feedback = () => earlyMark.evaluate(el => {
    const fill = getComputedStyle(el, '::before');
    const scale = new DOMMatrixReadOnly(getComputedStyle(el.closest('.react-flow__viewport')).transform).a;
    return { width: parseFloat(fill.width) * scale, height: parseFloat(fill.height) * scale,
      color: fill.content === 'none' ? null : fill.backgroundColor, targetColor: getComputedStyle(el, '::after').backgroundColor };
  });
  for (const zoom of [1, .16, .26, .4, 2]) {
    await camera(zoom);
    await assertWireAtMark(wires[0].id, 'note', early);
    const metrics = await earlyMark.evaluate(measureRuler);
    assertHitTarget(metrics);
    const box = await earlyMark.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const hover = await feedback();
    await page.mouse.down();
    const pressed = await feedback();
    await page.mouse.up();
    assert.notEqual(pressed.color, hover.color, 'A press has stronger feedback than a hover');
    for (const fill of [hover, pressed]) {
      assert.equal(fill.targetColor, 'rgba(0, 0, 0, 0)', 'The extra pointer area must stay transparent');
      assert.ok(fill.color && fill.color !== 'rgba(0, 0, 0, 0)');
      // The default rail has two canvas units of visible padding on each side.
      assert.ok(Math.abs(fill.width - (numberedTip - 10 + 4) * zoom) < .1 && Math.abs(fill.height - 12 * zoom) < .1,
        `Ruler feedback at ${zoom}×: ${JSON.stringify(fill)}`);
    }
    assert.deepEqual(await feedback(), hover, 'Release restores only the hover feedback');
    await page.mouse.move(750, 520);
    assert.equal(await earlyMark.getAttribute('aria-current'), 'true');
    assert.equal((await feedback()).color, null, 'Remembering a passage must not leave a filled rectangle');
    for (const [key, value] of Object.entries(baseline)) {
      assert.ok(Math.abs(metrics.geometry[key] - value * zoom) < .1,
        `Ruler ${key} at ${zoom * 100}%: expected ${value * zoom}, received ${metrics.geometry[key]}`);
    }
  }
  await camera(1);
  console.log('PASS transient ruler feedback, strokes and pointer targets at 16%, 26%, 40%, 100% and 200%');

  await card('file').locator('[data-pdf-mode="highlight"]').click();
  const textBox = await span.boundingBox();
  await page.mouse.move(textBox.x + 1, textBox.y + textBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(textBox.x + textBox.width - 1, textBox.y + textBox.height / 2, { steps: 15 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__store.getState().nodes.find(node => node.id === 'file')
    .data.attachments[0].pdfAnnotations?.some(annotation => annotation.text.includes('PDF passage')));
  const pdfMark = marks('file').first();
  const pdfHandle = await pdfMark.getAttribute('data-overview-ruler-mark');
  const beforeDrop = await graph();
  await drag(pdfMark, { x: 1070, y: 780 });
  const pdfWire = await waitForWire('file', pdfHandle);
  assert.ok(!(beforeDrop.ids.includes(pdfWire.target)));
  assert.equal((await graph()).ids.length, beforeDrop.ids.length + 1);
  assert.equal(await reader.count(), 0, 'Dragging to empty canvas must not navigate to the PDF');
  await assertWireAtMark(pdfWire.id, 'file', pdfHandle);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual((await graph()).ids, beforeDrop.ids);
  await page.evaluate(() => window.__store.getState().redo());
  await assertWireAtMark(pdfWire.id, 'file', pdfHandle);
  const continuation = page.locator(`[data-graph-edge="${pdfWire.id}"][data-edge-purpose="continue"] .react-flow__edge-path`);
  for (const zoom of [.16, 1]) {
    await camera(zoom);
    const wireWidth = await continuation.evaluate(path =>
      path.computedStyleMap().get('stroke-width').to('px').value * path.getScreenCTM().a);
    const tick = await pdfMark.boundingBox();
    assert.ok(Math.abs(tick.height - 1.56 * zoom) < .02 && tick.height >= wireWidth * .6 - .01,
      `PDF tick ${tick.height} px vs continuation edge ${wireWidth} px at ${zoom}×`);
  }
  console.log('PASS native PDF highlight extends to a new question in one undo step');

  const markPositionInCard = () => pdfMark.evaluate(mark => {
    const box = mark.closest('.react-flow__node').getBoundingClientRect();
    const tick = mark.getBoundingClientRect();
    return (tick.y + tick.height / 2 - box.y) / box.height;
  });
  const beforeScroll = await markPositionInCard();
  const pdfRange = await checkTrackRange('file', '.pdf-page-viewport');
  const body = card('file').locator('.pdf-page-viewport');
  const scrolled = await body.evaluate(async element => {
    element.scrollTop = element.scrollHeight;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return element.scrollTop;
  });
  assert.ok(scrolled > 50);
  assert.deepEqual(await checkTrackRange('file', '.pdf-page-viewport'), pdfRange);
  assert.ok(Math.abs((await markPositionInCard()) - beforeScroll) < 0.005);
  await camera(0.78);
  await assertWireAtMark(pdfWire.id, 'file', pdfHandle);
  await checkTrackRange('file', '.pdf-page-viewport');
  await page.evaluate(async () => {
    const { getRulerAppearance, setRulerAppearance } = await import('/src/lib/overview-ruler-style.ts');
    const { rulerDesign } = await import('/src/lib/ruler-design.ts');
    setRulerAppearance({ design: { ...rulerDesign(getRulerAppearance()), trackContent: true } });
  });
  await card('file').locator('[data-ruler-composed]').waitFor();
  await checkTrackRange('file', '.pdf-page-viewport', { trackContent: true });
  await checkTrackRange('note', '[data-content-body]', { trackContent: true });
  await assertWireAtMark(pdfWire.id, 'file', pdfHandle);
  await assertWireAtMark(wires[0].id, 'note', early);
  console.log('PASS document scrolling and canvas zoom keep wires attached');

  await page.setViewportSize({ width: 680, height: 720 });
  const detailAndLighting = (detail, lighting, lang) => page.evaluate(async ({ detail, lighting, lang }) => {
    const { setNodeDetail } = await import('/src/lib/node-detail.ts');
    const { useAppearance } = await import('/src/lib/appearance.ts');
    const { useI18n } = await import('/src/i18n/index.ts');
    setNodeDetail(window.__store.getState().nodes.map(node => node.id), detail);
    useAppearance.getState().setLighting(lighting);
    useI18n.getState().setLang(lang);
    window.__ui.getState().setPanelOpen(false);
  }, { detail, lighting, lang });
  const linked = [[wires[0], 'note', early], [wires[1], 'note', late], [pdfWire, 'file', pdfHandle]];
  const beforeFold = await graph();
  const checkReduced = async level => {
    for (const id of ['note', 'file', 'target']) {
      await card(id).locator(`[data-node-overview-surface="${level}"]`).waitFor();
      assert.equal(await card(id).locator('.side-chat-rail, [data-flow-actions]').count(), 0);
    }
    for (const [wire, id, handle] of linked) await assertWireAtMark(wire.id, id, handle);
    assert.deepEqual((await graph()).edges, beforeFold.edges);
  };
  await detailAndLighting('summary', 'dark', 'en');
  await checkReduced('summary');
  await detailAndLighting('compact', 'dark', 'en');
  await camera(0.4);
  await checkReduced('compact');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  const compactFile = card('file').locator('[data-node-overview-surface="compact"]');
  assert.equal(await compactFile.locator('.pdf-page-viewport').count(), 0);
  await checkTrackRange('file', '.pdf-page-viewport', { requireScroll: false, trackContent: true });
  await chooseRuler('number-line');
  await card('file').locator('[data-overview-ruler]:not([data-ruler-composed])').waitFor();
  await checkTrackRange('file', '.pdf-page-viewport', { requireScroll: false });
  await compactFile.locator('[data-node-name]').click();
  assert.equal(await compactFile.evaluate(el => getComputedStyle(el).outlineStyle), 'solid',
    'Selecting a compact file outlines the card');
  assert.equal(await compactFile.locator('[data-overview-ruler-track]').evaluate(el => getComputedStyle(el).outlineStyle), 'none',
    'The overview ruler track stays unoutlined when its node is selected');
  const compactMark = mark('note', late);
  assert.match(await compactMark.getAttribute('aria-label'), /drag to connect/);
  const compactMetrics = await compactMark.evaluate(measureRuler);
  assertHitTarget(compactMetrics);
  console.log('Compact mark in screen pixels at 40%', compactMetrics);
  await page.evaluate(() => {
    const state = window.__ui.getState();
    state.toasts.forEach(toast => state.dismissToast(toast.id));
    window.__store.getState().setSelectedNodeIds([]);
  });
  await page.mouse.move(345, 640);
  await page.screenshot({ path: `${output}/overview-ruler-compact.png` });
  const beforeCompactDrop = await graph();
  await drag(compactMark, { x: 358, y: 535 });
  const newNode = await page.waitForFunction(ids => window.__store.getState().nodes.find(node => !ids.includes(node.id))?.id,
    beforeCompactDrop.ids);
  const compactWire = await waitForWire('note', late, await newNode.jsonValue());
  await newNode.dispose();
  await assertWireAtMark(compactWire.id, 'note', late);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual((await graph()).ids, beforeCompactDrop.ids);
  await page.setViewportSize({ width: 1780, height: 1120 });
  await page.evaluate(async () => {
    const { setNodeDetail } = await import('/src/lib/node-detail.ts');
    window.__ui.getState().setCanvasDetail('summary');
    setNodeDetail(['note', 'file', 'target']);
    setNodeDetail('note', 'full');
  });
  await card('file').locator('[data-node-overview-surface="summary"]').waitFor();
  await assertWireAtMark(wires[1].id, 'note', late);
  await assertWireAtMark(pdfWire.id, 'file', pdfHandle);
  await chooseRuler('number-line');
  assert.equal(await card('file').locator('[data-overview-ruler]').count(), 1);
  await page.evaluate(async () => {
    const { setNodeDetail } = await import('/src/lib/node-detail.ts');
    setNodeDetail('note');
    window.__ui.getState().setCanvasDetail('auto');
  });
  for (const [zoom, level] of [[1, 'full'], [.6, 'summary'], [.22, 'compact'], [.6, 'summary'], [1, 'full']]) {
    await camera(zoom);
    if (level === 'full') {
      for (const [wire, id, handle] of linked) await assertWireAtMark(wire.id, id, handle);
    } else await checkReduced(level);
  }
  await detailAndLighting('full', 'light', 'zh');
  assert.match(await mark('note', late).getAttribute('aria-label'), /拖动可连线/);
  await camera(1);
  await assertWireAtMark(wires[1].id, 'note', late);
  console.log('PASS locks, selection and automatic zoom preserve reference ticks and endpoints');

  await page.evaluate(async () => { await (await import('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await camera(1);
  for (const [wire, id, handle] of [[wires[0], 'note', early], [wires[1], 'note', late], [pdfWire, 'file', pdfHandle]]) {
    await assertWireAtMark(wire.id, id, handle);
  }
  console.log('PASS reopening the canvas restores highlight wires');

  // Hydrate the PDF bytes before undo captures the restored graph.
  await span.waitFor({ timeout: 45000 });
  await page.evaluate(id => window.__store.getState().removeHighlight('note', id), earlyHighlight);
  await mark('note', early).waitFor({ state: 'detached' });
  await page.waitForFunction(id => {
    const edge = window.__rf.getEdges().find(edge => edge.id === id);
    return edge?.sourceHandle?.startsWith('out-') && document.querySelector(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`);
  }, wires[0].id);
  await assertWireAtMark(wires[1].id, 'note', late);
  await page.evaluate(() => window.__store.getState().undo());
  await assertWireAtMark(wires[0].id, 'note', early);
  console.log('PASS removing a highlight preserves the edge and undo restores its original endpoint');
  await span.waitFor();
  await card('file').locator('[data-pdf-annotation]').first().waitFor();
  await page.screenshot({ path: `${output}/overview-ruler.png` });

  await page.evaluate(() => {
    const state = window.__store.getState();
    const question = '# 河岸记录\n\n共享背景。\n\n## 步行路程\n\n沿河一千米。\n\n## 路口等候\n\n等候时间为两分钟。\n\n# 市场记录\n\n市场周日休息。';
    const nodes = state.nodes.filter(node => ['note', 'target'].includes(node.id))
      .map(node => node.id === 'note' ? { ...node, data: { ...node.data, question,
        highlights: [{ id: 'waiting', text: '等候时间' }] } } : node);
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await camera(1);
  const chapter = card('note').locator('[data-ruler-kind="chapter"]').first();
  const section = card('note').locator('[data-ruler-kind="section"]').last();
  await section.waitFor();
  assert.equal(await marks('note').count(), 5);
  assert.equal(await card('note').locator('[data-overview-ruler-track]').count(), 1);
  for (const zoom of [.16, 1]) {
    await camera(zoom);
    for (const tick of await marks('note').all()) {
      const { geometry, kind, verticalOffset, centerReceivesPointer } = await tick.evaluate(measureRuler);
      const [length, thickness] = { chapter: [5.4, .56], section: [5.4, .72], highlight: [15, 1.56] }[kind];
      const height = thickness * zoom;
      assert.ok(Math.abs(geometry.height - height) < .02, `${kind} at ${zoom}×: expected ${height} px, received ${geometry.height}`);
      assert.ok(Math.abs(verticalOffset) < .1, `${kind} stays centered on its port at ${zoom}×`);
      assert.ok(Math.abs(geometry.start - (numberedTip - length) * zoom) < .1 && Math.abs(geometry.end - numberedTip * zoom) < .1,
        `${kind} tick ends in line with other marks at ${zoom}×`);
      if (zoom === 1) assert.ok(centerReceivesPointer, 'Each co-located range keeps its own pointer target');
    }
  }
  for (const [theme, colors] of [
    ['dark', ['rgb(134, 179, 255)', 'rgb(161, 175, 193)', 'rgb(217, 168, 62)']],
    ['light', ['rgb(55, 80, 117)', 'rgb(93, 107, 130)', 'rgb(132, 99, 0)']],
  ]) {
    await detailAndLighting('full', theme, 'zh');
    for (const paper of ['grid', 'plain']) {
      await page.evaluate(async paper => (await import('/src/lib/appearance.ts')).useAppearance.getState().setPaper(paper), paper);
      await page.waitForFunction(paper => document.querySelectorAll('.react-flow__background').length === (paper === 'grid' ? 2 : 1), paper);
      // Reduced motion still paints one transition frame when the track changes theme.
      await card('note').locator('[data-overview-ruler-track]').evaluate(track =>
        Promise.all(track.getAnimations().map(animation => animation.finished)));
      const palette = await marks('note').evaluateAll(measureRulerPalette);
      assert.deepEqual([palette.chapter.color, palette.section.color, palette.highlight.color], colors);
      for (const [kind, { contrast }] of Object.entries(palette)) {
        assert.ok(contrast.every(ratio => ratio >= (kind === 'chapter' ? 4.5 : 3)), `${theme} ${paper} ${kind} contrast on paper, texture and track: ${contrast}`);
      }
      console.log(`${theme} ${paper} minimum tick contrast`, Math.min(...Object.values(palette).flatMap(mark => mark.contrast)).toFixed(2),
        'chapter label', Math.min(...palette.chapter.contrast).toFixed(2));
    }
    const markdownBox = await card('note').boundingBox(), rulerBox = await chapter.boundingBox();
    await page.screenshot({ path: `${output}/ruler-kinds-${theme}.png`, clip: {
      x: markdownBox.x - 8, y: markdownBox.y - 8,
      width: rulerBox.x + rulerBox.width - markdownBox.x + 16, height: markdownBox.height + 16,
    } });
  }
  const tip = page.locator('.tdag-tooltip');
  for (const tick of [chapter, section]) {
    await tick.hover();
    await tip.waitFor();
    assert.equal(await tip.innerText(), await tick.getAttribute('aria-label'));
    const box = await tip.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.equal(await tip.count(), 0, 'Moving onto the hint immediately dismisses it');
  }
  await chapter.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await tip.waitFor();
  assert.equal(await tip.innerText(), await chapter.getAttribute('aria-label'));
  assert.ok(await chapter.evaluate(el => el.matches(':focus-visible') &&
    getComputedStyle(el, '::after').boxShadow !== 'none'), 'The current keyboard target remains visible');
  await chapter.hover();
  await page.mouse.move(50, 150);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await tip.count(), 0, 'Keyboard focus cannot pin a heading hint after pointer exit');
  assert.ok(await chapter.evaluate(el => el === document.activeElement), 'Dismissing the hint preserves focus');
  console.log('PASS chapter and section hints only track their own ruler marks');

  await page.evaluate(async () => (await import('/src/lib/overview-ruler-style.ts')).setRulerAppearance({
    style: 'single-gradient', design: { nodeGap: 0, numberSize: 5, chapterLength: 10, chapterWeight: 10,
      sectionLength: 10, sectionWeight: 10, highlightLength: 10, highlightWeight: 10, mapWidth: 10, mapWeight: 10, step: 2 },
  }));
  await card('note').locator('[data-ruler-composed]').waitFor();
  for (const tick of [chapter, section, card('note').locator('[data-ruler-kind="highlight"]')]) {
    const metrics = await tick.evaluate(measureRuler);
    assertHitTarget(metrics);
    assert.ok(metrics.geometry.height < .4 && metrics.geometry.width < 2, 'Small strokes keep independent hit areas');
  }
  const scopedText = id => page.evaluate(async id => {
    const { buildIncomingContext } = await import('/src/store/context-builder.ts');
    const { nodes, edges } = window.__store.getState();
    return buildIncomingContext(id, nodes, edges).messages.map(message => message.content).join('\n');
  }, id);
  await drag(section, destination);
  const sectionId = await section.getAttribute('data-overview-ruler-mark');
  const sectionWire = await waitForWire('note', sectionId, 'target');
  await assertWireAtMark(sectionWire.id, 'note', sectionId);
  const sectionContext = await scopedText('target');
  assert.match(sectionContext, /## 路口等候\s+等候时间为两分钟。/);
  assert.doesNotMatch(sectionContext, /沿河一千米|市场周日休息|共享背景/);
  const chapterId = await chapter.getAttribute('data-overview-ruler-mark');
  await drag(chapter, { x: 1100, y: 815 });
  const chapterWire = await waitForWire('note', chapterId);
  assert.notEqual(chapterWire.target, 'target');
  await assertWireAtMark(chapterWire.id, 'note', chapterId);
  const chapterContext = await scopedText(chapterWire.target);
  assert.match(chapterContext, /共享背景[\s\S]*沿河一千米[\s\S]*等候时间为两分钟/);
  assert.doesNotMatch(chapterContext, /市场周日休息/);
  console.log('PASS dragging a heading to a question or empty canvas supplies just its Markdown range');
  const labels = card('note').locator('.ruler-number');
  assert.deepEqual(await labels.allTextContents(), ['01', '02']);
  for (const [style, width] of [
    ['number', 6], ['dual-track', 4], ['dual-track', 6], ['dual-track', 9], ['single-gradient', 6],
    ['minimap', 6], ['marginalia', 6], ['number-line', 6],
  ]) {
    await chooseRuler(style, width);
    await assertWireAtMark(sectionWire.id, 'note', sectionId);
    await assertWireAtMark(chapterWire.id, 'note', chapterId);
    assert.equal(await page.locator(`[data-graph-edge="${chapterWire.id}"] .react-flow__edge-path`)
      .evaluate(path => getComputedStyle(path).strokeLinecap), 'butt');
    assert.deepEqual(await labels.allTextContents(), style.startsWith('number') || style === 'marginalia' || style === 'single-gradient' ? ['01', '02'] : []);
    if (style === 'number') {
      const dot = card('note').locator('[data-ruler-kind="highlight"]');
      assert.match(await dot.evaluate(el => getComputedStyle(el).backgroundImage), /radial-gradient/);
    }
    if (style === 'dual-track') {
      await checkTrackRange('note', '[data-content-body]', { requireScroll: false });
      const rails = await card('note').locator('[data-overview-ruler-track],[data-ruler-highlight-track]').evaluateAll(els =>
        els.map(el => {
          const rail = el.getBoundingClientRect(), card = el.parentElement.parentElement.getBoundingClientRect();
          return [rail.left - card.right, rail.width];
        }));
      assert.deepEqual(rails, [[11, width], [15 + width, width]]);
    }
  }
  console.log('PASS all six styles preserve chapter and section wires, numbers and inset rails at widths 4, 6 and 9');
  await checkWheelProjection(sectionWire.id, chapterWire.id, sectionId);

  await camera(1);
  await page.mouse.move(45, 45);
  await page.evaluate(() => {
    const note = window.__store.getState().nodes.find(node => node.id === 'note');
    const question = Array.from({ length: 45 }, (_, i) => '# 标题 ' + (i + 1) + '\n\n例文。').join('\n\n');
    const nodes = [{ ...note, data: { ...note.data, question, highlights: [] } }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await labels.nth(44).waitFor({ state: 'attached' });
  for (const style of ['single-gradient', 'number-line', 'number']) {
    await chooseRuler(style);
    assert.equal(await marks('note').count(), 45);
    const visible = await labels.evaluateAll(els => els.filter(el => getComputedStyle(el).visibility !== 'hidden')
      .map(el => el.getBoundingClientRect().top));
    assert.ok(visible.length > 1 && visible.length < 45 && visible.every((y, i) => !i || y - visible[i - 1] >= 13.9));
    const abbreviated = card('note').locator('[data-ruler-condensed]').first();
    await abbreviated.hover();
    await abbreviated.locator('.ruler-number').waitFor();
    await page.mouse.move(45, 45);
    await abbreviated.locator('.ruler-number').waitFor({ state: 'hidden' });
    await abbreviated.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await abbreviated.locator('.ruler-number').waitFor();
    await abbreviated.evaluate(el => el.blur());
  }
  console.log('PASS crowded chapter labels remain readable on hover and focus while retaining every port');
  await page.evaluate(() => {
    const response = '# 河岸记录\n\n' + '观测点记录了降雨结束后的路面水深。\n\n'.repeat(20) + '# 复查计划\n\n沿河一千米。';
    const nodes = [174, 480].map((height, i) => ({
      id: i ? 'split' : 'continuous', type: 'thought', position: { x: 100 + i * 620, y: 80 }, width: 480, height,
      data: { detailLevel: 'full', question: '哪些路段需要复查？', response, responses: [response],
        responseIndex: 0, tokenCount: 0, highlights: [], attachments: [] },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null });
  });
  for (const [id, selector] of [
    ['split', '[data-conversation-split]:not([data-continuous-reading]) [data-conversation-split-answer]'],
    ['continuous', '[data-conversation-split][data-continuous-reading]'],
  ]) {
    const pane = card(id).locator(selector);
    await pane.waitFor();
    await marks(id).first().waitFor();
    const range = await checkTrackRange(id, selector);
    await pane.evaluate(async el => {
      el.scrollTop = el.scrollHeight;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    assert.ok(await pane.evaluate(el => el.scrollTop > 0));
    assert.deepEqual(await checkTrackRange(id, selector), range);
  }
  console.log('PASS split and continuous conversation rulers stay aligned with their scrollports');
  await checkRulerSpacing(page, output);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  console.error({ graph: await graph().catch(() => null), errors, writes });
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await close();
}
