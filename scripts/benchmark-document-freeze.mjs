// Compare the same PDF/DOCX reference-reading workflow in isolated source checkouts.
// Compare warm and preview reading with all, only PDF, or only DOCX files frozen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import mammoth from 'mammoth';
import { createSuperdocFixture } from './fixtures/superdoc-fixture.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const { values } = parseArgs({ options: {
  project: { type: 'string', default: '.' }, mode: { type: 'string', default: 'warm' },
  runs: { type: 'string', default: '7' }, output: { type: 'string' },
} });
const { mode } = values;
const runs = Number(values.runs);
assert.ok(['warm', 'preview', 'frozen', 'frozen-pdf', 'frozen-docx'].includes(mode) && Number.isInteger(runs) && runs >= 1 && runs <= 12);
assert.ok(values.output && !existsSync(values.output), 'Provide a fresh report path');
const project = resolve(values.project);
const viewport = { width: 1680, height: 1040 };
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const home = { x: 20, y: 36, zoom: 0.85 };
const ids = ['docx-a', 'docx-b', 'pdf-a', 'pdf-b'];
const frozenIds = ids.filter(id => mode === 'frozen' || mode === 'frozen-' + id.split('-')[0]);
const docxFrozen = frozenIds.includes('docx-a');
const card = id => '[data-document-card="' + id + '"]';
const preview = id => card(id) + ' [data-docx-preview]';
const editor = id => card(id) + ' [data-superdoc-editor][data-superdoc-ready="true"]';
const toggle = id => '[data-document-freeze="' + id + '"]';
const quantile = (data, p) => [...data].sort((a, b) => a - b)[Math.ceil(p * data.length) - 1];

async function fixtures() {
  const graph = [];
  for (const [i, id] of ids.entries()) {
    const label = id.toUpperCase();
    const { buffer, image } = await createSuperdocFixture(label);
    let attachment;
    if (id.startsWith('docx')) {
      const documentHtml = (await mammoth.convertToHtml({ buffer })).value;
      const extractedText = (await mammoth.extractRawText({ buffer })).value;
      attachment = { id, name: id + '.docx', type: docxMime, content: buffer.toString('base64'),
        size: buffer.length, extractedText, documentHtml };
    } else {
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const figure = await pdf.embedPng(image);
      for (let n = 1; n <= 18; n++) {
        const page = pdf.addPage([612, 792]);
        page.drawImage(figure, { x: 40, y: 530, width: 260, height: 104 });
        for (let row = 0; row < 18; row++) page.drawText(label + ' page ' + n + ' line ' + row,
          { x: 40, y: row ? 480 - row * 21 : 722, size: row ? 11 : 24, font, color: rgb(.1, .15, .2) });
      }
      const bytes = Buffer.from(await pdf.save());
      attachment = { id, name: id + '.pdf', type: 'application/pdf', size: bytes.length,
        content: bytes.toString('base64'), numPages: 18, extractedText: label + ' reference text' };
    }
    graph.push({ id, type: 'thought', position: { x: 30 + i % 2 * 615, y: 50 + Math.floor(i / 2) * 555 },
      width: 555, height: 495, dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [],
        responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false,
        isEditing: false, isCollapsed: false, attachments: [attachment] } });
  }
  graph.push({ id: 'stream', type: 'thought', position: { x: 1280, y: 80 }, width: 420, height: 380, dragHandle: '.drag-handle',
    data: { question: 'Compare the two attached references.', response: 'Recording results', responses: ['Recording results'],
      responseIndex: 0, isLoading: true, isCollapsed: false, isEditing: false, isEditingResponse: false, tokenCount: 18,
      attachments: [], highlights: [], highlightMode: 'tag', roleMode: 'inherit' } });
  return graph;
}

