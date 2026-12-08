// Integration/lifecycle regression using the real product and a deliberately
// small DocsAPI transport double. This does not test ONLYOFFICE's equations,
// pagination, IME, or DOCX serialization; the real-service test owns those.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, seedOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';

const output = path.resolve(process.env.OFFICE_UI_OUTPUT ?? 'local-tests/office-document-ui/result.json');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const original = await createOfficeDocumentFixture();
const saved = await createOfficeDocumentFixture('SAVED', 'x=1+α');
const nativeSaved = await createOfficeDocumentFixture('NATIVE-SAVED', 'x=1+α+β');
const laterDraft = await createOfficeDocumentFixture('LATER-DRAFT', 'x=1+α+β+γ');
const revision = buffer => createHash('sha256').update(buffer).digest('hex');
const mockOrigin = 'https://document-service.test';
const apiPath = '/web-apps/apps/api/documents/api.js';
const sessions = new Map();
const requests = [];
const saves = [];
const acknowledgements = [];
const report = { engine: 'DocsAPI transport double; no native equation or layout claims', checks: [], errors: [] };
const check = message => { report.checks.push(message); console.log('PASS', message); };
const waitForTransport = async predicate => {
  const deadline = Date.now() + 10000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(predicate(), 'The expected transport request must arrive');
};
let saveResponse;
let failSave = false;
let nextSnapshot = saved;
let browser;
let page;

