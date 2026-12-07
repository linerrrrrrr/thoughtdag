// Isolated document fixtures exercise canvas panning at the viewport edge.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createSuperdocFixture } from './fixtures/superdoc-fixture.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5180';
const storageCheck = await fetch(new URL('/__thoughtdag_storage', appUrl), { headers: { 'x-thoughtdag-storage': '1' } });
if (storageCheck.headers.get('content-type')?.includes('application/json')) {
  const service = await storageCheck.json();
  assert.notEqual(service.service, 'thoughtdag-local-storage', 'Start the test server with THOUGHTDAG_DISK_STORAGE=0.');
}
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const errors = [], consoleErrors = [], writes = [];
let freezeDiagnostics;
await mkdir('local-tests/document-viewport', { recursive: true });
page.on('pageerror', error => errors.push(error.stack ?? error.message));
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_storage', route => route.fulfill({ status: 404, body: '' }));
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await context.addInitScript(() => {
  performance.setResourceTimingBufferSize(5000);
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

function pdfFixture() {
  const stream = 'BT /F1 18 Tf 42 720 Td (Viewport PDF fixture.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let raw = '%PDF-1.4\n'; const offsets = [];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(raw)); raw += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(raw);
  raw += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(raw).toString('base64');
}

const docx = await createSuperdocFixture('VIEWPORT');
const baseData = { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
  tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false };
const nodes = [
  { id: 'viewport-pdf', type: 'thought', position: { x: 100, y: 80 }, width: 570, height: 720, dragHandle: '.drag-handle',
    data: { ...baseData, attachments: [{ id: 'viewport-pdf-att', name: '边缘.pdf', type: 'application/pdf', content: pdfFixture(), size: 800 }] } },
  { id: 'far-note', type: 'thought', hidden: true, position: { x: 9000, y: 0 }, width: 480, height: 240,
    data: { ...baseData, stepKind: 'markdown', question: 'Distant note', attachments: [] } },
  { id: 'viewport-docx', type: 'thought', position: { x: 800, y: 80 }, width: 570, height: 720, dragHandle: '.drag-handle',
    data: { ...baseData, attachments: [{ id: 'viewport-docx-att', name: '边缘.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: docx.buffer.toString('base64'), size: docx.buffer.length }] } },
];

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated());
  await page.evaluate(async nodes => {
    const { docxReadingMetadata } = await import('/src/lib/document-highlights.ts');
    const attachment = nodes.find(node => node.id === 'viewport-docx').data.attachments[0];
    Object.assign(attachment, await docxReadingMetadata(attachment.content));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState(); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('full');
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  }, nodes);
  await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').first().waitFor();
  const wheel = await page.evaluate(async () => {
    const canvas = document.querySelector('.react-flow');
    const pane = canvas.querySelector('.react-flow__pane');
    const readingScale = () => canvas.style.getPropertyValue('--canvas-conversation-scale');
    const before = readingScale();
    const observed = [];
    for (let step = 0; step < 6; step++) {
      pane.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -16 }));
      observed.push(readingScale());
      await new Promise(requestAnimationFrame);
    }
    return { before, observed, zoom: window.__rf.getZoom() };
  });
  assert.ok(wheel.zoom > 1.1, 'Wheel input must move the camera throughout the gesture');
  assert.ok(wheel.observed.every(value => value === wheel.before), 'Continuous wheel zoom must reuse the current reading layout');
  await page.waitForFunction(zoom => {
    const scale = Number(document.querySelector('.react-flow').style.getPropertyValue('--canvas-conversation-scale'));
    return Math.abs(scale - 1 / zoom) < .0001;
  }, wheel.zoom);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await page.locator('[data-docx-preview]').click();
  await page.locator('[data-superdoc-editor="viewport-docx-att"][data-superdoc-ready="true"]').waitFor();
  // Saved paper dimensions can give the zoom state its final value before
  // the renderer has scaled the page. Check the actual page on first open.
  await page.waitForFunction(() => {
    const engine = document.querySelector('[data-superdoc-scroll="viewport-docx-att"]');
    const sheet = engine?.querySelector('.superdoc-page[data-v2-page-content="filled"]');
    if (!sheet) return false;
    const viewport = engine.parentElement.getBoundingClientRect();
    const paper = sheet.getBoundingClientRect();
    return paper.width > 0 && paper.left >= viewport.left - 1 && paper.right <= viewport.right + 1;
  }, null, { timeout: 5000 });
  await page.locator('[data-docx-hide-tools]').click();
  await page.waitForTimeout(900);
  await page.evaluate(async () => {
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    const cacheUrl = performance.getEntriesByType('resource').map(entry => entry.name)
      .find(name => /\/src\/lib\/pdf-document-cache\.ts(?:\?|$)/.test(name));
    if (!cacheUrl) throw new Error('The mounted PDF cache module URL is unavailable.');
    window.__pdfCache = await import(cacheUrl);
    const attachment = window.__store.getState().nodes.find(node => node.id === 'viewport-pdf').data.attachments[0];
    window.__pdfKey = window.__pdfCache.pdfDocumentKey(window.__projects.getState().activeId, 'viewport-pdf', attachment.id);
    window.__pdfAttachment = attachment;
    window.__pdfResource = window.__pdfCache.peekPdfDocument(window.__pdfKey, attachment);
    if (!window.__pdfResource) throw new Error(`No active PDF resource for ${window.__pdfKey}`);
    window.__pdfDocument = window.__pdfResource.document;
    window.__docxSession = document.querySelector('[data-superdoc-scroll="viewport-docx-att"]').__docxSession;
    window.__docxInstance = window.__docxSession.instance;
    const host = window.__docxSession.owner;
    const rect = host.getBoundingClientRect.bind(host);
    window.__hostRectReads = 0;
    host.getBoundingClientRect = () => { window.__hostRectReads++; return rect(); };
  });
  // Fix the reference at the requested zoom after its ResizeObserver has run.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const docxAnchor = await page.evaluate(async () => {
    const instance = window.__docxInstance;
    const matches = await instance.activeEditor.doc.query.match({ select: { type: 'text', pattern: 'Continuous reading paragraph 6.' } });
    const [block] = matches.items[0].blocks;
    const target = { kind: 'text', blockId: block.blockId, range: { start: block.range.start, end: block.range.start + 1 } };
    window.__docxSession.viewport.beginNavigation();
    await instance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
    return target;
  });
  const readingLine = () => page.evaluate(target => {
    const session = window.__docxSession;
    const port = session.element.querySelector('.superdoc__sub-document');
    const view = port.getBoundingClientRect();
    const rect = window.__docxInstance.ui.viewport.getRect({ target }).rect;
    return rect && { inset: (rect.top - view.top) / view.height, offset: rect.top - view.top, zoom: window.__rf.getZoom(),
      height: view.height, scrollTop: port.scrollTop, engine: session.instance.getZoom(), logical: session.viewport.getSnapshot(),
      paperWidth: session.instance.getViewportMetrics()?.documentWidth, width: getComputedStyle(session.owner).width };
  }, docxAnchor);
  await page.waitForFunction(target => window.__docxInstance.ui.viewport.getRect({ target }).found, docxAnchor);
  const initialLine = await readingLine();
  assert.ok(initialLine.inset > 0 && initialLine.inset < 1, JSON.stringify(initialLine));
  const retainCanvasDocx = async () => {
    const preview = page.locator('[data-superdoc-editor="viewport-docx-att"] [data-docx-preview]');
    assert.equal(await preview.count(), 0, 'A visible native document must not turn into a plain preview.');
    await page.locator('[data-superdoc-scroll="viewport-docx-att"] .superdoc-text-run').first().waitFor();
    assert.ok(await page.evaluate(() => window.__docxSession.instance === window.__docxInstance));
  };
  for (const zoom of [.8, 1.23, .93, 1]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 0, y: 0, zoom }, { duration: 0 }), zoom);
    await page.waitForTimeout(650);
    await retainCanvasDocx();
    await page.waitForTimeout(500);
    const line = await readingLine();
    const error = line ? line.offset - initialLine.offset * line.zoom / initialLine.zoom : Infinity;
    console.log('DOCX reading anchor at zoom', zoom, 'error (screen px)', error);
    if (Math.abs(error) >= 6) console.error({ initialLine, line });
    assert.ok(Math.abs(error) < 6, 'DOCX block ' + docxAnchor.blockId + ' moved ' + error + ' px');
  }
  const wheelLayouts = await page.evaluate(async () => {
    const instance = window.__docxInstance, pane = document.querySelector('.react-flow__pane');
    const setZoom = instance.setZoom;
    let writes = 0;
    instance.setZoom = function (...args) { writes++; return setZoom.apply(this, args); };
    try {
      for (let i = 0; i < 8; i++) {
        pane.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -14, bubbles: true, cancelable: true }));
        await new Promise(requestAnimationFrame);
      }
      const during = writes;
      await new Promise(resolve => setTimeout(resolve, 650));
      return { during, total: writes };
    } finally { instance.setZoom = setZoom; }
  });
  assert.equal(wheelLayouts.during, 0, 'A wheel gesture must keep the currently painted native pages.');
  assert.ok(wheelLayouts.total <= 3, 'The native view should reflow only after the gesture settles: ' + JSON.stringify(wheelLayouts));
  await retainCanvasDocx();
  await page.waitForTimeout(500);
  const wheelLine = await readingLine();
  assert.ok(Math.abs(wheelLine.offset - initialLine.offset * wheelLine.zoom / initialLine.zoom) < 6);
  const interrupted = await page.evaluate(async () => {
    const { viewport, instance, element } = window.__docxSession;
    const pending = viewport.beginNavigation();
    const port = element.querySelector('.superdoc__sub-document');
    const match = await instance.activeEditor.doc.query.match({ select: { type: 'text', pattern: 'Continuous reading paragraph 10.' } });
    const { blockId, range } = match.items[0].blocks[0];
    const target = { kind: 'text', blockId, range };
    port.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
    await instance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
    const y = () => instance.ui.viewport.getRect({ target }).rect?.top;
    const top = y();
    await new Promise(resolve => setTimeout(resolve, 700));
    return { aborted: pending.aborted, top, after: y() };
  });
  assert.ok(interrupted.aborted && Math.abs(interrupted.top - interrupted.after) < 6, 'Manual reading supersedes pending navigation: ' + JSON.stringify(interrupted));
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const nativeViewportReady = () => page.waitForFunction(() => {
    const { instance, element, owner, viewport } = window.__docxSession;
    const port = element.querySelector('.superdoc__sub-document');
    const bounds = owner.getBoundingClientRect();
    const scale = bounds.width / parseFloat(getComputedStyle(owner).width);
    return !document.querySelector('[data-reading-zoom-pending], .docx-zoom-frame')
      && Math.abs(viewport.getSnapshot().value * scale - instance.activeEditor.pageMetrics.getSnapshot().zoom.percent) < .01
      && Math.abs(bounds.height - port.getBoundingClientRect().height) < 1;
  });
  await nativeViewportReady();
  await page.evaluate(async target => {
    window.__docxSession.viewport.beginNavigation();
    await window.__docxInstance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, docxAnchor);
  const captureReading = () => page.evaluate(async () => {
    const anchor = await window.__docxSession.viewport.readingAnchor();
    return { target: anchor?.target.address, head: anchor?.target.passage?.head, offset: anchor?.target.passage?.offset, inset: anchor?.y };
  });
  const beforeDock = await captureReading();
  assert.ok(beforeDock.target, 'A visible native passage must be available before opening the reader');
  await page.evaluate(() => {
    window.__ui.getState().setReaderMode('dock');
    window.__ui.getState().setReaderWidth(420);
    window.__ui.getState().setReaderNodeId('viewport-docx', { attachmentId: 'viewport-docx-att' });
  });
  const dock = page.locator('[data-reader-docked]');
  await dock.locator('[data-superdoc-ready="true"] [data-superdoc-scroll]').waitFor();
  // The existing native surface is ready before its new dock geometry and
  // painted zoom commit. Finish that migration before starting another read.
  await nativeViewportReady();
  const atReadingLine = ({ target, inset }) => page.waitForFunction(({ target, inset }) => {
    const host = document.querySelector('[data-superdoc-scroll="viewport-docx-att"]');
    const session = host?.__docxSession;
    const box = host?.querySelector('.superdoc__sub-document')?.getBoundingClientRect();
    if (!box || !session?.instance) return false;
    const rect = session.instance.ui.viewport.getRect({ target }).rect;
    return rect && Math.abs(rect.top + rect.height / 2 - box.top - inset * box.height) < 12;
  }, { target, inset }, { timeout: 6000 });
  await atReadingLine(beforeDock);
  // Finish the simulated reading action in the dock before measuring a
  // separate freeze/thaw. Its body wraps differently from the canvas card.
  await page.evaluate(async target => {
    const { instance, viewport } = window.__docxSession;
    viewport.beginNavigation();
    await instance.ui.viewport.scrollIntoView({ target, block: 'center', behavior: 'instant' });
  }, docxAnchor);
  await atReadingLine({ target: docxAnchor, inset: .5 });
  const beforeFreeze = await captureReading();
  freezeDiagnostics = { beforeDock, beforeFreeze };
  assert.ok(beforeFreeze.target && beforeFreeze.head && Number.isInteger(beforeFreeze.offset), 'The native character must be locatable in the frozen reading copy');
  await dock.locator('[data-document-freeze]').click();
  await dock.locator('.docx-frozen-reading').getByText(beforeFreeze.head).first().waitFor();
  await dock.locator('[data-docx-preview][aria-busy="false"] .docx-frozen-reading').waitFor();
  const frozenMeasurement = await dock.locator('.docx-frozen-reading').evaluate((article, { head, inset, offset }) => {
    const port = article.parentElement;
    const view = port.getBoundingClientRect();
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const start = text.data.indexOf(head);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(text, start + offset); range.setEnd(text, start + offset + 1);
      const line = range.getBoundingClientRect();
      return { error: line.top + line.height / 2 - view.top - view.height * inset,
        line: line.toJSON(), view: view.toJSON(), scrollTop: port.scrollTop,
        scrollHeight: port.scrollHeight, clientHeight: port.clientHeight,
        busy: port.getAttribute('aria-busy'), text: text.data };
    }
  }, beforeFreeze);
  const frozenError = frozenMeasurement?.error;
  freezeDiagnostics.measurement = frozenMeasurement;
  assert.ok(Math.abs(frozenError) < 26, 'Frozen projection displaced the reading character by ' + frozenError + ' px');
  await dock.locator('[data-document-freeze]').click();
  await dock.locator('[data-superdoc-ready="true"] [data-superdoc-scroll]').waitFor();
  await atReadingLine(beforeFreeze);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await page.locator('.react-flow__node[data-id="viewport-docx"] [data-superdoc-scroll]').waitFor();
  await atReadingLine(beforeFreeze);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  const hideTools = page.locator('[data-docx-hide-tools]');
  if (await hideTools.count()) await hideTools.click();
  await page.evaluate(() => window.__ui.getState().setReaderMode('full'));
  console.log('PASS canvas gestures retain the native view and the same paragraph survives zoom, host and freeze transitions', wheelLayouts, frozenError);
  await page.waitForFunction(() => {
    const cached = window.__pdfResource.pages.get(1);
    return cached?.text?.hasText && cached.width === window.__pdfResource.widths.get('compact');
  });
  // This browser contains one PDF page. Observe the underlying PDF.js work
  // even if a remount creates another proxy or discards its result.
  const pdfWork = await page.evaluateHandle(async () => {
    const prototype = Object.getPrototypeOf(await window.__pdfDocument.getPage(1));
    const { render, getTextContent } = prototype;
    const calls = { render: 0, getTextContent: 0 };
    prototype.render = function (...args) {
      calls.render++;
      return render.apply(this, args);
    };
    prototype.getTextContent = function (...args) {
      calls.getTextContent++;
      return getTextContent.apply(this, args);
    };
    return { calls, atRelease: null, restore() {
      prototype.render = render;
      prototype.getTextContent = getTextContent;
    } };
  });
  await page.evaluate(() => { window.__pdfPageSnapshot = window.__pdfResource.pages.get(1); window.__originalSheet = document.querySelector('[data-pdf-document] canvas'); });
  const pdfBody = page.locator('.react-flow__node[data-id="viewport-pdf"] [data-content-body]');
  const pdfScroll = await pdfBody.evaluate(element => { element.scrollTop = 120; return element.scrollTop; });
  assert.ok(pdfScroll > 20, 'The PDF fixture must have a scrollable reading position.');
  await page.waitForTimeout(100);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__hostRectReads = 0; });
  for (let step = 0; step < 16; step++) {
    await page.evaluate(step => window.__rf.setViewport({ x: -step * 8, y: 0, zoom: 1 }, { duration: 0 }), step);
    await page.waitForTimeout(20);
  }
  await page.waitForTimeout(150);
  const reads = await page.evaluate(() => window.__hostRectReads);
  console.log('DOCX host geometry reads during translation:', reads);

  for (let step = 0; step < 8; step++) {
    await page.evaluate(step => window.__rf.setViewport({ x: step % 2 ? -660 : -680, y: 0, zoom: 1 }, { duration: 0 }), step);
    await page.waitForTimeout(80);
  }
  await page.evaluate(() => window.__rf.setViewport({ x: -650, y: 0, zoom: 1 }, { duration: 0 }));
  await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').first().waitFor();
  const pdfIdentity = await page.evaluate(() => {
    const resource = window.__pdfCache.peekPdfDocument(window.__pdfKey, window.__pdfAttachment);
    return { document: resource?.document === window.__pdfDocument, page: resource?.pages.get(1) === window.__pdfPageSnapshot,
      originalWidth: window.__pdfPageSnapshot?.width, restoredWidth: resource?.pages.get(1)?.width };
  });
  console.log('PDF identities after edge crossings:', pdfIdentity);
  assert.ok(pdfIdentity.document && pdfIdentity.page, 'Returning to the edge must reuse the parsed PDF and rendered page.');
  assert.deepEqual(await pdfWork.evaluate(probe => probe.calls), { render: 0, getTextContent: 0 },
    'Panning a retained warm page must not start PDF.js rendering or text extraction.');
  await page.waitForFunction(expected => Math.abs(document.querySelector('.react-flow__node[data-id="viewport-pdf"] [data-content-body]')?.scrollTop - expected) < 2, pdfScroll);
  assert.ok(reads <= 2, `A translation should not repeatedly remeasure the DOCX host (${reads} reads).`);
  assert.equal(await page.evaluate(() => window.__docxSession.instance === window.__docxInstance), true);

  assert.equal(await page.evaluate(() => document.querySelector('[data-pdf-document] canvas') === window.__originalSheet), true,
    'Nearby document cards keep the same painted canvas across viewport edges.');
  // Reveal a distant card to exercise culling without triggering the new-node camera animation.
  await page.evaluate(() => {
    const graph = window.__store.getState();
    graph.setNodes(graph.nodes.map(node => node.id === 'far-note' ? { ...node, hidden: false } : node));
  });
  for (const cached of [true, false]) {
    await page.evaluate(() => window.__rf.setViewport({ x: -900, y: 0, zoom: 1 }, { duration: 0 }));
    await page.locator('[data-pdf-document="viewport-pdf-att"]').waitFor({ state: 'detached' });
    if (!cached) await page.evaluate(() => window.__pdfResource.pages.clear());
    await page.mouse.move(600, 870); await page.mouse.down({ button: 'middle' });
    try {
      await page.mouse.move(1080, 870, { steps: 12 });
      await page.waitForFunction(() => {
        const sheet = document.querySelector('[data-pdf-document="viewport-pdf-att"] canvas');
        return sheet && sheet.width > 300;
      });
      await page.waitForTimeout(150);
      assert.equal(await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').count(), 0,
        'The bitmap is ready while a held pan defers selectable runs.');
      if (!cached) await page.evaluate(() => { window.__partial = window.__pdfResource.pages.get(1); });
      await page.mouse.move(600, 870, { steps: 8 });
      await page.locator('[data-pdf-document="viewport-pdf-att"]').waitFor({ state: 'detached' });
      await page.mouse.move(1080, 870, { steps: 8 });
      await page.waitForFunction(() => document.querySelector('[data-pdf-document="viewport-pdf-att"] canvas')?.width > 300);
      if (!cached) assert.equal(await page.evaluate(() => !!window.__partial && window.__partial === window.__pdfResource.pages.get(1)
        && !window.__partial.text), true, 'An unfinished page reuses its bitmap on the next crossing.');
      await pdfWork.evaluate(probe => {
        const layer = document.querySelector('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer');
        probe.atRelease = null;
        window.__textReadyAfterPan = null;
        document.addEventListener('pointerup', () => {
          probe.atRelease = { ...probe.calls };
          const released = performance.now();
          const observer = new MutationObserver(() => {
            if (!layer.querySelector('span')) return;
            observer.disconnect();
            window.__textReadyAfterPan = performance.now() - released;
          });
          observer.observe(layer, { childList: true });
        }, { once: true, capture: true });
      });
    } finally { await page.mouse.up({ button: 'middle' }); }
    await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').first().waitFor();
    await page.waitForFunction(() => Number.isFinite(window.__textReadyAfterPan));
    const { atRelease, calls } = await pdfWork.evaluate(probe => ({ atRelease: probe.atRelease, calls: probe.calls }));
    assert.deepEqual(atRelease, { render: cached ? 0 : 1, getTextContent: 0 },
      'A held pan must reuse the warm bitmap, render a missing bitmap once, and defer text extraction.');
    assert.deepEqual(calls, { render: cached ? 0 : 1, getTextContent: cached ? 0 : 1 },
      'Restoring selectable text must reuse warm content and extract a cold page exactly once.');
    console.log(cached ? 'Warm page' : 'Cold page', 'release to text (ms):', await page.evaluate(() => window.__textReadyAfterPan));
    if (cached) assert.equal(await page.evaluate(() => window.__pdfResource.pages.get(1) === window.__pdfPageSnapshot), true);
  }
  await pdfWork.evaluate(probe => probe.restore());
  await pdfWork.dispose();
  console.log('PASS warm and cold pages paint during a held pan and restore selection on release');

  const beforeDrag = await page.evaluate(() => window.__rf.getViewport());
  await page.mouse.move(600, 870); await page.mouse.down({ button: 'middle' });
  await page.mouse.move(400, 870, { steps: 20 }); await page.mouse.up({ button: 'middle' });
  const afterDrag = await page.evaluate(() => window.__rf.getViewport());
  assert.ok(afterDrag.x < beforeDrag.x - 150, 'A real middle-button drag must pan the canvas.');
  await page.mouse.move(400, 870); await page.mouse.down({ button: 'middle' });
  await page.mouse.move(600, 870, { steps: 20 }); await page.mouse.up({ button: 'middle' });
  await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').first().waitFor();
  assert.equal(await page.evaluate(() => window.__pdfCache.peekPdfDocument(window.__pdfKey, window.__pdfAttachment)?.document === window.__pdfDocument), true);

  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await retainCanvasDocx();
  await page.locator('[data-superdoc-scroll="viewport-docx-att"]').click({ position: { x: 180, y: 120 } });
  await page.evaluate(() => window.__docxSession.instance.focus({ preventScroll: true }));
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('EDGE-DRAFT ');
  await page.waitForFunction(() => window.__docxSession.dirty && window.__docxSession.element.innerText.includes('EDGE-DRAFT'));
  for (let step = 0; step < 6; step++) {
    await page.evaluate(step => window.__rf.setViewport({ x: step % 2 ? 680 : 720, y: 0, zoom: 1 }, { duration: 0 }), step);
    await page.waitForTimeout(100);
  }
  await page.locator('[data-superdoc-editor="viewport-docx-att"][data-superdoc-ready="true"]').waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 500, y: 0, zoom: 1 }, { duration: 0 }));
  await page.waitForFunction(() => window.__docxSession.element.innerText.includes('EDGE-DRAFT'), null, { timeout: 8000 });
  const draftState = await page.evaluate(() => ({ sameInstance: window.__docxSession.instance === window.__docxInstance,
    dirty: window.__docxSession.dirty, hasText: window.__docxSession.element.innerText.includes('EDGE-DRAFT'),
    connected: window.__docxSession.element.isConnected, hosts: window.__docxSession.hosts.size,
    current: document.querySelector('[data-superdoc-scroll="viewport-docx-att"]')?.__docxSession === window.__docxSession }));
  console.log('DOCX draft after edge crossings:', draftState);
  assert.ok(draftState.sameInstance && draftState.dirty && draftState.hasText && draftState.current,
    'DOCX draft and undo session survive edge crossings.');
  await page.screenshot({ path: 'local-tests/document-viewport/partially-visible.png' });

  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await pdfBody.evaluate(element => { element.scrollTop = 0; });
  await page.locator('[data-pdf-document="viewport-pdf-att"] [data-pdf-mode="highlight"]').click();
  const span = page.locator('[data-pdf-document="viewport-pdf-att"] [data-page="1"] .tdag-textlayer span').first();
  const box = await span.boundingBox(); assert.ok(box);
  await page.mouse.move(box.x + 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 12 }); await page.mouse.up();
  await page.waitForFunction(() => (window.__store.getState().nodes.find(node => node.id === 'viewport-pdf').data.attachments[0].pdfAnnotations ?? []).length === 1);
  console.log('PASS real canvas dragging, PDF scroll and highlighting, and the unsaved DOCX draft survive edge crossings');

  const limits = await page.evaluate(async () => {
    const entries = [];
    for (let index = 0; index < 5; index++) {
      const key = window.__pdfCache.pdfDocumentKey('cache-fixture', `node-${index}`, 'fixture');
      const resource = window.__pdfCache.acquirePdfDocument(key, window.__pdfAttachment);
      await resource.promise;
      window.__pdfCache.releasePdfDocument(resource);
      entries.push({ key, resource });
    }
    const last = entries.at(-1).resource;
    for (let index = 1; index <= 4; index++) {
      const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 1200;
      window.__pdfCache.cachePdfPage(last, index, { width: 600, pixelRatio: 2, scale: 1, ratio: 1,
        canvas, text: { hasText: true, layer: document.createElement('div') } });
    }
    return {
      oldestEvicted: !window.__pdfCache.peekPdfDocument(entries[0].key, window.__pdfAttachment),
      recentRetained: entries.slice(1).every(entry => window.__pdfCache.peekPdfDocument(entry.key, window.__pdfAttachment)),
      activeRetained: window.__pdfCache.peekPdfDocument(window.__pdfKey, window.__pdfAttachment)?.document === window.__pdfDocument,
      pagePixels: [...last.pages.values()].reduce((sum, page) => sum + page.canvas.width * page.canvas.height, 0),
      oldestPageEvicted: !last.pages.has(1),
    };
  });
  assert.ok(limits.oldestEvicted && limits.recentRetained && limits.activeRetained && limits.oldestPageEvicted && limits.pagePixels <= 4_000_000,
    `PDF cache must bound idle documents and page pixels without evicting an active document: ${JSON.stringify(limits)}`);
  console.log('PASS idle documents and cached page pixels are bounded');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log('PASS document views survive viewport-edge panning without unnecessary reload or geometry work');
} catch (error) {
  const snapshot = await page.evaluate(async () => {
    const session = window.__docxSession;
    const preview = document.querySelector('[data-reader-docked] [data-docx-preview]');
    const article = preview?.querySelector('.docx-frozen-reading');
    const { rememberedDocxAnchor } = await import('/src/lib/docx-session.ts');
    const geometry = element => element && { rect: element.getBoundingClientRect().toJSON(),
      scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight };
    return { remembered: session && rememberedDocxAnchor(session.key), viewport: window.__rf?.getViewport(),
      preview: geometry(preview), article: geometry(article), busy: preview?.getAttribute('aria-busy'),
      font: article && { family: getComputedStyle(article).fontFamily, size: getComputedStyle(article).fontSize,
        lineHeight: getComputedStyle(article).lineHeight },
      blocks: [...(article?.querySelectorAll('[data-docx-block]') ?? [])].map(block => ({
        index: block.getAttribute('data-docx-block'), source: block.getAttribute('data-md-base'),
        height: block.offsetHeight, top: block.getBoundingClientRect().top, text: block.textContent.slice(0, 100),
      })),
      spacers: [...(article?.querySelectorAll('.docx-preview-spacer') ?? [])].map(geometry),
    };
  }).catch(() => undefined);
  await writeFile('local-tests/document-viewport/failure.json', JSON.stringify({
    browser: browser.version(), error: String(error.stack ?? error), freezeDiagnostics, snapshot, errors, consoleErrors,
  }, null, 2));
  await page.screenshot({ path: 'local-tests/document-viewport/failure.png' }).catch(() => {});
  console.error('Browser errors:', errors);
  console.error('Console errors:', consoleErrors);
  console.error('Page text:', await page.locator('body').innerText().catch(() => '<unavailable>'));
  throw error;
} finally {
  await browser.close();
}
