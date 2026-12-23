// Exercise saved text and PDF highlights through the real canvas and its SVG edges.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { documentBrowser } from './fixtures/original-file-browser.mjs';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = 'local-tests/overview-ruler';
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

function measureRuler(element) {
  const tick = element.getBoundingClientRect();
  const ruler = element.closest('[data-overview-ruler]');
  const node = ruler.parentElement.getBoundingClientRect();
  const track = ruler.querySelector('[data-overview-ruler-track]').getBoundingClientRect();
  const axis = track.left + track.width / 2;
  const x = tick.left + tick.width / 2, y = tick.top + tick.height / 2;
  const portY = track.top + track.height * parseFloat(element.style.top) / 100;
  const hits = (x, y) => element.contains(document.elementFromPoint(x, y));
  const offsets = Array.from({ length: 51 }, (_, i) => i - 25);
  return {
    kind: element.dataset.rulerKind,
    verticalOffset: y - portY,
    geometry: { width: tick.width, height: tick.height, trackWidth: track.width,
      axisOffset: axis - node.right, beforeAxis: axis - tick.left, afterAxis: tick.right - axis },
    centerReceivesPointer: hits(x, y),
    hitWidth: offsets.filter(dx => hits(x + dx, y)).length,
    hitHeight: offsets.filter(dy => hits(x, y + dy)).length,
  };
}

function assertHitTarget(metrics) {
  assert.ok(metrics.centerReceivesPointer, 'The colored stripe must receive its own pointer events');
  // Sampling whole screen pixels can change the count by one at either end.
  assert.ok(Math.abs(metrics.hitWidth - Math.max(16, metrics.geometry.width)) <= 1 && Math.abs(metrics.hitHeight - 14) <= 1,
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
  const initialMetrics = await earlyMark.evaluate(measureRuler);
  assertHitTarget(initialMetrics);
  const baseline = initialMetrics.geometry;
  assert.ok(Math.abs(baseline.width - 20) < .1 && Math.abs(baseline.height - 2.5) < .02,
    'The visible tick is 20 px long and as thick as a selected continuation edge at 100%');
  assert.ok(Math.abs(baseline.trackWidth - 2) < .1 && Math.abs(baseline.axisOffset - 18) < .1 &&
    Math.abs(baseline.beforeAxis - 10) < .1 && Math.abs(baseline.afterAxis - 10) < .1,
    'The stripe spans 10 units on each side of the track, centered 18 units outside the card: ' + JSON.stringify(baseline));
  for (const zoom of [.16, .4, 2]) {
    await camera(zoom);
    await assertWireAtMark(wires[0].id, 'note', early);
    const metrics = await earlyMark.evaluate(measureRuler);
    assertHitTarget(metrics);
    for (const [key, value] of Object.entries(baseline)) {
      const scale = key === 'height' ? Math.max(.32, zoom) : zoom;
      assert.ok(Math.abs(metrics.geometry[key] - value * scale) < .1,
        `Ruler ${key} at ${zoom * 100}%: expected ${value * scale}, received ${metrics.geometry[key]}`);
    }
  }
  await camera(1);
  console.log('PASS ruler lengths, stroke floor and pointer targets at 16%, 40%, 100% and 200%');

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
    assert.ok(tick.height >= wireWidth - .01, `PDF tick ${tick.height} px vs continuation edge ${wireWidth} px at ${zoom}×`);
  }
  console.log('PASS native PDF highlight extends to a new question in one undo step');

  const markPositionInCard = () => pdfMark.evaluate(mark => {
    const box = mark.closest('.react-flow__node').getBoundingClientRect();
    const tick = mark.getBoundingClientRect();
    return (tick.y + tick.height / 2 - box.y) / box.height;
  });
  const beforeScroll = await markPositionInCard();
  const body = card('file').locator('[data-content-body]').first();
  const scrolled = await body.evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop; });
  assert.ok(scrolled > 50);
  assert.ok(Math.abs((await markPositionInCard()) - beforeScroll) < 0.005);
  await camera(0.78);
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
  await detailAndLighting('compact', 'dark', 'en');
  await camera(0.4);
  await card('note').locator('[data-node-overview-surface="compact"]').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  for (const [wire, id, handle] of [[wires[0], 'note', early], [wires[1], 'note', late], [pdfWire, 'file', pdfHandle]]) {
    await assertWireAtMark(wire.id, id, handle);
  }
  const compactFile = card('file').locator('[data-node-overview-surface="compact"]');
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
  await detailAndLighting('full', 'light', 'zh');
  assert.match(await mark('note', late).getAttribute('aria-label'), /拖动可连线/);
  await camera(1);
  await assertWireAtMark(wires[1].id, 'note', late);
  console.log('PASS narrow dark canvas keeps compact highlight ports attached and draggable at 40% zoom');

  await page.evaluate(async () => { await (await import('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await camera(1);
  for (const [wire, id, handle] of [[wires[0], 'note', early], [wires[1], 'note', late], [pdfWire, 'file', pdfHandle]]) {
    await assertWireAtMark(wire.id, id, handle);
  }
  console.log('PASS reopening the canvas restores highlight wires');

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
      const height = kind === 'highlight' ? 2.5 * Math.max(.32, zoom) : zoom;
      assert.ok(Math.abs(geometry.height - height) < .02, `${kind} at ${zoom}×: expected ${height} px, received ${geometry.height}`);
      assert.ok(Math.abs(verticalOffset) < .1, `${kind} stays centered on its port at ${zoom}×`);
      for (const dimension of ['width', 'trackWidth', 'axisOffset', 'beforeAxis', 'afterAxis']) {
        assert.ok(Math.abs(geometry[dimension] - baseline[dimension] * zoom) < .1,
          `${kind} shares the right-hand track's ${dimension} at ${zoom}×`);
      }
      if (zoom === 1) assert.ok(centerReceivesPointer, 'Each co-located range keeps its own pointer target');
    }
  }
  for (const [theme, colors] of [
    ['dark', ['rgb(117, 165, 255)', 'rgb(161, 175, 193)', 'rgb(217, 168, 62)']],
    ['light', ['rgb(50, 103, 200)', 'rgb(93, 107, 130)', 'rgb(132, 99, 0)']],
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
        assert.ok(contrast.every(ratio => ratio >= 3), `${theme} ${paper} ${kind} contrast on paper, texture and track: ${contrast}`);
      }
      console.log(`${theme} ${paper} minimum tick contrast`, Math.min(...Object.values(palette).flatMap(mark => mark.contrast)).toFixed(2));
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
  await chapter.hover();
  await page.mouse.move(50, 150);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await tip.count(), 0, 'Keyboard focus cannot pin a heading hint after pointer exit');
  assert.ok(await chapter.evaluate(el => el === document.activeElement), 'Dismissing the hint preserves focus');
  console.log('PASS chapter and section hints only track their own ruler marks');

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

  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  console.error({ graph: await graph().catch(() => null), errors, writes });
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await close();
}
