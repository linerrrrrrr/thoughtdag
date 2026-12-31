// Real Desktop Editors, x2t, application client and durable session HTTP API.
// No installed application or server. The harness contains only host divs, so
// canvas/layout, installation and clean-machine coverage remain separate tests.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { startNativeOffice, nativeCatalogDigest } from '../runtime/native-office.mjs';
import { digest } from '../runtime/embedded-office.mjs';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createEmbeddedFixture, assertEmbeddedFixture } from './fixtures/office-embedded-fixture.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser');
const directory = path.resolve(process.env.NATIVE_OFFICE_DIR || '.office-runtime/native');
const output = path.resolve(process.env.OFFICE_NATIVE_TEST_OUTPUT || 'local-tests/office-native');
await mkdir(output, { recursive: true });
const dataRoot = await mkdtemp(path.join(output, 'sessions-'));
const report = { platform: process.platform, arch: process.arch, node: process.version, nativeCatalogDigest,
  files: {}, errors: [], external: [], timings: {} };
const timed = async (name, run) => {
  const start = performance.now();
  const result = await run();
  console.log('PASS', name, report.timings[name] = Math.round(performance.now() - start), 'ms');
  return result;
};
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
let app, assets, host, browser, page;

async function open(format, source, mode = 'edit') {
  await timed((mode === 'view' ? 'view-' : report.files[format] ? 'reopen-' : 'open-') + format, () => page.evaluate(async ({ format, content, mode }) => {
    const input = { name: '测试.' + format, content, mode, lang: 'zh-CN',
      scope: { projectId: 'native-test', nodeId: format, attachmentId: format } };
    const remote = await office.openOfficeDocument(input);
    if (!remote.native || !remote.embeddedOrigin) throw new Error('Native editor unavailable');
    const container = document.createElement('section');
    container.id = format;
    document.body.append(container);
    const mount = document.createElement('div');
    container.append(mount);
    const doc = window[format] = { remote, changes: 0, saves: 0, reads: [] };
    const { promise, resolve, reject } = Promise.withResolvers();
    const timer = setTimeout(() => reject(new Error('Open timed out')), 25000);
    doc.instance = await embedded.createEmbeddedEditor(mount, remote, {
      onDocumentReady: resolve,
      onError: event => { console.error(event.data); reject(event.data); },
      onDocumentStateChange() { doc.changes++; },
      onRequestSave() { doc.saves++; },
      onReadingSelection({ data }) { doc.reads.push(data.text); },
      onReadingEnd({ data }) { if (data) doc.reads.pop(); },
    });
    await promise.finally(() => clearTimeout(timer));
  }, { format, content: source.toString('base64'), mode }));
}

async function setTheme(lighting) {
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, lighting);
  for (const section of await page.locator('section > iframe').elementHandles()) {
    const editor = (await section.contentFrame()).childFrames()[0];
    await editor.locator('body.theme-type-' + lighting).waitFor({ timeout: 4000 });
    assert.equal(await editor.evaluate(() => window.uitheme.iscontentdark), false, 'Preserve the original document colors');
  }
}

async function capture(format, action) {
  const snapshot = await timed(action + '-' + format, () => page.evaluate(async format => {
    const { instance, remote } = window[format];
    const revision = await instance.flushDraft();
    const snap = await office.officeDocumentSnapshot(remote, false, revision);
    const status = await office.officeSessionStatus(remote);
    if (!status.hasDraft || status.baseRevision !== remote.baseRevision || status.draftRevision !== revision) {
      throw new Error('Draft did not remain separate from the source');
    }
    return snap;
  }, format));
  const buffer = Buffer.from(snapshot.content, 'base64');
  assert.equal(digest(buffer), snapshot.draftRevision);
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  const part = { docx: 'word/document.xml', xlsx: 'xl/sharedStrings.xml', pptx: 'ppt/slides/slide1.xml' }[format];
  const xml = await zip.file(part).async('string');
  await writeFile(path.join(output, action + '.' + format), buffer);
  return { buffer, xml, revision: snapshot.draftRevision };
}