function mockApi() {
  const instances = [];
  const events = [];
  window.__officeMock = { instances, events, destroyed: 0,
    emit(name, data, index = instances.length - 1) { instances[index].config.events?.[name]?.({ data }); },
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
    const instance = { config, frame, destroyed: false, closeRequests: 0,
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
        config.events?.onAppReady?.();
        config.events?.onDocumentReady?.();
      } else if (event.data.type === 'dirty') {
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
input.readOnly = new URLSearchParams(location.search).get('mode') === 'view';
input.addEventListener('input', () => parent.postMessage({type:'dirty'}, '*'));
document.querySelector('[data-native-save]').addEventListener('click', () => parent.postMessage({type:'native-save'}, '*'));
window.addEventListener('message', event => {if(event.data.type === 'readonly') input.readOnly = true;});
parent.postMessage({type:'ready'}, '*');
</script></body></html>`;

process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_DOCX_ENGINE = 'onlyoffice';
const server = await createTestServer({ logLevel: 'error',
  server: { hmr: false, watch: null, open: false } });
await mkdir(path.dirname(output), { recursive: true });

try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1560, height: 1060 }, locale: 'en',
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'en');
  });
  await context.exposeBinding('__officeMockSave', () => {
    const session = [...sessions.values()][0];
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
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Credentials': 'true' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      requests.push({ method: request.method(), path: url.pathname, headers: request.headers(), body: request.postDataJSON() });
      const json = (body, status = 200) => route.fulfill({ status, headers, json: body });
      if (url.pathname === '/api/office/health') return json({ configured: true, available: true });
      if (url.pathname === '/api/office/sessions' && request.method() === 'POST') {
        const body = request.postDataJSON();
        const key = JSON.stringify([body.scope, body.mode]);
        let session = sessions.get(key);
        if (!session) {
          session = { id: 'session-' + (sessions.size + 1), clientToken: 'fixture-client-token-' + (sessions.size + 1),
            baseRevision: revision(Buffer.from(body.content, 'base64')), draftRevision: revision(Buffer.from(body.content, 'base64')),
            content: body.content, recoveredDraft: false, scope: body.scope };
          sessions.set(key, session);
        }
        session.mode = body.mode;
        return json({ ...session, apiUrl: mockOrigin + apiPath, config: {
          documentType: 'word', type: 'desktop', height: '100%', width: '100%',
          document: { fileType: 'docx', key: session.id, title: body.name, url: mockOrigin + '/source',
            permissions: { edit: body.mode === 'edit', download: true, print: true } },
          editorConfig: { mode: body.mode, lang: body.lang, callbackUrl: mockOrigin + '/callback',
            customization: { autosave: true, forcesave: true } }, token: 'signed-config-token-fixture',
        } });
      }
      const [, id, action] = /^\/api\/office\/sessions\/([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
      const session = [...sessions.values()].find(item => item.id === id);
      if (!session) return json({ error: 'Unknown test session' }, 404);
      assert.equal(request.headers().authorization, 'Bearer ' + session.clientToken, 'Session controls carry the scoped credential');
      if (action === 'status') return json({ baseRevision: session.baseRevision, draftRevision: session.draftRevision,
        recoveredDraft: session.draftRevision !== session.baseRevision, hasDraft: session.draftRevision !== session.baseRevision,
        ...(session.explicitSaveRevision ? { explicitSaveRevision: session.explicitSaveRevision } : {}) });
      if (action === 'save') {
        saves.push(request.postDataJSON());
        if (failSave) return json({ error: 'Document service did not return a snapshot', code: 'save_timeout' }, 504);
        await new Promise(resolve => { saveResponse = resolve; });
        session.content = nextSnapshot.toString('base64');
        session.draftRevision = revision(nextSnapshot);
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
        const bytes = wanted ? [saved, nativeSaved, laterDraft].find(bytes => revision(bytes) === wanted) : Buffer.from(session.content, 'base64');
        assert.ok(bytes, 'The client may only fetch an existing immutable snapshot');
        return json({ baseRevision: session.baseRevision, draftRevision: revision(bytes), content: bytes.toString('base64') });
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
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await seedOfficeDocument(page, original);
  const document = page.locator('[data-office-document="office-file"]').first();
  await document.waitFor();
  await alignOfficeCanvas(page);
  const open = document.locator('[data-office-open]');
  if (await open.count()) await open.click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  const native = page.frameLocator('iframe[data-mock-office-native]');
  const input = native.getByRole('textbox', { name: 'Document input' });
  const clickNative = async (target, clickCount = 1) => {
    const measure = async () => ({
      local: await target.evaluate(element => {
        const box = element.getBoundingClientRect();
        const x = box.left + Math.min(30, box.width / 2), y = box.top + Math.min(20, box.height / 2);
        return { x, y, width: innerWidth, height: innerHeight,
          hit: element.contains(document.elementFromPoint(x, y)) };
      }),
      outer: await page.locator('iframe[data-mock-office-native]').boundingBox(),
    });
    // A save error or status notice changes the owner host's top edge, and
    // the body overlay follows on animation frames. Wait for the real frame
    // and target geometry to settle before translating a native mouse click.
    let previous = await measure(), current, stable = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      current = await measure();
      if (JSON.stringify(previous) === JSON.stringify(current)) { stable = true; break; }
      previous = current;
    }
    assert.ok(stable, 'The native target and overlay geometry must settle before the pointer action');
    const { local, outer } = current;
    assert.ok(local.hit && outer, 'The native control owns its visible hit region');
    const x = outer.x + local.x * outer.width / local.width;
    const y = outer.y + local.y * outer.height / local.height;
    assert.ok(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('iframe[data-mock-office-native]'), { x, y }),
      'The native iframe owns the outer pointer hit region');
    (report.pointerTargets ??= []).push({ local, outer, x, y, clickCount });
    await page.mouse.click(x, y, { clickCount });
  };
  await input.waitFor();
  assert.equal(await page.locator('[data-superdoc-editor="office-file"]').count(), 0);
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  const sessionRequest = requests.find(request => request.method === 'POST' && request.path === '/api/office/sessions');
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

  const instanceHandle = await page.locator('iframe[data-mock-office-native]').elementHandle();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('office-node', { attachmentId: 'office-file' }));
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
  assert.equal(await input.inputValue(), 'UNCOMMITTED TRANSPORT INPUT');
  await input.fill('EDITED IN READER');
  await page.evaluate(() => window.__officeMock.emit('onDocumentStateChange', false));
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await page.waitForFunction(() => document.querySelectorAll('[data-office-document="office-file"]').length === 1);
  const claim = page.locator('[data-office-open]');
  if (await claim.count()) await claim.first().click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  assert.ok(await instanceHandle.evaluate(element => element.isConnected));
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  check('Canvas and reader reuse the same iframe browsing context, selection surface, and uncommitted session');

  report.nativeScaling = [];
  for (const zoom of [.65, 1, 1.4]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 55, y: 65, zoom }, { duration: 0 }), zoom);
    await page.waitForFunction(() => {
      const host = document.querySelector('[data-office-host]');
      const frame = document.querySelector('[data-office-frame="office-file"]');
      if (!host || !frame) return false;
      const h = host.getBoundingClientRect(), f = frame.getBoundingClientRect();
      return Math.abs(h.left - f.left) < 2 && Math.abs(h.top - f.top) < 2 && Math.abs(h.width - f.width) < 2;
    });
    const parentDpr = await page.evaluate(() => devicePixelRatio);
    const childDpr = await input.evaluate(() => devicePixelRatio);
    assert.ok(Math.abs(parentDpr - childDpr) < .001,
      'Interface zoom must not change the native iframe pixel ratio or trigger the document engine’s own scaling compensation');
    await clickNative(input);
    assert.ok(await input.evaluate(element => document.activeElement === element), 'A real pointer still reaches the native input after canvas zoom');
    assert.ok(await instanceHandle.evaluate(element => element.isConnected));
    assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
    report.nativeScaling.push({ zoom, parentDpr, childDpr,
      frame: await page.locator('iframe[data-mock-office-native]').boundingBox(),
      clipPath: await page.locator('[data-office-frame="office-file"]').evaluate(element => getComputedStyle(element).clipPath) });
  }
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
  await page.mouse.click(1400, 600);
  await page.waitForFunction(() => document.querySelector('[data-office-frame="office-file"]')?.hidden);
  assert.deepEqual(await readCommittedOfficeDocument(page), original);
  assert.equal(saves.length, 0);
  assert.equal(acknowledgements.length, 0);
  await page.locator('[data-office-open]').click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-ready="true"]'));
  assert.ok(await instanceHandle.evaluate(element => element.isConnected));
  assert.equal(await input.inputValue(), 'EDITED IN READER');
  assert.equal(await page.evaluate(() => window.__officeMock.instances.length), 1);
  check('A real outside click parks the native document without publishing, and reopening retains the same iframe and draft');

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
  await page.locator('[data-office-save]:enabled').click();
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

  const freeze = page.locator('[data-document-freeze="office-file"]');
  await freeze.click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Continue editing' }).click();
  assert.equal(await freeze.getAttribute('aria-pressed'), 'false');
  assert.equal(saves.length, 3);
  assert.deepEqual(await readCommittedOfficeDocument(page), nativeSaved);
  check('Cancelling freeze keeps the unsaved draft and does not publish or freeze the file');

  await freeze.click();
  await dialog.getByRole('button', { name: 'Save and freeze' }).click();
  await waitForTransport(() => saves.length === 4 && saveResponse);
  assert.equal(await freeze.getAttribute('aria-pressed'), 'false');
  saveResponse();
  saveResponse = undefined;
  await page.waitForFunction(() => document.querySelector('[data-document-freeze="office-file"][aria-pressed="true"]'));
  assert.deepEqual(await readCommittedOfficeDocument(page), laterDraft);
  await page.locator('[data-office-document="office-file"][data-office-readonly="true"]').waitFor();
  await alignOfficeCanvas(page);
  await page.locator('[data-office-open]').click();
  await page.waitForFunction(() => document.querySelector('[data-office-document="office-file"][data-office-readonly="true"][data-office-ready="true"]'));
  const readonlyInput = page.frameLocator('[data-office-frame="office-file"]:visible iframe').getByRole('textbox', { name: 'Document input' });
  assert.equal(await readonlyInput.isEditable(), false);
  assert.equal(await page.locator('[data-office-save]').count(), 0);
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

  assert.ok(requests.filter(request => request.method !== 'OPTIONS').every(request =>
    request.headers['x-thoughtdag-office'] === '1'), 'Control requests carry the local office request marker');
  assert.deepEqual(report.errors, []);
  await page.screenshot({ path: path.join(path.dirname(output), 'integration.png'), fullPage: false });
  report.status = 'pass';
} catch (error) {
  report.status = 'failed';
  report.failure = error.stack;
  await page?.screenshot({ path: path.join(path.dirname(output), 'failure.png') }).catch(() => {});
  throw error;
} finally {
  saveResponse?.();
  await writeFile(output, JSON.stringify(report, null, 2));
  await browser?.close();
  await server.close();
}
