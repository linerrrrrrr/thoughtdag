// Requires a real, separately running ONLYOFFICE DocumentServer. This file
// deliberately never substitutes a mock when that service is unavailable.
// The SDK's read-only layout inspection locates canvas ink for a real pointer
// double-click; all document changes are made through browser keyboard input.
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

// DocumentServer paints equations into a canvas. Inspect only their layout to
// choose pointer coordinates; never call SDK editing or selection methods.
// Verified against ONLYOFFICE/sdkjs source: word/Editor/Math.js GetBounds()
// returns line/range arrays of {X,Y,W,H,Page}; GetText(false) returns Unicode
// math text. word/Drawing/DrawingDocument.js ConvertCoordsToCursor3(...,true)
// includes WordControl and main-container offsets, so its output is relative
// to the native iframe. These are test-only private helpers, not an application
// API dependency; the pinned engine CI must catch any changes to their shape.
function nativeMathGeometry() {
  const wc = window.Asc?.editor?.WordControl || window.editor?.WordControl;
  const logic = wc?.m_oLogicDocument, drawing = wc?.m_oDrawingDocument;
  if (!logic || !drawing) return null;
  const equations = [];
  for (const paragraph of logic.Content || []) {
    for (const element of paragraph.Content || []) {
      if (!element.Root || typeof element.GetBounds !== 'function') continue;
      const bounds = element.GetBounds()?.flat?.().find(bounds => bounds && bounds.W > .001 && bounds.H > .001);
      if (!bounds) continue;
      const x = bounds.X + Math.min(bounds.W * .12, 1), y = bounds.Y + bounds.H * .5;
      if (typeof drawing.ConvertCoordsToCursor3 !== 'function') throw new Error('Native test layout helper ConvertCoordsToCursor3 is unavailable');
      const point = drawing.ConvertCoordsToCursor3(x, y, bounds.Page, true);
      if (point.Error || !Number.isFinite(point.X) || !Number.isFinite(point.Y)) continue;
      equations.push({ x: point.X, y: point.Y, page: bounds.Page, width: bounds.W, height: bounds.H,
        text: typeof element.GetText === 'function' ? element.GetText(false) : null });
    }
  }
  return { equations, version: window.Asc?.editor?.asc_getVersion?.() || null,
    input: document.activeElement?.tagName, inputId: document.activeElement?.id,
    documentWidth: innerWidth, documentHeight: innerHeight };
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
    await frame.waitForFunction(nativeMathGeometry, undefined, { timeout: 120000 });
    await frame.waitForFunction(() => {
      const wc = window.Asc?.editor?.WordControl || window.editor?.WordControl;
      return (wc?.m_oLogicDocument?.Content || []).some(paragraph => (paragraph.Content || [])
        .some(element => element.Root && typeof element.GetBounds === 'function' && element.GetBounds()?.flat?.().some(b => b.W > .001)));
    });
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
  let geometry = await frame.evaluate(nativeMathGeometry);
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
  await frame.waitForFunction(() => {
    const wc = window.Asc?.editor?.WordControl || window.editor?.WordControl;
    return (wc?.m_oLogicDocument?.Content || []).some(paragraph => (paragraph.Content || [])
      .some(element => element.Root && typeof element.GetText === 'function' && element.GetText(false).includes('α')));
  });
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
  geometry = await frame.evaluate(nativeMathGeometry);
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
  await frame.waitForFunction(() => {
    const wc = window.Asc?.editor?.WordControl || window.editor?.WordControl;
    const maths = (wc?.m_oLogicDocument?.Content || []).flatMap(paragraph => paragraph.Content || [])
      .filter(element => element.Root && typeof element.GetText === 'function');
    return maths.length >= 2 && maths.some(element => element.GetText(false).includes('β'));
  });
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
    await frame.waitForFunction(minimum => {
      const wc = window.Asc?.editor?.WordControl || window.editor?.WordControl;
      return (wc?.m_oLogicDocument?.Content || []).flatMap(paragraph => paragraph.Content || [])
        .filter(element => element.Root && typeof element.GetText === 'function').length >= minimum;
    }, minimumEquations);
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
