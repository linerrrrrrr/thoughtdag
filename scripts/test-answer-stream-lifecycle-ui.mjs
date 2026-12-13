// Exercise live card sizing, error recovery, and canvas changes during the same SSE session.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const [, , checkout, output] = process.argv;
assert.ok(checkout && output && process.env.CHROME_PATH, 'Set CHROME_PATH and pass a checkout directory and output report path');
await mkdir(dirname(resolve(output)), { recursive: true });
const root = resolve(checkout);
const baseline = process.argv.includes('--baseline');
const model = 'local-stream-lifecycle';
const catalog = { default: model, models: [{ id: model, name: 'Fixture', provider: 'fixture' }] };
const requests = [];
const checks = [];
const errors = [];
const check = message => { checks.push(message); console.log('PASS', message); };
const write = (request, frame) => request.write(`data: ${JSON.stringify(frame)}\n\n`);
const stream = createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  if (req.method !== 'POST' || req.url !== '/api/stream') return res.writeHead(404, cors).end();
  for await (const _chunk of req) { /* Drain the request. */ }
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
  res.flushHeaders();
  requests.push(res);
});

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ root, logLevel: 'error', cacheDir: resolve(root, 'local-tests/cache-lifecycle'),
  server: { hmr: false, fs: { allow: [root, realpathSync(resolve(root, 'node_modules'))] } } });
