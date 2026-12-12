// Real SDK, x2t, app, draft store and PDF.js. No network access other than
// the two test listeners. A browser test is not a clean Windows installation.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startEmbeddedOffice, digest } from '../runtime/embedded-office.mjs';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createEmbeddedFixture, assertEmbeddedFixture } from './fixtures/office-embedded-fixture.mjs';
import { alignOfficeCanvas, seedOfficeDocument, readCommittedOfficeDocument, inspectOfficeDocument } from './fixtures/office-document-fixture.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser');
const directory = path.resolve(process.env.OFFICE_ENGINE_DIR || 'node_modules/.cache/thoughtdag-office/engine');
const output = path.resolve('local-tests/office-embedded');
await mkdir(output, { recursive: true });
const fixture = await createEmbeddedFixture();
await assertEmbeddedFixture(fixture);
const dataRoot = await mkdtemp(path.join(output, 'sessions-'));
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_DOCX_ENGINE = 'auto';
process.env.VITE_API_BASE = '';
const unexpected = [], errors = [], timings = {};
let assets, host, app, browser, page, origin;
let commits = 0;
const measure = async (name, run) => {
  const start = performance.now();
  const result = await run();
  timings[name] = Math.round(performance.now() - start);
  console.log('PASS', name, timings[name], 'ms');
  return result;
};

async function startHost() {
  assets = await startEmbeddedOffice(directory, origin);
  host = createOnlyOfficeHost({ dataRoot, embeddedOrigin: assets.origin, fetchImpl: () => assert.fail('External transport') });
  await host.start();
  assert.equal(host.ingressAddress(), null);
  for (const item of ['catalog.json', 'server.mjs', 'api/office/health', '../package.json']) {
    assert.equal((await fetch(assets.origin + '/' + item)).status, 404);
  }
}

async function open(context, bytes) {
  page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url().includes('/api/office/') && response.status() >= 400) errors.push('Office HTTP ' + response.status());
  });
  if (process.env.OFFICE_UI_DEBUG) page.on('console', message => console.log(message.text().slice(0, 200)));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await seedOfficeDocument(page, bytes);
  const doc = page.locator('[data-office-document="office-file"]').first();
  await doc.waitFor();
  await alignOfficeCanvas(page);
  await measure('reading-' + commits + '-' + Object.keys(timings).length, async () => {
    const preview = doc.locator('[data-office-preview-revision="' + digest(bytes) + '"]');
    await preview.locator('.tdag-textlayer').first().waitFor();
    assert.equal(await preview.locator('[data-pdf-page]').count(), 2);
  });
  assert.equal(await page.locator('script[data-office-api]').count(), 0);
  await page.locator('[data-overview-ruler-mark][data-ruler-kind="chapter"]').first().waitFor();
  await measure('open-' + Object.keys(timings).length, async () => {
    await doc.locator('[data-office-open]').click();
    await page.locator('[data-office-ready="true"]').first().waitFor();
  });
  const frame = page.frameLocator('[data-office-frame="office-file"] > iframe').frameLocator('iframe').first();
  await frame.locator('#id_viewer').waitFor();
  return { doc, frame };
}

async function typeAtEnd(frame, value) {
  const canvas = frame.locator('#id_viewer');
  const area = await canvas.boundingBox();
  assert.ok(area);
  await page.mouse.click(area.x + area.width / 2, area.y + Math.min(200, area.height / 2));
  await page.keyboard.press('Control+End');
  await page.keyboard.type(value);
  await page.locator('[data-office-dirty="true"]').first().waitFor();
}

