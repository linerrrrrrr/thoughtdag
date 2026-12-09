// Requires a real, separately running ONLYOFFICE DocumentServer. This file
// deliberately never substitutes a mock when that service is unavailable.
// The public read-only document API and the rendered page canvas locate an
// existing equation for real pointer input. All changes use the keyboard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DOMParser } from '@xmldom/xmldom';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, createOfficeInteractionFixture, inspectOfficeDocument, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';
import { nativeBodyTextGeometry, nativeFractionGeometry, nativeTableGeometry } from './fixtures/office-native-geometry.mjs';

const documentServer = process.env.ONLYOFFICE_TEST_URL;
assert.ok(documentServer, 'Set ONLYOFFICE_TEST_URL to a running real DocumentServer; use test-office-document-ui.mjs for the transport test.');
const secret = process.env.ONLYOFFICE_TEST_JWT_SECRET;
assert.ok(secret && secret.length >= 32, 'ONLYOFFICE_TEST_JWT_SECRET must match the real DocumentServer secret (at least 32 characters).');
const sdkBundles = ['sdk-all-min.js', 'sdk-all.js'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const normalizeMath = text => text.normalize('NFKC').replace(/\s+/g, '');
const inOrder = (text, markers) => {
  let position = -1;
  return markers.every(marker => {
    position = text.indexOf(marker, position + 1);
    return position >= 0;
  });
};
const output = path.resolve(process.env.OFFICE_REAL_OUTPUT ?? 'local-tests/office-document-real/result.json');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
await mkdir(path.dirname(output), { recursive: true });
const dataRoot = await mkdtemp(path.join(path.dirname(output), 'draft-storage-'));
const report = { engine: 'real ONLYOFFICE DocumentServer', documentServer: new URL(documentServer).origin,
  checks: [], console: [], errors: [], errorDetails: [], networkFailures: [], phases: [], capabilities: {}, capabilityLimitations: [], upstreamComparisons: [] };
const phase = name => { report.phases.push(name); console.log(name); };
const check = message => { report.checks.push(message); console.log('PASS', message); };
const diagnosticUrl = value => {
  try { const url = new URL(value); return url.origin + url.pathname.replace(/(\/office\/(?:files|callback)\/)[^/]+\/[^/]+/, '$1<session>/<redacted>'); }
  catch { return ''; }
};
const diagnosticText = value => String(value ?? '')
  .replace(/https?:\/\/[^\s"'<>]+/g, value => {
    const position = value.match(/:\d+:\d+(?=\)?$)/)?.[0] ?? '';
    return diagnosticUrl(position ? value.replace(position, '') : value) + position;
  })
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<redacted-jwt>');
const recordPageError = (target, targetPage, error) => {
  target.errors.push(diagnosticText(error.message));
  (target.errorDetails ??= []).push({ phase: report.phases.at(-1), message: diagnosticText(error.message),
    stack: diagnosticText(error.stack), frames: targetPage.frames().map(frame => diagnosticUrl(frame.url())) });
};
const requests = [];
const saveRequests = [];
const explainedBootstrapErrors = new Set();
let bootstrapRetryUsed = false;
let bootstrapDiagnosticTask;
const standalonePages = new Map();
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
    plainParagraph: current?.GetCurrentParagraph?.()?.GetText?.({ Math: false }) ?? null,
    settings };
}

// Read loader state only after a failure. In particular, distinguish an app
// dependency failure before the full SDK from a DOCX/content startup failure.
function nativeStartupDiagnostics() {
  const safeUrl = value => { try { const url = new URL(value, location.href); return url.origin + url.pathname.replace(/(\/office\/(?:files|callback)\/)[^/]+\/[^/]+/, '$1<session>/<redacted>'); } catch { return ''; } };
  const context = window.requirejs?.s?.contexts?._;
  const defined = Object.keys(context?.defined ?? {}).sort();
  const pending = Object.entries(context?.registry ?? {}).map(([name, module]) => ({ name,
    dependencies: module.depMaps?.map(dependency => typeof dependency === 'string' ? dependency : dependency?.id),
    initialized: !!module.inited, enabled: !!module.enabled, defined: !!module.defined,
    hasError: !!module.error }));
  return { frame: safeUrl(location.href), frameEditorId: new URL(location.href).searchParams.get('frameEditorId'), errors: window.__officeTestStartupErrors ?? [],
    globals: { jquery: typeof window.jQuery, underscore: typeof window._, backbone: typeof window.Backbone,
      backboneView: typeof window.Backbone?.View, backboneViewExtend: typeof window.Backbone?.View?.extend, common: typeof window.Common,
      commonBaseView: typeof window.Common?.UI?.BaseView,
      commonUi: Object.keys(window.Common?.UI ?? {}).sort().slice(0, 120),
      docsApi: typeof window.DocsAPI, asc: typeof window.Asc },
    scripts: [...document.scripts].filter(script => script.src).map(script => ({ url: safeUrl(script.src),
      async: script.async, defer: script.defer, module: script.dataset.requiremodule ?? null,
      context: script.dataset.requirecontext ?? null })),
    requireJs: { available: typeof window.requirejs === 'function', definedCount: defined.length,
      defined: defined.slice(0, 500), pendingCount: pending.length, pending: pending.slice(0, 100),
      fetched: Object.keys(context?.urlFetched ?? {}).map(safeUrl).slice(0, 200) } };
}

function captureNativeStartupErrors() {
  const safeText = value => String(value ?? '').replace(/https?:\/\/[^\s"'<>]+/g, value => {
    const position = value.match(/:\d+:\d+(?=\)?$)/)?.[0] ?? '';
    try { const url = new URL(position ? value.replace(position, '') : value); return url.origin + url.pathname.replace(/(\/office\/(?:files|callback)\/)[^/]+\/[^/]+/, '$1<session>/<redacted>') + position; }
    catch { return ''; }
  }).replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<redacted-jwt>');
  window.__officeTestStartupErrors = [];
  window.addEventListener('error', event => {
    if (window.__officeTestStartupErrors.length >= 20) return;
    window.__officeTestStartupErrors.push({ frame: location.origin + location.pathname,
      frameEditorId: new URL(location.href).searchParams.get('frameEditorId'), message: safeText(event.message),
      source: safeText(event.filename), line: event.lineno, column: event.colno, stack: safeText(event.error?.stack) });
  });
}