// Sample the aggregate resident working set of renderer processes belonging to this isolated browser.
async function memorySampler(browser) {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  const pids = processInfo.filter(p => p.type.toLowerCase() === 'renderer').map(p => p.id);
  await session.detach();
  assert.ok(pids.length > 0);
  let samples = [], child, timer;
  if (process.platform === 'win32') {
    const command = '$ids=@(' + pids.join(',') + '); while ($true) { $t=(Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; [Console]::WriteLine($t); Start-Sleep -Milliseconds 200 }';
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let pending = '';
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) if (Number(line) > 0) samples.push(Number(line));
    });
  } else if (process.platform === 'linux') {
    timer = setInterval(async () => {
      const rss = await Promise.all(pids.map(async pid => {
        const status = await readFile('/proc/' + pid + '/status', 'utf8').catch(() => '');
        return Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024;
      }));
      samples.push(rss.reduce((sum, n) => sum + n, 0));
    }, 200);
  } else throw Error('Renderer RSS sampling is supported on Windows and Linux');
  return {
    drain() { const values = samples; samples = []; return values.map(bytes => bytes / 1048576); },
    close() { child?.kill(); clearInterval(timer); },
  };
}

async function phaseMetrics(page, cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const heapMiB = metrics.find(m => m.name === 'JSHeapUsedSize')?.value / 1048576;
  return page.evaluate(async heapMiB => {
    const cacheUrl = performance.getEntriesByType('resource').find(e => /\/src\/lib\/pdf-document-cache\.ts(?:\?|$)/.test(e.name))?.name;
    const cache = await import(cacheUrl);
    const resources = window.__store.getState().nodes.flatMap(n => (n.data.attachments ?? [])
      .filter(a => a.type === 'application/pdf').map(a => cache.peekPdfDocument(cache.pdfDocumentKey(window.__projects.getState().activeId, n.id, a.id), a)));
    const pages = resources.flatMap(r => [...(r?.pages.values() ?? [])]);
    return { heapMiB, nativeEditors: document.querySelectorAll('[data-superdoc-editor][data-superdoc-ready="true"]').length,
      domElements: document.getElementsByTagName('*').length, cachedPdfPages: pages.length,
      cachedPdfPixels: pages.reduce((n, p) => n + p.canvas.width * p.canvas.height, 0),
      paintedPdfPixels: [...document.querySelectorAll('[data-pdf-page] canvas')].reduce((n, c) => n + c.width * c.height, 0) };
  }, heapMiB);
}

async function prepareDocuments(page) {
  for (const id of ids.filter(id => id.startsWith('docx'))) {
    await page.locator(preview(id)).waitFor();
    if (mode !== 'preview') {
      await page.locator(preview(id)).click();
      await page.locator(editor(id)).waitFor();
      await page.locator('[data-docx-hide-tools]').click();
    }
  }
  for (const id of ids.filter(id => id.startsWith('pdf'))) {
    await page.locator(card(id) + ' [data-page="1"] .tdag-textlayer span').first().waitFor().catch(async error => {
      console.error('PDF fixture state', await page.evaluate(() => ({
        viewport: window.__rf.getViewport(),
        pdfs: [...document.querySelectorAll('[data-pdf-document]')].map(p => ({
          id: p.dataset.pdfDocument, size: p.getBoundingClientRect().toJSON(), pages: p.querySelectorAll('[data-pdf-page]').length,
          sample: p.innerText.slice(0, 600),
        })),
      })));
      throw error;
    });
  }
}

