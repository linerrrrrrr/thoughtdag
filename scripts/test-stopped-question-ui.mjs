// Stop real browser requests and an acknowledged fixture agent on the same node.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';

const app = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const storage = await fetch(new URL('/__thoughtdag_storage', app), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.headers.get('content-type')?.includes('application/json')) {
  assert.notEqual((await storage.json()).service, 'thoughtdag-local-storage', 'Use a test server with THOUGHTDAG_DISK_STORAGE=0.');
}
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/stopped-execution';
await mkdir(output, { recursive: true });
const intro = '请用三句话解释什么是知识图谱。';
const example = '第一轮\n  列出实体。\n\n第二轮\n  说明它们的关系。';
const question = [intro, '```', example, '```'].join('\n');
const partial = '知识图谱用节点表示实体，用连线描述实体之间的关系。';
const final = '实体是图上的节点。关系是节点之间的连线。沿着连线可以查找相关知识。';
const api = 'standard', alternate = 'concise', agent = 'codex/codex/analysis';
const catalog = { default: api, models: [
  { id: api, name: '标准模型', provider: '团队接口', vision: false },
  { id: alternate, name: '精简模型', provider: '团队接口', vision: false },
  { id: agent, name: '分析模型', provider: '__agent__', vision: false, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', supportsFast: true },
], runtimes: { codex: { installed: true } } };

const requests = [];
const stream = createServer(async (req, res) => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, headers).end(); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ text: requests.length === 1 ? partial : final }) + '\n\n');
  if (requests.length > 1) res.end('data: [DONE]\n\n');
});
await new Promise(resolve => stream.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1720, height: 940 }, deviceScaleFactor: 1.5,
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await context.addInitScript(initNodePickerFixture);
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.lighting', 'light');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/stream') return route.continue({ url: 'http://127.0.0.1:' + stream.address().port + '/api/stream' });
  if (url.pathname === '/api/models') return route.fulfill({ json: catalog });
  if (url.pathname.startsWith('/api/') || url.origin !== app.origin) return route.fulfill({ json: { models: [], items: [], projects: [], sessions: [] } });
  return route.continue();
});

