import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Document, Packer, Paragraph } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { exerciseDocumentZoomPan } from './fixtures/document-zoom-pan.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const pdf = await PDFDocument.create();
for (let i = 1; i <= 180; i++) pdf.addPage().drawText('Canvas reading fixture, page ' + i, { x: 54, y: 680, size: 18 });
const pdfBuffer = Buffer.from(await pdf.save());
const paragraphs = Array.from({ length: 48 }, (_, i) => new Paragraph({
  pageBreakBefore: i > 0, text: 'Reading fixture page ' + (i + 1) + '. ' + 'Independent editable text. '.repeat(12),
}));
const docxBuffer = await Packer.toBuffer(new Document({ sections: [{ children: paragraphs }] }));
const nodes = [
  ['zoom-pdf', 'application/pdf', 'long.pdf', pdfBuffer, 100],
  ['zoom-docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'long.docx', docxBuffer, 760],
].map(([id, type, name, bytes, x]) => ({
  id, type: 'thought', position: { x, y: 75 }, width: 560, height: 595, dragHandle: '.drag-handle',
  data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
    highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
    attachments: [{ id, name, type, content: bytes.toString('base64'), size: bytes.length }] },
}));

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ root, logLevel: 'error', server: { hmr: false, watch: null, open: false } });
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1550, height: 1020 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return ['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(nodes => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false);
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, nodes);
  await page.locator('[data-pdf-document] .tdag-textlayer span').first().waitFor();
  await page.locator('[data-docx-preview]').getByText(/Reading fixture page 1/).first().waitFor();
  const results = [];
  for (const [label, zoom, deltaY] of [['below 100%', .91, -5], ['cross 100%', .95, -12], ['above 100%', 1.08, -10]]) {
    const result = await exerciseDocumentZoomPan(page, { label, deltaY, home: { x: 10, y: 10, zoom }, pageNumber: 1, pdfId: 'zoom-pdf', docxId: 'zoom-docx' });
    assert.equal(result.zoom > 1, label !== 'below 100%', label + ': unexpected final viewport');
    results.push({ label, initialZoom: zoom, finalZoom: result.zoom, p95Ms: result.p95, maxMs: result.max, selectableAfterReleaseMs: result.readyAfterReleaseMs });
  }
  console.table(results);
  assert.deepEqual(errors, []);
  console.log('PASS wheel-to-pan keeps long document layouts stable and restores a sharp, selectable PDF on release');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