async function panRound(page, n) {
  const dest = 3 + n;
  await page.evaluate(({ dest }) => {
    for (const view of document.querySelectorAll('[data-pdf-document] [data-content-body]')) {
      const sheet = view.querySelector('[data-page="' + dest + '"]');
      view.scrollTop += sheet.getBoundingClientRect().top / 0.85 - view.getBoundingClientRect().top / 0.85;
    }
    window.__freezeFrames = [];
    document.addEventListener('pointerup', () => { window.__freezeRelease = performance.now(); }, { once: true, capture: true });
    let prev;
    const frame = t => {
      if (prev !== undefined) window.__freezeFrames.push(t - prev);
      prev = t;
      window.__freezeRaf = requestAnimationFrame(frame);
    };
    window.__freezeRaf = requestAnimationFrame(frame);
  }, { dest });
  const before = await page.evaluate(() => ({ view: window.__rf.getViewport(), stream: window.__freezeChunks }));
  const origin = await page.evaluate(() => {
    for (const y of [760, 820, 680, 950]) for (const x of [1450, 1380, 1500, 1250]) {
      if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
    }
    throw Error('No clear canvas drag target');
  });
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.down({ button: 'middle' });
  let middle, frames;
  try {
    await page.mouse.move(origin.x - 390, origin.y, { steps: 36 });
    middle = await page.evaluate(() => window.__rf.getViewport());
    await page.mouse.move(origin.x, origin.y, { steps: 36 });
  } finally {
    await page.mouse.up({ button: 'middle' });
    frames = await page.evaluate(() => {
      cancelAnimationFrame(window.__freezeRaf);
      return window.__freezeFrames;
    });
  }
  assert.ok(before.view.x - middle.x > 340, 'The middle-button route must actually pan the canvas: ' + JSON.stringify({ before, middle, origin }));
  const readableMs = await page.evaluate(async dest => {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      const sheets = [...document.querySelectorAll('[data-pdf-document] [data-page="' + dest + '"]')];
      if (sheets.length === 2 && sheets.every(s => {
        const canvas = s.querySelector('canvas');
        const text = s.querySelector('.tdag-textlayer span');
        if (!canvas || !text || !text.textContent.includes('page ' + dest)) return false;
        // The fixture has a blue/red/yellow figure. Verify actual paint, beyond a sized but empty canvas.
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const pixel = ctx.getImageData(Math.floor(canvas.width * .1), Math.floor(canvas.height * .25), 1, 1).data;
        return pixel[3] === 255 && Math.max(...pixel.slice(0, 3)) - Math.min(...pixel.slice(0, 3)) > 20;
      })) return performance.now() - window.__freezeRelease;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw Error('The target PDF page, painted picture or selectable text was missing');
  }, dest);
  const chunks = await page.evaluate(() => window.__freezeChunks) - before.stream;
  assert.ok(chunks >= 2 && frames.length >= 16 && Number.isFinite(readableMs), 'Streaming, reading and viewport frames must continue during the drag');
  return { panP95Ms: quantile(frames, .95), slowFrames: frames.filter(f => f > 33.5).length,
    frameCount: frames.length, releaseToPdfReadableMs: readableMs, chunks, dest };
}

// Verify actual native text input after restoring the last editing session.
async function reopen(page, last) {
  const start = performance.now();
  const id = 'docx-a';
  if (docxFrozen) {
    await page.locator(toggle(id)).click();
    await page.waitForFunction(id => document.querySelector('[data-document-freeze="' + id + '"]')?.getAttribute('aria-pressed') === 'false', id);
  }
  const pending = page.locator(preview(id));
  if (await pending.count()) await pending.click();
  await page.locator(editor(id)).waitFor();
  await page.locator('[data-superdoc-scroll="' + id + '"]').click({ position: { x: 120, y: 90 } });
  await page.locator('[data-superdoc-scroll="' + id + '"]').evaluate(e => {
    e.__docxSession.instance.focus({ preventScroll: true });
  });
  if (last) {
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('FREEZE-INPUT');
    await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="docx-a"]')?.__docxSession?.element.innerText.includes('FREEZE-INPUT'));
  } else {
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="docx-a"]')?.__docxSession?.status === 'ready');
  }
  const ms = performance.now() - start;
  if (!last && docxFrozen) {
    const closeStart = performance.now();
    await page.locator(toggle(id)).click();
    await page.waitForFunction(id => document.querySelector('[data-document-freeze="' + id + '"]')?.getAttribute('aria-pressed') === 'true', id);
    return { openMs: ms, freezeMs: performance.now() - closeStart };
  }
  return { openMs: ms };
}

const graph = await fixtures();
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ root: project, cacheDir: resolve(project, 'node_modules/.vite-document-freeze-' + (mode === 'frozen' ? 'candidate' : 'reference')),
  logLevel: 'error', server: { hmr: false, watch: null, open: false,
    fs: { allow: [project, realpathSync(resolve(project, 'node_modules'))] } } });
