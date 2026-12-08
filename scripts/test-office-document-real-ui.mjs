// Requires a real, separately running ONLYOFFICE DocumentServer. This file
// deliberately never substitutes a mock when that service is unavailable.
// The public read-only document API and the rendered page canvas locate an
// existing equation for real pointer input. All changes use the keyboard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DOMParser } from '@xmldom/xmldom';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, inspectOfficeDocument, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';

const documentServer = process.env.ONLYOFFICE_TEST_URL;
assert.ok(documentServer, 'Set ONLYOFFICE_TEST_URL to a running real DocumentServer; use test-office-document-ui.mjs for the transport test.');
const secret = process.env.ONLYOFFICE_TEST_JWT_SECRET;
assert.ok(secret && secret.length >= 32, 'ONLYOFFICE_TEST_JWT_SECRET must match the real DocumentServer secret (at least 32 characters).');
const requireCursorPatch = process.env.ONLYOFFICE_TEST_REQUIRE_CURSOR_PATCH === '1';
const sdkRevision = '3679e0375a758d7dc59d31337a45461be3525ed8';
const sdkBundles = ['sdk-all-min.js', 'sdk-all.js'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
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
const sdkResponsesInFlight = new Set();
const sdkResponses = [];
report.sdkResponses = sdkResponses;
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
    devicePixelRatio, bodyZoom: getComputedStyle(document.body).zoom, rootZoom: getComputedStyle(document.documentElement).zoom,
    visualViewportScale: visualViewport?.scale ?? null,
    hasDocumentApi: typeof api?.GetDocument === 'function',
    publicApiNames: api ? Object.keys(api).filter(name => /GetDocument|GetParagraph|GetText/.test(name)) : [],
    editorNames: editor ? Object.keys(editor).slice(0, 60) : [],
    canvases: [...document.querySelectorAll('canvas')].map(canvas => ({ id: canvas.id, width: canvas.width, height: canvas.height })) };
}

function nativeEditingState() {
  const api = window.AscBuilder?.Word?.Api || window.Api;
  const editor = window.Asc?.editor || window.editor;
  const current = api?.GetDocument?.();
  const read = (name, ...args) => {
    try { return typeof editor?.[name] === 'function' ? editor[name](...args) : null; }
    catch (error) { return { unavailable: error.message }; }
  };
  const elements = read('getSelectedElements');
  const settings = Object.fromEntries(Object.keys(localStorage).filter(key => /equation|math|autocorrect/i.test(key))
    .map(key => [key, localStorage.getItem(key)]));
  return { activeElement: document.activeElement?.tagName, inputId: document.activeElement?.id,
    inputMode: read('asc_GetMathInputType'), selectedText: read('asc_GetSelectedText', false),
    autoConvert: window.AscMath?.GetAutoConvertation?.() ?? null,
    autoCorrectAllowed: window.AscMath?.GetIsAllowAutoCorrect?.() ?? null,
    selectionBounds: read('asc_GetSelectionBounds'),
    selectedTypes: Array.isArray(elements) ? elements.map(element => element.get_ObjectType?.()) : null,
    mathSelectionType: window.Asc?.c_oAscTypeSelectElement?.Math ?? null,
    currentParagraph: current?.GetCurrentParagraph?.()?.GetText?.() ?? null,
    settings };
}

function mathRunProfile(source) {
  const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const xml = new DOMParser().parseFromString(source, 'application/xml');
  const equation = xml.getElementsByTagNameNS(math, 'oMath')[0];
  assert.ok(equation, 'The saved first equation must remain Office Math');
  const toggle = (run, name) => {
    const element = run.getElementsByTagNameNS(word, name)[0];
    if (!element) return null;
    return !['0', 'off', 'false'].includes(element.getAttributeNS(word, 'val'));
  };
  const runs = Array.from(equation.getElementsByTagNameNS(math, 'r')).map((run, index) => {
    const text = Array.from(run.getElementsByTagNameNS(math, 't')).map(element => element.textContent).join('');
    const ancestors = [];
    for (let element = run.parentNode; element && element !== equation; element = element.parentNode) ancestors.unshift(element.localName);
    return { index, text, normalized: text.normalize('NFKC'), ancestors,
      style: { mathStyle: run.getElementsByTagNameNS(math, 'sty')[0]?.getAttributeNS(math, 'val') ?? null,
        wordBold: toggle(run, 'b'), wordItalic: toggle(run, 'i') } };
  });
  return { text: runs.map(run => run.normalized).join(''), runs,
    marker: runs.find(run => run.normalized.includes('R')), suffix: runs.find(run => run.normalized.includes('α')) };
}

