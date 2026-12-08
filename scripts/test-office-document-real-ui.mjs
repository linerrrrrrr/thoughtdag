// Requires a real, separately running ONLYOFFICE DocumentServer. This file
// deliberately never substitutes a mock when that service is unavailable.
// The public read-only document API and the rendered page canvas locate an
// existing equation for real pointer input. All changes use the keyboard.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, inspectOfficeDocument, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';

const documentServer = process.env.ONLYOFFICE_TEST_URL;
assert.ok(documentServer, 'Set ONLYOFFICE_TEST_URL to a running real DocumentServer; use test-office-document-ui.mjs for the transport test.');
const secret = process.env.ONLYOFFICE_TEST_JWT_SECRET;
assert.ok(secret && secret.length >= 32, 'ONLYOFFICE_TEST_JWT_SECRET must match the real DocumentServer secret (at least 32 characters).');
const output = path.resolve(process.env.OFFICE_REAL_OUTPUT ?? 'local-tests/office-document-real/result.json');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
await mkdir(path.dirname(output), { recursive: true });
const dataRoot = await mkdtemp(path.join(path.dirname(output), 'draft-storage-'));
const report = { engine: 'real ONLYOFFICE DocumentServer', documentServer: new URL(documentServer).origin,
  checks: [], console: [], errors: [], phases: [] };
const phase = name => { report.phases.push(name); console.log(name); };
const check = message => { report.checks.push(message); console.log('PASS', message); };
const requests = [];
let app;
let control;
let browser;
let page;
const host = createOnlyOfficeHost({ dataRoot, saveTimeoutMs: 60000, env: {
  ONLYOFFICE_URL: documentServer,
  ONLYOFFICE_INTERNAL_URL: process.env.ONLYOFFICE_TEST_INTERNAL_URL || documentServer,
  ONLYOFFICE_CALLBACK_BASE_URL: process.env.ONLYOFFICE_TEST_CALLBACK_BASE_URL || 'http://host.docker.internal:3002',
  ONLYOFFICE_CALLBACK_HOST: process.env.ONLYOFFICE_TEST_CALLBACK_HOST || '0.0.0.0',
  ONLYOFFICE_CALLBACK_PORT: process.env.ONLYOFFICE_TEST_CALLBACK_PORT || '3002',
  ONLYOFFICE_JWT_SECRET: secret,
} });

// Production SDK builds rename private WordControl / ParaMath properties.
// Read the documented Office API instead; its string-exported methods are
// verified in ONLYOFFICE/sdkjs word/apiBuilder.js. No connector, selection,
// creation or editing API is called. HtmlPage.js identifies id_viewer as the
// document canvas; this independent fixture's first paragraph is its equation.
function nativeMathGeometry(requirements = {}) {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  if (typeof api?.GetDocument !== 'function') return null;
  let paragraphs;
  try { paragraphs = api.GetDocument()?.GetAllParagraphs?.(); }
  catch { return null; }
  if (!Array.isArray(paragraphs)) return null;
  const equations = [];
  for (const paragraph of paragraphs) {
    for (let index = 0; index < paragraph.GetElementsCount(); index++) {
      const element = paragraph.GetElement(index);
      if (element?.GetClassType?.() === 'math') equations.push({ text: element.GetText('unicode') });
    }
  }
  if (!equations.length || equations.length < (requirements.minimum ?? 1)
    || (requirements.contains && !equations.some(equation => equation.text.includes(requirements.contains)))) return null;
  if (requirements.geometry) {
    const canvas = document.getElementById('id_viewer');
    if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) return null;
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const dark = (x, y) => {
      const index = (y * canvas.width + x) * 4;
      return pixels[index + 3] > 200 && pixels[index] < 90 && pixels[index + 1] < 90 && pixels[index + 2] < 90;
    };
    let ink;
    let blankRows = 0;
    for (let y = 2; y < canvas.height - 2; y++) {
      let left = canvas.width, right = -1, count = 0;
      for (let x = 8; x < canvas.width - 8; x++) if (dark(x, y)) { left = Math.min(left, x); right = x; count++; }
      // Discard page borders and shadows; the first equation is a short ink
      // band, unlike a full-width page edge or the following body paragraph.
      if (count >= 3 && right - left < canvas.width * .45) {
        ink ??= { left, right, top: y, bottom: y };
        ink.left = Math.min(ink.left, left); ink.right = Math.max(ink.right, right); ink.bottom = y;
        blankRows = 0;
      } else if (ink && ++blankRows > 3) break;
    }
    if (!ink || ink.right <= ink.left || ink.bottom <= ink.top) return null;
    const x = ink.left + Math.min((ink.right - ink.left) * .12, 5);
    const y = (ink.top + ink.bottom) / 2;
    equations[0] = { ...equations[0], x: box.left + x * box.width / canvas.width,
      y: box.top + y * box.height / canvas.height, ink,
      canvas: { left: box.left, top: box.top, width: box.width, height: box.height, pixelsWide: canvas.width, pixelsHigh: canvas.height } };
  }
  return { equations, version: window.Asc?.editor?.asc_getVersion?.() || null,
    input: document.activeElement?.tagName, inputId: document.activeElement?.id,
    documentWidth: innerWidth, documentHeight: innerHeight };
}