try {
  app = await createTestServer({ configFile: false, logLevel: 'error', cacheDir: 'node_modules/.vite-office-native',
    optimizeDeps: { entries: ['src/lib/office-embedded.ts'] },
    server: { hmr: false, watch: null, open: false }, plugins: [{
      name: 'native-test-host', enforce: 'pre', configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url.startsWith('/api/office/')) return host.handle(req, res, next);
          if (req.url === '/native-harness') {
            res.writeHead(200, { 'content-type': 'text/html' });
            return res.end('<!doctype html><style>body{margin:0}iframe{width:1200px;height:900px;border:0}</style><body></body>');
          }
          next();
        });
      },
    }],
  });
  await app.listen();
  const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  assets = await startNativeOffice(directory, origin);
  host = createOnlyOfficeHost({ dataRoot, nativeOrigin: assets.origin, nativeConvert: assets.convert,
    fetchImpl: () => assert.fail('External transport') });
  await host.start();
  assert.equal(host.ingressAddress(), null);
  for (const file of ['catalog.json', 'converter/x2t.exe', 'api/office/health', '../package.json']) {
    assert.equal((await fetch(assets.origin + '/' + file)).status, 404);
  }
  const binary = Buffer.from('DOCY;').toString('base64');
  for (const name of ['../example.png', 'sample.exe', 'con.jpg', 'a:ads.png']) {
    await assert.rejects(assets.convert({ action: 'export', format: 'docx', binary, media: { [name]: binary } }),
      { code: 'invalid_native_media' });
  }
  await assert.rejects(assets.convert({ action: 'export', format: 'pptx', binary, media: {} }),
    { code: 'invalid_native_input' });
  browser = await chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  page = await browser.newPage({ viewport: { width: 1220, height: 920 }, serviceWorkers: 'block' });
  // An existing profile can remember both View panels as open. The SDK's
  // layout defaults alone do not cover this case.
  await page.addInitScript(() => {
    if (!location.pathname.endsWith('/documenteditor/main/index.html')) return;
    localStorage.setItem('de-hidden-leftmenu', '0');
    localStorage.setItem('de-hidden-rightmenu', '0');
  });
  page.on('pageerror', err => { report.errors.push(err.message); console.error(err.stack); });
  page.on('response', r => {
    if (process.env.OFFICE_UI_DEBUG && !r.ok()) console.log('HTTP', r.status(), r.url().slice(0, 180));
    if ((r.url().includes('/api/office/') || r.url().startsWith(assets.origin + '/')) && !r.ok()) {
      report.errors.push('HTTP ' + r.status() + ' ' + r.url().split('/').at(-1));
    }
  });
  if (process.env.OFFICE_UI_DEBUG) page.on('console', m => console.log(m.type(), m.text().slice(0, 220)));
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.origin === assets.origin) return route.continue();
    report.external.push(url.origin + url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/native-harness');
  await page.evaluate(async () => {
    window.office = await import('/src/lib/office-document-client.ts');
    window.embedded = await import('/src/lib/office-embedded.ts');
  });
  for (const format of ['docx', 'xlsx', 'pptx']) {
    const source = format === 'docx' ? await createEmbeddedFixture()
      : await readFile(path.join(directory, 'converter/empty/en-US/new.' + format));
    await setTheme('dark');
    await open(format, source);
    await page.locator('#' + format).scrollIntoViewIfNeeded();
    await page.waitForTimeout(360);
    assert.equal(await page.evaluate(f => window[f].changes, format), 0);
    const toolbar = page.frameLocator('#' + format + ' > iframe').frameLocator('iframe').first();
    await toolbar.locator('body.theme-type-dark').waitFor({ timeout: 4000 });
    await setTheme('light');
    assert.equal(await page.evaluate(f => window[f].changes, format), 0, 'Changing theme leaves the file clean');
    const ribbon = toolbar.locator('#toolbar .toolbar:not(.folded) .box-controls');
    assert.ok(await ribbon.isVisible(), format + ' editing ribbon starts expanded');
    assert.equal(await toolbar.locator('#left-menu:visible, #right-menu:visible').count(), 0, format + ' panels hidden by default');
    if (format === 'docx') {
      assert.deepEqual(await toolbar.locator('body').evaluate(() => ['left', 'right'].map(side =>
        localStorage.getItem('de-hidden-' + side + 'menu'))), ['0', '0'], 'Startup preserves existing View preferences');
      const picker = toolbar.locator('#slot-field-fontname');
      await picker.locator('button').first().click({ timeout: 3000 });
      await picker.locator('.font-item canvas').first().waitFor({ timeout: 3000 });
      const labels = await picker.locator('.font-item canvas').evaluateAll(rows =>
        new Set(rows.map(canvas => canvas.toDataURL())).size);
      assert.ok(labels > 3, 'Distinct font names are rendered in the ribbon');
      await page.screenshot({ path: path.join(output, 'font-picker.png') });
      await page.keyboard.press('Escape');
      report.fontPicker = true;
    }
    await timed('input-' + format, async () => {
      const box = await page.locator('#' + format).boundingBox();
      await page.mouse.click(box.x + 510, box.y + 345);
      await page.keyboard.press(format === 'xlsx' ? 'Control+Home' : 'Control+End');
      await page.keyboard.type('Native');
      if (format === 'docx') {
        const captured = await page.evaluate(() => {
          const release = window.embedded.captureEditorResizeEscape(() => {
            release();
            window.docx.resizeCancelled = true;
          });
          return typeof release === 'function';
        });
        assert.ok(captured, 'The active embedded editor can cancel a resize without moving focus');
        // A round trip on the same port lets the editor receive the start of the drag.
        await page.evaluate(() => window.docx.instance.getSelection());
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.docx.resizeCancelled, null, { timeout: 3500 });
      }
      await page.keyboard.type('Test');
      if (format === 'xlsx') {
        await page.keyboard.press('Enter');
        await page.keyboard.press('ArrowUp');
      } else {
        for (let i = 0; i < 'NativeTest'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
      }
      await page.waitForFunction(f => window[f].changes > 0, format, { timeout: 3500 });
    });
    const selected = await page.evaluate(f => window[f].instance.getSelection(), format);
    assert.match(selected.text, /nativetest/i);
    await setTheme('dark');
    await setTheme('light');
    await page.waitForTimeout(600);
    const readings = () => page.evaluate(f => window[f].reads, format);
    if (format === 'xlsx') assert.deepEqual(await readings(), [], 'A cell selection is not reading');
    else assert.deepEqual(await readings(), [selected.text.trim()], format + ' counts one extended text selection');
    assert.ok(await ribbon.isVisible(), format + ' editing ribbon stays open after typing');
    await page.screenshot({ path: path.join(output, format + '.png') });
    const first = await capture(format, 'draft');
    assert.match(first.xml, /nativetest/i);
    await page.evaluate(({ f, selected }) => window[f].instance.replaceSelection(selected, 'UpdatedText'), { f: format, selected });
    const updated = await capture(format, 'confirmed');
    assert.deepEqual(await readings(), [], 'A replacement cancels the corresponding read');
    assert.match(updated.xml, /updatedtext/i);
    assert.doesNotMatch(updated.xml, /nativetest/i);
    assert.equal(await page.evaluate(({ f, selected }) => window[f].instance.replaceSelection(selected, 'stale')
      .then(() => false, () => true), { f: format, selected }), true);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(250);
    const saved = await capture(format, 'undo');
    assert.match(saved.xml, /nativetest/i);
    assert.doesNotMatch(saved.xml, /updatedtext|stale/i);
    if (format === 'docx') await assertEmbeddedFixture(saved.buffer);
    await page.keyboard.press('Control+s');
    await page.waitForFunction(f => window[f].saves === 1, format, { timeout: 2000 });
    if (format === 'pptx') {
      const slide = page.frameLocator('#pptx > iframe').frameLocator('iframe').first();
      await slide.locator('#slot-status-btn-preview button').first().click({ timeout: 3000 });
      await slide.locator('#presentation-preview canvas').first().waitFor({ timeout: 4000 });
      await page.screenshot({ path: path.join(output, 'slideshow.png') });
      await page.keyboard.press('Escape');
      await slide.locator('#pe-preview').waitFor({ state: 'hidden', timeout: 3000 });
      report.slideshow = true;
    }
    report.files[format] = { source: digest(source), draft: first.revision, confirmed: updated.revision, saved: saved.revision };
  }
  assert.equal(await page.locator('section > iframe').count(), 3);
  for (const format of ['docx', 'xlsx', 'pptx']) {
    const pdf = await timed('preview-' + format, () => page.evaluate(async ({ f, revision }) => {
      const { remote, instance } = window[f];
      const bytes = await embedded.embeddedOfficePreview(remote, revision, AbortSignal.timeout(45000));
      await office.acknowledgeOfficeDocument(remote, revision, remote.baseRevision);
      const status = await office.officeSessionStatus(remote);
      if (status.hasDraft || status.baseRevision !== revision) throw new Error('Incorrect acknowledgement');
      await office.closeOfficeDocument(remote, status, false);
      instance.destroyEditor();
      document.getElementById(f).remove();
      return Array.from(bytes);
    }, { f: format, revision: report.files[format].saved }));
    assert.equal(Buffer.from(pdf).toString('ascii', 0, 5), '%PDF-');
    await writeFile(path.join(output, format + '.pdf'), Buffer.from(pdf));
    const saved = await readFile(path.join(output, 'undo.' + format));
    await open(format, saved, 'view');
    await setTheme('dark');
    await setTheme('light');
    assert.equal(await page.evaluate(f => window[f].changes, format), 0);
    await page.evaluate(f => {
      window[f].instance.destroyEditor();
      document.getElementById(f).remove();
    }, format);
    await open(format, saved);
    assert.equal(await page.evaluate(f => window[f].remote.recoveredDraft, format), false);
    if (format !== 'xlsx') {
      const pageNumber = format === 'docx' ? 2 : 1;
      await page.evaluate(async ({ f, page }) => window[f].instance.navigate({ page }), { f: format, page: pageNumber });
      await page.waitForFunction(async ({ f, page }) => (await window[f].instance.getSelection()).page === page,
        { f: format, page: pageNumber }, { timeout: 2000 });
      await assert.rejects(page.evaluate(f => window[f].instance.navigate({ page: 999 }), format), /selection-changed/);
    }
    if (format === 'pptx') {
      const host = page.locator('#pptx > iframe');
      const editor = (await (await host.elementHandle()).contentFrame()).childFrames()[0];
      const strip = editor.locator('#id_thumbnails');
      const checkStrip = async compact => editor.waitForFunction(small => {
        const area = document.getElementById('editor_sdk').getBoundingClientRect();
        const slides = document.getElementById('id_panel_thumbnails').getBoundingClientRect();
        const main = document.getElementById('id_viewer').getBoundingClientRect();
        return slides.width >= area.width - 2 && slides.y >= main.bottom - 1 && main.height > 80
          && slides.height >= 80 && slides.height < (small ? 100 : 125)
          && Math.abs(area.bottom - slides.bottom) < 2;
      }, compact, { timeout: 4000 });
      await checkStrip(false);
      await strip.click({ position: { x: 80, y: 56 } });
      await page.keyboard.press('Control+d');
      await editor.waitForFunction(() => window.Asc.editor.getCountPages() === 2 && window.Asc.editor.getCurrentPage() === 1);
      await strip.click({ position: { x: 80, y: 56 } });
      await editor.waitForFunction(() => window.Asc.editor.getCurrentPage() === 0);
      await page.keyboard.press('Control+z');
      await editor.waitForFunction(() => window.Asc.editor.getCountPages() === 1);
      await host.evaluate(el => { el.style.width = '380px'; el.style.height = '420px'; });
      await checkStrip(true);
      await host.evaluate(el => { el.style.height = '316px'; });
      await strip.waitFor({ state: 'hidden', timeout: 3000 });
      await host.evaluate(el => { el.style.removeProperty('width'); el.style.removeProperty('height'); });
      await checkStrip(false);
      console.log('PASS bottom slide thumbnails, live changes, undo and compact layout');
    }
    if (format === 'xlsx') {
      await page.locator('#xlsx').scrollIntoViewIfNeeded();
      const box = await page.locator('#xlsx').boundingBox();
      await page.mouse.click(box.x + 520, box.y + 420);
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.type('=SUM(2,3)');
      await page.waitForTimeout(200);
      const busy = await page.evaluate(() => window.xlsx.instance.flushDraft('reading').then(() => 'unexpected', err => err.code));
      assert.equal(busy, 'editor-busy');
      const formula = await capture('xlsx', 'formula');
      const file = await JSZip.loadAsync(formula.buffer);
      const sheet = await file.file('xl/worksheets/sheet1.xml').async('string');
      assert.match(sheet, /<f[^>]*>SUM\(2,3\)<\/f><v>5<\/v>/);
      const info = await page.evaluate(() => window.xlsx.instance.getSelection());
      assert.equal(info.text, '5');
      assert.equal(info.formula, '=SUM(2,3)');
      await page.evaluate(() => window.xlsx.instance.navigate({ sheet: 'Sheet1', range: 'A1:B1' }));
      const range = await page.evaluate(() => window.xlsx.instance.getSelection());
      assert.equal(range.range, 'A1:B1');
      assert.equal(range.text, 'NativeTest\t5');
      assert.equal(range.formula, 'NativeTest\t=SUM(2,3)');
      await assert.rejects(page.evaluate(() => window.xlsx.instance.navigate({ sheet: 'Missing', range: 'A1' })), /selection-changed/);
      await assert.rejects(page.evaluate(() => window.xlsx.instance.navigate({ sheet: 'Sheet1', range: 'ZZZ99' })), /selection-changed/);
      report.formula = { range: range.range, text: range.text, formula: range.formula };
    }
    // Opening a ribbon tab can itself notify a change in the slide editor.
    // Check the native View controls only after input and save assertions.
    const toolbar = page.frameLocator('#' + format + ' > iframe').frameLocator('iframe').first();
    if (format === 'docx') {
      assert.equal(await toolbar.locator('#left-menu:visible, #right-menu:visible').count(), 0, 'Reopened DOCX starts with both panels hidden');
    }
    await toolbar.locator('#view').click({ timeout: 3000 });
    for (const side of ['left', 'right']) {
      const panel = toolbar.locator('#' + side + '-menu');
      const toggle = toolbar.locator('#slot-chk-' + side + 'menu');
      await toggle.click({ timeout: 3000 });
      await panel.waitFor({ state: 'visible', timeout: 3000 });
      await toggle.click({ timeout: 3000 });
      await panel.waitFor({ state: 'hidden', timeout: 3000 });
    }
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  report.passed = true;
  console.log('PASS real native sessions, selection, draft, replacement, undo, save, PDF and reopen');
} finally {
  await page?.screenshot({ path: path.join(output, 'end.png') }).catch(() => {});
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await app?.close();
  await host?.close();
  await assets?.close();
  assert.equal(path.dirname(dataRoot), output);
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 });
}