async function verifySdkProvenance(context) {
  const manifestUrl = new URL('/sdkjs/word/thoughtdag-sdkjs-provenance.json', documentServer).href;
  const response = await context.request.get(manifestUrl, { timeout: 30000 });
  report.sdkProvenance = { required: requireCursorPatch, url: manifestUrl, status: response.status(), patched: false };
  if (response.status() === 404 && !requireCursorPatch) return;
  assert.ok(response.ok(), 'The source-built DocumentServer must serve its SDK provenance manifest');
  const manifest = await response.json();
  report.sdkProvenance.manifest = manifest;
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.upstream?.commit, sdkRevision, 'The browser SDK must use the reviewed pinned upstream source');
  assert.equal(manifest.upstream?.tag, 'v10.0.0.169');
  const patch = await readFile(new URL('../deploy/onlyoffice/patches/math-autocorrect-cursor.patch', import.meta.url));
  const patchSha256 = sha256(patch);
  report.sdkProvenance.expectedPatchSha256 = patchSha256;
  assert.equal(manifest.patch?.sha256, patchSha256, 'The served SDK must come from this checkout\'s source patch');
  await Promise.all([...sdkResponsesInFlight]);
  for (const bundle of sdkBundles) {
    const loaded = sdkResponses.filter(entry => entry.bundle === bundle);
    assert.ok(loaded.length, `The native browser must actually load ${bundle}`);
    for (const entry of loaded) {
      assert.equal(entry.error, undefined, `The actual browser response body must be readable for ${bundle}`);
      assert.ok(entry.status >= 200 && entry.status < 300, `The browser must receive a successful ${bundle} response`);
      assert.equal(entry.sha256, manifest.artifacts?.[bundle]?.sha256,
        `The decoded browser response for ${bundle} must match the source build, including when nginx serves a precompressed cache`);
      assert.equal(entry.bytes, manifest.artifacts?.[bundle]?.bytes, `The browser must receive the complete built ${bundle}`);
    }
  }
  report.sdkProvenance.patched = true;
  check('The actual browser loads both paired SDK bundles with hashes matching the pinned source and local cursor patch');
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
  context.on('response', response => {
    const url = new URL(response.url());
    const match = /\/sdkjs\/word\/(sdk-all(?:-min)?\.js)$/.exec(url.pathname);
    if (url.origin !== new URL(documentServer).origin || !match || response.request().resourceType() !== 'script') return;
    const entry = { bundle: match[1], url: response.url(), status: response.status(),
      contentEncoding: response.headers()['content-encoding'] ?? null };
    sdkResponses.push(entry);
    // Playwright exposes the decoded HTTP body, so this checks the JavaScript
    // the browser executes even when nginx selects a stale precompressed file.
    const pending = response.body().then(bytes => {
      entry.sha256 = sha256(bytes); entry.bytes = bytes.length;
    }).catch(error => { entry.error = error.message; });
    sdkResponsesInFlight.add(pending);
    void pending.finally(() => sdkResponsesInFlight.delete(pending));
  });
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
  await verifySdkProvenance(context);
  let geometry = await frame.evaluate(nativeMathGeometry, { geometry: true });
  report.initialGeometry = geometry;
  assert.equal(geometry.equations.length, 1);
  assert.ok(geometry.equations[0].text?.includes('x=1'));
  assert.equal(await page.locator('[data-docx-equation-editor]').count(), 0);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  await page.screenshot({ path: path.join(path.dirname(output), 'original.png') });
  check('Real DocumentServer opens the original Office Math equation in the product document surface');

  phase('double-click-native-equation-and-probe-middle-shortcut');
  await clickEquation(frameElement, geometry, 2);
  report.afterDoubleClick = await frame.evaluate(nativeEditingState);
  await page.keyboard.type('\\alpha ', { delay: 75 });
  await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  report.midEquationProbe = { state: await frame.evaluate(nativeEditingState), math: await frame.evaluate(nativeMathGeometry) };
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME');
  assert.equal(report.midEquationProbe.math?.equations.length, 1, 'The original equation must remain a native math object');
  const middleText = report.midEquationProbe.math.equations[0].text;
  assert.ok(middleText.trimEnd().endsWith('1'), 'The middle-insertion probe must retain the original right-hand equation text');
  report.midEquationShortcut = middleText.includes('α') && !middleText.includes('\\alpha');
  await page.screenshot({ path: path.join(path.dirname(output), 'mid-equation-shortcut.png') });
  if (report.midEquationShortcut) {
    check('A double-click enters the existing equation and a typed shortcut converts before existing right-hand content');
    await page.keyboard.type('k');
    const afterCaret = await frame.evaluate(nativeMathGeometry);
    const compact = text => text.replace(/\s+/g, '');
    assert.equal(compact(afterCaret.equations[0].text), compact(middleText).replace('α', 'αk'),
      'Typing after conversion must insert immediately after α and preserve the original right-hand content');
    report.midEquationCaret = { before: middleText, after: afterCaret.equations[0].text, preserved: true };
    await page.screenshot({ path: path.join(path.dirname(output), 'mid-equation-caret.png') });
    await page.keyboard.press('Backspace');
    assert.equal(compact((await frame.evaluate(nativeMathGeometry)).equations[0].text), compact(middleText),
      'Native Backspace must remove only the character just entered at the converted math caret');
    check('The converted shortcut retains its native caret before existing right-hand content for typing and Backspace');

    await page.keyboard.type('\\beta ', { delay: 75 });
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const repeated = await frame.evaluate(nativeMathGeometry);
    assert.equal(repeated?.equations.length, 1);
    const repeatedText = repeated.equations[0].text;
    report.midEquationRepeatedShortcut = { before: middleText, after: repeatedText, state: await frame.evaluate(nativeEditingState) };
    assert.equal(compact(repeatedText), compact(middleText).replace('α', 'αβ'),
      'A second shortcut at the same middle caret must convert and preserve all existing right-hand content');
    await page.screenshot({ path: path.join(path.dirname(output), 'mid-equation-repeated-shortcut.png') });

    await page.keyboard.press('Control+z');
    const undoneText = (await frame.evaluate(nativeMathGeometry)).equations[0].text;
    assert.notEqual(compact(undoneText), compact(repeatedText), 'Native Undo must revert the latest middle-shortcut change');
    await page.keyboard.press('Control+y');
    const redoneText = (await frame.evaluate(nativeMathGeometry)).equations[0].text;
    assert.equal(compact(redoneText), compact(repeatedText), 'Native Redo must restore the second conversion and original suffix');
    report.midEquationRepeatedShortcut.history = { undone: undoneText, redone: redoneText };

    await page.keyboard.type('k');
    const repeatedCaret = (await frame.evaluate(nativeMathGeometry)).equations[0].text;
    assert.equal(compact(repeatedCaret), compact(repeatedText).replace('β', 'βk'),
      'Typing after Redo must keep the native caret immediately after β and before the original suffix');
    report.midEquationRepeatedShortcut.caret = repeatedCaret;
    await page.keyboard.press('Backspace');
    assert.equal(compact((await frame.evaluate(nativeMathGeometry)).equations[0].text), compact(repeatedText));
    check('Consecutive middle shortcuts preserve the right-hand content, native Undo/Redo and the typing caret');
  } else console.warn('COMPATIBILITY FAILURE: The native middle-equation shortcut did not convert; collecting remaining round-trip evidence before failing.');

  phase('undo-middle-probe-and-type-at-equation-end');
  let restored;
  report.probeUndoCount = 0;
  for (; report.probeUndoCount < 32; report.probeUndoCount++) {
    restored = await frame.evaluate(nativeMathGeometry);
    if (restored?.equations.length === 1 && restored.equations[0].text === geometry.equations[0].text) break;
    await page.keyboard.press('Control+z');
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  }
  restored = await frame.evaluate(nativeMathGeometry);
  assert.equal(restored?.equations[0]?.text, geometry.equations[0].text,
    'Native Undo must restore the original equation before testing the append path');
  // Collapse the native selection at the equation's end and introduce a
  // normal token boundary. The shortcut must be typed as a fresh math token,
  // rather than replacing the middle of an already selected equation token.
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  report.beforeShortcut = await frame.evaluate(nativeEditingState);
  await page.keyboard.type('\\alpha ', { delay: 75 });
  report.afterShortcut = { state: await frame.evaluate(nativeEditingState), math: await frame.evaluate(nativeMathGeometry) };
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"]'));
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME');
  await frame.waitForFunction(nativeMathGeometry, { contains: 'α' });
  assert.deepEqual(await readCommittedOfficeDocument(page), original, 'Typing still belongs to the recoverable draft');
  await page.screenshot({ path: path.join(path.dirname(output), 'equation-edit.png') });
  check('Keyboard Math AutoCorrect converts an appended shortcut inside the existing formula while focus stays in the native iframe');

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
  assert.ok(inspected.equations[0].includes('x=1'), 'Appending the shortcut must preserve the original equation text');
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

  phase('type-middle-division-before-distinct-styled-suffix-runs');
  const normalizeMath = text => text.normalize('NFKC').replace(/\s+/g, '');
  const inOrder = (text, markers) => {
    let position = -1;
    return markers.every(marker => {
      position = text.indexOf(marker, position + 1);
      return position >= 0;
    });
  };
  const firstMathText = async () => {
    const model = await frame.evaluate(nativeMathGeometry);
    assert.equal(model?.equations.length, 1, 'The middle-division probe must edit the existing first equation');
    return model.equations[0].text;
  };
  const saveMiddleSnapshot = async name => {
    await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"]'));
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="false"][data-office-saving="false"]'), undefined, { timeout: 120000 });
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME', 'Saving the probe must preserve its native document caret');
    const bytes = await readCommittedOfficeDocument(page);
    const document = await inspectOfficeDocument(bytes);
    await writeFile(path.join(path.dirname(output), name + '.docx'), bytes);
    await writeFile(path.join(path.dirname(output), name + '.xml'), document.source);
    await page.screenshot({ path: path.join(path.dirname(output), name + '.png') });
    return { document, profile: mathRunProfile(document.source), revision: sha256(bytes) };
  };
  await clickEquation(frameElement, geometry, 2);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Control+b');
  await page.keyboard.type('R', { delay: 90 });
  await page.keyboard.press('Control+b');
  await page.keyboard.press('ArrowLeft');
  report.middleDivide = { before: await firstMathText(), beforeState: await frame.evaluate(nativeEditingState) };
  assert.ok(inOrder(normalizeMath(report.middleDivide.before), ['x=1', 'R', 'α']),
    'The real keyboard setup must insert R before the existing α suffix');
  const beforeDivide = await saveMiddleSnapshot('mid-equation-divide-before');
  report.middleDivide.beforeSaved = { ...beforeDivide.profile, revision: beforeDivide.revision };
  assert.ok(beforeDivide.profile.marker && beforeDivide.profile.suffix);
  assert.notEqual(beforeDivide.profile.marker.index, beforeDivide.profile.suffix.index,
    'The setup must create separate right-hand R and α math runs');
  assert.notDeepEqual(beforeDivide.profile.marker.style, beforeDivide.profile.suffix.style,
    'Native Ctrl+B must give R a different style from the existing α suffix');

  await page.keyboard.type('x_1/', { delay: 90 });
  await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  report.middleDivide.afterInput = await firstMathText();
  report.middleDivide.afterInputState = await frame.evaluate(nativeEditingState);
  await page.screenshot({ path: path.join(path.dirname(output), 'mid-equation-divide-input.png') });
  // Collect the native history, caret and saved XML before enforcing ordering.
  // A misplaced operator must leave concrete evidence, rather than stopping
  // before the signed callback has returned the resulting DOCX.
  await page.keyboard.press('Control+z');
  report.middleDivide.undone = await firstMathText();
  await page.keyboard.press('Control+y');
  report.middleDivide.redone = await firstMathText();
  await page.keyboard.type('k');
  report.middleDivide.withCaretText = await firstMathText();
  await page.screenshot({ path: path.join(path.dirname(output), 'mid-equation-divide-caret.png') });
  await page.keyboard.press('Backspace');
  report.middleDivide.afterBackspace = await firstMathText();
  const afterDivide = await saveMiddleSnapshot('mid-equation-divide-saved');
  report.middleDivide.afterSaved = { ...afterDivide.profile, revision: afterDivide.revision, structures: afterDivide.document.structures };

  assert.ok(inOrder(normalizeMath(report.middleDivide.afterInput), ['/', 'R', 'α']),
    'Converting x_1 before a typed slash must retain that slash before every existing suffix run');
  assert.ok(inOrder(normalizeMath(report.middleDivide.withCaretText), ['/', 'k', 'R', 'α']),
    'Continued typing must stay after the slash and before both styled suffix runs');
  assert.notEqual(normalizeMath(report.middleDivide.undone), normalizeMath(report.middleDivide.afterInput),
    'Native Undo must revert the latest middle-division change');
  assert.equal(normalizeMath(report.middleDivide.redone), normalizeMath(report.middleDivide.afterInput),
    'Native Redo must restore the middle division and suffix');
  assert.equal(normalizeMath(report.middleDivide.afterBackspace), normalizeMath(report.middleDivide.afterInput),
    'Backspace must remove only the character typed at the division caret');
  assert.ok(afterDivide.document.structures.sSub >= 1, 'Typing x_1/ must create an OMML subscript before the division marker');
  assert.ok(inOrder(normalizeMath(afterDivide.profile.text), ['/', 'R', 'α']),
    'The saved OMML must keep the slash before R and α');
  assert.equal((afterDivide.profile.text.match(/R/g) ?? []).length, 1, 'The right-hand R must be preserved exactly once');
  assert.equal((afterDivide.profile.text.match(/α/g) ?? []).length, 1, 'The original α must be preserved exactly once');
  assert.ok(afterDivide.profile.marker && afterDivide.profile.suffix);
  assert.notEqual(afterDivide.profile.marker.index, afterDivide.profile.suffix.index,
    'The differently styled suffix runs must remain separate in saved OMML');
  assert.deepEqual(afterDivide.profile.marker.style, beforeDivide.profile.marker.style, 'The right-hand R style must survive conversion');
  assert.deepEqual(afterDivide.profile.suffix.style, beforeDivide.profile.suffix.style, 'The original α style must survive conversion');
  assert.deepEqual(afterDivide.profile.marker.ancestors, beforeDivide.profile.marker.ancestors, 'The right-hand R must stay outside the new subscript');
  assert.deepEqual(afterDivide.profile.suffix.ancestors, beforeDivide.profile.suffix.ancestors, 'The original α must stay outside the new subscript');
  check('A typed middle division preserves the slash, distinct suffix styles, native caret and history in saved OMML');
  geometry = await frame.evaluate(nativeMathGeometry, { geometry: true });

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
  report.roundTripStatus = 'pass';
  if (!report.midEquationShortcut) {
    report.status = 'partial';
    report.compatibilityIssues = ['A typed \\alpha shortcut before existing right-hand equation content did not convert. The append/save/reopen path does not establish equivalence with Word at arbitrary cursor positions.'];
    throw new Error('Native equation compatibility failed: the middle-equation shortcut did not convert. Other round-trip evidence was collected.');
  }
  report.status = 'pass';
} catch (error) {
  if (report.status !== 'partial') report.status = 'failed';
  report.failure = error.stack;
  await page?.screenshot({ path: path.join(path.dirname(output), 'failure.png') }).catch(() => {});
  if (page) {
    report.frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(),
      capabilities: await frame.evaluate(nativeCapabilities).catch(() => null),
      editing: await frame.evaluate(nativeEditingState).catch(() => null),
      math: await frame.evaluate(nativeMathGeometry).catch(() => null),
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
