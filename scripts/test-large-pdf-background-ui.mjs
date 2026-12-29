// Exercise an actual large PDF import and canvas pan in an isolated Electron
// profile and private SQLite library. The PDF fixture contains no user data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { _electron, chromium } from 'playwright-core';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.ELECTRON_PATH ?? path.resolve('desktop/node_modules/electron/dist/electron.exe');
assert.ok(existsSync(executablePath), 'Set ELECTRON_PATH to the project Electron executable');
const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-large-pdf-background-'));
const previousMode = process.env.THOUGHTDAG_DISK_STORAGE;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
let server, electron, browser, context;
let releaseUpload;
const uploadGate = new Promise(resolve => { releaseUpload = resolve; });
try {
  const book = await PDFDocument.create();
  const font = await book.embedFont(StandardFonts.Helvetica);
  const pageCount = 120;
  for (let i = 1; i <= pageCount; i++) book.addPage().drawText(`Background page ${i}`, { x: 40, y: 600, font });
  const base = Buffer.from(await book.save({ useObjectStreams: false }));
  const tail = base.lastIndexOf('startxref');
  assert.ok(tail > 0);
  const bytes = 127341501;
  const fixture = path.join(root, 'large.pdf');
  const output = await open(fixture, 'wx');
  try {
    await output.writeFile(base.subarray(0, tail));
    const padding = Buffer.alloc(1024 * 1024, 32);
    for (let remaining = bytes - base.length; remaining > 0;) {
      const length = Math.min(remaining, padding.length);
      await output.writeFile(padding.subarray(0, length));
      remaining -= length;
    }
    await output.writeFile(base.subarray(tail));
  } finally { await output.close(); }

  const main = path.join(root, 'main.cjs');
  await writeFile(main, `
    const {app, BrowserWindow, ipcMain, session} = require('electron');
    const path = require('node:path');
    app.setPath('userData', path.join(process.env.TEST_ROOT, 'profile'));
    ipcMain.on('shell:get-startup-lighting', event => { event.returnValue = 'light'; });
    for (const [channel, value] of Object.entries({'shell:tray':{closeToTray:false}, 'navigation:pending':null,
      'shell:set-startup-lighting':null,
      'agents:available':[], 'agents:models':[], 'sessions:roots':[], 'sessions:list':[], 'why:status':{},
      'canvas:record-write':null, 'canvas:record-remove':null})) ipcMain.handle(channel, () => value);
    let win;
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((d,cb) => cb({cancel: !/^(http:\\/\\/127\\.0\\.0\\.1:|file:|data:|blob:|devtools:)/.test(d.url)}));
      win = new BrowserWindow({show:false, width:1500, height:950,
        webPreferences:{preload:process.env.TEST_PRELOAD, backgroundThrottling:false}});
      win.webContents.on('render-process-gone', (_e, d) => console.log('RENDER_GONE', JSON.stringify(d)));
      win.loadURL(process.env.TEST_URL);
    });
  `);

  const eventLoopDelays = [];
  let last = Date.now();
  let memory;
  const timer = setInterval(() => { const now = Date.now(); eventLoopDelays.push(now - last); last = now; }, 25);
  try {
    server = await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null }, plugins: [{
      name: 'isolated-large-pdf-storage', configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (!req.url?.startsWith('/api/')) return next();
          res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ models: [], providers: [] }));
        });
        const storage = createBrowserStorage({ dataRoot: path.join(root, 'data'), database: true });
        vite.middlewares.use((req, res, next) => {
          if (req.headers['x-thoughtdag-vault-put'] === '1') {
            // Keep the real upload pending until the interaction checks finish,
            // even when a fast disk completes a 127 MB write immediately.
            const end = res.end;
            res.end = function (...args) { void uploadGate.then(() => end.apply(res, args)); return res; };
          }
          return storage(req, res, next);
        });
      },
    }] });
    await server.listen();
    let page;
    if (process.env.PDF_TEST_BROWSER === '1') {
      const browserPath = process.env.CHROME_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
      browser = await chromium.launch({ executablePath: browserPath, headless: true });
      context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
      await context.addInitScript(() => { localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1'); });
      page = await context.newPage();
      await page.goto(server.resolvedUrls.local[0]);
    } else {
      electron = await _electron.launch({ executablePath, args: [main], env: { ...process.env, TEST_ROOT: root,
        TEST_PRELOAD: path.resolve('desktop/preload.js'), TEST_URL: server.resolvedUrls.local[0] }, timeout: 60000 });
      electron.process().stdout?.on('data', data => process.stdout.write(String(data)));
      page = await electron.firstWindow();
      // Electron owns beforeunload. Playwright's auto-accept can race the native close.
      page.on('dialog', dialog => { if (dialog.type() !== 'beforeunload') void dialog.dismiss(); });
    }
    const storagePaths = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/__thoughtdag_storage') return;
      const headers = request.headers();
      if (headers['x-thoughtdag-vault-put']) storagePaths.push('binary-put');
      if (headers['x-thoughtdag-vault-get']) storagePaths.push('binary-get');
      if (headers['x-thoughtdag-vault-ensure']) storagePaths.push('background-ensure');
    });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId, null, { timeout: 60000 });
    const order = await page.evaluate(async () => {
      const { queueLargePdf } = await import('/src/lib/large-pdf-jobs.ts');
      const events = [];
      const first = queueLargePdf(async () => { events.push('first-start'); await new Promise(resolve => setTimeout(resolve, 20)); events.push('first-end'); });
      const second = queueLargePdf(async () => { events.push('second'); throw new Error('expected'); }).catch(() => {});
      const third = queueLargePdf(async () => { events.push('third'); });
      await Promise.all([first, second, third]);
      return events;
    });
    assert.deepEqual(order, ['first-start', 'first-end', 'second', 'third'], 'large jobs stay in order after a failure');
    const info = await page.evaluate(async () => {
      const disk = await import('/src/lib/disk-storage.ts');
      const { buildContentNode } = await import('/src/lib/content.ts');
      const node = buildContentNode('file', { x: 30, y: 30 });
      const note = buildContentNode('markdown', { x: 30, y: 600 });
      window.__store.getState().setNodes([node, note]);
      window.__store.getState().setEdges([]);
      return { id: node.id, noteId: note.id, binary: disk.supportsVaultBinaryIO() };
    });
    assert.equal(info.binary, true);
    const input = page.locator(`.react-flow__node[data-id="${info.id}"] input[type="file"]`);
    await input.waitFor({ state: 'attached', timeout: 30000 });
    await page.locator(`.react-flow__node[data-id="${info.id}"]`).waitFor({ state: 'visible', timeout: 30000 });
    await page.evaluate(() => {
      window.__pdfTest = { frames: [], states: [], longTasks: [], done: false };
      new PerformanceObserver(list => {
        for (const item of list.getEntries()) window.__pdfTest.longTasks.push({ start: Math.round(item.startTime), duration: Math.round(item.duration) });
      }).observe({ type: 'longtask', buffered: false });
      let previous = performance.now();
      const frame = now => {
        if (window.__pdfTest.done) return;
        window.__pdfTest.frames.push(now - previous); previous = now; requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      new MutationObserver(() => {
        const el = document.querySelector('[data-pdf-import-progress]');
        if (el && window.__pdfTest.states.at(-1) !== el.textContent) window.__pdfTest.states.push(el.textContent);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    let peakKiB = 0;
    memory = setInterval(() => {
      electron?.evaluate(({ app }) => app.getAppMetrics().filter(p => p.type === 'Tab').map(p => p.memory.workingSetSize))
        .then(values => { peakKiB = Math.max(peakKiB, ...values); }).catch(() => {});
    }, 500);
    const start = Date.now();
    eventLoopDelays.length = 0;
    await input.setInputFiles(fixture);
    await page.waitForSelector('[data-pdf-import-progress]', { timeout: 30000 });
    if (process.env.PDF_TEST_REAL_SCREENSHOT) await page.screenshot({ path: process.env.PDF_TEST_REAL_SCREENSHOT });
    const panTimes = [];
    const panStart = await page.locator('.react-flow__viewport').getAttribute('style');
    for (let i = 0; i < 5; i++) {
      const before = Date.now();
      await page.mouse.move(800, 100);
      await page.mouse.down({ button: 'middle' });
      for (let j = 1; j <= 10; j++) await page.mouse.move(800 + j * 3, 100 + j * 2);
      await page.mouse.up({ button: 'middle' });
      panTimes.push(Date.now() - before);
    }
    assert.notEqual(await page.locator('.react-flow__viewport').getAttribute('style'), panStart, 'middle-button drags actually pan the canvas');
    await page.evaluate(() => window.__rf.setCenter(300, 700, { zoom: 1 }));
    const note = page.locator(`.react-flow__node[data-id="${info.noteId}"] textarea`);
    await note.waitFor({ state: 'visible', timeout: 30000 });
    const processingWhileTyping = await page.evaluate(id =>
      !(window.__store.getState().nodes.find(node => node.id === id)?.data.attachments?.length), info.id);
    const typingStart = Date.now();
    await note.click();
    await page.keyboard.type('canvas remains editable');
    const typingMs = Date.now() - typingStart;
    assert.equal(await note.inputValue(), 'canvas remains editable');
    assert.ok(processingWhileTyping, 'typing is exercised while the import is still active');
    releaseUpload();
    await page.evaluate(() => window.__rf.setCenter(300, 200, { zoom: 1 }));
    await page.waitForFunction(({ id, pageCount }) => {
      const a = window.__store.getState().nodes.find(n => n.id === id)?.data.attachments?.[0];
      return a?.contentInVault && !a.isExtracting && a.numPages === pageCount;
    }, { id: info.id, pageCount }, { timeout: 120000 });
    await page.waitForFunction(id => document.querySelector(`[data-document-card="${id}"]`),
      await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.attachments[0].id, info.id), { timeout: 30000 });
    const details = await page.evaluate(async id => {
      const attachment = window.__store.getState().nodes.find(n => n.id === id).data.attachments[0];
      const { readPdfPageBytes } = await import('/src/lib/pdf-document-cache.ts');
      const bytes = await readPdfPageBytes(attachment);
      const { openNodeFile } = await import('/src/lib/node-files.ts');
      const file = await openNodeFile(window.__projects.getState().activeId, id, attachment);
      window.__pdfTest.done = true;
      return { attachment: { size: attachment.size, text: attachment.extractedText, numPages: attachment.numPages },
        byteLength: bytes.length, header: String.fromCharCode(...bytes.slice(0, 5)),
        workingPath: file?.path, states: window.__pdfTest.states, frames: window.__pdfTest.frames, longTasks: window.__pdfTest.longTasks };
    }, info.id);
    clearInterval(memory);
    assert.equal(details.byteLength, bytes);
    assert.equal(details.header, '%PDF-');
    assert.equal(details.attachment.numPages, pageCount);
    for (const i of [1, 60, pageCount]) assert.ok(details.attachment.text.includes(`Background page ${i}`));
    assert.ok(details.states.length >= 2, 'progress reports real phases');
    assert.ok(storagePaths.includes('binary-put') && storagePaths.includes('binary-get') && storagePaths.includes('background-ensure'),
      `large files use binary transfer and background synchronization: ${storagePaths.join(', ')}`);
    const frames = details.frames.slice().sort((a, b) => a - b);
    const percentile = (values, p) => values[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
    const sourceHash = createHash('sha256');
    for await (const chunk of createReadStream(fixture)) sourceHash.update(chunk);
    assert.ok(details.workingPath);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(details.workingPath)) hash.update(chunk);
    assert.equal(hash.digest('hex'), sourceHash.digest('hex'), 'the working copy preserves every source byte');
    if (process.env.PDF_TEST_SCREENSHOT) {
      await page.evaluate(async id => {
        const progress = await import('/src/lib/pdf-import-progress.ts');
        progress.reportPdfImport(id, 'visual-check', 'large.pdf', { phase: 'extracting', done: 2, total: 3 });
      }, info.id);
      await page.screenshot({ path: process.env.PDF_TEST_SCREENSHOT });
    }
    console.log(JSON.stringify({ elapsedMs: Date.now() - start, ...(electron && { peakRendererMiB: Math.round(peakKiB / 1024) }),
      panMs: panTimes, frameP95Ms: Math.round(percentile(frames, .95)), frameMaxMs: Math.round(frames.at(-1) ?? 0),
      typingMs, serverTimerMaxMs: Math.max(...eventLoopDelays), longTasks: details.longTasks,
      states: details.states, extractedPages: details.attachment.numPages }, null, 2));
    console.log('PASS large PDF import, text extraction, binary reread and canvas pans');
  } finally { clearInterval(memory); clearInterval(timer); }
} finally {
  releaseUpload();
  await electron?.close().catch(() => {});
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close();
  if (previousMode === undefined) delete process.env.THOUGHTDAG_DISK_STORAGE;
  else process.env.THOUGHTDAG_DISK_STORAGE = previousMode;
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('thoughtdag-large-pdf-background-'));
  await rm(root, { recursive: true, force: true });
}
