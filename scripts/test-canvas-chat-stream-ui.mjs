// Keep the upstream request open until each expected answer fragment is visible.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const primary = 'fixture-primary';
const backup = 'fixture-backup';
const catalog = { default: primary, models: [primary, backup].map(id => ({ id, name: id, provider: 'Fixture API' })) };
const requests = [];
const stream = createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
  const write = frame => res.write('data: ' + JSON.stringify(frame) + '\n\n');
  requests.push({ body, write, end: () => res.end('data: [DONE]\n\n') });
  if (requests.length === 1) {
    write({ error: 'First model is unavailable' });
    res.end();
  }
});

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ logLevel: 'error' });
let browser;
try {
  await Promise.all([vite.listen(), new Promise(resolve => stream.listen(0, '127.0.0.1', resolve))]);
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ viewport: { width: 1760, height: 1000 }, locale: 'zh-CN', serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(initNodePickerFixture);
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/stream') return route.continue({ url: `http://127.0.0.1:${stream.address().port}${path}` });
    if (path === '/api/models' || path === '/api/runtime-providers') return route.fulfill({ json: catalog });
    assert.notEqual(path, '/api/claude', 'Canvas question must use the streaming endpoint');
    return route.fulfill({ json: {} });
  });
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching);
  const sourceNumber = await page.evaluate(model => {
    window.__ui.getState().setSelectedModel(model);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__store.getState().setNodes([{ id: 'source', type: 'thought', width: 360, height: 240, position: { x: 100, y: 150 }, data: {
      question: '问题材料', response: '材料内容', responses: ['材料内容'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 0, highlights: [], attachments: [],
    } }]);
    return window.__store.getState().nodes.find(node => node.id === 'source').data.nodeNumber;
  }, primary);

  const open = async () => {
    const entry = page.locator('[data-chat-entry]');
    await entry.waitFor({ state: 'attached' });
    if (await entry.isVisible()) await entry.click();
    else {
      await page.locator('[data-toolbar-more]').click();
      await page.locator('[data-menu-chat]').click();
    }
  };
  const panel = page.locator('[data-canvas-chat]');
  const send = async question => {
    await panel.locator('[data-chat-input]').fill(question);
    await panel.locator('[data-chat-send]').click();
  };
  const activeAnswer = panel.locator('[data-chat-turn="assistant"][aria-busy="true"]');
  const savedTurns = () => page.evaluate(async () => {
    const { appSettings } = await import('/src/lib/disk-storage.ts');
    return JSON.parse(appSettings.getItem('thoughtdag.canvasChat.' + window.__projects.getState().activeId));
  });
  const nextRequest = async index => {
    await page.waitForFunction(() => document.querySelector('[data-chat-turn="assistant"][aria-busy="true"]'));
    const deadline = Date.now() + 5000;
    while (!requests[index] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(requests[index], 'Expected another streaming request');
    return requests[index];
  };

  await open();
  await send('画布里的材料说明了什么？');
  const answer = await nextRequest(1);
  assert.deepEqual(requests.map(request => request.body.model), [primary, backup]);
  assert.equal(answer.body.webSearch, false);
  assert.equal(answer.body.scholarSearch, false);
  assert.equal(answer.body.mcpTools, false);
  const opening = '## 材料\n\n第一段文字 [[#';
  answer.write({ text: opening });
  await activeAnswer.getByText('第一段文字 [[#', { exact: true }).waitFor();
  assert.equal(await panel.locator('[data-chat-drop]').count(), 0);
  assert.deepEqual((await savedTurns()).map(turn => turn.role), ['user']);

  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  const ending = `${sourceNumber}]]。第二段文字\n\n- 第一项\n- 第二项`;
  answer.write({ text: ending });
  await open();
  await activeAnswer.locator('mark[data-node-cite="source"]').waitFor();
  await activeAnswer.getByText(/第二段文字/).waitFor();
  answer.write({ model: 'resolved/actual-model' });
  answer.end();
  await panel.locator('[data-chat-drop]').waitFor();
  const saved = (await savedTurns()).at(-1);
  assert.equal(saved.text, opening + ending);
  assert.equal(saved.model, 'resolved/actual-model');
  assert.deepEqual(saved.cites, ['source']);
  assert.deepEqual(saved.aliases, { [`#${sourceNumber}`]: 'source' });
  const insets = await panel.locator('[data-chat-answer]').evaluate(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    const heading = el.querySelector('h2'), first = el.querySelector('li'), last = el.querySelector('li:last-child');
    return {
      top: (heading.getBoundingClientRect().top - rect.top) / el.currentCSSZoom - parseFloat(style.paddingTop),
      bottom: (rect.bottom - last.getBoundingClientRect().bottom) / el.currentCSSZoom - parseFloat(style.paddingBottom),
      inner: last.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
    };
  });
  assert.ok(Math.abs(insets.top) < 1 && Math.abs(insets.bottom) < 1 && insets.inner > 0,
    'The bubble supplies both outer insets while list items keep their spacing ' + JSON.stringify(insets));
  console.log('PASS canvas chat renders each delta before the response ends, including across panel close and reopen');

  await send('请继续说明。');
  const incomplete = await nextRequest(2);
  incomplete.write({ text: '已经收到的正文' });
  await activeAnswer.getByText('已经收到的正文', { exact: true }).waitFor();
  incomplete.write({ error: 'Gateway disconnected' });
  incomplete.end();
  const last = panel.locator('[data-chat-turn="assistant"]').last();
  await last.getByText(/Gateway disconnected/).waitFor();
  assert.equal(await last.locator('[data-chat-answer]').textContent(), '已经收到的正文');
  assert.equal(await last.locator('[data-chat-drop]').count(), 0);
  assert.equal((await savedTurns()).at(-1).text, '已经收到的正文');
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
  console.log('PASS a failed stream keeps the visible answer and does not splice in another model');

  // A previously visible turn has been put back into a side chat.
  await page.evaluate(() => {
    const source = window.__store.getState().nodes.find(n => n.id === 'source');
    const owner = { ...source, id: 'owner', data: { ...source.data, nodeNumber: undefined } };
    const turn = { ...source, hidden: true, data: { ...source.data, sideChatMember: true, question: 'Private follow-up' } };
    const root = { id: 'side', source: owner.id, target: turn.id, hidden: true, data: { sideDock: 'root', sidePlain: true } };
    window.__store.setState({ nodes: [owner, turn], edges: [root] });
  });
  await panel.locator('mark[data-node-cite="source"]').waitFor({ state: 'detached' });
  await panel.locator('[data-chat-drop]').click();
  const result = await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return { answer: nodes.at(-1).data.response, count: nodes.length, edges: edges.map(e => e.id) };
  });
  assert.equal(result.count, 3);
  assert.doesNotMatch(result.answer, /Private follow-up|data-node-cite="source"/);
  assert.deepEqual(result.edges, ['side']);
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
  console.log('PASS dropping saved answers cannot expose or reconnect a docked side turn');
} finally {
  await browser?.close();
  stream.closeAllConnections();
  await Promise.all([vite.close(), new Promise(resolve => stream.close(resolve))]);
}
