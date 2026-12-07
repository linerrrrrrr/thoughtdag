import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const heading = 'Fidelity heading';
const marked = 'Yellow highlighted statement';
const tableHeading = 'Navy table heading';
const file = await Packer.toBuffer(new Document({ sections: [{ children: [
  new Paragraph({ children: [new TextRun({ text: heading, bold: true, size: 40 })] }),
  new Paragraph({ children: [new TextRun({ text: marked, bold: true, highlight: 'yellow' })] }),
  new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
    new TableRow({ children: [new TableCell({ shading: { fill: '203864' }, children: [
      new Paragraph({ children: [new TextRun({ text: tableHeading, bold: true, color: 'FFFFFF' })] }),
    ] })] }),
    new TableRow({ children: [new TableCell({ children: [new Paragraph('Table body remains visible.') ] })] }),
  ] }),
  ...Array.from({ length: 36 }, (_, index) => new Paragraph({ pageBreakBefore: true,
    children: [new TextRun({ text: `Long document page ${index + 2}. ` + 'Visible native content. '.repeat(20),
      highlight: index === 28 ? 'yellow' : undefined })] })),
] }] }));
const node = { id: 'fidelity-node', type: 'thought', position: { x: 100, y: 90 }, width: 880, height: 800,
  dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
    tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
    attachments: [{ id: 'fidelity-docx', name: 'Fidelity.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      content: file.toString('base64'), size: file.length }] } };

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ root, logLevel: 'error', server: { hmr: false, watch: null, open: false } });
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  const writes = [], errors = [];
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.url());
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(node => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
    window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, node);
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.locator('[data-docx-preview]').click();
  await page.locator('[data-superdoc-scroll="fidelity-docx"] .superdoc-text-run').first().waitFor({ timeout: 60000 });
  await page.waitForFunction(heading => document.querySelector('[data-superdoc-scroll="fidelity-docx"]')?.innerText.includes(heading), heading);
  await page.waitForTimeout(900);
  await mkdir('local-tests/docx-canvas-fidelity', { recursive: true });
  await page.screenshot({ path: 'local-tests/docx-canvas-fidelity/before.png' });
  await page.evaluate(() => {
    window.__fidelitySession = document.querySelector('[data-superdoc-scroll="fidelity-docx"]').__docxSession;
    window.__fidelityEngine = window.__fidelitySession.element;
  });
  const snapshot = () => page.evaluate(({ heading, marked, tableHeading }) => {
    const root = document.querySelector('[data-superdoc-scroll="fidelity-docx"]');
    if (!root) return null;
    const find = text => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.data.includes(text)) continue;
        const el = node.parentElement, style = getComputedStyle(el), rect = el.getBoundingClientRect();
        return { weight: style.fontWeight, size: style.fontSize, color: style.color,
          background: style.backgroundColor, visible: rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 };
      }
    };
    const backgrounds = [...root.querySelectorAll('*')].map(el => getComputedStyle(el).backgroundColor);
    return { heading: find(heading), marked: find(marked), tableHeading: find(tableHeading),
      yellow: backgrounds.includes('rgb(255, 255, 0)'), navy: backgrounds.includes('rgb(32, 56, 100)'),
      sameEngine: root === window.__fidelityEngine };
  }, { heading, marked, tableHeading });
  const before = await snapshot();
  console.log('Native fixture:', before);
  assert.ok(before?.heading?.visible && before.marked?.visible && before.tableHeading?.visible, 'The styled fixture must be visible.');
  assert.ok(Number(before.heading.weight) >= 600 && before.yellow && before.navy, 'The native fixture must actually show its authored styles.');

  const panStart = await page.evaluate(() => window.__rf.getViewport());
  await page.mouse.move(250, 850); await page.mouse.down({ button: 'middle' });
  try {
    await page.mouse.move(200, 850, { steps: 8 });
    const duringPan = await page.evaluate(() => window.__rf.getViewport());
    assert.ok(duringPan.x < panStart.x - 40, 'The fixture must actually pan the canvas.');
    assert.deepEqual(await snapshot(), before, 'A held canvas pan must retain the same styled native content.');
  } finally { await page.mouse.up({ button: 'middle' }); }
  assert.deepEqual(await snapshot(), before, 'Releasing a canvas pan must retain the same styled content.');
  await page.mouse.move(250, 850); await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, -32); } finally { await page.keyboard.up('Control'); }
  await page.waitForTimeout(700);
  const zoomed = await snapshot();
  assert.ok(zoomed?.sameEngine && zoomed.heading?.visible && zoomed.marked?.visible && zoomed.tableHeading?.visible && zoomed.yellow && zoomed.navy,
    'Zoom must retain the visible native styles: ' + JSON.stringify(zoomed));
  assert.equal(zoomed.heading.weight, before.heading.weight);
  assert.equal(zoomed.marked.background, before.marked.background);
  assert.equal(zoomed.tableHeading.color, before.tableHeading.color);
  await page.screenshot({ path: 'local-tests/docx-canvas-fidelity/after.png' });
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const light = await snapshot();
  assert.ok(light?.sameEngine && light.yellow && light.navy && light.heading?.visible && light.marked?.visible && light.tableHeading?.visible);

  // A long native document must still render a bounded window of pages.
  assert.equal(await page.evaluate(() => [...window.__fidelityEngine.querySelectorAll('.superdoc-text-run')]
    .some(run => run.textContent.includes('Long document page 30.'))), false);
  const jumpResult = await page.evaluate(async () => {
    const instance = window.__fidelitySession.instance;
    const found = await instance.activeEditor.doc.query.match({ select: { type: 'text', pattern: 'Long document page 30.' } });
    const block = found.items[0].blocks[0];
    const target = { kind: 'text', blockId: block.blockId, range: block.range };
    window.__fidelitySession.viewport.beginNavigation();
    return instance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
  });
  assert.ok(jumpResult.success, 'The native renderer must navigate to a windowed page.');
  await page.waitForFunction(() => [...window.__fidelityEngine.querySelectorAll('.superdoc-text-run')].some(run => run.textContent.includes('Long document page 30.')));
  await page.waitForFunction(heading => ![...window.__fidelityEngine.querySelectorAll('.superdoc-text-run')].some(run => run.textContent.includes(heading)), heading);
  assert.equal(await page.evaluate(() => [...window.__fidelityEngine.querySelectorAll('.superdoc-text-run')].some(run => run.textContent.includes('Long document page 36.'))), false);

  // The final position alone can pass even if an intervening frame shows a different page.
  await page.evaluate(async () => {
    const flow = window.__rf;
    const { x, y } = flow.getNode('fidelity-node').position;
    await flow.setViewport({ x: 240 - x, y: 100 - y, zoom: 1 }, { duration: 0 });
  });
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const session = window.__fidelitySession;
    const camera = session.owner.closest('.react-flow__viewport');
    const measure = () => {
      const frame = session.owner.querySelector('.docx-zoom-frame');
      const surface = frame ?? session.element;
      const view = surface.querySelector('.superdoc__sub-document');
      const run = [...view.querySelectorAll('.superdoc-text-run')].find(el => el.textContent.includes('Long document page 30.'));
      const line = run?.getBoundingClientRect(), box = view.getBoundingClientRect(), host = session.owner.getBoundingClientRect();
      const zoom = new DOMMatrix(getComputedStyle(camera).transform).a;
      const y = line && line.top + line.height / 2;
      const visible = line?.width > 0 && y > Math.max(box.top, host.top, 0) && y < Math.min(box.bottom, host.bottom, innerHeight);
      return { zoom, nativeZoom: session.instance.getZoom(), scrollTop: view.scrollTop, holdingPages: !!frame,
        highlight: run ? getComputedStyle(run).backgroundColor : null,
        localY: visible ? (y - box.top) / zoom : null };
    };
    window.__startReadingProbe = () => {
      const before = measure(), frames = [];
      let request = 0, timer = 0;
      // Sample after the app's frame callbacks have had their chance to write.
      const sample = () => { timer = setTimeout(() => { frames.push(measure()); request = requestAnimationFrame(sample); }, 0); };
      request = requestAnimationFrame(sample);
      window.__stopReadingProbe = () => { cancelAnimationFrame(request); clearTimeout(timer); return { before, frames }; };
    };
  });
  const wheel = async (count, delta) => {
    await page.mouse.move(620, 475);
    await page.keyboard.down('Control');
    try { for (let i = 0; i < count; i++) await page.mouse.wheel(0, delta); }
    finally { await page.keyboard.up('Control'); }
  };
  const animatedZoom = () => page.evaluate(() => {
    const node = window.__rf.getNode('fidelity-node');
    // Expose the handoff to the browser even when the native engine finishes
    // within a single frame on this machine.
    const instance = window.__fidelitySession.instance;
    const setZoom = instance.setZoom;
    instance.setZoom = function (value) {
      instance.setZoom = setZoom;
      setTimeout(() => setZoom.call(instance, value), 120);
    };
    return window.__rf.setViewport({ x: 200 - 1.2 * node.position.x, y: 80 - 1.2 * node.position.y, zoom: 1.2 }, { duration: 280 });
  });
  for (const [label, move] of [['wheel in', () => wheel(10, -22)], ['wheel out', () => wheel(18, 22)], ['animated zoom', animatedZoom]]) {
    await page.evaluate(() => window.__startReadingProbe());
    await move();
    await page.waitForTimeout(800);
    const { before, frames } = await page.evaluate(() => window.__stopReadingProbe());
    assert.ok(before.localY !== null, label + ': the reading line must start visible');
    assert.ok(new Set(frames.map(frame => frame.zoom)).size >= 3, label + ': the probe must observe multiple zoom steps');
    const error = frame => frame.localY === null ? Infinity : Math.abs(frame.localY - before.localY) * frame.zoom;
    const worst = frames.reduce((a, b) => error(a) > error(b) ? a : b);
    const last = frames.at(-1);
    const heldFrames = frames.filter(frame => frame.holdingPages).length;
    console.log('DOCX anchor by frame:', { label, samples: frames.length, heldFrames, maxShiftPx: error(worst) });
    if (error(worst) >= 2) console.error({ before, worst, last });
    assert.ok(error(worst) < 2, label + ': the same reading line must stay in place through all zoom and settling frames');
    assert.ok(frames.every(frame => frame.highlight === 'rgb(255, 255, 0)'), label + ': the painted line must retain its authored highlight');
    if (label === 'animated zoom') assert.ok(heldFrames > 0, 'The probe must observe the delayed native paint handoff');
    assert.ok(!last.holdingPages, label + ': the native editor must be ready when the gesture settles');
  }

  // Culling the entire card is allowed. Returning must restore the same warm
  // native view, including a draft and selection, instead of a text preview.
  await page.evaluate(async () => {
    const instance = window.__fidelitySession.instance;
    const found = await instance.activeEditor.doc.query.match({ select: { type: 'text', pattern: 'Long document page 30.' } });
    const block = found.items[0].blocks[0];
    const point = { kind: 'text', blockId: block.blockId, offset: block.range.start + 5 };
    await instance.ui.selection.applyAndWait({ kind: 'selection', start: point, end: point });
    instance.focus({ preventScroll: true, restoreSelection: true });
  });
  const home = await page.evaluate(() => window.__rf.getViewport());
  const leaveAndReturn = async selection => {
    await page.evaluate(() => window.__rf.setViewport({ x: -8000, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => !window.__fidelityEngine.isConnected);
    await page.evaluate(home => window.__rf.setViewport(home, { duration: 0 }), home);
    await page.waitForFunction(() => window.__fidelityEngine.isConnected);
    await page.waitForFunction(expected => JSON.stringify(window.__fidelitySession.instance.ui.selection.getSnapshot().selectionTarget) === JSON.stringify(expected), selection);
    assert.equal(await page.locator('[data-docx-preview]').count(), 0);
  };
  const cleanSelection = await page.evaluate(() => window.__fidelitySession.instance.ui.selection.getSnapshot().selectionTarget);
  await leaveAndReturn(cleanSelection);
  await page.evaluate(() => window.__fidelitySession.instance.focus({ preventScroll: true, restoreSelection: true }));
  await page.keyboard.type('UNSAVED-');
  await page.waitForFunction(() => window.__fidelitySession.dirty && window.__fidelityEngine.innerText.includes('UNSAVED-'));
  const selection = await page.evaluate(() => window.__fidelitySession.instance.ui.selection.getSnapshot().selectionTarget);
  await leaveAndReturn(selection);
  await page.waitForFunction(() => window.__fidelityEngine.isConnected && window.__fidelityEngine.innerText.includes('UNSAVED-'));
  assert.ok(await page.evaluate(() => window.__fidelitySession.dirty && window.__fidelitySession.instance && !window.__fidelitySession.suspended));
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'fidelity-node').data.attachments[0].editedDocxRevision), undefined,
    'Canvas motion and culling must not save the draft.');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log('PASS visible DOCX keeps its styles, windows long pages, and restores a draft and selection after culling');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
