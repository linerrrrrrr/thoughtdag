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
  const switchTo = project => page.evaluate(async project => (await window.__importLive('/src/store/projects.ts')).switchProject(project), project);
  const openTasks = async () => {
    await page.locator('[data-task-monitor-trigger]').click();
    await page.locator('[data-task-monitor-panel]').waitFor();
  };
  const jump = async project => {
    await page.locator(`[data-running-task][data-project-id="${project}"][data-node-id="fit"]`).click();
    await page.waitForFunction(project => window.__projects.getState().activeId === project
      && window.__store.getState().selectedNodeId === 'fit', project);
    await page.waitForFunction(() => {
      const el = document.querySelector('.react-flow__node[data-id="fit"]');
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return Math.abs(rect.x + rect.width / 2 - window.innerWidth / 2) < 10 && rect.y > 0 && rect.y < window.innerHeight;
    });
  };
  const background = '\n\nBackground update on A';
  if (baseline) await switchTo(originalProject);
  else {
    await openTasks();
    assert.equal(await page.locator('[data-running-task]').count(), 1, 'The empty canvas can reach the previous task');
    await page.keyboard.press('Escape');
    await page.evaluate(model => {
      window.__store.setState({ nodes: [{ id: 'fit', type: 'thought', position: { x: -6000, y: -2000 }, width: 450,
        data: { question: 'Another canvas with the same node id', response: 'Old B', responses: ['Old B'], responseIndex: 0,
          isLoading: false, model, executionKind: 'api', highlights: [], attachments: [], tokenCount: 0,
          includedAttachmentIds: [], excludedAttachmentIds: [] } }] });
    }, model);
    const second = await start('fit');
    write(second, { text: 'Partial B' });
    write(fit, { text: background });
    await page.waitForFunction(() => window.__store.getState().nodes[0].data.response === 'Partial B');
    await openTasks();
    assert.equal(await page.locator('[data-running-task]').count(), 2);
    await jump(originalProject);
    assert.equal((await state('fit')).isLoading, true);
    assert.equal((await state('fit')).livePromptVersion, liveVersion);
    assert.equal((await state('fit')).response, initial + append + background);
    assert.deepEqual((await state('fit')).responses, ['Saved answer fit']);
    await openTasks();
    await jump(secondProject);
    await page.evaluate(() => window.__store.getState().stopGeneration('fit'));
    await page.waitForFunction(() => !window.__store.getState().nodes[0].data.isLoading);
    assert.equal((await state('fit')).interruptedResponses.at(-1), true);
    assert.equal((await state('fit')).response, 'Partial B');
    await openTasks();
    assert.equal(await page.locator('[data-running-task]').count(), 1);
    write(fit, { text: ' finished' });
    fit.end('data: [DONE]\n\n');
    await page.locator('[data-running-task]').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    assert.equal((await state('fit')).response, 'Partial B');
    const preview = await page.evaluate(async id => {
      const { readStoredCanvas } = await window.__importLive('/src/lib/canvas-library-files.ts');
      return (await readStoredCanvas(id)).nodes.find(n => n.id === 'fit').data.response;
    }, originalProject);
    assert.equal(preview, initial + append + background + ' finished');
    await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated());
    assert.equal((await state('fit')).response, 'Partial B');
    await switchTo(originalProject);
    check('Task navigation centers the selected card, and same-id runs stop, finish and persist independently');
  }
  await page.waitForFunction(project => window.__projects.getState().activeId === project && !window.__projects.getState().switching, originalProject);
  const restored = await state('fit');
  assert.equal(restored.isLoading, false);
  assert.ok(restored.responses.includes('Saved answer fit'));
  const expected = baseline ? initial + append : initial + append + background + ' finished';
  const switchRecovery = { latestVisible: restored.response === expected,
    latestSaved: restored.responses.at(-1) === expected,
    previousVersionVisible: restored.response === 'Saved answer fit',
    interrupted: restored.interruptedResponses?.at(-1) ?? false };
  assert.ok(switchRecovery.latestVisible || switchRecovery.previousVersionVisible);
  if (!baseline) {
    assert.ok(liveVersion);
    assert.deepEqual(restored.responses, ['Saved answer fit', expected]);
    assert.equal(restored.response, restored.responses[restored.responseIndex]);
    assert.ok(switchRecovery.latestVisible && switchRecovery.latestSaved && !switchRecovery.interrupted);
    assert.equal(restored.promptVersions[restored.responseIndex], liveVersion);
    assert.equal(restored.livePromptVersion, undefined);
    await page.evaluate(() => window.__store.getState().navigateVersion('fit', 'prev'));
    assert.equal((await state('fit')).response, 'Saved answer fit');
    await page.evaluate(() => window.__store.getState().navigateVersion('fit', 'next'));
    assert.equal((await state('fit')).response, expected);

    await switchTo(secondProject);
    const deleted = await start('fit');
    write(deleted, { text: 'Discard this run' });
    await page.waitForFunction(() => window.__store.getState().nodes[0].data.response === 'Discard this run');
    await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 100, zoom: 1 }, { duration: 0 }));
    await openTasks();
    await jump(secondProject);
    await switchTo(originalProject);
    await page.evaluate(async id => (await window.__importLive('/src/store/projects.ts')).deleteProject(id), secondProject);
    await openTasks();
    assert.equal(await page.locator('[data-running-task]').count(), 0);
    deleted.end('data: [DONE]\n\n');
    await frame();
    const deletedGraph = await page.evaluate(async id => {
      const { projectStorageKey } = await window.__importLive('/src/store/projects.ts');
      await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites();
      return (await window.__importLive('/src/lib/disk-storage.ts')).get(projectStorageKey(id));
    }, secondProject);
    assert.equal(deletedGraph, undefined);
    assert.equal((await state('fit')).response, expected);
    check('Same-canvas navigation finds an offscreen node and deleting its canvas cancels only that canvas without restoring it');
  }
  console.log('INFO project switch recovery', JSON.stringify(switchRecovery));
  assert.deepEqual(errors, []);
  check('Switching canvases keeps projects isolated and preserves the previous committed answer');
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