let browser, memory;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  await context.route('**/__thoughtdag_*', route => route.fulfill({ status: 404 }));
  await context.addInitScript(() => {
    performance.setResourceTimingBufferSize(5000);
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error('PAGE', error.message); });
  await page.goto(origin, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(nodes => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false);
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, graph);
  await page.waitForTimeout(850);
  await page.evaluate(home => window.__rf.setViewport(home, { duration: 0 }), home);
  await prepareDocuments(page);
  console.log('Ready:', mode);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  memory = await memorySampler(browser);
  await page.waitForTimeout(1400);
  const opened = { ...await phaseMetrics(page, cdp), rendererMiB: memory.drain() };
  if (frozenIds.length) {
    for (const id of frozenIds) {
      await page.locator(toggle(id)).click();
      await page.waitForFunction(id => document.querySelector('[data-document-freeze="' + id + '"]')?.getAttribute('aria-pressed') === 'true', id);
    }
    for (const id of frozenIds.filter(id => id.startsWith('docx'))) {
      const body = await page.locator(card(id)).innerText();
      assert.ok(body.includes(id.toUpperCase() + ' original document'), 'Frozen DOCX must retain readable text');
    }
  }
  for (const id of ids) {
    const control = page.locator(toggle(id));
    // Reference checkouts predating freeze have no toggle.
    if (frozenIds.length || await control.count()) {
      assert.equal(await control.getAttribute('aria-pressed'), String(frozenIds.includes(id)), id + ' freeze state');
    }
  }
  await page.evaluate(() => {
    window.__freezeChunks = 0;
    window.__freezeStream = setInterval(() => {
      const chunk = ++window.__freezeChunks;
      window.__store.setState(state => ({ nodes: state.nodes.map(n => {
        if (n.id !== 'stream') return n;
        const response = n.data.response + ' Result ' + chunk + (chunk % 6 === 0 ? '.\n\n' : ',');
        return { ...n, data: { ...n.data, response, responses: [response] } };
      }) }));
    }, 90);
  });
  await page.waitForTimeout(600);
  await panRound(page, 0);
  memory.drain();
  const readings = [];
  for (let n = 1; n <= runs; n++) {
    const result = await panRound(page, n);
    readings.push(result);
    console.log('Pan', n, JSON.stringify(result));
  }
  const reading = { ...await phaseMetrics(page, cdp), rendererMiB: memory.drain() };
  const expectedEditors = mode === 'preview' || docxFrozen ? 0 : 2;
  assert.equal(reading.nativeEditors, expectedEditors, 'The requested reference-reading mode must be active');
  assert.ok(reading.rendererMiB.length && reading.rendererMiB.every(value => value > 0), 'Missing renderer working-set samples');
  await page.evaluate(() => clearInterval(window.__freezeStream));
  const rapidToggleMs = [];
  if (docxFrozen) {
    const button = page.locator(toggle('docx-a'));
    for (let pair = 0; pair < 6; pair++) {
      const started = performance.now();
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      rapidToggleMs.push(performance.now() - started);
    }
  }
  const afterRapidToggle = { ...await phaseMetrics(page, cdp), rendererMiB: memory.drain() };
  if (docxFrozen) assert.equal(afterRapidToggle.nativeEditors, 0, 'Toggling without opening a document must return to lightweight reading');
  const cycles = [];
  for (let n = 0; n < 4; n++) {
    // The final typed word tests re-entry after the idle session has had time to retire.
    if (n === 3) await page.waitForTimeout(1000);
    cycles.push(await reopen(page, n === 3));
  }
  const toggling = { ...await phaseMetrics(page, cdp), rendererMiB: memory.drain() };
  assert.deepEqual(errors, []);
  const report = { project, mode, recordedAt: new Date().toISOString(), browser: browser.version(),
    platform: process.platform + ' ' + release(), cpu: cpus()[0].model, viewport, docs: ids, pdfPages: 18,
    readings, rapidToggleMs, cycles, opened, reading, afterRapidToggle, toggling, summary: {
      medianPanP95Ms: quantile(readings.map(r => r.panP95Ms), .5), medianPdfReadyMs: quantile(readings.map(r => r.releaseToPdfReadableMs), .5),
      peakReadingRendererMiB: Math.max(...reading.rendererMiB), medianReadingRendererMiB: quantile(reading.rendererMiB, .5),
      medianReopenMs: quantile(cycles.slice(0, -1).map(c => c.openMs), .5), finalInputMs: cycles.at(-1).openMs,
      peakToggleRendererMiB: Math.max(...toggling.rendererMiB),
    } };
  await mkdir(dirname(resolve(values.output)), { recursive: true });
  await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report.summary));
} finally {
  memory?.close();
  try { await browser?.close(); } finally { await server.close(); }
}