try {
  app = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-office-embedded',
    server: { hmr: false, watch: null, open: false },
    plugins: [{ name: 'embedded-test-host', enforce: 'pre', configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url.startsWith('/api/office/')) {
          if (req.url.endsWith('/ack')) commits++;
          return host.handle(req, res, next);
        }
        if (req.url.startsWith('/api/')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        if (req.url.startsWith('/__thoughtdag_')) return res.writeHead(404).end();
        next();
      });
    } }],
  });
  await app.listen();
  origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  await startHost();
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1120 }, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.origin === assets.origin) return route.continue();
    // The app menu independently polls the public star count. Block it and
    // fail on all other attempts, including any traffic from the editor.
    if (url.href === 'https://api.github.com/repos/chenxiachan/thoughtdag'
      && route.request().method() === 'GET' && route.request().frame().url() === origin + '/') return route.abort();
    unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  const first = await open(context, fixture);
  assert.equal(await first.doc.getAttribute('data-office-dirty'), 'false');
  const draftWritten = page.waitForResponse(r => r.url().endsWith('/draft') && r.status() === 200);
  await typeAtEnd(first.frame, ' test-draft');
  // Exercise Chromium's composition path. This cannot certify a physical
  // Windows IME, its candidate window, or every keyboard layout.
  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'bendi', selectionStart: 5, selectionEnd: 5 });
  await ime.send('Input.insertText', { text: '本地草稿' });
  await ime.detach();
  await page.locator('[data-office-hide]').click();
  const draft = await (await draftWritten).json();
  await first.doc.locator('[data-office-preview-revision="' + draft.draftRevision + '"] .tdag-textlayer').first().waitFor();
  assert.deepEqual(await readCommittedOfficeDocument(page), fixture);
  assert.equal(commits, 0);
  console.log('PASS hidden draft, no attachment write');
  const exportedPages = await page.evaluate(async source => {
    const { docxPagePictures } = await import('/src/lib/canvas-html-document-pages.ts');
    const bytes = Uint8Array.from(atob(source), char => char.charCodeAt(0));
    const html = await docxPagePictures({ id: 'export-test', name: 'test.docx' }, bytes);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    return parsed.querySelectorAll('[data-pdf-page] img[src^="data:image/"]').length;
  }, fixture.toString('base64'));
  assert.equal(exportedPages, 2);
  assert.equal(commits, 0);
  console.log('PASS canvas HTML export renders both saved pages without committing the draft');
  await page.close({ runBeforeUnload: false });
  await host.close();
  await assets.close();
  await startHost();
  const second = await open(context, fixture);
  assert.equal(await second.doc.getAttribute('data-office-dirty'), 'true');
  await typeAtEnd(second.frame, ' recovered');
  await measure('save', async () => {
    await page.locator('[data-office-save]:enabled').click();
    await page.locator('[data-office-dirty="false"][data-office-ready="true"]').first().waitFor();
  });
  const saved = await readCommittedOfficeDocument(page);
  await writeFile(path.join(output, 'saved.docx'), saved);
  await assertEmbeddedFixture(saved);
  assert.match((await inspectOfficeDocument(saved)).text.replace(/\s/g, ''), /test-draft本地草稿recovered/);
  assert.equal(commits, 1);
  await page.locator('[data-overview-ruler-mark][data-ruler-kind="chapter"]').first().click();
  await page.waitForFunction(() => [...(CSS.highlights?.get('ruler-destination') ?? [])]
    .some(range => range.toString().replace(/\s/g, '').includes('第一章实验记录')));
  await page.locator('[data-overview-ruler-mark][data-ruler-kind="highlight"]').first().click();
  await page.waitForFunction(() => [...(CSS.highlights?.get('ruler-destination') ?? [])]
    .some(range => range.toString().replace(/\s/g, '').includes('重点结论')));
  await page.screenshot({ path: path.join(output, 'reading.png') });
  const text = (await second.doc.locator('[data-page="2"] .tdag-textlayer').textContent()).replace(/\s/g, '');
  assert.match(text, /修订稿/);
  assert.doesNotMatch(text, /初稿/);
  console.log('PASS chapter and highlight navigation on real PDF projection');
  await page.close();
  const third = await open(context, saved);
  assert.equal(await third.doc.getAttribute('data-office-dirty'), 'false');
  await page.screenshot({ path: path.join(output, 'reopened.png') });
  let dropped = false;
  await page.route('**/api/office/sessions/*/draft', async route => {
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    dropped = true;
    await route.abort();
  }, { times: 1 });
  await typeAtEnd(third.frame, ' reopened');
  await page.keyboard.press('Control+s');
  await page.locator('[data-office-dirty="false"][data-office-ready="true"]').first().waitFor();
  const reopened = await readCommittedOfficeDocument(page);
  await assertEmbeddedFixture(reopened);
  assert.match((await inspectOfficeDocument(reopened)).text.replace(/\s/g, ''), /test-draft本地草稿recoveredreopened/);
  assert.equal(commits, 2);
  assert.equal(dropped, true);
  console.log('PASS recovered the exact durable revision after losing the write response');
  await typeAtEnd(third.frame, ' toolbar');
  await third.frame.locator('[data-layout-name="header-save"] button').click();
  await page.locator('[data-office-dirty="false"][data-office-ready="true"]').first().waitFor();
  const final = await readCommittedOfficeDocument(page);
  await assertEmbeddedFixture(final);
  assert.match((await inspectOfficeDocument(final)).text.replace(/\s/g, ''), /test-draft本地草稿recoveredreopenedtoolbar/);
  assert.equal(commits, 3);
  await writeFile(path.join(output, 'reopened.docx'), final);
  await page.route('**/api/office/sessions/*/draft', route => route.abort());
  await typeAtEnd(third.frame, ' local-copy');
  await third.frame.locator('#id_viewer').evaluate(canvas => canvas.ownerDocument.defaultView.dispatchEvent(
    new KeyboardEvent('keydown', { ctrlKey: true, code: 'KeyS' })));
  const exported = page.waitForEvent('download');
  await page.locator('[data-office-export]').first().click();
  const copy = await (await exported).path();
  const copyBytes = await readFile(copy);
  await assertEmbeddedFixture(copyBytes);
  assert.match((await inspectOfficeDocument(copyBytes)).text, /local-copy/);
  assert.equal(commits, 3);
  assert.deepEqual(await readCommittedOfficeDocument(page), final);
  console.log('PASS explicit local draft download without a working draft store');
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log('PASS restart, recovery, save, reopen, Ctrl+S, XML and offline transport');
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    console.error('Editor:', await page.locator('[data-office-document]').first().innerText({ timeout: 1000 }).catch(() => 'absent'));
  }
  console.error({ errors, unexpected });
  throw error;
} finally {
  await writeFile(path.join(output, 'timings.json'), JSON.stringify(timings, null, 2));
  await browser?.close();
  await host?.close();
  await assets?.close();
  await app?.close();
  await rm(dataRoot, { recursive: true, force: true });
}
