import { serveOfficeFixture, editOfficeFixture } from './fixtures/office-ui-transport.mjs';
// Isolated document fixtures exercise canvas panning at the viewport edge.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';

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
await serveOfficeFixture(page);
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

const docx = await createDocxFixture('VIEWPORT');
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
  // The text scale changes after the zoom gesture ends. Measure pan reuse
  // only after the final page width is applied.
  await page.waitForFunction(() => Number(document.querySelector('.react-flow').style.getPropertyValue('--canvas-conversation-scale')) === 1);
  const card = page.locator('.react-flow__node[data-id="viewport-docx"]');
  await card.locator('[data-office-preview] .tdag-textlayer span').first().waitFor();
  const editor = await editOfficeFixture(page, card, 'EDGE-DRAFT');
  const frame = await page.locator('[data-office-frame="viewport-docx-att"] iframe').elementHandle();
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
  });
  await page.waitForFunction(() => {
    const cached = window.__pdfResource.pages.get(1);
    return cached?.text?.hasText && cached.width === window.__pdfResource.widths.get('compact');
  });
  // The document under test has one PDF page. Observe the underlying PDF.js work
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
  await page.evaluate(() => { window.__pdfPageSnapshot = window.__pdfResource.pages.get(1); window.__originalSheet = document.querySelector('[data-pdf-document="viewport-pdf-att"] canvas'); });
  const pdfBody = page.locator('.react-flow__node[data-id="viewport-pdf"] [data-content-body]');
  const pdfScroll = await pdfBody.evaluate(element => { element.scrollTop = 120; return element.scrollTop; });
  assert.ok(pdfScroll > 20, 'The PDF fixture must have a scrollable reading position.');
  await page.waitForTimeout(100);
  await page.waitForTimeout(300);
  for (let step = 0; step < 16; step++) {
    await page.evaluate(step => window.__rf.setViewport({ x: -step * 8, y: 0, zoom: 1 }, { duration: 0 }), step);
    await page.waitForTimeout(20);
  }
  await page.waitForTimeout(150);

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
  assert.ok(await frame.evaluate(el => el.isConnected), 'Panning retains the editor iframe');

  assert.equal(await page.evaluate(() => document.querySelector('[data-pdf-document="viewport-pdf-att"] canvas') === window.__originalSheet), true,
    'Nearby document cards keep the same painted canvas across viewport edges.');
  // Explicit hiding still controls mounting, independently of the camera.
  const setHidden = (id, hidden) => page.evaluate(({ id, hidden }) => {
    const graph = window.__store.getState();
    graph.setNodes(graph.nodes.map(node => node.id === id ? { ...node, hidden } : node));
  }, { id, hidden });
  const note = page.locator('.react-flow__node[data-id="far-note"]');
  assert.equal(await note.count(), 0);
  await setHidden('far-note', false);
  await note.locator('[data-content-body]').waitFor();
  assert.ok(await note.evaluate(el => el.getBoundingClientRect().left > innerWidth && el.textContent.includes('Distant note')));
  await page.evaluate(() => window.__rf.setViewport({ x: -8900, y: 0, zoom: 1 }, { duration: 0 }));
  await page.waitForFunction(() => {
    const box = document.querySelector('.react-flow__node[data-id="far-note"]')?.getBoundingClientRect();
    return box && box.left >= 0 && box.right < innerWidth;
  });
  assert.ok(await page.evaluate(() => window.__originalSheet.isConnected && window.__originalSheet.getBoundingClientRect().right < 0));
  assert.ok(await frame.evaluate(el => el.isConnected));
  assert.equal(await editor.inputValue(), 'EDGE-DRAFT');
  assert.ok(Math.abs(await pdfBody.evaluate(el => el.scrollTop) - pdfScroll) < 2);
  assert.deepEqual(await pdfWork.evaluate(probe => probe.calls), { render: 0, getTextContent: 0 });
  console.log('PASS distant Markdown loads before arrival and panning retains the PDF page and document draft');

  // Force a real remount during a held pan to exercise the warm and cold page queue.
  for (const cached of [true, false]) {
    await page.evaluate(() => window.__rf.setViewport({ x: -900, y: 0, zoom: 1 }, { duration: 0 }));
    await setHidden('viewport-pdf', true);
    await page.locator('[data-pdf-document="viewport-pdf-att"]').waitFor({ state: 'detached' });
    if (!cached) await page.evaluate(() => window.__pdfResource.pages.clear());
    await page.mouse.move(600, 870); await page.mouse.down({ button: 'middle' });
    try {
      await page.mouse.move(1080, 870, { steps: 12 });
      await setHidden('viewport-pdf', false);
      await page.waitForFunction(() => {
        const sheet = document.querySelector('[data-pdf-document="viewport-pdf-att"] canvas');
        return sheet && sheet.width > 300;
      });
      await page.waitForTimeout(150);
      assert.equal(await page.locator('[data-pdf-document="viewport-pdf-att"] .tdag-textlayer span').count(), 0,
        'The bitmap is ready while a held pan defers selectable runs.');
      if (!cached) await page.evaluate(() => { window.__partial = window.__pdfResource.pages.get(1); });
      await page.mouse.move(600, 870, { steps: 8 });
      await setHidden('viewport-pdf', true);
      await page.locator('[data-pdf-document="viewport-pdf-att"]').waitFor({ state: 'detached' });
      await page.mouse.move(1080, 870, { steps: 8 });
      await setHidden('viewport-pdf', false);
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
  for (let step = 0; step < 6; step++) {
    await page.evaluate(step => window.__rf.setViewport({ x: step % 2 ? 680 : 720, y: 0, zoom: 1 }, { duration: 0 }), step);
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => window.__rf.setViewport({ x: 500, y: 0, zoom: 1 }, { duration: 0 }));
  await card.locator('[data-office-dirty="true"]').waitFor();
  assert.equal(await editor.inputValue(), 'EDGE-DRAFT');
  assert.ok(await frame.evaluate(el => el.isConnected), 'The same editor retains unsaved input across edge crossings');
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
  const snapshot = await page.evaluate(() => ({ viewport: window.__rf?.getViewport(),
    editor: document.querySelector('[data-office-document]')?.dataset.officeReady })).catch(() => undefined);
  await writeFile('local-tests/document-viewport/failure.json', JSON.stringify({
    browser: browser.version(), error: String(error.stack ?? error), snapshot, errors, consoleErrors,
  }, null, 2));
  await page.screenshot({ path: 'local-tests/document-viewport/failure.png' }).catch(() => {});
  console.error('Browser errors:', errors);
  console.error('Console errors:', consoleErrors);
  console.error('Page text:', await page.locator('body').innerText().catch(() => '<unavailable>'));
  throw error;
} finally {
  await browser.close();
}
