// Integration/lifecycle regression using the real product and a deliberately
// small DocsAPI transport double. This does not test ONLYOFFICE's equations,
// pagination, IME, or DOCX serialization; the real-service test owns those.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { clickDocumentAction, openDocumentMenu } from './fixtures/node-header-actions.mjs';
import { assertDocumentOutline } from './fixtures/original-file-browser.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, inspectOfficeDocument, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';
import { assertOfficeCanvasMotion, measureOfficeCanvasMotion } from './fixtures/office-motion.mjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const output = path.resolve(process.env.OFFICE_UI_OUTPUT ?? 'local-tests/office-document-ui/result.json');
const forceLegacyPlacement = process.env.OFFICE_UI_LEGACY_PLACEMENT === '1';
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
async function highlightedFixture(label, equation) {
  const archive = await JSZip.loadAsync(await createOfficeDocumentFixture(label, equation));
  const xml = await archive.file('word/document.xml').async('string');
  assert.ok(xml.includes('<w:r><w:t>Second paragraph.'), 'The transport fixture must contain the highlight target');
  archive.file('word/document.xml', xml.replace(`<w:p><w:r><w:t>${label} document fixture.`,
    `<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>${label} document fixture.`)
    .replace('<w:r><w:t>Second paragraph.',
    '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Second paragraph.</w:t></w:r><w:r><w:t xml:space="preserve">'));
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
async function previewFixture(bytes) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([595, 842]);
  const { text } = await inspectOfficeDocument(bytes);
  page.drawRectangle({ x: 40, y: 40, width: 515, height: 762, borderWidth: 1, borderColor: rgb(.3, .4, .7) });
  page.drawText(text, { x: 60, y: 760, size: 12, lineHeight: 18, maxWidth: 470, font });
  return Buffer.from(await document.save());
}
const original = await createOfficeDocumentFixture();
const saved = await highlightedFixture('SAVED', 'x=1+α');
const nativeSaved = await highlightedFixture('NATIVE-SAVED', 'x=1+α+β');
const laterDraft = await highlightedFixture('LATER-DRAFT', 'x=1+α+β+γ');
const revision = buffer => createHash('sha256').update(buffer).digest('hex');
const snapshots = new Map([original, saved, nativeSaved, laterDraft].map(bytes => [revision(bytes), bytes]));
const previews = new Map(await Promise.all([...snapshots].map(async ([revision, bytes]) => [revision, await previewFixture(bytes)])));
const mockOrigin = 'https://document-service.test';
const apiPath = '/web-apps/apps/api/documents/api.js';
const sessions = new Map();
const requests = [];
const saves = [];
const draftSaves = [];
const acknowledgements = [];
const report = { engine: 'DocsAPI transport double; no native equation or layout claims', checks: [], errors: [] };
const check = message => { report.checks.push(message); console.log('PASS', message); };
const waitForTransport = async predicate => {
  const deadline = Date.now() + 10000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(predicate(), 'The expected transport request must arrive');
};
let saveResponse;
let holdNextEditorOpen = false;
let releaseEditorOpen;
let failSave = false;
let nextSnapshot = saved;
let browser;
let page;

function mockApi() {
  const instances = [];
  const events = [];
  const stateChanges = [];
  window.__officeMock = { instances, events, stateChanges, destroyed: 0,
    emit(name, data, index = instances.length - 1) {
      if (name === 'onDocumentStateChange') stateChanges.push({ at: performance.timeOrigin + performance.now(),
        source: 'manual', value: typeof data === 'boolean' ? data : null, instance: index });
      instances[index].config.events?.[name]?.({ data });
    },
  };
  window.DocsAPI = { DocEditor: function DocEditor(id, config) {
    const placeholder = document.getElementById(id);
    if (!placeholder) throw new Error('DocsAPI needs a mounted placeholder');
    const frame = document.createElement('iframe');
    frame.dataset.mockOfficeNative = 'true';
    frame.title = 'Native document transport fixture';
    frame.src = 'https://document-service.test/mock-editor?mode=' + config.editorConfig.mode;
    frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
    placeholder.replaceWith(frame);
    const instance = { config, frame, destroyed: false, closeRequests: 0, documents: [],
      destroyEditor() {
        if (instance.destroyed) return;
        instance.destroyed = true;
        window.removeEventListener('message', receive);
        frame.remove();
        window.__officeMock.destroyed++;
      },
      requestClose() { instance.closeRequests++; config.events?.onRequestClose?.(); },
      denyEditingRights() { frame.contentWindow?.postMessage({ type: 'readonly' }, 'https://document-service.test'); },
      downloadAs() { events.push('downloadAs'); },
    };
    const receive = event => {
      if (event.source !== frame.contentWindow || event.origin !== 'https://document-service.test') return;
      if (event.data.type === 'ready') {
        instance.documents.push(event.data.documentId);
        config.events?.onAppReady?.();
        config.events?.onDocumentReady?.();
      } else if (event.data.type === 'dirty') {
        stateChanges.push({ at: performance.timeOrigin + performance.now(), source: 'iframe-message',
          value: true, instance: instances.indexOf(instance) });
        events.push('dirty'); config.events?.onDocumentStateChange?.({ data: true });
      } else if (event.data.type === 'native-save') {
        events.push('native-save');
        void window.__officeMockSave();
      }
    };
    window.addEventListener('message', receive);
    instances.push(instance);
    return instance;
  } };
}

const mockEditorHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{height:100%;margin:0;font:16px Arial}main{height:100%;box-sizing:border-box;background:white;padding:28px}
textarea{box-sizing:border-box;width:100%;height:60%;font:20px Arial;resize:none}
</style></head><body><main><p>Native document transport fixture</p><button type="button" data-native-save>Native Save</button><textarea aria-label="Document input">ORIGINAL</textarea></main><script>
const input = document.querySelector('textarea');
window.__officeDocumentIdentity = crypto.randomUUID();
window.__officeMockInputMessages = [];
input.readOnly = new URLSearchParams(location.search).get('mode') === 'view';
input.addEventListener('input', () => {
  window.__officeMockInputMessages.push({ at: performance.timeOrigin + performance.now(), value: true });
  parent.postMessage({type:'dirty'}, '*');
});
document.querySelector('[data-native-save]').addEventListener('click', () => parent.postMessage({type:'native-save'}, '*'));
window.addEventListener('message', event => {if(event.data.type === 'readonly') input.readOnly = true;});
parent.postMessage({type:'ready',documentId:window.__officeDocumentIdentity}, '*');
</script></body></html>`;

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error',
  server: { hmr: false, watch: null, open: false,
    // The same driver can test an isolated baseline with symlinked dependencies.
    fs: { allow: [process.cwd(), fileURLToPath(new URL('..', import.meta.url))] } } });
await mkdir(path.dirname(output), { recursive: true });

try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  // Let the browser propagate each embedding element's color scheme into
  // the cross-origin editor instead of emulating a fixed scheme in all frames.
  const context = await browser.newContext({ viewport: { width: 1560, height: 1060 }, locale: 'en', colorScheme: null,
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(legacyPlacement => {
    if (legacyPlacement) Object.defineProperty(Element.prototype, 'moveBefore', { configurable: true, value: undefined });
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'en');
  }, forceLegacyPlacement);
  await context.exposeBinding('__officeMockSave', () => {
    const session = [...sessions.values()].find(session => session.mode === 'edit');
    session.content = nativeSaved.toString('base64');
    session.draftRevision = revision(nativeSaved);
    session.explicitSaveRevision = session.draftRevision;
    session.recoveredDraft = true;
  });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === mockOrigin && url.pathname === apiPath) {
      return route.fulfill({ contentType: 'application/javascript', body: `(${mockApi.toString()})();` });
    }
    if (url.origin === mockOrigin && url.pathname === '/mock-editor') {
      return route.fulfill({ contentType: 'text/html', body: mockEditorHtml });
    }
    if (url.pathname.startsWith('/api/office/')) {
      const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type,x-thoughtdag-office,authorization',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Expose-Headers': 'x-document-revision' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const requestBody = request.postDataJSON();
      requests.push({ method: request.method(), path: url.pathname, headers: request.headers(), body: requestBody,
        purpose: requestBody?.purpose ?? url.searchParams.get('purpose') });
      const json = (body, status = 200) => route.fulfill({ status, headers, json: body });
      if (url.pathname === '/api/office/runtime') return json({ mode: 'server', editors: [],
        server: { configured: true, available: true }, local: { configured: false, available: false } });
      if (url.pathname === '/api/office/health') return json({ configured: true, available: true });
      if (url.pathname === '/api/office/sessions' && request.method() === 'POST') {
        const body = request.postDataJSON();
        const key = JSON.stringify([body.scope, body.mode, body.mode === 'view' ? revision(Buffer.from(body.content, 'base64')) : '']);
        let session = sessions.get(key);
        if (!session) {
          session = { id: 'session-' + (sessions.size + 1), clientToken: 'fixture-client-token-' + (sessions.size + 1),
            baseRevision: revision(Buffer.from(body.content, 'base64')), draftRevision: revision(Buffer.from(body.content, 'base64')),
            content: body.content, recoveredDraft: false, scope: body.scope };
          sessions.set(key, session);
        }
        session.mode = body.mode;
        if (holdNextEditorOpen && body.mode === 'edit') {
          holdNextEditorOpen = false;
          await new Promise(resolve => { releaseEditorOpen = resolve; });
        }
        return json({ ...session, apiUrl: mockOrigin + apiPath, config: {
          documentType: 'word', type: 'desktop', height: '100%', width: '100%',
          document: { fileType: 'docx', key: session.id, title: body.name, url: mockOrigin + '/source',
            permissions: { edit: body.mode === 'edit', download: true, print: true } },
          editorConfig: { mode: body.mode, lang: body.lang, callbackUrl: mockOrigin + '/callback',
            customization: { uiTheme: 'theme-system', autosave: true, forcesave: true } }, token: 'signed-config-token-fixture',
        } });
      }
      const [, id, action] = /^\/api\/office\/sessions\/([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
      const session = [...sessions.values()].find(item => item.id === id);
      if (!session) return json({ error: 'Unknown test session' }, 404);
      assert.equal(request.headers().authorization, 'Bearer ' + session.clientToken, 'Session controls carry the scoped credential');
      if (action === 'status') return json({ baseRevision: session.baseRevision, draftRevision: session.draftRevision,
        recoveredDraft: session.draftRevision !== session.baseRevision, hasDraft: session.draftRevision !== session.baseRevision,
        ...(session.explicitSaveRevision ? { explicitSaveRevision: session.explicitSaveRevision } : {}) });
      if (action === 'close') {
        const { expectedDraftRevision, expectedBaseRevision, discard } = request.postDataJSON();
        assert.equal(expectedDraftRevision, session.draftRevision);
        assert.equal(expectedBaseRevision, session.baseRevision);
        if (!discard) assert.equal(session.baseRevision, session.draftRevision);
        session.draftRevision = session.baseRevision;
        return json({ closed: true });
      }
      if (action === 'save') {
        const explicit = request.postDataJSON()?.purpose !== 'reading';
        (explicit ? saves : draftSaves).push(request.postDataJSON());
        if (explicit && failSave) return json({ error: 'Document service did not return a snapshot', code: 'save_timeout' }, 504);
        // Background assembly is immediately available and never counts as
        // an explicit attachment commit. Only the deliberate save gate waits.
        const snapshot = nextSnapshot;
        if (explicit) await new Promise(resolve => { saveResponse = resolve; });
        session.content = snapshot.toString('base64');
        session.draftRevision = revision(snapshot);
        session.recoveredDraft = true;
        return json({ baseRevision: session.baseRevision, draftRevision: session.draftRevision, content: session.content });
      }
      if (action === 'ack') {
        const body = request.postDataJSON();
        assert.ok([revision(saved), revision(nativeSaved), revision(laterDraft)].includes(body.revision),
          'Acknowledgement identifies an issued immutable snapshot');
        acknowledgements.push(body);
        session.baseRevision = body.revision;
        session.recoveredDraft = session.baseRevision !== session.draftRevision;
        if (session.explicitSaveRevision === body.revision) delete session.explicitSaveRevision;
        return json({ baseRevision: session.baseRevision, draftRevision: session.draftRevision, acknowledged: true });
      }
      if (action === 'document') {
        const wanted = url.searchParams.get('revision');
        const bytes = wanted ? snapshots.get(wanted) : Buffer.from(session.content, 'base64');
        assert.ok(bytes, 'The client may only fetch an existing immutable snapshot');
        return json({ baseRevision: session.baseRevision, draftRevision: revision(bytes), content: bytes.toString('base64') });
      }
      if (action === 'preview') {
        const wanted = url.searchParams.get('revision');
        const bytes = previews.get(wanted);
        assert.ok(bytes, 'A reading projection must identify an existing immutable DOCX revision');
        return route.fulfill({ headers: { ...headers, 'x-document-revision': wanted }, contentType: 'application/pdf', body: bytes });
      }
      return json({ error: 'Unhandled mock endpoint' }, 404);
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => report.errors.push(error.message));
  if (process.env.OFFICE_UI_DEBUG) {
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    page.on('requestfailed', request => console.error(request.failure()?.errorText, request.url()));
    page.on('response', response => { if (response.status() >= 400) console.error(response.status(), response.url()); });
  }
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  report.placement = { forcedLegacy: forceLegacyPlacement,
    statePreservingMove: await page.evaluate(() => typeof Element.prototype.moveBefore === 'function') };
  if (forceLegacyPlacement) assert.equal(report.placement.statePreservingMove, false,
    'The compatibility profile must exercise a browser without state-preserving DOM moves');
  await seedOfficeDocument(page, original);
  const document = page.locator('[data-office-document="office-file"]').first();
  await document.waitFor();
  await alignOfficeCanvas(page);
  await document.locator(`[data-office-preview-revision="${revision(original)}"] .tdag-textlayer`).waitFor();
  assert.equal(await page.locator('iframe[data-mock-office-native]').count(), 0,
    'Reading a document uses converted pages without creating an editor iframe');
  assert.equal(await document.locator('[data-docx-preview]').count(), 0,
    'The office provider must not display the old extracted-text preview');
  check('An unopened document paints an authenticated PDF reading projection without starting the native editor');
  const checkFloatingEdit = async (label, surface = document) => {
    const button = surface.locator('.office-document-open[data-office-floating-edit]');
    assert.equal(await button.getAttribute('aria-label'), label);
    assert.ok(await button.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(el.ownerDocument.elementFromPoint(x + width / 2, y + height / 2));
    }), label + ' receives pointer input in the document corner');
    const size = await button.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const parent = el.parentElement.getBoundingClientRect();
      return [rect.height, parent.right - rect.right, parent.bottom - rect.bottom].map(n => Math.round(n / el.currentCSSZoom));
    });
    assert.deepEqual(size, [26, 8, 8], label + ' matches the pager height and corner inset');
  };
  await checkFloatingEdit('Edit document');
  await assertDocumentOutline(page, 'office-node');
  const nodeHeader = page.locator('.material-header[data-file-header="office-file"]');
  assert.equal(await nodeHeader.locator('.material-file-name').textContent(), 'Equations.docx');
  assert.equal(await page.locator('.material-content [data-file-header="office-file"]').count(), 0);
  await assertControlLayout(nodeHeader, 'Canvas file and document commands', {
    required: ['[data-node-header-menu]', '[data-node-header-delete]'],
    singleRow: 'button, .material-file-name',
  });
  const nodeMenu = await openDocumentMenu(nodeHeader);
  await nodeMenu.locator('[data-office-export]').waitFor();
  await assertControlLayout(nodeMenu, 'Canvas document menu', {
    required: ['[data-document-freeze]', '[data-office-export]', '[data-office-settings-entry]'],
  });
  assert.equal(await nodeMenu.locator('[data-document-delete-node]').isVisible(), false, 'The visible header trash action is not repeated');
  await page.keyboard.press('Escape');
  await nodeMenu.waitFor({ state: 'detached' });
  const hitCursor = locator => locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const target = document.elementFromPoint(x + width / 2, y + height / 2);
    return element.contains(target) ? getComputedStyle(target).cursor : 'obscured';
  });
  assert.equal(await nodeHeader.locator('[data-office-save]').count(), 0, 'Reading has no inactive save command');
  await nodeHeader.locator('.material-file-name').dblclick();
  const firstReader = page.locator('[data-reader-body] [data-office-document="office-file"]');
  await firstReader.locator('.tdag-textlayer').first().waitFor();
  const heading = page.locator('[data-reader-heading]');
  const readerMore = heading.locator('[data-document-more]');
  const checkHeading = async (scenario, ...actions) => {
    await assertControlLayout(heading, scenario, {
      selector: 'button, summary, select',
      required: [...actions, '[data-document-more]', '[data-reader-locate-source]', '[data-material-reader-close]'],
      singleRow: 'button, summary, select, .reader-heading-identity',
    });
    assert.equal(await heading.locator('[data-document-freeze], [data-structure-open], [data-office-export], [data-office-close], [data-office-settings-entry]').count(),
      0, scenario + ' keeps secondary actions in the menu');
    assert.equal(await readerMore.getAttribute('aria-label'), 'More document actions');
  };
  await checkHeading('Office reader before editing');
  assert.equal(await heading.locator('[data-office-open]').count(), 0);
  await checkFloatingEdit('Edit document', firstReader);
  const pen = firstReader.locator('[data-office-ink="highlight"]');
  const inkColor = firstReader.locator('[data-office-ink-color]');
  const eraser = firstReader.locator('[data-office-ink="erase"]');
  const highlights = firstReader.locator('[data-pdf-highlight-toggle]');
  const canvasHighlights = page.locator('.react-flow__node[data-id="office-node"] [data-pdf-highlight-toggle]');
  const highlightList = firstReader.locator('[data-pdf-highlight-list]');
  const viewport = firstReader.locator('.pdf-page-viewport');
  const checkHighlightCount = async count => {
    for (const button of [highlights, canvasHighlights]) {
      await button.waitFor();
      assert.equal(await button.getAttribute('aria-label'), 'Highlights ' + count);
    }
  };
  await checkHighlightCount(0);
  await highlights.click();
  await highlightList.locator('[data-empty-highlights]').waitFor();
  await page.keyboard.press('Escape');
  await highlightList.waitFor({ state: 'hidden' });
  assert.equal(await highlights.getAttribute('aria-expanded'), 'false');
  const mark = firstReader.locator('[data-pdf-annotation]').first();
  const run = firstReader.locator('.tdag-textlayer span').filter({ hasText: 'Second paragraph.' }).first();
  assert.equal(await inkColor.evaluate(input => input.list.options.length), 8);
  await inkColor.fill('#00ffff');
  await pen.click();
  await run.scrollIntoViewIfNeeded();
  const line = await run.evaluate(el => {
    const range = new Range();
    const start = el.textContent.indexOf('Second paragraph.');
    range.setStart(el.firstChild, start);
    range.setEnd(el.firstChild, start + 'Second paragraph.'.length);
    return range.getBoundingClientRect().toJSON();
  });
  assert.ok(line);
  await page.mouse.move(line.x + 1, line.y + line.height / 2);
  await page.mouse.down();
  await page.mouse.move(Math.ceil(line.x + line.width), line.y + line.height / 2, { steps: 12 });
  await page.mouse.up();
  await mark.waitFor();
  assert.equal(await mark.evaluate(el => el.style.backgroundColor), 'rgb(0, 255, 255)');
  await document.locator('[data-pdf-annotation]').first().waitFor({ state: 'attached' });
  assert.equal(await page.locator('[data-reader-clip-markdown]').count(), 0);
  const inspectInk = () => page.evaluate(rev => {
    const file = window.__store.getState().nodes.find(n => n.id === 'office-node').data.attachments.find(a => a.id === 'office-file');
    const marks = file.officeReadingMarks?.[rev] ?? [];
    return [marks.length, !!marks[0]?.text, !!file.pdfAnnotations, !!file.pdfFileRevision];
  }, revision(original));
  assert.deepEqual(await inspectInk(), [1, false, false, false]);
  await checkHighlightCount(1);
  // Move the mark out of sight even when the single-page fixture fits at 100%.
  for (let step = 0; step < 8; step++) await firstReader.locator('[data-page-plus]').click();
  await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; element.scrollLeft = element.scrollWidth; });
  const offscreen = await mark.evaluate(el => {
    const rect = el.getBoundingClientRect(), port = el.closest('.pdf-page-viewport').getBoundingClientRect();
    return rect.bottom < port.top || rect.right < port.left;
  });
  assert.ok(offscreen);
  await highlights.click();
  const row = highlightList.locator('[data-pdf-highlight-row]');
  await row.getByText(/Second paragraph\./).first().waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await highlights.getAttribute('aria-expanded'), 'true');
  await row.locator('[data-pdf-highlight-page="1"]').click();
  await highlightList.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => {
    const port = document.querySelector('[data-reader-body] [data-office-document="office-file"] .pdf-page-viewport');
    const rect = port?.querySelector('[data-pdf-annotation]')?.getBoundingClientRect();
    const bounds = port?.getBoundingClientRect();
    return rect?.height && rect.top >= bounds.top && rect.bottom <= bounds.bottom && rect.left >= bounds.left && rect.right <= bounds.right;
  });
  assert.equal(await highlights.getAttribute('aria-expanded'), 'false');
  await firstReader.locator('[data-page-reset]').click();
  assert.deepEqual(await inspectInk(), [1, false, false, false], 'Opening the list must not persist the selected text');
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  check('Office highlight counts stay visible on both surfaces and a list excerpt locates its mark inside the current reader');
  await eraser.click();
  await mark.click();
  await mark.waitFor({ state: 'hidden' });
  assert.deepEqual(await inspectInk(), [0, false, false, false]);
  await checkHighlightCount(0);
  await page.evaluate(() => window.__store.getState().undo());
  await mark.waitFor();
  await checkHighlightCount(1);
  // Recreate the geometry as it would be read from disk. No in-memory
  // selection or cached excerpt should be required to populate the list.
  await page.evaluate(() => {
    const state = window.__store.getState();
    const file = state.nodes.find(n => n.id === 'office-node').data.attachments.find(a => a.id === 'office-file');
    state.setAttachmentData('office-node', file.id, { officeReadingMarks: structuredClone(file.officeReadingMarks) });
  });
  await highlights.click();
  await row.getByText(/Second paragraph/).first().waitFor();
  assert.deepEqual(await inspectInk(), [1, false, false, false]);
  await row.locator('[data-office-erase-highlight]').click();
  await highlightList.locator('[data-empty-highlights]').waitFor();
  await checkHighlightCount(0);
  await page.keyboard.press('Escape');
  await highlightList.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.__store.getState().undo());
  await mark.waitFor();
  await checkHighlightCount(1);
  await eraser.click();
  await page.evaluate(() => window.__store.getState().redo());
  await mark.waitFor({ state: 'hidden' });
  await checkHighlightCount(0);
  await page.keyboard.press('Escape');
  assert.equal(await eraser.getAttribute('aria-pressed'), 'false');
  check('Office reading marks share the node and reader, support erase and undo, and keep source bytes and quoted text out of the mark');
  assert.equal(await heading.locator('[data-office-save]').count(), 0);
  assert.equal(await page.locator('iframe[data-mock-office-native]').count(), 0);
  await readerMore.press('ArrowDown');
  assert.equal(await readerMore.getAttribute('aria-expanded'), 'true');
  const readingMenu = await openDocumentMenu(heading);
  await assertControlLayout(readingMenu, 'Reader document menu', {
    required: ['[data-document-freeze]', '[data-structure-open]', '[data-office-export]', '[data-office-settings-entry]'],
  });
  assert.equal(await readingMenu.locator('[data-office-close], [data-document-delete-node], [data-attachment-remove]').count(), 0);
  assert.ok(await readingMenu.getByRole('menuitem').first().evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await readingMenu.waitFor({ state: 'detached' });
  assert.ok(await readerMore.evaluate(button => document.activeElement === button), 'Escape leaves the reader open and restores menu focus');
  await clickDocumentAction(heading, '[data-structure-open]');
  const structure = page.locator('[data-structure-manager] .st-dialog');
  await structure.waitFor();
  await page.keyboard.press('Escape');
  await structure.waitFor({ state: 'hidden' });
  assert.ok(await readerMore.evaluate(button => document.activeElement === button), 'Closing the ruler returns to the reader menu trigger');
  const position = await viewport.evaluate(element => { element.scrollTop = 128; return element.scrollTop; });
  await clickDocumentAction(heading, '[data-office-settings-entry]');
  await page.locator('[data-office-return]').click();
  await page.locator('[data-settings-panel]').waitFor({ state: 'hidden' });
  assert.equal(await viewport.evaluate(element => element.scrollTop), position);
  assert.equal(await page.locator('iframe[data-mock-office-native]').count(), 0);
  await heading.locator('[data-material-reader-close]').click();
  await firstReader.waitFor({ state: 'detached' });
  check('Opening the reader and returning from document settings preserve reading position without starting an editor');
  const open = document.locator('[data-office-open]');
  if (await open.count()) await open.click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  const native = page.frameLocator('iframe[data-mock-office-native]');
  const input = native.getByRole('textbox', { name: 'Document input' });
  const clickNative = async (target, clickCount = 1, frameLocator = page.locator('iframe[data-mock-office-native]'), requestedCamera = null) => {
    const measure = async () => ({
      local: await target.evaluate(element => {
        const box = element.getBoundingClientRect();
        const x = box.left + Math.min(30, box.width / 2), y = box.top + Math.min(20, box.height / 2);
        return { x, y, width: innerWidth, height: innerHeight,
          hit: element.contains(document.elementFromPoint(x, y)) };
      }),
      outer: await frameLocator.boundingBox(),
    });
    // A save error or status notice changes the owner host's top edge, and
    // the body overlay follows on animation frames. Wait for the real frame
    // and target geometry to settle before translating a native mouse click.
    let previous = await measure(), current, stable = false;
    const measurements = [previous];
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      current = await measure();
      measurements.push(current);
      if (JSON.stringify(previous) === JSON.stringify(current)) { stable = true; break; }
      previous = current;
    }
    assert.ok(stable, 'The native target and overlay geometry must settle before the pointer action');
    const { local, outer } = current;
    assert.ok(local.hit && outer, 'The native control owns its visible hit region');
    const x = outer.x + local.x * outer.width / local.width;
    const y = outer.y + local.y * outer.height / local.height;
    const hitSnapshot = await frameLocator.evaluate((frame, { x, y }) => {
      const describe = element => {
        if (!element) return null;
        const style = getComputedStyle(element), rect = element.getBoundingClientRect();
        return { tag: element.tagName, id: element.id, className: element.getAttribute('class'),
          rect: [rect.x, rect.y, rect.width, rect.height], clipPath: style.clipPath,
          inert: element.inert, inertAncestor: !!element.closest('[inert]'),
          pointerEvents: style.pointerEvents, visibility: style.visibility,
          zoom: style.zoom, transform: style.transform, zIndex: style.zIndex };
      };
      const viewport = document.querySelector('.react-flow__viewport');
      const matrix = viewport ? new DOMMatrixReadOnly(getComputedStyle(viewport).transform) : null;
      return { hit: document.elementFromPoint(x, y)?.matches('iframe[data-mock-office-native]'),
        flowState: window.__rf.getViewport(),
        domMatrix: matrix && { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f },
        frame: describe(frame), root: describe(frame?.closest('[data-office-frame]')),
        stack: document.elementsFromPoint(x, y).map(describe) };
    }, { x, y });
    (report.pointerTargets ??= []).push({ local, outer, x, y, clickCount,
      requestedCamera, measurements, hitSnapshot });
    assert.ok(hitSnapshot.hit, 'The native iframe owns the outer pointer hit region');
    await page.mouse.click(x, y, { clickCount });
  };
  await input.waitFor();
  await assertDocumentOutline(page, 'office-node');
  check('PDF preview and native editor leave the full rounded selection outline visible');
  const instanceHandle = await page.locator('iframe[data-mock-office-native]').elementHandle();
  const nativeContext = await instanceHandle.contentFrame();
  const documentIdentity = await nativeContext.evaluate(() => window.__officeDocumentIdentity);
  assert.ok(documentIdentity, 'The iframe fixture exposes a browsing-context identity');
  const assertNativeContext = async label => {
    assert.ok(await instanceHandle.evaluate(element => element.isConnected
      && element === document.querySelector('iframe[data-mock-office-native]')), `${label}: the iframe element stays connected`);
    assert.equal(await nativeContext.evaluate(() => window.__officeDocumentIdentity), documentIdentity,
      `${label}: reusing the DOM element must also preserve its browsing context`);
    assert.deepEqual(await page.evaluate(() => window.__officeMock.instances[0].documents), [documentIdentity],
      `${label}: the editor must not navigate or reload during placement changes`);
  };
  assert.equal(await page.locator('[data-superdoc-editor="office-file"]').count(), 0);
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  const sessionRequest = requests.find(request => request.method === 'POST' && request.path === '/api/office/sessions' && request.body.mode === 'edit');
  assert.equal(sessionRequest.body.content, original.toString('base64'));
  assert.equal(sessionRequest.body.mode, 'edit');
  assert.ok(sessionRequest.body.scope.projectId && sessionRequest.body.scope.nodeId === 'office-node'
    && sessionRequest.body.scope.attachmentId === 'office-file');
  check('The configured provider opens the original DOCX in one native iframe with document-scoped identity');

  const inputGeometry = await input.evaluate(element => {
    const box = element.getBoundingClientRect();
    const x = box.left + Math.min(30, box.width / 2), y = box.top + Math.min(20, box.height / 2);
    return { x, y, width: innerWidth, height: innerHeight, hit: document.elementFromPoint(x, y) === element,
      rect: { x: box.x, y: box.y, width: box.width, height: box.height } };
  });
  const iframeGeometry = await page.locator('iframe[data-mock-office-native]').boundingBox();
  report.inputGeometry = { input: inputGeometry, iframe: iframeGeometry };
  assert.ok(inputGeometry.hit, 'The native document input owns its painted hit region');
  await page.mouse.dblclick(iframeGeometry.x + inputGeometry.x * iframeGeometry.width / inputGeometry.width,
    iframeGeometry.y + inputGeometry.y * iframeGeometry.height / inputGeometry.height);
  assert.ok(await input.evaluate(element => document.activeElement === element), 'The real pointer enters the native document input');
  await input.fill('UNCOMMITTED TRANSPORT INPUT');
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"]'));
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME');
  assert.equal(await page.locator('[data-docx-equation-editor]').count(), 0);
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  assert.equal(await document.getAttribute('data-office-dirty'), 'true');
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  check('Native iframe typing owns focus; transmission completion and outside focus do not commit the attachment');

  const ruler = page.locator('[data-overview-ruler-mark][data-ruler-kind="highlight"]').first();
  await ruler.waitFor();
  const draftRulerHandle = await ruler.getAttribute('data-overview-ruler-mark');
  assert.ok(draftRulerHandle.startsWith('ruler/mark/office-file/'));
  assert.ok(draftSaves.length > 0, 'The sent edit is assembled through the reading-only snapshot request');
  assert.equal(acknowledgements.length, 0);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  await ruler.click();
  await page.waitForFunction(() => document.querySelector('[data-office-frame="office-file"]')?.hidden);
  await assertNativeContext('Parked while reading the highlighted draft');
  await document.locator(`[data-office-preview-revision="${revision(saved)}"] .tdag-textlayer`).waitFor();
  await page.waitForFunction(() => [...(CSS.highlights?.get('ruler-destination') ?? [])]
    .map(range => range.toString()).join('').replace(/\s+/g, '').includes('Secondparagraph.'));
  assert.equal(await document.locator('[data-pdf-mode], [data-pdf-save], [data-pdf-comment-pin]').count(), 0,
    'The DOCX reading projection cannot create a second PDF annotation store');
  await checkFloatingEdit('Continue editing');
  await document.locator('[data-office-ink="highlight"]').waitFor();
  await document.locator('[data-office-ink="erase"]').waitFor();
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(acknowledgements.length, 0);
  await page.locator('[data-office-open]').click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  await assertNativeContext('Returned from the draft projection');
  check('A native draft highlight appears on the node ruler, opens the matching PDF passage, and returns to the same unsaved editor');

  for (const storage of ['inline', 'vault']) {
    const migration = await page.evaluate(async storage => {
      const vault = await import('/src/lib/attachment-vault.ts');
      const { getOfficeSession } = await import('/src/lib/office-document-session.ts');
      const state = window.__store.getState();
      const source = state.nodes.find(node => node.id === 'office-node').data.attachments[0];
      const migrated = await (storage === 'inline' ? vault.inlineVaultedAttachment(source) : vault.internAttachment(source));
      const before = await vault.loadDocumentContent(source), after = await vault.loadDocumentContent(migrated);
      window.__store.setState({ nodes: state.nodes.map(node => node.id !== 'office-node' ? node
        : { ...node, data: { ...node.data, attachments: [migrated] } }) });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const session = getOfficeSession(window.__projects.getState().activeId, 'office-node', migrated);
      if (session.sourceCheck) await session.sourceCheck;
      return { bytesEqual: before === after, conflict: session.conflict, dirty: session.dirty };
    }, storage);
    assert.deepEqual(migration, { bytesEqual: true, conflict: false, dirty: true },
      'Moving identical DOCX bytes between inline and vault storage must preserve the active draft');
    assert.deepEqual(await readCommittedOfficeDocument(page), original);
    assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
    assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  }
  check('Inline and vault storage migration of identical DOCX bytes preserves the native draft without a false conflict or reload');

  await input.focus();
  await input.press('End');
  await page.keyboard.type(' UNDO-PROBE');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  const draftMenu = await openDocumentMenu(nodeHeader);
  await draftMenu.getByRole('menuitem', { name: 'View details', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-office-document="office-file"]').length >= 2);
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-reader-body] [data-office-host]');
    const frame = document.querySelector('[data-office-frame="office-file"]');
    if (!host || !frame) return false;
    const h = host.getBoundingClientRect(), f = frame.getBoundingClientRect();
    return Math.abs(h.left - f.left) < 2 && Math.abs(h.top - f.top) < 2;
  });
  assert.ok(await instanceHandle.evaluate(element => element.isConnected));
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  await assertNativeContext('Canvas to reader handoff');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT UNDO-PROBE');
  await input.focus();
  await page.keyboard.press('Control+z');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT', 'The native undo stack survives a host move');
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT UNDO-PROBE', 'The native redo stack survives a host move');
  await page.keyboard.press('Control+z');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  check('Moving the live editor to the reader preserves its browsing context and native undo/redo history');
  const reader = page.locator('[data-reader-body] [data-office-document="office-file"]');
  assert.equal(await reader.evaluate(el => getComputedStyle(el).cursor), 'default', 'The reader owns the live editor');
  assert.equal(await page.locator('.react-flow__node [data-office-document="office-file"]').evaluate(el => getComputedStyle(el).cursor),
    'pointer', 'The canvas can reclaim the editor');
  await heading.locator('[data-office-status]').waitFor();
  assert.equal(await reader.locator('.office-document-chrome, .office-document-actions, .office-document-notice').count(), 0);
  assert.equal(await heading.locator('.reader-heading-views').count(), 0, 'No tab for a single body view');
  const readerSave = heading.locator('[data-office-save]');
  const previousWidth = await page.evaluate(() => window.__ui.getState().readerWidth);
  const divider = page.locator('[data-reader-resize]');
  assert.equal(await hitCursor(divider), 'col-resize');
  const edge = await divider.boundingBox();
  const x = edge.x + edge.width / 2, y = edge.y + edge.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x - 30, y);
  await page.mouse.up({ button: 'right' });
  assert.equal(await page.evaluate(() => window.__ui.getState().readerWidth), previousWidth, 'Ignore a secondary drag');
  await readerSave.focus();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 65, y, { steps: 3 });
  await page.locator('[data-reader-resize-overlay]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-reader-resize-overlay]').waitFor({ state: 'detached' });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__ui.getState().readerWidth), previousWidth, 'Escape restores the previous width');
  assert.ok(await readerSave.evaluate(element => document.activeElement === element), 'Escape retains the focused reader control');
  await input.focus();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(100, y, { steps: 5 });
  await page.waitForFunction(() => window.__ui.getState().readerWidth === 380);
  assert.equal(await page.evaluate(y => getComputedStyle(document.elementFromPoint(100, y)).cursor, y), 'col-resize',
    'The resize cursor stays over the editor past the minimum width');
  await page.mouse.up();
  assert.equal(await divider.getAttribute('data-resizing'), null);
  assert.ok(await input.evaluate(element => document.activeElement === element), 'Resizing never takes focus from the native input');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  await assertNativeContext('Narrowing the reader');
  const dock = page.locator('[data-reader-docked]');
  const dockWidth = () => dock.evaluate(el => el.offsetWidth);
  await divider.dblclick();
  const fittedWidth = await dockWidth();
  assert.ok(fittedWidth > 850, 'An editor without live geometry fits a paper sheet and its surrounding controls');
  assert.ok(await input.evaluate(element => document.activeElement === element), 'Fitting leaves focus in the editor');
  await divider.dblclick();
  assert.equal(await dockWidth(), 380, 'A second double-click restores the custom width');
  assert.ok(await input.evaluate(element => document.activeElement === element), 'Restoring the width leaves focus in the editor');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  await assertNativeContext('Fit and restore');
  for (const width of [380, 450, 560, 800, 805, 950]) {
    await page.evaluate(width => {
      window.__ui.getState().setReaderWidth(width);
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, width);
    await checkHeading('Office reader at ' + width, '[data-office-read]', '[data-office-save]');
    assert.equal(await heading.locator('[data-office-show-highlights]').count(), 0);
    assert.equal(await heading.locator('[data-office-read]').innerText(), width < 496 ? 'Back' : 'Back to reading');
    assert.equal(await heading.locator('[data-office-read]').getAttribute('aria-label'), 'Back to reading');
    assert.equal(await hitCursor(readerSave), 'pointer');
    assert.equal(await hitCursor(heading.locator('[data-office-status]')), 'default');
    assert.equal(await readerSave.innerText(), width <= 640 ? '' : 'Save file', 'The full save label appears when space permits');
    assert.equal(await readerSave.locator('svg').isVisible(), true);
    assert.equal(await readerSave.getAttribute('aria-label'), 'Save file');
    assert.match(await readerSave.getAttribute('data-tooltip'), /^Save file/);
    const header = await heading.boundingBox();
    const body = await reader.locator('[data-office-host]').boundingBox();
    assert.ok(Math.abs(body.y - header.y - header.height) < 1 && Math.abs(body.width - header.width) < 1,
      'The editor fills the space immediately below the shared header');
  }
  await page.evaluate(width => window.__ui.getState().setReaderWidth(width), previousWidth);
  check('The DOCX reader keeps one row from 380 to 950 px with a live draft, and the divider retains its resize cursor');
  check('Canvas and reader consolidate document commands while keeping file and panel actions distinct');
  const editingMenu = await openDocumentMenu(heading);
  await assertControlLayout(editingMenu, 'Office reader with a live draft', {
    required: ['[data-office-show-highlights]', '[data-document-freeze]', '[data-structure-open]', '[data-office-export-draft]', '[data-document-original]',
      '[data-office-close]', '[data-office-settings-entry]'],
  });
  assert.equal(await editingMenu.locator('[data-office-export], [data-office-export-previous]').count(), 0, 'Draft choices need no second download menu');
  await clickDocumentAction(heading, '[data-office-close]');
  await page.locator('[data-office-close-dialog]').waitFor();
  assert.ok(await page.locator('[data-office-cancel]').evaluate(button => button === document.activeElement));
  await page.keyboard.press('Escape');
  await page.locator('[data-office-close-dialog]').waitFor({ state: 'hidden' });
  assert.ok(await readerMore.evaluate(button => document.activeElement === button), 'Cancelling close returns focus to the reader menu trigger');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  for (const [label, expected] of [['Download saved file', original], ['Download current draft', saved]]) {
    const menu = await openDocumentMenu(heading);
    const [file] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: label, exact: true }).click()]);
    await menu.waitFor({ state: 'detached' });
    assert.deepEqual(await readFile(await file.path()), expected, label + ' returns the indicated revision');
  }
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  check('Distinct downloads for the saved revision and live draft leave the saved file unchanged');
  await page.evaluate(() => window.__store.getState().setAttachmentData('office-node', 'office-file', {
    editedHtml: '<p>Prior <strong>body</strong> version.</p>', editedText: 'Plain body fallback.',
  }));
  async function downloadPrevious() {
    const pending = page.waitForEvent('download');
    await clickDocumentAction(heading, '[data-office-export-previous]');
    const download = await pending;
    assert.equal(download.suggestedFilename(), 'Equations-previous-copy.docx');
    return inspectOfficeDocument(await readFile(await download.path()));
  }
  const previous = await downloadPrevious();
  assert.equal(previous.text.replace(/\s+/g, ''), 'Priorbodyversion.');
  assert.match(previous.source, /<w:b[\s/>]/);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(acknowledgements.length, 0);
  check('The earlier rich body downloads as an independent DOCX without committing the active draft');
  const read = heading.locator('[data-office-read]');
  await read.focus();
  assert.ok(await read.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      && button.scrollWidth <= button.clientWidth && parseFloat(style.columnGap) > 0 && parseFloat(style.paddingLeft) > 0;
  }));
  await page.screenshot({ path: path.join(path.dirname(output), 'reader-controls.png') });
  await page.evaluate(async () => {
    document.documentElement.dataset.theme = 'dark';
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
  });
  await heading.getByRole('button', { name: '返回阅读' }).waitFor();
  await nativeContext.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches, null, { timeout: 4000 });
  assert.equal(await readerSave.innerText(), '');
  assert.equal(await readerSave.getAttribute('aria-label'), '保存文件');
  assert.match(await readerSave.getAttribute('data-tooltip'), /^保存文件/);
  assert.equal(await heading.locator('[data-reader-compose-toggle]').count(), 0);
  await page.screenshot({ path: path.join(path.dirname(output), 'reader-controls-zh.png') });
  await page.evaluate(async () => {
    document.documentElement.dataset.theme = 'light';
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await nativeContext.waitForFunction(() => !matchMedia('(prefers-color-scheme: dark)').matches, null, { timeout: 4000 });
  await assertNativeContext('Theme change');
  check('The external editor iframe follows the app color scheme in place');
  await read.click();
  await reader.locator(`[data-office-preview-revision="${revision(saved)}"] .tdag-textlayer`).waitFor();
  assert.equal(await page.locator('[data-office-frame="office-file"]').isVisible(), false);
  await assertNativeContext('Parked from the reader');
  await checkHeading('Office reader with a parked draft', '[data-office-save]');
  assert.equal(await heading.locator('[data-office-open]').count(), 0);
  await checkFloatingEdit('Continue editing', reader);
  await clickDocumentAction(heading, '[data-office-settings-entry]');
  await page.locator('[data-office-files]').getByText('Unsaved changes', { exact: true }).waitFor();
  await page.locator('[data-office-close-file]').click();
  await page.locator('[data-office-close-dialog]').waitFor();
  assert.ok(await page.locator('[data-office-cancel]').evaluate(element => element === document.activeElement));
  await page.keyboard.press('Escape');
  await page.locator('[data-office-close-dialog]').waitFor({ state: 'hidden' });
  await page.locator('[data-office-visit]').click();
  await reader.locator('[data-office-host] iframe').or(page.locator('[data-office-frame][data-office-placement="overlay"]:visible iframe')).first().waitFor();
  await assertNativeContext('Continue editing from the settings file list');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  await read.click();
  await reader.locator('.tdag-textlayer').first().waitFor();
  check('Closing a draft from settings can be cancelled and Continue editing resumes the same input');
  assert.equal(saves.length, 0);
  await reader.locator('[data-office-open]').click();
  await input.waitFor();
  await assertNativeContext('Restored to the reader');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  check('Back to reading opens the draft projection, then returns to the same unsaved native input');
  await clickDocumentAction(heading, '[data-office-show-highlights]');
  await reader.locator(`[data-office-preview-revision="${revision(saved)}"] .tdag-textlayer`).waitFor();
  await highlightList.locator('[data-office-native-highlight]').filter({ hasText: 'Second paragraph.' }).waitFor();
  assert.equal(await highlights.getAttribute('aria-expanded'), 'true');
  assert.ok(await highlights.evaluate(el => el === document.activeElement));
  assert.equal(await highlightList.locator('[data-office-erase-highlight]').count(), 0);
  await highlightList.locator('[data-office-locate-native]').first().click();
  await highlightList.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => [...(CSS.highlights?.get('ruler-destination') ?? [])]
    .some(range => range.toString().includes('Second paragraph.')));
  assert.equal(await reader.locator('[data-pdf-annotation]').count(), 0, 'Native formatting is never duplicated as erasable canvas ink');
  await checkFloatingEdit('Continue editing', reader);
  await reader.locator('[data-office-open]').click();
  await input.waitFor();
  await assertNativeContext('Returned from the native draft highlight list');
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  check('The editor opens native highlights from the unsaved draft and resumes the same session without publishing');
  await input.fill('EDITED IN READER');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  await heading.locator('[data-material-reader-close]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-office-document="office-file"]').length === 1);
  const claim = page.locator('[data-office-open]');
  assert.equal(await claim.count(), 0, 'Closing the reader returns the live editor to the node immediately');
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  assert.ok(await instanceHandle.evaluate(element => element.isConnected));
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  await assertNativeContext('Reader unmount returns the editor to the canvas');
  assert.ok(await instanceHandle.evaluate(element => document.activeElement === element)
    && await input.evaluate(element => document.activeElement === element),
  'Closing the reader preserves native input focus without another pointer action');
  check('Canvas and reader reuse the same iframe browsing context, selection surface, and uncommitted session');

  report.nativeMotion = await measureOfficeCanvasMotion(page, 'office-file');
  assertOfficeCanvasMotion(report.nativeMotion, report.placement.statePreservingMove);
  await assertNativeContext('Continuous wheel, pan and animated camera motion');
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  assert.equal(await document.getAttribute('data-office-dirty'), 'true');
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  check(report.placement.statePreservingMove
    ? 'The live document follows every wheel, drag and animated camera state without losing its unsaved input'
    : 'The legacy placement path retains its live document through continuous camera motion; transient alignment is reported separately');

  report.nativeScaling = [];
  for (const zoom of [.65, 1, 1.4]) {
    const requestedCamera = { x: 55, y: 65, zoom };
    await page.evaluate(viewport => window.__rf.setViewport(viewport, { duration: 0 }), requestedCamera);
    // The old host and overlay can agree before React commits the requested
    // camera. Verify that camera in both Flow state and the committed transform
    // before treating their geometry as ready for an input action.
    await page.waitForFunction(({ x, y, zoom }) => {
      const viewport = document.querySelector('.react-flow__viewport');
      const host = document.querySelector('[data-office-host]');
      const frame = document.querySelector('[data-office-frame="office-file"]');
      if (!viewport || !host || !frame) return false;
      const matrix = new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
      const camera = window.__rf.getViewport();
      if (Math.max(Math.abs(matrix.a - zoom), Math.abs(matrix.d - zoom),
        Math.abs(matrix.b), Math.abs(matrix.c), Math.abs(matrix.e - x), Math.abs(matrix.f - y),
        Math.abs(camera.x - x), Math.abs(camera.y - y), Math.abs(camera.zoom - zoom)) > .001) return false;
      const h = host.getBoundingClientRect(), f = frame.getBoundingClientRect();
      return Math.max(Math.abs(h.left - f.left), Math.abs(h.top - f.top),
        Math.abs(h.right - f.right), Math.abs(h.bottom - f.bottom)) < 2;
    }, requestedCamera);
    const parentDpr = await page.evaluate(() => devicePixelRatio);
    const childDpr = await input.evaluate(() => devicePixelRatio);
    assert.ok(Math.abs(parentDpr - childDpr) < .001,
      'Interface zoom must not change the native iframe pixel ratio or trigger the document engine’s own scaling compensation');
    await clickNative(input, 1, undefined, requestedCamera);
    assert.ok(await input.evaluate(element => document.activeElement === element), 'A real pointer still reaches the native input after canvas zoom');
    assert.ok(await instanceHandle.evaluate(element => element.isConnected));
    assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
    report.nativeScaling.push({ zoom, parentDpr, childDpr,
      frame: await page.locator('iframe[data-mock-office-native]').boundingBox(),
      clipPath: await page.locator('[data-office-frame="office-file"]').evaluate(element => getComputedStyle(element).clipPath) });
  }
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 20, zoom: .7 }, { duration: 0 }));
  report.nativeAppScaling = [];
  const assertAppZoom = async (percent, surface) => {
    await page.waitForFunction(() => {
      const h = document.querySelector('[data-office-document="office-file"][data-office-ready="true"] [data-office-host]')?.getBoundingClientRect();
      const f = document.querySelector('[data-office-frame="office-file"]')?.getBoundingClientRect();
      return h && f && Math.max(Math.abs(h.left - f.left), Math.abs(h.top - f.top),
        Math.abs(h.width - f.width), Math.abs(h.height - f.height)) < 2;
    });
    const parentDpr = await page.evaluate(() => devicePixelRatio);
    const childDpr = await input.evaluate(() => devicePixelRatio);
    assert.ok(Math.abs(childDpr - parentDpr * percent / 100) < .001,
      'Web app zoom preserves the document pixel ratio independently of canvas zoom');
    await clickNative(input);
    assert.ok(await input.evaluate(element => document.activeElement === element),
      'The native input keeps its real pointer target at enlarged app zoom');
    await assertNativeContext(`${surface} at app zoom ${percent}%`);
    report.nativeAppScaling.push({ percent, surface, parentDpr, childDpr,
      frame: await page.locator('iframe[data-mock-office-native]').boundingBox() });
  };
  for (const percent of [125, 150]) {
    await openSettingsSection(page, 'general');
    const zoomRow = page.locator('[data-appearance-zoom]');
    const increase = zoomRow.getByRole('button', { name: 'Zoom in the entire app' });
    for (let step = 0; step < 3 && await zoomRow.locator('output').innerText() !== `${percent}%`; step++) await increase.click();
    assert.equal(await zoomRow.locator('output').innerText(), `${percent}%`);
    await page.keyboard.press('Escape');
    await page.locator('[data-settings-panel]').waitFor({ state: 'hidden' });
    await assertAppZoom(percent, 'canvas');
    await page.evaluate(() => window.__ui.getState().setReaderNodeId('office-node', { attachmentId: 'office-file' }));
    await read.waitFor();
    await assertAppZoom(percent, 'reader');
    await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
    await page.waitForFunction(() => document.querySelectorAll('[data-office-document="office-file"]').length === 1);
    await assertNativeContext(`Returned to canvas at app zoom ${percent}%`);
  }
  await openSettingsSection(page, 'general');
  await page.locator('[data-appearance-zoom]').getByRole('button', { name: 'Reset to 100%' }).click();
  await page.keyboard.press('Escape');
  await page.locator('[data-settings-panel]').waitFor({ state: 'hidden' });
  check('App zoom at 125% and 150% preserves editor geometry, document pixel ratio, pointer input and browsing context');
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-office-host]')?.getBoundingClientRect();
    const frame = document.querySelector('[data-office-frame="office-file"]')?.getBoundingClientRect();
    return host && frame && frame.right < 1350 && Math.abs(host.left - frame.left) < 2
      && Math.abs(host.top - frame.top) < 2 && Math.abs(host.width - frame.width) < 2;
  });
  check('The iframe follows canvas zoom at 0.65, 1 and 1.4 while preserving its pixel ratio, real pointer hit region and browsing context');

  assert.equal(await page.evaluate(() => document.elementFromPoint(1400, 600)?.tagName), 'DIV',
    'The outside pointer must land on the canvas after its viewport and native overlay settle');
  await page.waitForFunction(async () => {
    const { getOfficeSession } = await import('/src/lib/office-document-session.ts');
    const attachment = window.__store.getState().nodes.find(node => node.id === 'office-node').data.attachments[0];
    const session = getOfficeSession(window.__projects.getState().activeId, 'office-node', attachment);
    return !session.readingTask && session.readingEpoch === session.epoch;
  });
  const snapshotsBeforeOutside = saves.length + draftSaves.length;
  await page.mouse.click(1400, 600);
  assert.equal(await page.locator('[data-office-frame="office-file"]').isVisible(), true);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  assert.equal(saves.length + draftSaves.length, snapshotsBeforeOutside, 'Outside dismissal itself does not assemble another snapshot');
  assert.equal(await document.getAttribute('data-office-ready'), 'true');
  assert.ok(await instanceHandle.evaluate(element => element.isConnected));
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  check('An outside click retains the visible editor, the same iframe and its draft without publishing');
  const snapshotsBeforeEscape = saves.length + draftSaves.length;
  await clickDocumentAction(nodeHeader, '[data-office-close]');
  await page.locator('[data-office-close-dialog]').waitFor();
  assert.ok(await page.locator('[data-office-cancel]').evaluate(element => element === document.activeElement));
  await page.keyboard.press('Escape');
  await page.locator('[data-office-close-dialog]').waitFor({ state: 'hidden' });
  assert.equal(await document.getAttribute('data-office-ready'), 'true');
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(acknowledgements.length, 0);
  assert.equal(saves.length + draftSaves.length, snapshotsBeforeEscape, 'Escape dismisses without a new snapshot or attachment commit');
  check('Escape cancels only the close dialog and preserves the visible editor without issuing a save');

  report.sourceBeforeSave = await page.evaluate(async () => {
    const attachment = window.__store.getState().nodes.find(node => node.id === 'office-node').data.attachments[0];
    const { getOfficeSession } = await import('/src/lib/office-document-session.ts');
    const session = getOfficeSession(window.__projects.getState().activeId, 'office-node', attachment);
    const describe = source => Object.fromEntries(['content', 'contentInVault', 'contentVaultId', 'editedDocxRevision', 'editedDocxContent']
      .map(key => [key, typeof source[key] === 'string' ? { length: source[key].length, prefix: source[key].slice(0, 20) } : source[key] ?? null]));
    return { conflict: session.conflict, sameAttachment: session.attachment === attachment,
      current: describe(attachment), editing: describe(session.attachment), owner: !!session.owner, status: session.status };
  });
  assert.equal(report.sourceBeforeSave.conflict, false, 'Reader handoff and canvas zoom must not create a source conflict');
  const compactSave = page.locator('[data-office-save]:enabled');
  assert.equal((await compactSave.textContent()).trim(), '');
  assert.equal(await compactSave.getAttribute('aria-label'), 'Save file');
  await compactSave.hover();
  await page.getByRole('tooltip').filter({ hasText: 'Save file' }).waitFor();
  await compactSave.click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-saving="true"]'));
  await waitForTransport(() => saves.length === 1 && saveResponse);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(acknowledgements.length, 0);
  assert.equal(saves.length, 1);
  await clickNative(input);
  await input.fill('TYPED WHILE THE SNAPSHOT WAS SAVING');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  assert.ok(await input.evaluate(element => document.activeElement === element));
  saveResponse();
  saveResponse = undefined;
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"][data-office-saving="false"]'));
  assert.deepEqual(await readCommittedOfficeDocument(page), saved);
  assert.equal(acknowledgements.length, 1);
  assert.equal(await ruler.getAttribute('data-overview-ruler-mark'), draftRulerHandle,
    'Saving a highlighted DOCX preserves the live ruler handle and its graph connections');
  assert.equal(await input.inputValue(), 'TYPED WHILE THE SNAPSHOT WAS SAVING');
  assert.ok(await input.evaluate(element => document.activeElement === element));
  check('Explicit Save waits for its persisted snapshot while continued native typing keeps focus and remains an unsaved draft');

  await input.fill('A NEW UNSAVED EDIT');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  failSave = true;
  const failedResponse = page.waitForResponse(response => /\/api\/office\/sessions\/[^/]+\/save$/.test(response.url())
    && response.request().method() === 'POST' && response.status() === 504);
  await page.locator('[data-office-save]:enabled').click();
  await (await failedResponse).finished();
  await waitForTransport(() => saves.length === 2);
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"][data-office-saving="false"]'));
  await page.getByRole('alert').filter({ hasText: 'The file could not be saved.' }).first().waitFor();
  assert.deepEqual(await readCommittedOfficeDocument(page), saved);
  assert.equal(acknowledgements.length, 1);
  assert.equal(await input.inputValue(), 'A NEW UNSAVED EDIT');
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  assert.equal(await page.locator('[data-office-save]:enabled').getAttribute('aria-label'), 'Retry save');
  check('A failed snapshot request preserves the last committed bytes and the live unsaved editing session');

  failSave = false;
  nextSnapshot = laterDraft;
  await clickNative(native.getByRole('button', { name: 'Native Save' }));
  await page.waitForFunction(() => window.__officeMock.events.includes('native-save'));
  await waitForTransport(() => [...sessions.values()].some(session => session.explicitSaveRevision === revision(nativeSaved)));
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-saving="true"]'));
  await waitForTransport(() => saves.length === 3 && saveResponse);
  assert.deepEqual(await readCommittedOfficeDocument(page), saved);
  assert.equal(saves.length, 3);
  saveResponse();
  saveResponse = undefined;
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-dirty="true"][data-office-saving="false"]'));
  assert.deepEqual(await readCommittedOfficeDocument(page), nativeSaved);
  assert.equal(acknowledgements.at(-1).revision, revision(nativeSaved));
  assert.notEqual(acknowledgements.at(-1).revision, revision(laterDraft));
  check('The native Save callback commits its exact snapshot while later assembled changes remain an unsaved draft');

  const freeze = '[data-document-freeze="office-file"]';
  await clickDocumentAction(nodeHeader, freeze);
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Continue editing' }).click();
  assert.equal(await (await openDocumentMenu(nodeHeader)).locator(freeze).textContent(), 'Freeze document');
  assert.equal(saves.length, 3);
  assert.deepEqual(await readCommittedOfficeDocument(page), nativeSaved);
  check('Cancelling freeze keeps the unsaved draft and does not publish or freeze the file');

  await clickDocumentAction(nodeHeader, freeze);
  await dialog.getByRole('button', { name: 'Save and freeze' }).click();
  await waitForTransport(() => saves.length === 4 && saveResponse);
  assert.ok(!await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'office-node').data.attachments[0].documentFrozen),
    'The document remains editable until the save is acknowledged');
  saveResponse();
  saveResponse = undefined;
  await page.waitForFunction(() => window.__store.getState().nodes.find(n => n.id === 'office-node').data.attachments[0].documentFrozen);
  assert.deepEqual(await readCommittedOfficeDocument(page), laterDraft);
  await page.locator('[data-office-document="office-file"][data-office-readonly="true"]').waitFor();
  await alignOfficeCanvas(page);
  await page.locator('[data-office-open]').click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-readonly="true"][data-office-ready="true"]'));
  const readonlyInput = page.frameLocator('[data-office-frame="office-file"]:visible iframe').getByRole('textbox', { name: 'Document input' });
  assert.equal(await readonlyInput.isEditable(), false);
  assert.equal(await page.locator('[data-office-save]').count(), 0);
  const frozenMenu = await openDocumentMenu(nodeHeader);
  assert.equal(await frozenMenu.locator(freeze).textContent(), 'Unfreeze document');
  assert.equal(await page.locator('[data-office-settings-entry]').count(), 0, 'Frozen files do not suggest changing the editing method');
  await page.keyboard.press('Escape');
  await frozenMenu.waitFor({ state: 'detached' });
  assert.equal(requests.filter(request => request.path === '/api/office/sessions').at(-1).body.mode, 'view');
  assert.equal(await page.evaluate(() => window.__officeMock.instances.at(-1).config.document.permissions.edit), false);
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', true));
  assert.equal(await page.locator('[data-office-document="office-file"]').getAttribute('data-office-dirty'), 'false');
  const commitsBeforeLateSave = acknowledgements.length;
  const savesBeforeLateSave = saves.length;
  const editSession = [...sessions.values()].find(session => session.mode === 'edit');
  editSession.explicitSaveRevision = revision(nativeSaved);
  // A delayed native save callback belongs to the now-frozen edit session.
  // Wait over the adapter's 1.5 s active / 5 s parked poll intervals, so a
  // missing frozen guard cannot silently overwrite the frozen canonical file.
  await new Promise(resolve => setTimeout(resolve, 6000));
  assert.deepEqual(await readCommittedOfficeDocument(page), laterDraft);
  assert.equal(acknowledgements.length, commitsBeforeLateSave);
  assert.equal(saves.length, savesBeforeLateSave);
  check('A late native Save callback from the former edit session cannot modify a frozen attachment');
  check('Save and freeze waits for the snapshot, then opens a separately scoped native viewer with editing and save actions disabled');

  await page.locator('[data-overview-ruler-mark][data-ruler-kind="chapter"]').first().click();
  await page.waitForFunction(() => [...(CSS.highlights?.get('ruler-destination') ?? [])]
    .some(range => range.toString().includes('LATER-DRAFT document fixture.')));
  check('A saved DOCX heading opens the matching chapter in the projected reading pages');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('office-node', { attachmentId: 'office-file' }));
  const passage = reader.locator('.tdag-textlayer span').filter({ hasText: 'Second paragraph.' }).first();
  await passage.waitFor();
  assert.equal(await reader.locator('[data-office-ink], [data-office-ink-color]').count(), 0, 'Frozen Office previews cannot change reading marks');
  await highlights.click();
  await highlightList.locator('[data-office-native-highlight]').filter({ hasText: 'Second paragraph.' }).waitFor();
  assert.equal(await highlightList.locator('[data-office-erase-highlight]').count(), 0);
  await page.keyboard.press('Escape');
  await highlightList.waitFor({ state: 'hidden' });
  assert.equal((await downloadPrevious()).text.replace(/\s+/g, ''), 'Priorbodyversion.');
  check('Saving the native DOCX keeps the separate body copy available after reopening');
  const excerpt = page.locator('[data-reader-clip-markdown]');
  const selectPassage = async () => {
    await passage.scrollIntoViewIfNeeded();
    const box = await passage.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    // End past the final period's midpoint even at fractional reader scales.
    await page.mouse.move(Math.ceil(box.x + box.width), box.y + box.height / 2, { steps: 12 });
    const quote = await page.evaluate(() => window.getSelection().toString().trim());
    await page.mouse.up();
    assert.match(quote, /Second paragraph\./);
    await excerpt.waitFor();
    return quote;
  };
  await selectPassage();
  await page.keyboard.press('Escape');
  await excerpt.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 1);
  const quote = await selectPassage();
  await excerpt.click();
  const clip = await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    const note = nodes.find(item => item.data.stepKind === 'markdown');
    return { id: note.id, text: note.data.question, anchor: note.data.anchor,
      linked: edges.some(edge => edge.target === note.id || edge.source === note.id) };
  });
  assert.equal(clip.linked, false);
  assert.equal(clip.text, quote);
  assert.equal(clip.anchor.attId, 'office-file');
  assert.equal(clip.anchor.docxRevision, revision(laterDraft));
  assert.equal(clip.anchor.page, 1);
  assert.ok(clip.anchor.rects.length && clip.anchor.rects.flat().every(n => n >= 0 && n <= 1));
  await reader.locator(`[data-anchor-bubble="${clip.id}"]`).waitFor();
  assert.deepEqual(await readCommittedOfficeDocument(page), laterDraft);
  assert.equal(acknowledgements.length, commitsBeforeLateSave);
  check('A DOCX excerpt keeps the text, source page and saved revision in a separate Markdown node');
  await page.screenshot({ path: path.join(path.dirname(output), 'selection.png') });
  assert.equal(await reader.locator('[data-office-floating-edit]').count(), 0, 'Frozen files have no edit action');
  await heading.locator('[data-office-open]').click();
  await read.waitFor();
  await page.evaluate(anchor => window.__ui.getState().setReaderNodeId('office-node', {
    attachmentId: anchor.attId, page: anchor.page,
  }), clip.anchor);
  await reader.locator(`[data-anchor-bubble="${clip.id}"]`).waitFor();
  check('The excerpt source jump returns from the native view to the selected DOCX page');

  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await seedOfficeDocument(page, original, { attachmentId: 'loading-office-file' });
  await alignOfficeCanvas(page);
  const loadingDocument = page.locator('[data-office-document="loading-office-file"]');
  await loadingDocument.locator(`[data-office-preview-revision="${revision(original)}"] .tdag-textlayer`).waitFor();
  const writesBeforeLoading = { saves: saves.length, acknowledgements: acknowledgements.length };
  const instancesBeforeLoading = await page.evaluate(() => window.__officeMock.instances.length);
  holdNextEditorOpen = true;
  await loadingDocument.locator('[data-office-open]').click();
  await waitForTransport(() => releaseEditorOpen);
  await page.evaluate(async () => {
    const state = window.__store.getState();
    const attachment = state.nodes.find(node => node.id === 'office-node').data.attachments[0];
    const { getOfficeSession } = await import('/src/lib/office-document-session.ts');
    const session = getOfficeSession(window.__projects.getState().activeId, 'office-node', attachment);
    window.__loadingOfficeProbe = { session, nodes: state.nodes };
    window.__store.setState({ nodes: [] });
  });
  await loadingDocument.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => {
    const { session } = window.__loadingOfficeProbe;
    return session.status === 'loading' && !session.owner && session.hosts.size === 0
      && session.root.isConnected && session.root.hidden;
  }), 'An editor opening without any remaining host stays connected in hidden parking');
  releaseEditorOpen();
  releaseEditorOpen = undefined;
  await page.waitForFunction(() => window.__loadingOfficeProbe.session.status === 'ready');
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), instancesBeforeLoading + 1,
    'A response arriving without a host constructs exactly one editor');
  const loadingFrameLocator = page.locator('[data-office-frame="loading-office-file"] iframe[data-mock-office-native]');
  const loadingHandle = await loadingFrameLocator.elementHandle();
  const loadingContext = await loadingHandle.contentFrame();
  const loadingIdentity = await loadingContext.evaluate(() => window.__officeDocumentIdentity);
  assert.ok(loadingIdentity && await page.evaluate(() => {
    const { session } = window.__loadingOfficeProbe;
    return !session.owner && session.root.hidden && session.root.isConnected;
  }), 'The held response creates one ready browsing context while its canvas host is absent');
  await page.evaluate(() => window.__store.setState({ nodes: window.__loadingOfficeProbe.nodes }));
  await page.waitForFunction(() => document.querySelector('[data-office-document="loading-office-file"][data-office-ready="true"]'));
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), instancesBeforeLoading + 1,
    'Restoring the host must not construct a second editor');
  assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/api/office/sessions'
    && request.body.mode === 'edit' && request.body.scope.attachmentId === 'loading-office-file').length, 1,
  'A host disappearing and returning must not send a second edit-open request');
  assert.ok(await loadingHandle.evaluate(element => element.isConnected
    && element === document.querySelector('[data-office-frame="loading-office-file"] iframe')));
  assert.equal(await loadingContext.evaluate(() => window.__officeDocumentIdentity), loadingIdentity,
    'Restoring the canvas host reuses the document that finished loading in parking');
  assert.deepEqual(await loadingHandle.evaluate(element => window.__officeMock.instances.find(instance => instance.frame === element).documents),
    [loadingIdentity], 'The editor does not reload when its late response is attached to a restored host');
  // Restoring the only node schedules a fresh camera fit after the frame is ready.
  await alignOfficeCanvas(page);
  const loadingInput = page.frameLocator('[data-office-frame="loading-office-file"] iframe')
    .getByRole('textbox', { name: 'Document input' });
  await clickNative(loadingInput, 1, loadingFrameLocator);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' RESUMED AFTER LOADING');
  assert.equal(await loadingInput.inputValue(), 'ORIGINAL RESUMED AFTER LOADING');
  await page.waitForFunction(() => document.querySelector('[data-office-document="loading-office-file"][data-office-dirty="true"]'));
  assert.deepEqual({ saves: saves.length, acknowledgements: acknowledgements.length }, writesBeforeLoading,
    'Parking, late loading, restoring the host and resuming input never publish the document');
  assert.deepEqual(await readCommittedOfficeDocument(page, { attachmentId: 'loading-office-file' }), original);
  check('A slow editor open survives the last host unmounting, finishes in parking, and resumes input in the same browsing context without saving');

  assert.ok(requests.filter(request => request.method !== 'OPTIONS').every(request =>
    request.headers['x-thoughtdag-office'] === '1'), 'Control requests carry the local office request marker');
  assert.deepEqual(report.errors, []);
  await page.screenshot({ path: path.join(path.dirname(output), 'integration.png'), fullPage: false });
  report.status = 'pass';
} catch (error) {
  report.status = 'failed';
  report.failure = error.stack;
  const apiCounts = new Map();
  for (const request of requests) {
    const entry = { method: request.method, path: request.path,
      purpose: typeof request.purpose === 'string' ? request.purpose : null };
    const key = JSON.stringify(entry);
    const count = apiCounts.get(key) ?? { ...entry, count: 0 };
    count.count++;
    apiCounts.set(key, count);
  }
  report.officeTransportOnFailure = { apiCounts: [...apiCounts.values()], readingSaveCount: draftSaves.length,
    explicitSaveCount: saves.length, acknowledgementCount: acknowledgements.length };
  report.nativeStateOnFailure = await page?.evaluate(() => {
    const describe = element => {
      const box = element.getBoundingClientRect(), style = getComputedStyle(element);
      return { host: element.matches('[data-office-host]'), parent: element.parentElement?.className,
        ready: element.closest('[data-office-document]')?.getAttribute('data-office-ready'),
        hidden: element.hidden, rect: [box.x, box.y, box.width, box.height],
        zoom: style.zoom, transform: style.transform, visibility: style.visibility };
    };
    return { appZoom: getComputedStyle(document.documentElement).getPropertyValue('--app-zoom'),
      camera: window.__rf?.getViewport(),
      surfaces: [...document.querySelectorAll('[data-office-host], [data-office-frame]')].map(describe) };
  }).catch(() => null);
  report.officeSessionsOnFailure = await page?.evaluate(async () => {
    const [{ getOfficeSession }, { draftDocxHighlights }, { liveDocxRulerData }, { overviewRulerMarks }] = await Promise.all([
      import('/src/lib/office-document-session.ts'), import('/src/lib/docx-highlight-drafts.ts'),
      import('/src/lib/docx-ruler-data.ts'), import('/src/lib/overview-ruler.ts')]);
    const nodes = window.__store?.getState().nodes ?? [];
    const projectId = window.__projects?.getState().activeId ?? 'default';
    const existing = new Set();
    // Inspect only sessions whose mock editor already exists. A failure before
    // opening an editor must not create one just to collect diagnostics.
    for (const instance of window.__officeMock?.instances ?? []) {
      const root = instance.frame.isConnected && instance.frame.closest('[data-office-frame]');
      const node = root && nodes.find(item => item.data.attachments?.some(att => att.id === root.dataset.officeFrame));
      const attachment = node?.data.attachments.find(att => att.id === root.dataset.officeFrame);
      if (!attachment) continue;
      const session = getOfficeSession(projectId, node.id, attachment, instance.config.editorConfig.mode === 'view');
      if (session.root === root) existing.add(session);
    }
    if (window.__loadingOfficeProbe?.session) existing.add(window.__loadingOfficeProbe.session);
    const sessions = [...existing].map(session => {
      const node = nodes.find(item => item.id === session.nodeId);
      const attachment = node?.data.attachments.find(att => att.id === session.attachment.id);
      const selector = `.react-flow__node[data-id="${CSS.escape(session.nodeId)}"] [data-overview-ruler-mark][data-ruler-kind="highlight"]`;
      const rulers = [...document.querySelectorAll(selector)];
      const readingError = session.readingError;
      return { attachmentId: session.attachment.id, nodeId: session.nodeId, readOnly: session.readOnly,
        status: session.status, pendingInput: session.pendingInput, dirty: session.dirty, epoch: session.epoch,
        readingEpoch: session.readingEpoch ?? null, readingTask: !!session.readingTask,
        readingTimer: session.readingTimer ?? null, conflict: session.conflict,
        readingError: readingError == null ? null : { name: readingError.name ?? typeof readingError,
          code: typeof readingError.code === 'string' ? readingError.code : null,
          status: typeof readingError.status === 'number' ? readingError.status : null },
        remoteBaseRevision: session.remote?.baseRevision ?? null, remoteDraftRevision: session.remote?.draftRevision ?? null,
        readingBaseRevision: session.readingSnapshot?.baseRevision ?? null,
        readingDraftRevision: session.readingSnapshot?.draftRevision ?? null,
        indexHighlightCount: session.highlightIndex?.marks().length ?? null,
        draftHighlightCount: draftDocxHighlights(session.attachment)?.length ?? null,
        currentDraftHighlightCount: attachment ? draftDocxHighlights(attachment)?.length ?? null : null,
        currentAttachmentSame: attachment === session.attachment,
        rulerModelCount: node ? overviewRulerMarks(liveDocxRulerData(node.data)).length : null,
        rulerDomCount: rulers.length, rulerVisibleCount: rulers.filter(element => element.getClientRects().length
          && getComputedStyle(element).visibility !== 'hidden').length };
    });
    return { stateChanges: window.__officeMock?.stateChanges ?? [], sessions };
  }).catch(() => null);
  report.mockInputMessagesOnFailure = [];
  for (const frame of page?.frames() ?? []) {
    if (!frame.url().startsWith(mockOrigin + '/mock-editor')) continue;
    report.mockInputMessagesOnFailure.push(await frame.evaluate(() => ({ documentIdentity: window.__officeDocumentIdentity,
      sends: window.__officeMockInputMessages ?? [] })).catch(() => null));
  }
  await page?.screenshot({ path: path.join(path.dirname(output), 'failure.png') }).catch(() => {});
  throw error;
} finally {
  saveResponse?.();
  releaseEditorOpen?.();
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser?.close();
  await server.close();
}