function verifyBootstrapFailure(observation) {
  const { frameUrl, startup, capabilities, math: documentMath, details } = observation;
  const url = new URL(frameUrl), message = "Cannot read properties of undefined (reading 'extend')";
  assert.equal(url.origin, new URL(documentServer).origin, 'Only the configured native service may qualify for bootstrap attribution');
  assert.match(url.pathname, /^\/[^/]+\/web-apps\/apps\/documenteditor\/main\/index\.html$/);
  assert.equal(url.searchParams.get('_dc'), '10.0.0-169', 'The bootstrap allowance applies only to the verified fixed upstream version');
  assert.ok(startup.frameEditorId, 'Bootstrap attribution requires the actual native instance identifier');
  assert.equal(startup.frameEditorId, url.searchParams.get('frameEditorId'));
  assert.equal(capabilities.hasEditor, false, 'A failure after native editor creation must not use startup recovery');
  assert.equal(capabilities.hasDocumentApi, false);
  assert.equal(documentMath, null);
  assert.equal(startup.globals.commonBaseView, 'function', 'The missing parent must subsequently finish defining');
  assert.ok(startup.requireJs.defined.includes('common/main/lib/component/BaseView'));
  assert.ok(details.length > 0, 'An unavailable service without the exact native error must fail');
  assert.equal(details.length, startup.errors.length, 'Page errors must match this specific iframe error count');
  const prefix = url.origin + url.pathname.slice(0, url.pathname.indexOf('/web-apps/'));
  const remaining = [...details];
  return startup.errors.map(event => {
    assert.equal(event.frameEditorId, startup.frameEditorId);
    assert.equal(event.message, 'Uncaught TypeError: ' + message);
    const match = [['HSBColorPicker', 41, 51], ['MaskedField', 41, 48], ['TextareaField', 46, 50]]
      .find(([name, line, column]) => event.source === `${prefix}/web-apps/apps/common/main/lib/component/${name}.js`
        && event.line === line && event.column === column);
    assert.ok(match, 'Every bootstrap error must have its exact verified native source and location');
    const [component] = match, moduleName = 'common/main/lib/component/' + component;
    const pending = startup.requireJs.pending.find(module => module.name === moduleName);
    assert.ok(pending?.initialized && pending.enabled && !pending.defined);
    assert.deepEqual(pending.dependencies, [], 'The failing native factory must have the confirmed empty AMD dependency list');
    const index = remaining.findIndex(error => error.message === message && error.stack === event.stack);
    assert.ok(index >= 0, 'An error from a different frame or source must not be reclassified');
    remaining.splice(index, 1);
    return { component, module: moduleName, source: event.source, line: event.line, column: event.column };
  });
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

function middleDivisionAssessment(probe, before, after) {
  return {
    slashBeforeSuffix: inOrder(normalizeMath(probe.afterInput), ['/', 'R', 'α']),
    caretBeforeSuffix: inOrder(normalizeMath(probe.withCaretText), ['/', 'k', 'R', 'α']),
    undoChanges: normalizeMath(probe.undone) !== normalizeMath(probe.afterInput),
    redoRestores: normalizeMath(probe.redone) === normalizeMath(probe.afterInput),
    backspaceRestores: normalizeMath(probe.afterBackspace) === normalizeMath(probe.afterInput),
    structuredSubscript: after.structures.sSub >= 1,
    savedOrder: inOrder(normalizeMath(after.text), ['/', 'R', 'α']),
    uniqueSuffix: (after.text.match(/R/g) ?? []).length === 1 && (after.text.match(/α/g) ?? []).length === 1,
    separateStyles: !!after.marker && !!after.suffix && after.marker.index !== after.suffix.index,
    markerStyle: JSON.stringify(after.marker?.style) === JSON.stringify(before.marker.style),
    suffixStyle: JSON.stringify(after.suffix?.style) === JSON.stringify(before.suffix.style),
    markerOutsideSubscript: !after.marker?.ancestors.includes('sSub'),
    suffixOutsideSubscript: !after.suffix?.ancestors.includes('sSub'),
  };
}

function interactionXml(source) {
  const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const xml = new DOMParser().parseFromString(source, 'application/xml');
  const text = (element, namespace) => element
    ? Array.from(element.getElementsByTagNameNS(namespace, 't')).map(item => item.textContent).join('') : null;
  const fraction = xml.getElementsByTagNameNS(math, 'f')[0];
  const numerator = fraction?.getElementsByTagNameNS(math, 'num')[0];
  const denominator = fraction?.getElementsByTagNameNS(math, 'den')[0];
  const direct = (element, namespace, name) => Array.from(element.childNodes)
    .filter(child => child.nodeType === 1 && child.namespaceURI === namespace && child.localName === name);
  return {
    fraction: { count: xml.getElementsByTagNameNS(math, 'f').length, numerator: text(numerator, math),
      denominator: text(denominator, math),
      denominatorSubscripts: Array.from(denominator?.getElementsByTagNameNS(math, 'sSub') ?? []).map(subscript => ({
        base: text(subscript.getElementsByTagNameNS(math, 'e')[0], math),
        subscript: text(subscript.getElementsByTagNameNS(math, 'sub')[0], math),
      })) },
    tables: Array.from(xml.getElementsByTagNameNS(word, 'tbl')).map(table => ({
      layout: table.getElementsByTagNameNS(word, 'tblLayout')[0]?.getAttributeNS(word, 'type') ?? null,
      grid: Array.from(table.getElementsByTagNameNS(word, 'gridCol')).map(column => Number(column.getAttributeNS(word, 'w'))),
      cells: direct(table, word, 'tr').map(row => direct(row, word, 'tc').map(cell => text(cell, word))),
      spans: direct(table, word, 'tr').map(row => direct(row, word, 'tc').map(cell =>
        Number(cell.getElementsByTagNameNS(word, 'gridSpan')[0]?.getAttributeNS(word, 'val') || 1))),
    })),
  };
}

async function recordSdkDiagnostics(announce = true) {
  await Promise.all([...sdkResponsesInFlight]);
  for (const bundle of sdkBundles) {
    const loaded = sdkResponses.filter(entry => entry.bundle === bundle);
    assert.ok(loaded.length, `The native browser must actually load ${bundle}`);
    for (const entry of loaded) {
      assert.equal(entry.error, undefined, `The actual browser response body must be readable for ${bundle}`);
      assert.ok(entry.status >= 200 && entry.status < 300, `The browser must receive a successful ${bundle} response`);
      assert.match(entry.sha256, /^[a-f0-9]{64}$/, `The decoded browser response hash for ${bundle} must be recorded`);
      assert.ok(entry.bytes > 0, `The browser must receive ${bundle}`);
      assert.equal(entry.sha256, loaded[0].sha256, `Every editor instance must receive the same ${bundle}`);
    }
  }
  report.sdk = { distribution: 'official DocumentServer',
    browserVersion: new URL(report.nativeCapabilities[0].url).searchParams.get('_dc'),
    bundles: sdkBundles.map(bundle => sdkResponses.find(entry => entry.bundle === bundle)) };
  if (announce) check('The native browser loads both Word SDK scripts; the served version and decoded response hashes are recorded');
}

function recordUpstreamLimitation(capability, reason, product, reference) {
  const limitation = { capability, reason, product, standalone: reference,
    attribution: 'Reproduced with the same official native engine in a standalone DocsAPI page without ThoughtDAG UI or CSS' };
  report.capabilities[capability] = { status: 'upstream-limitation', reason };
  report.capabilityLimitations.push(limitation);
  console.warn('UPSTREAM CAPABILITY LIMITATION:', capability, reason);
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
    if (req.method === 'GET' && standalonePages.has(req.url)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(standalonePages.get(req.url));
      return;
    }
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/api/') && !pathname.startsWith('/api/office')) {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ models: [], providers: [], sessions: [] }));
      return;
    }
    void host.handle(req, res, () => res.writeHead(404).end());
  });
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
  const controlUrl = `http://127.0.0.1:${control.address().port}`;
  const health = await fetch(controlUrl + '/api/office/health', { headers: { 'x-thoughtdag-office': '1' } }).then(response => response.json());
  assert.deepEqual(health, { configured: true, available: true }, 'Real DocumentServer must pass its healthcheck');
  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  process.env.VITE_DOCX_ENGINE = 'onlyoffice';
  process.env.VITE_API_BASE = controlUrl;
  app = await createTestServer({ logLevel: 'error', plugins: [{
    name: 'office-fixture-browser-storage', enforce: 'pre',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/__thoughtdag_')) { res.writeHead(404).end(); return; }
        next();
      });
    },
  }],
    server: { hmr: false, watch: null, open: false } });
  await app.listen();
  const origin = `http://127.0.0.1:${app.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  report.scenarioIsolation = {
    strategy: 'fresh-complete-product-context-per-fixture',
    samePageSecondNativeInstance: 'not-validated',
    unresolvedPriorFailure: { runId: 48151903666, head: '327e525ab89e08864c2295b146844b6f5a3ab64e',
      error: 'Common.UI.Window.extend is not a function', status: 'failed-not-waived' },
    contexts: [],
  };
  const createProductContext = async scenario => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'en',
      reducedMotion: 'reduce', serviceWorkers: 'block' });
    // Observe the real requests without intercepting the native app's AMD
    // resources. Playwright routing stalls matching requests and disables HTTP
    // caching, so unrelated host API fixtures live in the HTTP servers above.
    context.on('request', request => {
      const url = new URL(request.url());
      if (url.origin === controlUrl && request.method() === 'POST' && url.pathname === '/api/office/sessions') {
        requests.push(request.postDataJSON());
      }
      if (url.origin === controlUrl && request.method() === 'POST' && /\/api\/office\/sessions\/[^/]+\/(?:save|ack)$/.test(url.pathname)) {
        saveRequests.push({ phase: report.phases.at(-1), path: url.pathname });
      }
    });
    const recordNetworkFailure = (request, result) => {
      if (report.networkFailures.length >= 100) return;
      let frame;
      try { frame = diagnosticUrl(request.frame().url()); } catch { frame = null; }
      report.networkFailures.push({ phase: report.phases.at(-1), url: diagnosticUrl(request.url()),
        type: request.resourceType(), method: request.method(), frame, ...result });
    };
    context.on('requestfailed', request => recordNetworkFailure(request, { failure: diagnosticText(request.failure()?.errorText) }));
    context.on('response', response => {
      if (response.status() >= 400) recordNetworkFailure(response.request(), { status: response.status() });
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
    await context.addInitScript(captureNativeStartupErrors);
    const productPage = await context.newPage();
    const hostNetwork = await context.newCDPSession(productPage);
    await hostNetwork.send('Network.enable');
    await hostNetwork.send('Network.setBlockedURLs', { urls: ['https://api.github.com/repos/chenxiachan/thoughtdag*'] });
    report.browserTransport = { nativeRequestInterception: false, httpCacheDisabled: false,
      blockedHostMetadata: ['https://api.github.com/repos/chenxiachan/thoughtdag*'] };
    productPage.setDefaultTimeout(90000);
    productPage.on('pageerror', error => recordPageError(report, productPage, error));
    productPage.on('console', message => {
      if (!['error', 'warning'].includes(message.type())) return;
      if (report.console.length >= 50) report.console.shift();
      const location = message.location();
      report.console.push({ phase: report.phases.at(-1), type: message.type(), text: diagnosticText(message.text()).slice(0, 1000),
        location: { ...location, url: diagnosticUrl(location.url) } });
    });
    report.scenarioIsolation.contexts.push({ scenario, nativeRequestInterception: false, httpCacheDisabled: false });
    return { context, page: productPage };
  };
  let context;
  ({ context, page } = await createProductContext('equation-save-roundtrip'));
  const original = await createOfficeDocumentFixture();
  await writeFile(path.join(path.dirname(output), 'original.docx'), original);
  phase('open-original-docx-in-product');
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await seedOfficeDocument(page, original);
  const inspectBootstrap = async (nativeFrame, details) => ({ frameUrl: nativeFrame.url(), details,
    startup: await nativeFrame.evaluate(nativeStartupDiagnostics), capabilities: await nativeFrame.evaluate(nativeCapabilities),
    math: await nativeFrame.evaluate(nativeMathGeometry), editing: await nativeFrame.evaluate(nativeEditingState) });
  const getFrame = async (attachmentId = 'office-file') => {
    const errorStart = report.errors.length, saveStart = saveRequests.length;
    const editor = page.locator(`[data-office-document="${attachmentId}"]`).first();
    await editor.waitFor();
    const initialBytes = await readCommittedOfficeDocument(page, { attachmentId });
    const observation = await editor.evaluateHandle(element => {
      const state = { everReady: false, everDirty: false, everSaving: false };
      const sample = () => {
        state.everReady ||= element.dataset.officeReady === 'true';
        state.everDirty ||= element.dataset.officeDirty === 'true';
        state.everSaving ||= element.dataset.officeSaving === 'true';
      };
      const observer = new MutationObserver(sample);
      observer.observe(element, { attributes: true, attributeFilter: ['data-office-ready', 'data-office-dirty', 'data-office-saving'] });
      sample();
      return { state, observer };
    });
    const waitForStartup = () => page.waitForFunction(id => {
      const element = document.querySelector(`[data-office-document="${id}"]`);
      return element?.dataset.officeReady === 'true' || element?.querySelector('[data-office-retry]');
    }, attachmentId, { timeout: 120000 });
    try {
      await alignOfficeCanvas(page);
      const open = editor.locator('[data-office-open]');
      if (await open.count()) await open.click();
      await waitForStartup();
      if (await editor.getAttribute('data-office-ready') !== 'true') {
        const element = await page.locator(`[data-office-frame="${attachmentId}"] iframe`).first().elementHandle();
        const failedFrame = await element?.contentFrame();
        assert.ok(failedFrame, 'A missing iframe or service connection failure cannot use native bootstrap attribution');
        const failure = { attachmentId, firstAttempt: 'failed', canonicalBefore: sha256(initialBytes),
          requestedMode: requests.findLast(request => request.scope?.attachmentId === attachmentId)?.mode,
          ...await inspectBootstrap(failedFrame, report.errorDetails.slice(errorStart)),
          lifecycle: await observation.evaluate(value => value.state) };
        (report.startupFailures ??= []).push(failure);
        await page.screenshot({ path: path.join(path.dirname(output), `startup-failed-${report.startupFailures.length}.png`) });
        const components = verifyBootstrapFailure(failure);
        assert.equal(failure.requestedMode, 'edit');
        assert.deepEqual(failure.lifecycle, { everReady: false, everDirty: false, everSaving: false });
        assert.notEqual(failure.editing.inputId, 'area_id');
        assert.equal(saveRequests.length, saveStart, 'A startup recovery must not discard a save or acknowledgement');
        assert.equal(await editor.locator('[data-office-retry]').isEnabled(), true);
        const errorEnd = report.errors.length;
        assert.equal(report.errorDetails.length, errorEnd, 'Page error summaries and details must remain synchronized');
        assert.equal(errorEnd - errorStart, failure.details.length, 'Any error after the classified failure snapshot must remain fatal');
        const diagnosis = await diagnoseNativeBootstrap(original);
        assert.equal(diagnosis.status, 'confirmed-upstream-dependency-gap', 'An unconfirmed startup error remains a failure');
        for (const component of components) assert.ok(diagnosis.components.some(candidate => candidate.source === component.source
          && candidate.line === component.line && candidate.column === component.column), 'Independent native diagnosis must cover every product error');
        assert.equal(report.errors.length, errorEnd, 'New or unrelated errors during diagnosis must fail');
        assert.equal(saveRequests.length, saveStart);
        assert.deepEqual(await observation.evaluate(value => value.state), failure.lifecycle);
        const unchanged = await readCommittedOfficeDocument(page, { attachmentId });
        failure.canonicalAfterFailure = sha256(unchanged);
        assert.deepEqual(unchanged, initialBytes, 'Failed native startup must preserve the exact original canonical bytes');
        assert.equal(bootstrapRetryUsed, false, 'Only one explicit bootstrap Retry is allowed in the entire run');
        bootstrapRetryUsed = true;
        failure.confirmedErrorIndices = Array.from({ length: failure.details.length }, (_, index) => errorStart + index);
        for (const index of failure.confirmedErrorIndices) explainedBootstrapErrors.add(index);
        failure.recovery = { action: 'click-existing-Retry-connection', attempts: 1, status: 'pending' };
        console.log('UPSTREAM STARTUP FAILURE: preserved first failure; clicking the existing Retry connection control once');
        try {
          await editor.locator('[data-office-retry]').click();
          await editor.locator('[data-office-retry]').waitFor({ state: 'hidden' });
          await waitForStartup();
          assert.equal(await editor.getAttribute('data-office-ready'), 'true', 'The one explicit Retry must succeed without another retry');
          assert.equal(report.errors.length, errorEnd, 'The explicit Retry must not produce any new page error');
          assert.deepEqual(await readCommittedOfficeDocument(page, { attachmentId }), initialBytes);
        } catch (error) {
          failure.recovery.status = 'failed';
          throw error;
        }
        failure.recovery.status = 'ready';
        failure.canonicalAfterRecovery = sha256(initialBytes);
        report.startupReliability = 'first-start-failed-explicit-retry-used';
        check('The existing Retry connection control recovers a separately confirmed upstream bootstrap failure without changing the original DOCX');
      } else assert.equal(report.errors.length, errorStart, 'A successful startup must not conceal page errors');
      const frameElement = await page.locator(`[data-office-frame="${attachmentId}"] iframe`).first().elementHandle();
      assert.ok(frameElement, 'The native editor must be embedded in the document surface');
      const frame = await frameElement.contentFrame();
      assert.ok(frame, 'The native editor browsing context must exist');
      (report.nativeCapabilities ??= []).push(await frame.evaluate(nativeCapabilities));
      await page.screenshot({ path: path.join(path.dirname(output), `native-ready-${report.nativeCapabilities.length}.png`) });
      await frame.waitForFunction(nativeMathGeometry, { geometry: true }, { timeout: 120000 });
      return { frame, frameElement };
    } finally {
      await observation.evaluate(value => value.observer.disconnect());
      await observation.dispose();
    }
  };
  const nativePoint = async (frameElement, geometry, point, targetPage = page) => {
    const box = await frameElement.boundingBox();
    assert.ok(box && point && point.x > 0 && point.x < geometry.documentWidth
      && point.y > 0 && point.y < geometry.documentHeight, 'The native equation must be visible at the pointer target');
    // Native canvas coordinates are in the iframe's CSS viewport. The product
    // canvas and body can apply independent zoom/transform scales; map them to
    // the painted iframe before sending a real mouse event.
    const screenX = box.x + point.x * box.width / geometry.documentWidth;
    const screenY = box.y + point.y * box.height / geometry.documentHeight;
    const parentTarget = await targetPage.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName,
      { x: screenX, y: screenY });
    assert.equal(parentTarget, 'IFRAME', 'The actual pointer target must belong to the native iframe');
    const nativeFrame = await frameElement.contentFrame();
    const nativeTarget = await nativeFrame.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return { tag: element?.tagName, id: element?.id };
    }, point);
    return { box, point, viewport: { width: geometry.documentWidth, height: geometry.documentHeight },
      screenX, screenY, parentTarget, nativeTarget };
  };
  const clickNative = async (frameElement, geometry, point, clickCount = 1, targetPage = page) => {
    const position = await nativePoint(frameElement, geometry, point, targetPage);
    (report.pointerTargets ??= []).push({ ...position, clickCount });
    await targetPage.mouse.click(position.screenX, position.screenY, { clickCount });
  };
  const clickEquation = (frameElement, geometry, clickCount = 1, targetPage = page) =>
    clickNative(frameElement, geometry, geometry.equations[0], clickCount, targetPage);
  const selectDenominator = async (nativeFrame, element, geometry, probe, targetPage = page) => {
    const originalMath = (await nativeFrame.evaluate(nativeMathGeometry)).equations;
    probe.selectionSteps = [];
    const readStep = async action => {
      const state = await nativeFrame.evaluate(nativeEditingState);
      probe.selectionSteps.push({ action, state });
      assert.equal(await element.evaluate(iframe => document.activeElement === iframe), true,
        'Entering a denominator must keep keyboard focus in the actual native iframe');
      assert.equal(state.inputId, 'area_id');
      return state;
    };
    await clickNative(element, geometry, geometry.denominator, 2, targetPage);
    const entry = await readStep('double-click-denominator');
    assert.ok(entry.selectedTypes?.includes(entry.mathSelectionType), 'Double-clicking the fraction must enter native mathematics');
    probe.doubleClickSelectedText = entry.selectedText;
    // Fixed SDK 169 counts clicks itself within 500 ms and ignores DOM detail.
    // Separate these two real gestures so the caret click is not a third click.
    await targetPage.waitForTimeout(600);
    // The native double-click can select the entire fraction. Place a real
    // caret inside its denominator before selecting the character to replace.
    const point = { x: Math.min(geometry.bar.right - .5, (geometry.denominator.x + geometry.bar.right) / 2), y: geometry.denominator.y };
    assert.ok(point.x > geometry.bar.left && point.x < geometry.bar.right);
    probe.caretPoint = point;
    await clickNative(element, geometry, point, 1, targetPage);
    await readStep('single-click-denominator-caret');
    await targetPage.keyboard.press('Shift+ArrowLeft');
    let selected = await readStep('select-left-character');
    if (selected.selectedText?.trim() !== 'b') {
      // A glyph hit may place the caret on either side. These keys change
      // selection only; the final exact text check and saved m:den check remain.
      await targetPage.keyboard.press('ArrowRight');
      await readStep('collapse-left-selection');
      await targetPage.keyboard.press('Shift+ArrowRight');
      selected = await readStep('select-right-character');
    }
    assert.equal(selected.selectedText?.trim(), 'b', 'Real pointer and selection keys must select only the original denominator character');
    assert.ok(selected.selectedTypes?.includes(selected.mathSelectionType));
    assert.deepEqual((await nativeFrame.evaluate(nativeMathGeometry)).equations, originalMath, 'Locating the denominator must not modify the equation');
    probe.before = selected;
  };
  const createReferenceSession = async (name, bytes) => {
    const response = await fetch(controlUrl + '/api/office/sessions', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-thoughtdag-office': '1', origin: controlUrl },
      body: JSON.stringify({ scope: { projectId: 'native-reference', nodeId: name, attachmentId: name },
        name: name + '.docx', content: bytes.toString('base64'), mode: 'edit', lang: 'en' }) });
    assert.equal(response.status, 200, 'The standalone reference must use a separate valid native document session');
    const session = await response.json();
    const route = '/native-reference/' + name;
    const config = JSON.stringify(session.config).replace(/</g, '\\u003c');
    standalonePages.set(route, `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body,#native-reference{margin:0;width:100%;height:100%;overflow:hidden}
      </style></head><body><div id="native-reference"></div><script>
      window.referenceReady=false;window.referenceErrors=[];
      const script=document.createElement('script');script.src=${JSON.stringify(session.apiUrl)};
      script.onload=()=>{const config=${config};config.width='100%';config.height='100%';
        config.events={onDocumentReady:()=>{window.referenceReady=true},onError:e=>window.referenceErrors.push(e.data)};
        window.referenceEditor=new DocsAPI.DocEditor('native-reference',config)};
      document.head.appendChild(script);</script></body></html>`);
    return { session, route };
  };
  const openStandalone = async (name, bytes, viewport) => {
    const { session, route } = await createReferenceSession(name, bytes);
    const referencePage = await context.newPage();
    await referencePage.setViewportSize({ width: viewport.documentWidth, height: viewport.documentHeight });
    referencePage.setDefaultTimeout(90000);
    const reference = { name, sourceRevision: sha256(bytes), errors: [] };
    report.upstreamComparisons.push(reference);
    referencePage.on('pageerror', error => recordPageError(reference, referencePage, error));
    await referencePage.goto(controlUrl + route, { waitUntil: 'domcontentloaded' });
    await referencePage.waitForFunction(() => window.referenceReady, undefined, { timeout: 120000 });
    const element = await referencePage.locator('iframe').first().elementHandle();
    const nativeFrame = await element?.contentFrame();
    assert.ok(nativeFrame, 'The standalone page must contain the real DocsAPI editor iframe');
    await nativeFrame.waitForFunction(nativeMathGeometry, { geometry: true }, { timeout: 120000 });
    reference.capabilities = await nativeFrame.evaluate(nativeCapabilities);
    reference.host = await referencePage.evaluate(() => ({ devicePixelRatio, zoom: getComputedStyle(document.body).zoom,
      transform: getComputedStyle(document.body).transform, scripts: [...document.scripts].map(script => script.src).filter(Boolean) }));
    assert.equal(reference.host.zoom, '1');
    assert.equal(reference.host.transform, 'none');
    assert.equal(reference.capabilities.devicePixelRatio, reference.host.devicePixelRatio);
    assert.deepEqual(await referencePage.evaluate(() => window.referenceErrors), []);
    const sessionHeaders = { 'x-thoughtdag-office': '1', origin: controlUrl, authorization: 'Bearer ' + session.clientToken };
    const status = async () => {
      const response = await fetch(`${controlUrl}/api/office/sessions/${session.id}/status`, { headers: sessionHeaders });
      assert.equal(response.status, 200);
      return response.json();
    };
    const snapshot = async suffix => {
      const previous = (await status()).explicitSaveRevision;
      await referencePage.keyboard.press('Control+s');
      let revision;
      for (const deadline = Date.now() + 60000; Date.now() < deadline;) {
        revision = (await status()).explicitSaveRevision;
        if (revision && revision !== previous) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      assert.ok(revision && revision !== previous, 'Standalone native Ctrl+S must deliver a new signed saved revision');
      const saved = await fetch(`${controlUrl}/api/office/sessions/${session.id}/document?revision=${revision}`, { headers: sessionHeaders });
      assert.equal(saved.status, 200, 'The standalone native document must return its actual saved DOCX');
      const data = await saved.json(), content = Buffer.from(data.content, 'base64');
      const document = await inspectOfficeDocument(content);
      await writeFile(path.join(path.dirname(output), `standalone-${name}-${suffix}.docx`), content);
      await writeFile(path.join(path.dirname(output), `standalone-${name}-${suffix}.xml`), document.source);
      return { document, profile: mathRunProfile(document.source), revision: sha256(content) };
    };
    return { page: referencePage, frame: nativeFrame, frameElement: element, report: reference, snapshot,
      screenshot: suffix => referencePage.screenshot({ path: path.join(path.dirname(output), `standalone-${name}-${suffix}.png`) }),
      close: async () => { assert.deepEqual(reference.errors, []); await referencePage.close(); standalonePages.delete(route); } };
  };
  const diagnoseNativeBootstrap = bytes => bootstrapDiagnosticTask ??= (async () => {
    const previousPhase = report.phases.at(-1);
    phase('independent-native-bootstrap-causal-diagnostic');
    const diagnostic = { kind: 'isolated-DocsAPI-controlled-delay', sourceRevision: sha256(bytes),
      nativeRequestInterception: 'BaseView.js request delay only; no response rewrite', httpCacheDisabled: true,
      delayMs: 1500, errors: [], errorDetails: [], delayedRequests: [], responses: [] };
    report.bootstrapDiagnostic = diagnostic;
    const independent = await browser.newContext({ viewport: { width: 1006, height: 657 }, locale: 'en', serviceWorkers: 'block' });
    const pending = [];
    let referencePage, route;
    try {
      await independent.addInitScript(captureNativeStartupErrors);
      const parentPath = '/web-apps/apps/common/main/lib/component/BaseView.js';
      // This deliberate timing experiment is isolated from functional tests.
      // Only scheduling changes; continue() serves the original native bytes.
      await independent.route(url => url.origin === new URL(documentServer).origin && url.pathname.endsWith(parentPath), async request => {
        const entry = { url: diagnosticUrl(request.request().url()), requestedDelayMs: diagnostic.delayMs };
        diagnostic.delayedRequests.push(entry);
        const started = Date.now();
        await new Promise(resolve => setTimeout(resolve, diagnostic.delayMs));
        entry.actualDelayMs = Date.now() - started;
        await request.continue();
      });
      independent.on('response', response => {
        const url = new URL(response.url());
        if (url.origin !== new URL(documentServer).origin || !url.pathname.endsWith(parentPath)) return;
        const entry = { url: diagnosticUrl(response.url()), status: response.status() };
        diagnostic.responses.push(entry);
        pending.push((async () => {
          const body = await response.body();
          entry.sha256 = sha256(body); entry.bytes = body.length;
          const originalResponse = await fetch(response.url());
          entry.originalStatus = originalResponse.status;
          entry.originalSha256 = sha256(Buffer.from(await originalResponse.arrayBuffer()));
        })().catch(error => { entry.error = diagnosticText(error.message); }));
      });
      ({ route } = await createReferenceSession('bootstrap-timing', bytes));
      referencePage = await independent.newPage();
      referencePage.on('pageerror', error => recordPageError(diagnostic, referencePage, error));
      await referencePage.goto(controlUrl + route, { waitUntil: 'domcontentloaded' });
      await referencePage.locator('iframe').waitFor({ state: 'attached' });
      const element = await referencePage.locator('iframe').elementHandle();
      const nativeFrame = await element.contentFrame();
      assert.ok(nativeFrame);
      await nativeFrame.waitForURL(url => url.origin === new URL(documentServer).origin
        && url.pathname.endsWith('/web-apps/apps/documenteditor/main/index.html'), { waitUntil: 'domcontentloaded', timeout: 60000 });
      let ready = false, parentDefined = false;
      for (const deadline = Date.now() + 60000; Date.now() < deadline;) {
        ready = await referencePage.evaluate(() => window.referenceReady);
        parentDefined = await nativeFrame.evaluate(() => typeof window.Common?.UI?.BaseView === 'function');
        if (ready || (diagnostic.errors.length && parentDefined)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      diagnostic.ready = ready;
      diagnostic.host = await referencePage.evaluate(() => ({ zoom: getComputedStyle(document.body).zoom,
        transform: getComputedStyle(document.body).transform, scripts: [...document.scripts].map(script => script.src).filter(Boolean) }));
      assert.equal(diagnostic.host.zoom, '1'); assert.equal(diagnostic.host.transform, 'none');
      assert.equal(diagnostic.host.scripts.length, 1);
      assert.ok(diagnostic.host.scripts[0].endsWith('/web-apps/apps/api/documents/api.js'));
      assert.deepEqual(await referencePage.evaluate(() => window.referenceErrors), []);
      Object.assign(diagnostic, await inspectBootstrap(nativeFrame, diagnostic.errorDetails));
      await Promise.all(pending);
      assert.equal(diagnostic.delayedRequests.length, 1, 'The causal experiment must delay only the expected parent module once');
      assert.equal(diagnostic.responses.length, 1);
      for (const response of diagnostic.responses) {
        assert.equal(response.error, undefined);
        assert.equal(response.status, 200); assert.equal(response.originalStatus, 200);
        assert.equal(response.sha256, response.originalSha256, 'The delayed native response must be byte-identical to the service original');
      }
      await referencePage.screenshot({ path: path.join(path.dirname(output), 'bootstrap-causal-diagnostic.png') });
      if (ready) {
        assert.deepEqual(diagnostic.errors, []);
        assert.equal(diagnostic.capabilities.hasDocumentApi, true);
        assert.ok(diagnostic.math?.equations.length);
        diagnostic.status = 'ready-under-controlled-parent-delay';
        console.log('BOOTSTRAP DIAGNOSTIC: native startup completes despite the controlled parent delay');
      } else {
        diagnostic.components = verifyBootstrapFailure(diagnostic);
        diagnostic.status = 'confirmed-upstream-dependency-gap';
        report.capabilityLimitations.push({ capability: 'nativeBootstrapDependencyOrdering',
          reason: 'The official UI has empty AMD parent dependencies reproduced in a separate DocsAPI context with a deliberately delayed, byte-identical BaseView response.',
          attribution: 'Controlled timing causality only; this is not a normal-network functional pass.', components: diagnostic.components });
        console.log('UPSTREAM BOOTSTRAP LIMITATION: independent controlled-delay diagnosis confirms the missing native parent dependencies');
      }
      return diagnostic;
    } finally {
      await independent.close();
      if (route) standalonePages.delete(route);
      phase(previousPhase);
    }
  })();
  let { frame, frameElement } = await getFrame();
  await diagnoseNativeBootstrap(original);
  await recordSdkDiagnostics();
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
  assert.ok(report.afterDoubleClick.selectedTypes?.includes(report.afterDoubleClick.mathSelectionType),
    'The real double-click must select the native mathematics editing context');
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
    report.capabilities.middleGreekShortcut = { status: 'supported' };
  } else {
    phase('compare-middle-shortcut-with-standalone-official-editor');
    const reference = await openStandalone('middle-shortcut', original, geometry);
    try {
      const position = await reference.frame.evaluate(nativeMathGeometry, { geometry: true });
      await clickEquation(reference.frameElement, position, 2, reference.page);
      reference.report.before = await reference.frame.evaluate(nativeEditingState);
      assert.ok(reference.report.before.selectedTypes?.includes(reference.report.before.mathSelectionType),
        'The standalone pointer must enter the same native equation editing context');
      await reference.page.keyboard.type('\\alpha ', { delay: 75 });
      await reference.frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      reference.report.after = await reference.frame.evaluate(nativeMathGeometry);
      reference.report.afterState = await reference.frame.evaluate(nativeEditingState);
      assert.equal(reference.report.after?.equations.length, 1);
      const observed = reference.report.after.equations[0].text;
      await reference.screenshot('observed');
      assert.equal(normalizeMath(observed), normalizeMath(middleText),
        'A product-only middle-shortcut failure must not be attributed to upstream');
      assert.ok(observed.includes('\\alpha') && !observed.includes('α'),
        'Only the same observed unconverted shortcut in the standalone engine establishes this limitation');
      recordUpstreamLimitation('middleGreekShortcut', 'A shortcut before existing right-hand content remains linear text.',
        report.midEquationProbe, reference.report);
    } finally { await reference.close(); }
  }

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

  await page.keyboard.type('x_1', { delay: 90 });
  report.middleDivide.beforeSlash = await firstMathText();
  const beforeSlash = normalizeMath(report.middleDivide.beforeSlash);
  assert.ok(beforeSlash.startsWith('x=1') && beforeSlash.lastIndexOf('x') > 0
    && beforeSlash.lastIndexOf('x') < beforeSlash.indexOf('R') && inOrder(beforeSlash, ['R', 'α']),
  'The actual keyboard input must be before both suffix runs before probing slash conversion');
  await page.keyboard.type('/', { delay: 90 });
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

  report.middleDivide.assessment = middleDivisionAssessment(report.middleDivide, report.middleDivide.beforeSaved, report.middleDivide.afterSaved);
  if (Object.values(report.middleDivide.assessment).every(Boolean)) {
    check('A typed middle division preserves the slash, distinct suffix styles, native caret and history in saved OMML');
    report.capabilities.middleStructuredDivision = { status: 'supported' };
  } else {
    phase('compare-middle-division-with-standalone-official-editor');
    const reference = await openStandalone('middle-division', changed, geometry);
    try {
      const position = await reference.frame.evaluate(nativeMathGeometry, { geometry: true });
      await clickEquation(reference.frameElement, position, 2, reference.page);
      for (const key of ['End', 'ArrowLeft', 'Control+b']) await reference.page.keyboard.press(key);
      await reference.page.keyboard.type('R', { delay: 90 });
      await reference.page.keyboard.press('Control+b');
      await reference.page.keyboard.press('ArrowLeft');
      const read = async () => {
        const model = await reference.frame.evaluate(nativeMathGeometry);
        assert.equal(model?.equations.length, 1);
        return model.equations[0].text;
      };
      const probe = { before: await read(), beforeState: await reference.frame.evaluate(nativeEditingState) };
      reference.report.probe = probe;
      const before = await reference.snapshot('before');
      probe.beforeSaved = { ...before.profile, revision: before.revision };
      assert.equal(normalizeMath(probe.before), normalizeMath(report.middleDivide.before), 'Standalone comparison must start with the same equation');
      assert.deepEqual(before.profile.runs, beforeDivide.profile.runs, 'Standalone comparison must have the same two styled suffix runs');
      await reference.screenshot('before');
      await reference.page.keyboard.type('x_1', { delay: 90 });
      probe.beforeSlash = await read();
      assert.equal(normalizeMath(probe.beforeSlash), beforeSlash, 'The standalone keyboard must reach the same proven middle insertion point');
      await reference.page.keyboard.type('/', { delay: 90 });
      await reference.frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      probe.afterInput = await read();
      probe.afterInputState = await reference.frame.evaluate(nativeEditingState);
      await reference.screenshot('input');
      await reference.page.keyboard.press('Control+z');
      probe.undone = await read();
      await reference.page.keyboard.press('Control+y');
      probe.redone = await read();
      await reference.page.keyboard.type('k');
      probe.withCaretText = await read();
      await reference.page.keyboard.press('Backspace');
      probe.afterBackspace = await read();
      const after = await reference.snapshot('saved');
      probe.afterSaved = { ...after.profile, revision: after.revision, structures: after.document.structures };
      probe.assessment = middleDivisionAssessment(probe, probe.beforeSaved, probe.afterSaved);
      await reference.screenshot('saved');
      assert.equal(normalizeMath(probe.afterInput), normalizeMath(report.middleDivide.afterInput),
        'A product-only division failure must not be attributed to upstream');
      assert.deepEqual(probe.assessment, report.middleDivide.assessment,
        'The standalone editor must reproduce the same structural, suffix and caret behavior');
      const unavailable = Object.entries(probe.assessment).filter(([, supported]) => !supported).map(([name]) => name);
      recordUpstreamLimitation('middleStructuredDivision', 'The official engine does not satisfy: ' + unavailable.join(', '),
        report.middleDivide, reference.report);
    } finally { await reference.close(); }
  }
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

  // Collect independent functional coverage without representing the unresolved
  // same-page second native-editor startup as a passing multi-instance test.
  assert.deepEqual(await readCommittedOfficeDocument(page), structuresSave);
  await recordSdkDiagnostics(false);
  assert.deepEqual(report.errors.filter((_, index) => !explainedBootstrapErrors.has(index)), [],
    'Closing a completed scenario must not conceal an unexplained page error');
  Object.assign(report.scenarioIsolation.contexts.at(-1), { status: 'passed', canonicalRevision: sha256(structuresSave) });
  await context.close();
  phase('open-isolated-anonymous-fraction-and-table-interaction-fixture');
  ({ context, page } = await createProductContext('fraction-exit-and-table-interactions'));
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  const interactionId = 'office-interaction-file';
  const interactionOriginal = await createOfficeInteractionFixture();
  const interactionSource = await inspectOfficeDocument(interactionOriginal);
  const initialInteraction = interactionXml(interactionSource.source);
  await writeFile(path.join(path.dirname(output), 'interaction-original.docx'), interactionOriginal);
  await seedOfficeDocument(page, interactionOriginal, { attachmentId: interactionId });
  ({ frame, frameElement } = await getFrame(interactionId));
  const interactionElement = frameElement;
  report.interaction = { source: initialInteraction, tables: [], exits: {} };
  const assertInteractionFocus = async () => {
    assert.equal(await page.evaluate(id => document.activeElement === document.querySelector(`[data-office-frame="${id}"] iframe`), interactionId), true,
      'The current document iframe must retain keyboard focus');
    assert.equal(await interactionElement.evaluate((element, id) => element.isConnected
      && element === document.querySelector(`[data-office-frame="${id}"] iframe`), interactionId), true,
    'The native browsing context must remain the same throughout document interactions');
    assert.equal((await frame.evaluate(nativeEditingState)).inputId, 'area_id');
    assert.equal(await page.locator(`[data-office-document="${interactionId}"]`).first().getAttribute('data-office-ready'), 'true');
  };
  const saveInteraction = async name => {
    await page.waitForFunction(id => document.querySelector(`[data-office-document="${id}"][data-office-dirty="true"]`), interactionId);
    await page.keyboard.press('Control+s');
    await page.waitForFunction(id => document.querySelector(`[data-office-document="${id}"][data-office-dirty="false"][data-office-saving="false"]`), interactionId, { timeout: 120000 });
    await assertInteractionFocus();
    const bytes = await readCommittedOfficeDocument(page, { attachmentId: interactionId });
    const document = await inspectOfficeDocument(bytes);
    const profile = interactionXml(document.source);
    await writeFile(path.join(path.dirname(output), name + '.docx'), bytes);
    await writeFile(path.join(path.dirname(output), name + '.xml'), document.source);
    await page.screenshot({ path: path.join(path.dirname(output), name + '.png') });
    assert.deepEqual(profile.tables.map(table => table.cells), initialInteraction.tables.map(table => table.cells), 'Saving must preserve all anonymous table cell text');
    assert.deepEqual(profile.tables.map(table => table.spans), initialInteraction.tables.map(table => table.spans), 'Saving must preserve the fixed table merged header');
    return { profile, revision: sha256(bytes) };
  };

  phase('type-greek-and-subscript-inside-the-native-denominator');
  await frame.waitForFunction(nativeFractionGeometry);
  const fractionPosition = await frame.evaluate(nativeFractionGeometry);
  report.interaction.fractionPosition = fractionPosition;
  report.interaction.denominator = {};
  await selectDenominator(frame, frameElement, fractionPosition, report.interaction.denominator);
  await page.keyboard.type('\\lambda ', { delay: 75 });
  report.interaction.denominator.afterGreek = await frame.evaluate(nativeMathGeometry);
  await page.keyboard.type('_1 ', { delay: 90 });
  report.interaction.denominator.afterSubscript = await frame.evaluate(nativeMathGeometry);
  await assertInteractionFocus();
  const denominatorSaved = await saveInteraction('denominator-edited');
  report.interaction.denominator.saved = denominatorSaved;
  const denominatorResult = denominatorSaved.profile.fraction;
  assert.equal(denominatorResult.count, 1, 'The original stacked fraction must remain native OMML');
  assert.equal(denominatorResult.numerator, 'α', 'Typing in the denominator must preserve the numerator');
  assert.ok(denominatorResult.denominator.includes('λ') || denominatorResult.denominator.includes('\\lambda'),
    'The actual typed command must be saved inside m:den');
  assert.ok(denominatorResult.denominator.includes('1'), 'The denominator must contain the actual typed subscript value');
  const denominatorStructured = denominatorResult.denominatorSubscripts.some(item => normalizeMath(item.base) === 'λ' && normalizeMath(item.subscript) === '1');
  if (denominatorStructured) {
    report.capabilities.denominatorGreekSubscript = { status: 'supported' };
    check('A real denominator click and typed Greek/subscript shortcuts save inside m:den while preserving the numerator and focus');
  } else {
    const reference = await openStandalone('denominator-end', interactionOriginal, fractionPosition);
    try {
      await reference.frame.waitForFunction(nativeFractionGeometry);
      const target = await reference.frame.evaluate(nativeFractionGeometry);
      await selectDenominator(reference.frame, reference.frameElement, target, reference.report, reference.page);
      await reference.page.keyboard.type('\\lambda ', { delay: 75 });
      await reference.page.keyboard.type('_1 ', { delay: 90 });
      reference.report.after = await reference.frame.evaluate(nativeMathGeometry);
      const saved = await reference.snapshot('saved');
      reference.report.saved = interactionXml(saved.document.source).fraction;
      await reference.screenshot('saved');
      assert.deepEqual(reference.report.saved, denominatorResult, 'A product-only denominator failure must not be attributed to upstream');
      recordUpstreamLimitation('denominatorGreekSubscript', 'The same typed denominator command remains unconverted in the standalone native editor.',
        report.interaction.denominator, reference.report);
    } finally { await reference.close(); }
  }

  const proveBodyCaret = async name => {
    const previousMath = await frame.evaluate(nativeMathGeometry);
    const previousState = await frame.evaluate(nativeEditingState);
    await page.keyboard.type('Qxz', { delay: 60 });
    const typedState = await frame.evaluate(nativeEditingState);
    assert.ok(typedState.plainParagraph.includes('Qxz'), 'The marker must enter ordinary paragraph text outside mathematics');
    assert.deepEqual((await frame.evaluate(nativeMathGeometry)).equations, previousMath.equations, 'Leaving a formula must route typing to the document text');
    for (let index = 0; index < 3; index++) await page.keyboard.press('Backspace');
    assert.equal((await frame.evaluate(nativeEditingState)).plainParagraph, previousState.plainParagraph, 'Backspace must restore the ordinary text after the caret probe');
    assert.deepEqual((await frame.evaluate(nativeMathGeometry)).equations, previousMath.equations);
    await assertInteractionFocus();
    report.interaction.exits[name].bodyCaret = { before: previousState.plainParagraph, typed: typedState.plainParagraph };
  };
  phase('leave-native-math-with-direction-keys');
  report.interaction.exits.arrow = { states: [] };
  let exitState = await frame.evaluate(nativeEditingState);
  assert.ok(exitState.selectedTypes?.includes(exitState.mathSelectionType), 'The direction-key probe must start inside the formula');
  for (let count = 0; count < 12 && exitState.selectedTypes.includes(exitState.mathSelectionType); count++) {
    await page.keyboard.press('ArrowRight');
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    exitState = await frame.evaluate(nativeEditingState);
    report.interaction.exits.arrow.states.push(exitState);
  }
  assert.ok(!exitState.selectedTypes?.includes(exitState.mathSelectionType), 'Native direction keys must move the caret out of the mathematical input box');
  await assertInteractionFocus();
  await page.screenshot({ path: path.join(path.dirname(output), 'math-arrow-exit.png') });
  await proveBodyCaret('arrow');
  report.capabilities.arrowExitsMath = { status: 'supported' };
  check('Native direction keys leave the equation box and continue ordinary text input inside the same document iframe');

  phase('leave-native-math-by-clicking-document-text');
  geometry = await frame.evaluate(nativeMathGeometry, { geometry: true });
  await clickEquation(frameElement, geometry, 2);
  const reentered = await frame.evaluate(nativeEditingState);
  assert.ok(reentered.selectedTypes?.includes(reentered.mathSelectionType));
  await frame.waitForFunction(nativeBodyTextGeometry);
  const bodyPosition = await frame.evaluate(nativeBodyTextGeometry);
  await clickNative(frameElement, bodyPosition, bodyPosition.target);
  exitState = await frame.evaluate(nativeEditingState);
  report.interaction.exits.click = { position: bodyPosition, state: exitState };
  assert.ok(!exitState.selectedTypes?.includes(exitState.mathSelectionType), 'A real click on document text must leave the formula box');
  assert.ok(exitState.plainParagraph.includes('INTERACTION document fixture.'), 'The click must land in the known ordinary paragraph');
  await assertInteractionFocus();
  await page.screenshot({ path: path.join(path.dirname(output), 'math-body-click-exit.png') });
  await proveBodyCaret('click');
  report.capabilities.bodyClickExitsMath = { status: 'supported' };
  check('Clicking ordinary document text exits mathematical editing and keeps the caret and typing inside the document');

  const waitForTable = async (tableIndex, condition = () => true) => {
    let latest = null;
    for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
      const value = await frame.evaluate(nativeTableGeometry, { tableIndex });
      latest = value;
      if (value && condition(value)) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    (report.tableWaitFailures ??= []).push({ tableIndex, latest });
    throw new Error('The fully visible native table borders and expected column widths did not stabilize');
  };
  const hoverTableEdge = async (table, edge) => {
    const point = { x: edge === 'outer' ? table.borders.rightX : table.borders.dividerX, y: table.dragPoint.y };
    const screen = await nativePoint(frameElement, table, point);
    await page.mouse.move(screen.screenX, screen.screenY);
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const hover = await frame.evaluate(({ x, y }) => {
      const result = [];
      for (let element = document.elementFromPoint(x, y); element; element = element.parentElement)
        result.push({ tag: element.tagName, id: element.id, cursor: getComputedStyle(element).cursor });
      return result;
    }, point);
    assert.ok(hover.some(element => element.cursor === 'col-resize'), 'The real pointer must enter the native column-resize context before dragging');
    return { ...screen, hover };
  };
  const verifySavedGrid = (saved, table, index) => {
    assert.equal(saved.profile.tables[index].grid.length, table.widths.length);
    for (let column = 0; column < table.widths.length; column++) assert.ok(
      Math.abs(saved.profile.tables[index].grid[column] * 635 - table.widths[column]) <= 636,
      'Saved tblGrid twips must match every observed native column width');
  };
  for (const [tableIndex, name, edge] of [[0, 'fixed-merged-table', 'inner'], [1, 'autofit-table', 'outer']]) {
    phase('drag-and-restore-' + name);
    let before = null;
    for (let attempt = 0; attempt < 7 && !before; attempt++) {
      before = await frame.evaluate(nativeTableGeometry, { tableIndex });
      if (before) break;
      const canvas = await frame.evaluate(() => {
        const box = document.getElementById('id_viewer').getBoundingClientRect();
        return { documentWidth: innerWidth, documentHeight: innerHeight, target: { x: box.left + box.width * .8, y: box.top + box.height * .7 } };
      });
      const scrollPoint = await nativePoint(frameElement, canvas, canvas.target);
      await page.mouse.move(scrollPoint.screenX, scrollPoint.screenY);
      await page.mouse.wheel(0, 90);
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    assert.ok(before, 'The table must be fully visible and matched to its public table model before dragging');
    const tableProbe = { name, edge, before };
    report.interaction.tables.push(tableProbe);
    const start = await hoverTableEdge(before, edge);
    tableProbe.start = start;
    const edgePosition = value => edge === 'outer' ? value.borders.rightX : value.borders.dividerX;
    const screenScale = start.box.width / before.documentWidth;
    const edgeDisplacement = value => Math.abs(edgePosition(value) - edgePosition(before)) * screenScale;
    await page.screenshot({ path: path.join(path.dirname(output), name + '-before.png') });
    await page.mouse.down();
    await page.mouse.move(start.screenX + 40, start.screenY, { steps: 8 });
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.mouse.up();
    // The native model updates before the canvas repaints. Require both states
    // to reflect the real gesture before checking or using the moved border.
    const resized = await waitForTable(tableIndex, value => value.table.widths.some((width, column) => Math.abs(width - before.table.widths[column]) > 635)
      && edgeDisplacement(value) > 10);
    tableProbe.resized = resized;
    assert.equal(resized.table.id, before.table.id, 'A column resize must keep the native table identity');
    assert.deepEqual(resized.table.cells, before.table.cells);
    const newPoint = await nativePoint(frameElement, resized, { x: edge === 'outer' ? resized.borders.rightX : resized.borders.dividerX, y: resized.dragPoint.y });
    assert.ok(Math.abs(newPoint.screenX - start.screenX) > 10, 'The actual table edge must move with the resize gesture');
    const resizedSaved = await saveInteraction(name + '-resized');
    tableProbe.resizedSaved = resizedSaved;
    verifySavedGrid(resizedSaved, resized.table, tableIndex);

    const refreshed = await waitForTable(tableIndex);
    const returnStart = await hoverTableEdge(refreshed, edge);
    tableProbe.returnStart = returnStart;
    // The native ruler snaps ordinary dragging to 2.5 mm. Use its real Alt
    // precision gesture to return to a width that is not on that grid.
    tableProbe.restoreModifier = 'Alt';
    await page.keyboard.down('Alt');
    try {
      await page.mouse.down();
      await page.mouse.move(start.screenX, returnStart.screenY, { steps: 8 });
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.mouse.up();
    } finally { await page.keyboard.up('Alt'); }
    const tableScreenWidth = (before.borders.rightX - before.borders.leftX) * start.box.width / before.documentWidth;
    const tolerance = before.table.widths.reduce((sum, width) => sum + width, 0) / tableScreenWidth * 2 + 635;
    const restoredTable = await waitForTable(tableIndex, value => value.table.widths.every((width, column) => Math.abs(width - before.table.widths[column]) <= tolerance)
      && edgeDisplacement(value) <= 2);
    tableProbe.restored = restoredTable;
    tableProbe.restoreToleranceEmu = tolerance;
    assert.equal(restoredTable.table.id, before.table.id);
    assert.deepEqual(restoredTable.table.cells, before.table.cells);
    const restoredPoint = await nativePoint(frameElement, restoredTable, { x: edgePosition(restoredTable), y: restoredTable.dragPoint.y });
    assert.ok(Math.abs(restoredPoint.screenX - start.screenX) <= 2, 'The actual table edge must return to its original screen position');
    const restoredSaved = await saveInteraction(name + '-restored');
    tableProbe.restoredSaved = restoredSaved;
    verifySavedGrid(restoredSaved, restoredTable.table, tableIndex);
    await assertInteractionFocus();
    report.capabilities[name] = { status: 'supported' };
    check(`A real ${edge === 'outer' ? 'outer table edge' : 'internal column edge'} drag changes ${name} widths and native Alt-drag restores them in saved DOCX without changing cell text`);
  }
  await recordSdkDiagnostics(false);
  report.confirmedBootstrapErrorIndices = [...explainedBootstrapErrors];
  report.unexplainedErrors = report.errors.filter((_, index) => !explainedBootstrapErrors.has(index));
  assert.deepEqual(report.unexplainedErrors, [], 'Every error outside the separately confirmed initial bootstrap failure remains fatal');
  report.startupReliability ??= 'all-observed-product-startups-ready';
  report.scenarioIsolation.contexts.at(-1).status = 'passed';
  report.roundTripStatus = 'pass';
  report.integrationStatus = 'pass';
  report.status = report.capabilityLimitations.length ? 'pass-with-upstream-limitations' : 'pass';
} catch (error) {
  report.status = 'failed';
  report.integrationStatus = 'failed';
  report.failure = error.stack;
  await page?.screenshot({ path: path.join(path.dirname(output), 'failure.png') }).catch(() => {});
  if (page) {
    report.frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(),
      capabilities: await frame.evaluate(nativeCapabilities).catch(() => null),
      startup: await frame.evaluate(nativeStartupDiagnostics).catch(() => null),
      editing: await frame.evaluate(nativeEditingState).catch(() => null),
      math: await frame.evaluate(nativeMathGeometry).catch(() => null),
      body: (await frame.locator('body').innerText().catch(() => '')).slice(0, 3000) })));
  }
  throw error;
} finally {
  report.confirmedBootstrapErrorIndices = [...explainedBootstrapErrors];
  report.unexplainedErrors = report.errors.filter((_, index) => !explainedBootstrapErrors.has(index));
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser?.close();
  await app?.close();
  if (control?.listening) {
    control.closeAllConnections();
    await new Promise(resolve => control.close(resolve));
  }
  await host.close();
  if (report.integrationStatus === 'pass') await rm(dataRoot, { recursive: true, force: true });
  // On failure leave only the fixture's temporary service state alongside the
  // report so CI artifacts can explain callback/storage failures.
}