let browser;
try {
  await Promise.all([vite.listen(), new Promise(done => stream.listen(0, '127.0.0.1', done))]);
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const fixture = `http://127.0.0.1:${stream.address().port}/api/stream`;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const context = await browser.newContext({ viewport: { width: 1750, height: 1260 }, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.addInitScript(initNodePickerFixture);
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stream') return route.continue({ url: fixture });
    if (['/api/models', '/api/runtime-providers'].includes(url.pathname)) return route.fulfill({ json: catalog });
    if (url.pathname === '/api/claude') return route.fulfill({ json: { text: 'INSIGHT | Fixture | Lifecycle', model } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], items: [], sessions: [] } });
    if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    return url.origin === origin ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 90000 });
  const originalProject = await page.evaluate(async ({ model, catalog }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    ui.setSelectedModel(model);
    ui.setPanelWidth(460);
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
    const makeNode = (id, x, y, fitContentHeight) => ({ id, type: 'thought', dragHandle: '.drag-handle', position: { x, y },
      width: 430, style: { width: 430 }, data: { question: '已有的问题怎样保持阅读位置和画布几何？',
        response: 'Saved answer ' + id, responses: ['Saved answer ' + id], responseIndex: 0,
        isLoading: false, isEditing: false, isEditingResponse: false, isCollapsed: false,
        model, executionKind: 'api', fitContentHeight, tokenCount: 0, highlights: [], attachments: [],
        includedAttachmentIds: [], excludedAttachmentIds: [], questionHeightRatio: .35 } });
    const nodes = [makeNode('natural', 0, 0, false), makeNode('fit', 475, 0, true), makeNode('other', 0, 740, false)];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    ui.setPanelOpen(true, 'natural');
    await document.fonts.ready;
    return window.__projects.getState().activeId;
  }, { model, catalog });
  // Place both live cards in view after the sample's last card is centered.
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 75, y: 100, zoom: 1 }, { duration: 0 }));
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const panel = id => page.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
  const state = id => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id)?.data, id);
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const start = async id => {
    const slot = requests.length;
    await page.evaluate(id => { void window.__store.getState().rerunNode(id); }, id);
    const timeout = Date.now() + 12000;
    while (!requests[slot] && Date.now() < timeout) await delay(30);
    assert.ok(requests[slot], 'Expected SSE for ' + id);
    return requests[slot];
  };
  const natural = await start('natural');
  const fit = await start('fit');
  const initial = '# Live geometry\n\n**Short formatted answer**';
  for (const open of [natural, fit]) write(open, { text: initial });
  for (const id of ['natural', 'fit']) await card(id).locator('[data-conversation-answer]' + (baseline ? '' : ' h1')).waitFor();
  await panel('natural').locator('.focus-assistant-message h1').waitFor();
  await frame();
  const shortFit = await card('fit').boundingBox();
  const append = '\n\n' + Array.from({ length: 5 }, (_, i) => `Paragraph ${i}: ${'the available text stays fully readable. '.repeat(3)}`).join('\n\n');
  for (const open of [natural, fit]) write(open, { text: append });
  await page.waitForFunction(source => ['natural', 'fit'].every(id =>
    window.__store.getState().nodes.find(node => node.id === id).data.response === source), initial + append);
  if (!baseline) {
    for (const id of ['natural', 'fit']) await card(id).locator('[data-conversation-answer]').getByText(/^Paragraph 4:/).waitFor({ state: 'attached' });
  }
  await frame();
  const tallFit = await card('fit').boundingBox();
  assert.ok(tallFit.height > shortFit.height + 120, 'The fitted live card grows with its content');
  assert.ok(await card('fit').locator('[data-conversation-answer]').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  assert.equal(await card('natural').locator('[data-conversation-answer] h1').count(), baseline ? 0 : 1);
  check('A natural card keeps formatted source and a content-fitted card expands as the live answer grows');

  await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'other'));
  await panel('other').getByText('Saved answer other').waitFor();
  assert.equal(await panel('other').getByText(/^Live geometry$/).count(), 0);
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('summary'));
  await card('natural').locator('[data-conversation-answer]').waitFor({ state: 'detached' });
  const overviewText = '\n\n## Appended while in overview';
  write(natural, { text: overviewText });
  await page.waitForFunction(text => window.__store.getState().nodes.find(node => node.id === 'natural').data.response.endsWith(text), overviewText);
  await page.evaluate(() => {
    window.__ui.getState().setCanvasDetail('full');
    window.__ui.getState().setPanelOpen(true, 'natural');
  });
  await card('natural').locator('[data-conversation-answer]' + (baseline ? '' : ' h2')).waitFor({ state: 'attached' });
  await panel('natural').locator('.focus-assistant-message h2').waitFor({ state: 'attached' });
  check('Switching the detail node and remounting the full canvas show the current stream without leaking it into another answer');

  write(natural, { error: 'Fixture stream failed after a partial answer' });
  natural.end();
  await page.waitForFunction(() => window.__store.getState().nodes.find(node => node.id === 'natural').data.generationFailed);
  const failed = await state('natural');
  assert.equal(failed.isLoading, false);
  assert.equal(failed.response, initial + append + overviewText);
  assert.equal(failed.responses.at(-1), failed.response);
  check('An error after partial output keeps the formatted answer and stores an accurate failed version');

  const liveVersion = (await state('fit')).livePromptVersion;
  const secondProject = await page.evaluate(async () => (await window.__importLive('/src/store/projects.ts')).createProject('Fixture other canvas'));
  await page.waitForFunction(project => window.__projects.getState().activeId === project && !window.__projects.getState().switching, secondProject);
  assert.equal(await state('fit'), undefined, 'The live answer did not enter the new canvas');
  await page.evaluate(async project => (await window.__importLive('/src/store/projects.ts')).switchProject(project), originalProject);
  await page.waitForFunction(project => window.__projects.getState().activeId === project && !window.__projects.getState().switching, originalProject);
  const restored = await state('fit');
  assert.equal(restored.isLoading, false);
  assert.ok(restored.responses.includes('Saved answer fit'));
  const switchRecovery = { partialVisible: restored.response === initial + append,
    partialSaved: restored.responses.at(-1) === initial + append,
    previousVersionVisible: restored.response === 'Saved answer fit',
    interrupted: restored.interruptedResponses?.at(-1) ?? false };
  assert.ok(switchRecovery.partialVisible || switchRecovery.previousVersionVisible);
  if (!baseline) {
    assert.ok(liveVersion);
    assert.deepEqual(restored.responses, ['Saved answer fit', initial + append]);
    assert.equal(restored.response, restored.responses[restored.responseIndex]);
    assert.ok(switchRecovery.partialVisible && switchRecovery.partialSaved && switchRecovery.interrupted);
    assert.equal(restored.promptVersions[restored.responseIndex], liveVersion);
    assert.equal(restored.livePromptVersion, undefined);
    await page.evaluate(() => window.__store.getState().navigateVersion('fit', 'prev'));
    assert.equal((await state('fit')).response, 'Saved answer fit');
    await page.evaluate(() => window.__store.getState().navigateVersion('fit', 'next'));
    assert.equal((await state('fit')).response, initial + append);
  }
  console.log('INFO project switch recovery', JSON.stringify(switchRecovery));
  assert.deepEqual(errors, []);
  check('Switching canvases stops the stream, keeps projects isolated, and preserves the previous committed answer');
  await writeFile(output, JSON.stringify({ status: 'pass', checks, errors, switchRecovery,
    fit: { before: shortFit.height, after: tallFit.height } }, null, 2));
} catch (error) {
  await writeFile(output, JSON.stringify({ status: 'failed', checks, errors, failure: error.stack }, null, 2));
  throw error;
} finally {
  await browser?.close();
  stream.closeAllConnections();
  await Promise.all([vite.close(), new Promise(done => stream.close(done))]);
}