try {
  await page.goto(app.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId, undefined, { timeout: 90000 });
  await page.evaluate(installNodeAgentCatalog, catalog.models);
  const id = await page.evaluate(async ({ catalog, api }) => {
    window.agentRequests = [];
    Object.assign(window.desktopAgents, {
      canvasWorkspace: async () => 'D:/fixture-workspace',
      guardWrite: async () => true,
      writeMaterials: async () => ({ dir: null, written: [] }),
      onEvent: () => {},
      run: async request => { window.agentRequests.push(request); return 'fixture-run'; },
      abort: () => new Promise(resolve => { window.acceptStop = resolve; }),
    });
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    ui.setSelectedModel(api);
    ui.setWebSearchEnabled(false);
    const { createQuestionDraft } = await window.__importLive('/src/lib/question-draft.ts');
    return createQuestionDraft({ position: { x: 0, y: 0 } });
  }, { catalog, api });
  assert.ok(id);
  const card = page.locator('.react-flow__node[data-id="' + id + '"]');
  const input = card.locator('[data-canvas-question-editor]');
  const reader = page.locator('[data-focus-panel]');
  const readerInput = reader.locator('[data-conversation-question] textarea');
  const bubble = surface => surface.locator('[data-conversation-user-message]');
  const checkBubble = async surface => {
    assert.equal(await bubble(surface).locator('p').innerText(), intro);
    assert.equal(await bubble(surface).locator('pre code').textContent(), example + '\n');
    assert.ok(!(await bubble(surface).innerText()).includes('```'));
  };
  const blocks = surface => surface.locator('[data-question-code-blocks] pre');
  const menu = page.locator('[data-model-picker-panel]');
  const picker = surface => surface.locator('[data-node-execution-picker]');
  const data = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
  const navigate = direction => page.evaluate(({ id, direction }) => window.__store.getState().navigateVersion(id, direction), { id, direction });
  await input.waitFor();
  await page.evaluate(id => {
    window.__rf.setViewport({ x: 100, y: 130, zoom: 1 }, { duration: 0 });
    window.__ui.getState().setPanelOpen(true, id);
  }, id);
  await input.fill('Inline ```example```\n```js\nconst a = 1;');
  assert.equal(await blocks(card).count(), 0, 'Inline and unfinished fences stay literal');
  await input.fill(question + '\n```js\nconst a = 1;\n```\n```\n```');
  assert.deepEqual(await blocks(reader).locator('code').allTextContents(), [example + '\n', 'const a = 1;\n', '']);
  await input.fill(question);
  await card.locator('[data-ask-submit]').click();
  await page.waitForFunction(({ id, partial }) => window.__store.getState().nodes.find(n => n.id === id).data.response === partial, { id, partial });
  assert.equal(await picker(card).count() + await picker(reader).count(), 0);
  await card.locator('[data-node-header-stop]').click();
  await picker(card).waitFor();
  assert.equal(await input.inputValue(), question);
  assert.equal(await readerInput.inputValue(), question);
  assert.deepEqual((await data()).responses, [partial]);
  assert.deepEqual((await data()).interruptedResponses, [true]);
  assert.equal(await reader.getByText('已停止生成', { exact: true }).isVisible(), true);
  console.log('PASS stopping the API stream preserves partial text and restores both composers');

  for (const surface of [card, reader]) {
    assert.equal(await blocks(surface).locator('code').textContent(), example + '\n');
    const geometry = await blocks(surface).evaluate(block => {
      const field = block.closest('.question-composer-content').querySelector('textarea');
      const scale = field.getBoundingClientRect().height / field.offsetHeight;
      const row = parseFloat(getComputedStyle(field).lineHeight) * scale;
      const box = block.getBoundingClientRect();
      return { top: (box.top - field.getBoundingClientRect().top) / row, rows: box.height / row,
        fill: getComputedStyle(block).backgroundColor, frame: getComputedStyle(field.closest('.question-composer')).backgroundColor };
    });
    assert.ok(Math.abs(geometry.top - 1) < .1 && Math.abs(geometry.rows - 7) < .1, JSON.stringify(geometry));
    assert.notEqual(geometry.fill, geometry.frame);
  }
  await input.focus();
  await input.evaluate(field => {
    const start = field.value.indexOf('```');
    field.setSelectionRange(start, start + 3);
  });
  await blocks(card).locator('[data-fence-line][data-editing]').waitFor();
  assert.equal(await blocks(reader).locator('[data-editing]').count(), 0);
  await input.press('ArrowDown');
  await blocks(card).locator('[data-editing]').waitFor({ state: 'detached' });
  await input.press('Escape');
  assert.equal(await readerInput.inputValue(), question);
  assert.equal(requests.length, 1);
  await card.screenshot({ path: output + '/stopped-code-block.png', animations: 'disabled' });
  console.log('PASS both composers display the block and only reveal fence lines being edited');

  const closeProperties = page.locator('[data-selection-properties-close]');
  if (await closeProperties.isVisible()) await closeProperties.click();
  await card.getByRole('button', { name: '显示为聊天气泡' }).click();
  for (const surface of [card, reader]) {
    await checkBubble(surface);
    assert.equal(await picker(surface).count(), 0);
  }
  assert.deepEqual((await data()).responses, [partial]);
  assert.deepEqual((await data()).interruptedResponses, [true]);
  assert.equal(requests.length, 1);
  await card.screenshot({ path: output + '/stopped-bubble.png', animations: 'disabled' });
  await reader.locator('[data-edit-question]').click();
  assert.equal(await input.inputValue(), question);
  assert.equal(await readerInput.inputValue(), question);
  console.log('PASS the stopped question switches to a bubble on both surfaces and reopens without regenerating');

  await picker(card).locator('[data-node-execution-option="codex"]').click();
  await menu.getByRole('button', { name: /Codex/i }).click();
  const effort = menu.locator('[data-agent-effort-slider]');
  await effort.hover();
  await expectCursor(effort, 'draggable');
  await page.mouse.down();
  await expectCursor(effort, 'dragging');
  await page.mouse.up();
  await expectCursor(effort, 'draggable');
  await effort.press('End');
  await menu.locator('[data-agent-fast]').click();
  assert.deepEqual((await data()).agentOptions, { effort: 'high', fast: true });
  assert.deepEqual((await data()).generatedBy, [api]);
  assert.equal(await picker(reader).locator('[data-node-execution-option="codex"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.agentRequests.length), 0);
  assert.equal(requests.length, 1);
  await page.mouse.move(30, 700);
  const cardBox = await card.boundingBox(), menuBox = await menu.boundingBox();
  const x = Math.max(0, Math.min(cardBox.x, menuBox.x) - 16), y = Math.max(0, Math.min(cardBox.y, menuBox.y) - 16);
  await page.screenshot({ path: output + '/agent-options.png', animations: 'disabled', clip: { x, y,
    width: Math.max(cardBox.x + cardBox.width, menuBox.x + menuBox.width) - x + 16,
    height: Math.max(cardBox.y + cardBox.height, menuBox.y + menuBox.height) - y + 16 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await card.screenshot({ path: output + '/stopped-node.png', animations: 'disabled' });

  await reader.locator('[data-question-send]').click();
  await page.waitForFunction(() => window.agentRequests.length === 1);
  const dispatch = await page.evaluate(() => window.agentRequests[0]);
  assert.deepEqual([dispatch.prompt, dispatch.model.id, dispatch.effort, dispatch.fast], [question, 'analysis', 'high', true]);
  await reader.getByRole('button', { name: '停止', exact: true }).click();
  await page.waitForFunction(() => typeof window.acceptStop === 'function');
  assert.equal(await picker(card).count() + await picker(reader).count(), 0);
  await page.evaluate(() => window.acceptStop(true));
  await picker(reader).waitFor();
  assert.deepEqual((await data()).interruptedResponses, [true, true]);
  assert.deepEqual((await data()).generatedBy, [api, agent]);
  assert.equal((await data()).response, '（已停止生成）');
  console.log('PASS Agent dispatch uses the selected parameters and unlocks only after stop acknowledgement');

  await picker(reader).locator('[data-node-execution-option="api"]').click();
  await menu.getByRole('button', { name: /团队接口/ }).click();
  await menu.getByRole('button', { name: '精简模型', exact: true }).click();
  await reader.locator('[data-web-toggle]').click();
  assert.equal(requests.length, 1);
  assert.equal(await input.inputValue(), question);
  assert.equal(await picker(card).locator('[data-node-execution-option="api"]').getAttribute('aria-pressed'), 'true');
  await card.locator('[data-ask-submit]').click();
  await page.waitForFunction(({ id, final }) => {
    const data = window.__store.getState().nodes.find(n => n.id === id).data;
    return !data.isLoading && data.response === final;
  }, { id, final });
  assert.equal(requests.length, 2);
  assert.deepEqual([requests[1].model, requests[1].webSearch, requests[1].messages.at(-1).content], [alternate, true, question]);
  assert.deepEqual((await data()).interruptedResponses, [true, true, false]);
  assert.deepEqual((await data()).generatedBy, [api, agent, alternate]);
  assert.equal(await picker(reader).count() + await picker(card).count(), 0);
  await navigate('prev');
  await picker(card).waitFor();
  await page.evaluate(id => window.__store.getState().deleteVersion(id, 0), id);
  assert.deepEqual((await data()).interruptedResponses, [true, false]);
  assert.equal((await data()).responseIndex, 0, 'Removing an older answer must keep the current stopped version selected');
  await picker(reader).waitFor();
  await navigate('next');
  assert.equal((await data()).response, final);
  assert.equal(await picker(reader).count() + await picker(card).count(), 0);
  await navigate('prev');
  await picker(reader).waitFor();
  console.log('PASS switching back to API preserves both stopped versions and the successful version stays in reading mode');

  await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await picker(card).waitFor();
  await page.evaluate(async id => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    window.__ui.getState().setPanelOpen(true, id);
  }, id);
  await page.setViewportSize({ width: 1000, height: 780 });
  assert.equal(await readerInput.inputValue(), question);
  await picker(reader).locator('[data-node-execution-option="api"]').click();
  await menu.getByRole('button', { name: /团队接口/ }).waitFor();
  await page.keyboard.press('Escape');
  const versionDraft = 'Draft for the stopped version';
  await readerInput.fill(versionDraft);
  await reader.getByRole('button', { name: 'Show as chat bubble' }).press('Space');
  assert.equal(await bubble(reader).locator('p').innerText(), versionDraft);
  await navigate('next');
  await checkBubble(reader);
  await navigate('prev');
  assert.equal(await bubble(reader).locator('p').innerText(), versionDraft);
  await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await bubble(card).waitFor();
  assert.equal(await input.count(), 0);
  await checkBubble(card);
  console.log('PASS the explicit bubble view survives a reload of a stopped turn');
  const viewer = await page.evaluate(async () => {
    const { nodes, edges } = window.__store.getState();
    return (await window.__importLive('/src/lib/viewer.ts')).buildViewerLink(nodes, edges);
  });
  await page.goto(app.origin + '/?check=stopped-viewer' + new URL(viewer).hash, { waitUntil: 'domcontentloaded' });
  await card.waitFor();
  await page.evaluate(id => window.__ui.getState().setPanelOpen(true, id), id);
  await reader.waitFor();
  assert.deepEqual((await data()).interruptedResponses, [true, false]);
  assert.equal(await picker(card).count() + await picker(reader).count(), 0);
  assert.equal(await input.count() + await readerInput.count(), 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  console.log('PASS reload retains stopped versions, the narrow dark reader can reconfigure, and a shared viewer stays read-only');
} catch (error) {
  await page.screenshot({ path: output + '/failure.png', animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  stream.closeAllConnections();
  stream.close();
}