function nativeCapabilities() {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  const editor = window.Asc?.editor || window.editor;
  return { url: location.href, readyState: document.readyState, hasEditor: !!editor,
    hasDocumentApi: typeof api?.GetDocument === 'function',
    publicApiNames: api ? Object.keys(api).filter(name => /GetDocument|GetParagraph|GetText/.test(name)) : [],
    editorNames: editor ? Object.keys(editor).slice(0, 60) : [],
    canvases: [...document.querySelectorAll('canvas')].map(canvas => ({ id: canvas.id, width: canvas.width, height: canvas.height })) };
}

try {
  phase('start-real-service-bridge');
  await host.start();
  assert.ok(host.ingressAddress(), 'The isolated file/callback ingress must start');
  control = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'content-type,x-thoughtdag-office,authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    void host.handle(req, res, () => res.writeHead(404).end());
  });
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
  const controlUrl = `http://127.0.0.1:${control.address().port}`;
  const health = await fetch(controlUrl + '/api/office/health', { headers: { 'x-thoughtdag-office': '1' } }).then(response => response.json());
  assert.deepEqual(health, { configured: true, available: true }, 'Real DocumentServer must pass its healthcheck');
  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  process.env.VITE_DOCX_ENGINE = 'onlyoffice';
  process.env.VITE_API_BASE = controlUrl;
  app = await createTestServer({ logLevel: 'error',
    server: { hmr: false, watch: null, open: false } });
  await app.listen();
  const origin = `http://127.0.0.1:${app.httpServer.address().port}`;
  const allowed = new Set([origin, controlUrl, new URL(documentServer).origin]);
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'en',
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'en');
  });
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === controlUrl && url.pathname.startsWith('/api/office/')) {
      if (request.method() === 'POST' && url.pathname === '/api/office/sessions') requests.push(request.postDataJSON());
      return route.continue();
    }
    if (url.origin === controlUrl && url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return allowed.has(url.origin) ? route.continue() : route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(90000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => {
    if (!['error', 'warning'].includes(message.type())) return;
    if (report.console.length >= 50) report.console.shift();
    report.console.push({ type: message.type(), text: message.text().slice(0, 1000) });
  });
  const original = await createOfficeDocumentFixture();
  await writeFile(path.join(path.dirname(output), 'original.docx'), original);
  phase('open-original-docx-in-product');
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await seedOfficeDocument(page, original);
  const getFrame = async () => {
    const editor = page.locator('[data-office-document="office-file"]').first();
    await editor.waitFor();
    await alignOfficeCanvas(page);
    const open = editor.locator('[data-office-open]');
    if (await open.count()) await open.click();
    await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'), undefined, { timeout: 120000 });
    const frameElement = await page.locator('[data-office-frame="office-file"] iframe').first().elementHandle();
    assert.ok(frameElement, 'The native editor must be embedded in the document surface');
    const frame = await frameElement.contentFrame();
    assert.ok(frame, 'The native editor browsing context must exist');
    (report.nativeCapabilities ??= []).push(await frame.evaluate(nativeCapabilities));
    await page.screenshot({ path: path.join(path.dirname(output), `native-ready-${report.nativeCapabilities.length}.png`) });
    await frame.waitForFunction(nativeMathGeometry, { geometry: true }, { timeout: 120000 });
    return { frame, frameElement };
  };
  const clickEquation = async (frameElement, geometry, clickCount = 1) => {
    const box = await frameElement.boundingBox(), point = geometry.equations[0];
    assert.ok(box && point && point.x > 0 && point.x < geometry.documentWidth
      && point.y > 0 && point.y < geometry.documentHeight, 'The native equation must be visible at the pointer target');
    // Native canvas coordinates are in the iframe's CSS viewport. The product
    // canvas and body can apply independent zoom/transform scales; map them to
    // the painted iframe before sending a real mouse event.
    const screenX = box.x + point.x * box.width / geometry.documentWidth;
    const screenY = box.y + point.y * box.height / geometry.documentHeight;
    (report.pointerTargets ??= []).push({ box, point, viewport: { width: geometry.documentWidth, height: geometry.documentHeight },
      screenX, screenY, clickCount });
    await page.mouse.click(screenX, screenY, { clickCount });
  };
  let { frame, frameElement } = await getFrame();
  let geometry = await frame.evaluate(nativeMathGeometry, { geometry: true });
  report.initialGeometry = geometry;
  assert.equal(geometry.equations.length, 1);
  assert.ok(geometry.equations[0].text?.includes('x=1'));
  assert.equal(await page.locator('[data-docx-equation-editor]').count(), 0);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  await page.screenshot({ path: path.join(path.dirname(output), 'original.png') });
  check('Real DocumentServer opens the original Office Math equation in the product document surface');

  phase('double-click-native-equation-and-type-shortcut');
  await clickEquation(frameElement, geometry, 2);
  await page.keyboard.type('\\alpha ', { delay: 75 });
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"]'));
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME');
  await frame.waitForFunction(nativeMathGeometry, { contains: 'α' });
  assert.deepEqual(await readCommittedOfficeDocument(page), original, 'Typing still belongs to the recoverable draft');
  await page.screenshot({ path: path.join(path.dirname(output), 'equation-edit.png') });
  check('A real double-click enters the original formula; keyboard Math AutoCorrect converts a shortcut while focus stays in the native iframe');

  const save = async () => {
    await page.locator('[data-office-save]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="false"][data-office-saving="false"]'), undefined, { timeout: 120000 });
    return readCommittedOfficeDocument(page);
  };
  phase('save-real-docx-roundtrip');
  const changed = await save();
  assert.notDeepEqual(changed, original);
  const inspected = await inspectOfficeDocument(changed);
  assert.equal(inspected.equations.length, 1);
  assert.ok(inspected.equations[0].includes('α'));
  assert.ok(!inspected.equations[0].includes('\\alpha'));
  assert.ok(inspected.text.includes('ORIGINAL document fixture.'));
  assert.ok(inspected.text.includes('Second paragraph.'));
  await writeFile(path.join(path.dirname(output), 'saved.docx'), changed);
  check('Signed force-save/callback and canonical publish return an editable OMML equation with the typed symbol and preserved ordinary text');

  phase('reopen-saved-document');
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  ({ frame, frameElement } = await getFrame());
  geometry = await frame.evaluate(nativeMathGeometry, { geometry: true });
  assert.equal(geometry.equations.length, 1);
  assert.ok(geometry.equations[0].text?.includes('α'));
  assert.equal(requests.at(-1).content, changed.toString('base64'));
  await page.screenshot({ path: path.join(path.dirname(output), 'reopened.png') });
  check('Reopening supplies the committed DOCX revision and the real native editor retains the edited equation');

  phase('insert-native-equation-shortcut');
  await clickEquation(frameElement, geometry);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Alt+Equal');
  await page.keyboard.type('\\beta ', { delay: 75 });
  await frame.waitForFunction(nativeMathGeometry, { minimum: 2, contains: 'β' });
  // Exercise the editor's own Save shortcut as well as the application button.
  // The application observes its signed callback; it must not need a second
  // click on an external formula or parameter form to commit that snapshot.
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="false"][data-office-saving="false"]'), undefined, { timeout: 120000 });
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME',
    'Native Ctrl+S must retain the document keyboard focus after committing');
  const secondSave = await readCommittedOfficeDocument(page);
  const secondInspected = await inspectOfficeDocument(secondSave);
  assert.ok(secondInspected.equations.length >= 2);
  assert.ok(secondInspected.equations.some(text => text.includes('α')));
  assert.ok(secondInspected.equations.some(text => text.includes('β')));
  await writeFile(path.join(path.dirname(output), 'inserted.docx'), secondSave);
  await page.screenshot({ path: path.join(path.dirname(output), 'inserted.png') });
  check('Native Alt+= inserts a second editable equation and native Ctrl+S commits its exact saved snapshot');

  phase('type-native-structures');
  for (const [text, minimumEquations] of [['x^2 ', 3], ['a/b ', 4]]) {
    // Keep the native keyboard focus through Save and the next equation.
    await page.keyboard.press('Control+End');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Alt+Equal');
    await page.keyboard.type(text, { delay: 90 });
    await frame.waitForFunction(nativeMathGeometry, { minimum: minimumEquations });
  }
  const structuresSave = await save();
  const structuresInspected = await inspectOfficeDocument(structuresSave);
  assert.ok(structuresInspected.structures.sSup >= 1, 'Typing x^2 followed by space must create an OMML superscript');
  assert.ok(structuresInspected.structures.f >= 1, 'Typing a/b followed by space must create an OMML fraction');
  assert.ok(structuresInspected.equations.length >= 4);
  await writeFile(path.join(path.dirname(output), 'structures.docx'), structuresSave);
  await page.screenshot({ path: path.join(path.dirname(output), 'structures.png') });
  check('Native typed superscript and fraction shortcuts save as structured OMML instead of literal shortcut text');
  report.finalMath = structuresInspected.equations;
  report.finalStructures = structuresInspected.structures;
  assert.deepEqual(report.errors, []);
  report.status = 'pass';
} catch (error) {
  report.status = 'failed';
  report.failure = error.stack;
  await page?.screenshot({ path: path.join(path.dirname(output), 'failure.png') }).catch(() => {});
  if (page) {
    report.frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(),
      capabilities: await frame.evaluate(nativeCapabilities).catch(() => null),
      body: (await frame.locator('body').innerText().catch(() => '')).slice(0, 3000) })));
  }
  throw error;
} finally {
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser?.close();
  await app?.close();
  if (control?.listening) {
    control.closeAllConnections();
    await new Promise(resolve => control.close(resolve));
  }
  await host.close();
  if (report.status === 'pass') await rm(dataRoot, { recursive: true, force: true });
  // On failure leave only the fixture's temporary service state alongside the
  // report so CI artifacts can explain callback/storage failures.
}
