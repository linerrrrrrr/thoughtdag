// Real dock, store and generation pipeline. The bridge releases each run only on demand.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const home = await mkdtemp(join(tmpdir(), 'thoughtdag-side-queue-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const errors = [];
let app, browser, page;

function installAgent(cwd) {
  const fixture = window.fixture = {
    runs: [], aborts: [], guides: [], turns: {},
    emit(runId, event) { fixture.onEvent({ runId, event }); },
  };
  // Advancing requires the finished turn to be readable from the same session.
  window.desktopSessions = {
    roots: async () => [], list: async () => [], watchStart: async () => true, onSessionsChanged: () => {},
    codexThreadRead: async id => ({ id, cwd, turns: [fixture.turns[id]] }),
  };
  window.desktopAgents = {
    available: async () => ({ codex: 'fixture' }),
    models: async runtime => runtime === 'codex'
      ? { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] }
      : { installed: false, models: [] },
    workspace: async () => cwd, canvasWorkspace: async () => cwd,
    writeMaterials: async () => ({ dir: null, written: [] }),
    onEvent: callback => { fixture.onEvent = callback; },
    run: async request => {
      const runId = 'side-' + fixture.runs.length;
      fixture.runs.push(request);
      fixture.turns[runId] = { id: 'turn-' + runId,
        items: [{ type: 'userMessage', content: [{ type: 'text', text: request.prompt }] }] };
      return runId;
    },
    steer: (nativeRunId, prompt) => new Promise(resolve => {
      fixture.guides.push({ nativeRunId, prompt });
      fixture.acknowledge = accepted => {
        if (accepted) {
          fixture.turns[nativeRunId].items.push({ type: 'userMessage', content: [{ type: 'text', text: prompt }] });
          fixture.emit(nativeRunId, { type: 'activity', item: {
            id: 'steer-' + fixture.guides.length, kind: 'user', status: 'completed', text: prompt, startedAt: Date.now(),
          } });
        }
        resolve(accepted);
      };
    }),
    abort: async runId => { fixture.aborts.push(runId); return true; },
  };
}

async function started(index, question, surface = '[data-side-placement="left"]') {
  await page.waitForFunction(i => window.fixture.runs.length > i, index);
  const request = await page.evaluate(i => {
    const run = window.fixture.runs[i];
    const runId = 'side-' + i;
    window.fixture.emit(runId, { type: 'session', sessionId: runId, turnId: 'turn-' + runId });
    window.fixture.emit(runId, { type: 'activity', item: {
      id: 'note-' + i, kind: 'commentary', status: 'completed', text: '正在核对记录。', startedAt: Date.now(),
    } });
    return run;
  }, index);
  assert.equal(request.runtime, 'codex');
  assert.ok(request.prompt.endsWith(question), 'Unexpected prompt: ' + request.prompt);
  await page.locator(surface + ' [data-activity-id="note-' + index + '"]').waitFor();
}

async function complete(index, text) {
  await page.evaluate(({ index, text }) => {
    window.fixture.turns['side-' + index].items.push({ type: 'agentMessage', text });
    window.fixture.emit('side-' + index, { type: 'run_end', how: 'end', text });
  }, { index, text });
}

try {
  app = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-side-queue',
    server: { hmr: false, watch: null } });
  await app.listen();
  const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
  browser = await chromium.launch({ executablePath, ignoreDefaultArgs: ['--hide-scrollbars'] });
  page = await browser.newPage({ viewport: { width: 1500, height: 920 }, reducedMotion: 'reduce', locale: 'zh-CN', serviceWorkers: 'block' });
  page.setDefaultTimeout(13000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(installAgent, home);
  await page.routeWebSocket('**', socket => socket.close());
  await page.route(url => url.origin !== origin || /^\/(api\/|__thoughtdag_storage)/.test(url.pathname), route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/__thoughtdag_storage')) return route.abort();
    if (url.pathname === '/api/stream') errors.push('Unexpected chat request');
    return route.fulfill({ json: { models: [], providers: [], sessions: [], items: [], topics: [] } });
  });
  await page.goto(origin, { timeout: 60000, waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 90000 });
  await page.evaluate(() => {
    const model = 'codex/codex/test';
    window.__ui.getState().setSelectedModel(model);
    window.__ui.getState().setReleaseNotesOpen(false);
    const response = Array.from({ length: 16 }, (_, i) => '第' + (i + 1) + '天，上午和下午各测了两次。').join('\n\n');
    const nodes = [{ id: 'sample', type: 'thought', dragHandle: '.drag-handle', width: 710, height: 720, position: { x: 0, y: 0 }, data: {
      question: '测量了几次？', response, responses: [response], responseIndex: 0, model, executionKind: 'codex',
      detailLevel: 'full', isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 12,
      highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit',
    } }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await setInitialCamera(page, { x: 510, y: 84, zoom: 1 });
  await page.locator('[data-id="sample"] [data-flow-resume]').click();
  const dock = page.locator('[data-side-placement="left"]');
  const input = dock.locator('[data-side-composer] textarea');
  const size = dock.locator('[data-side-composer-size]');
  const snapshot = async name => {
    if (process.env.SIDE_CHAT_QA) await dock.screenshot({ path: process.env.SIDE_CHAT_QA + '/' + name + '.png' });
  };
  const stop = dock.locator('.side-chat-stop');
  const send = dock.locator('[data-side-composer] [data-ask-submit]');
  const queue = dock.locator('[data-side-queue]');
  const toggle = queue.locator('[data-side-queue-toggle]');
  const items = queue.locator('[data-side-queue-item]');
  const resume = queue.locator('[data-side-queue-resume]');
  const runCount = () => page.evaluate(() => window.fixture.runs.length);
  const waitForInput = value => page.waitForFunction(value =>
    document.querySelector('[data-side-composer] textarea')?.value === value, value);
  const first = '请核对上午的记录。';
  const editor = await input.elementHandle();
  await input.fill(first);
  await dock.locator('[data-ask-submit]').click();
  await started(0, first);
  await stop.waitFor();
  await input.waitFor();
  assert.ok(await input.isEditable());
  assert.ok(await editor.evaluate(el => el.isConnected), 'The same editor remains mounted when generation starts');
  assert.equal(await input.inputValue(), '');

  const instruction = '只保留整点记录。';
  const next = '再核对下午的记录。';
  const cancelled = '这条稍后再问。';
  const last = '最后列出两个时段的差异。';
  const retry = '尚未确认的补充要求。';
  await input.fill(retry);
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(), retry + '\n');
  await input.press('Backspace');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.equal(await queue.count(), 0, 'IME confirmation must not queue a message');
  assert.equal(await page.evaluate(() => window.fixture.guides.length), 0, 'IME confirmation must not send guidance');
  await assertControlLayout(dock, 'Running side chat', {
    selector: '.side-chat-stop, [data-side-composer] [data-ask-submit], [data-side-composer] textarea',
    required: ['.side-chat-stop', '[data-ask-submit]', 'textarea'],
  });
  assert.equal(await dock.locator('[data-side-guide], [data-side-enqueue], .prompt-queue-mode').count(), 0);
  assert.equal(await send.getAttribute('aria-label'), '发送');
  const messages = () => items.locator('.side-queue-message').allTextContents();
  const mode = items.first().locator('.prompt-queue-mode');
  await input.press('Control+Enter');
  await items.first().waitFor();
  assert.equal(await page.evaluate(() => window.fixture.guides.length), 0, 'Modified Enter must not bypass the queue');
  assert.deepEqual(await messages(), [retry]);
  assert.equal(await mode.textContent(), '排队');
  await mode.click();
  await resume.waitFor();
  assert.equal(await mode.textContent(), '引导');
  assert.equal(await page.evaluate(() => window.fixture.guides.length), 0, 'Switching mode is reversible until resume');
  await resume.click();
  await page.waitForFunction(() => window.fixture.guides.length === 1);
  await page.evaluate(() => window.fixture.acknowledge(false));
  await queue.locator('[data-side-queue-resume]:enabled').waitFor();
  assert.deepEqual(await messages(), [retry], 'Rejected guidance stays in the queue');
  assert.equal(await mode.textContent(), '引导', 'Failed instructions cannot become follow-ups');
  await mode.click();
  assert.equal(await mode.textContent(), '排队');
  await items.first().locator('[data-side-queue-remove]').click();
  await input.fill(instruction);
  await send.click();
  await mode.click();
  await snapshot('queue-guide');
  await resume.click();
  await page.waitForFunction(() => window.fixture.guides.length === 2);
  const sent = await page.evaluate(() => window.fixture.guides[1]);
  assert.equal(sent.nativeRunId, 'side-0');
  assert.equal(sent.prompt, instruction);
  await input.fill(next);
  await page.evaluate(() => window.fixture.acknowledge(true));
  await dock.locator('.branch-log').getByText(instruction, { exact: true }).waitFor();
  await queue.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), next, 'An acknowledgement must not erase new typing');
  assert.equal(await runCount(), 1, 'Guidance stays on the existing turn');
  console.log('PASS the only submit action enqueues, guidance needs a queued row and preserves new typing on receipt');

  await input.press('Enter');
  await queue.waitFor();
  await waitForInput('');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await input.fill(cancelled);
  await send.click();
  await waitForInput('');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'A new submission reveals its row');
  await input.fill(last);
  await input.press('Enter');
  await waitForInput('');
  await input.fill('把有疑问的记录单独列出。\n请保留原始单位。');
  await snapshot('queue-writing');
  await size.click();
  await snapshot('queue-expanded');
  const panel = await dock.boundingBox();
  const list = await queue.locator('ol').boundingBox();
  assert.ok(list.y >= panel.y && list.y + list.height <= (await input.boundingBox()).y, 'List fits above the enlarged input');
  assert.deepEqual(await messages(), [next, cancelled, last]);
  await size.click();
  const resize = async height => {
    await page.evaluate(height => {
      const state = window.__store.getState();
      state.setNodes(state.nodes.map(n => n.id === 'sample' ? { ...n, height } : n));
    }, height);
    await page.waitForFunction(h => document.querySelector('[data-side-placement="left"]').offsetHeight === h, height);
  };
  await resize(720);
  await snapshot('queue-tall');
  const grip = i => items.nth(i).locator('.prompt-queue-grip');
  await grip(1).press('ArrowUp');
  assert.deepEqual(await messages(), [cancelled, next, last]);
  await resume.waitFor();
  const originalOrder = () => page.evaluate(async () => {
    const { sideThreads, queuedSideTurns } = await import('/src/lib/side-chat.ts');
    const { nodes, edges } = window.__store.getState();
    return queuedSideTurns(sideThreads(nodes, edges)[0]).map(node => node.data.initialDraftText);
  });
  const drag = async cancel => {
    await grip(0).scrollIntoViewIfNeeded();
    const box = await grip(0).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 2.15, { steps: 10 });
    await queue.locator('[data-magnetic-placeholder]').waitFor({ state: 'attached' });
    assert.deepEqual(await originalOrder(), [cancelled, next, last], 'No commit during preview');
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await queue.locator('[data-magnetic-placeholder]').waitFor({ state: 'detached' });
  };
  await drag(true);
  assert.deepEqual(await messages(), [cancelled, next, last]);
  await drag(false);
  assert.deepEqual(await messages(), [next, cancelled, last]);
  await items.nth(1).locator('[data-side-queue-remove]').click();
  assert.deepEqual(await messages(), [next, last]);
  await resize(240);
  await snapshot('queue-short');
  await assertControlLayout(dock, 'Short queue', {
    selector: '.side-chat-stop, [data-side-composer] [data-ask-submit], [data-side-composer] textarea, [data-side-queue-resume]',
    required: ['.side-chat-stop', '[data-ask-submit]', 'textarea', '[data-side-queue-resume]'],
  });
  await resize(720);
  await size.click();
  await toggle.focus();
  await page.keyboard.press('Escape');
  await items.first().waitFor({ state: 'detached' });
  assert.equal(await size.getAttribute('aria-expanded'), 'true', 'First Escape only closes the queue');
  await page.keyboard.press('Escape');
  assert.equal(await size.getAttribute('aria-expanded'), 'false', 'Second Escape restores the composer');
  assert.equal(await runCount(), 1, 'Enqueue and cancel must not start concurrent turns');
  await toggle.click();
  await resume.click();
  const draft = '待确认的另一条消息。';
  await input.fill(draft);
  await dock.locator('[data-chat-dock]').click();
  const popup = page.locator('[data-side-placement="passage"]');
  await popup.locator('[data-side-queue]').waitFor();
  assert.deepEqual(await popup.locator('.side-queue-message').allTextContents(), [next, last]);
  assert.equal(await popup.locator('[data-side-composer] textarea').inputValue(), draft);
  assert.equal(await popup.locator('[data-side-composer] [data-ask-submit]').getAttribute('aria-label'), '发送');
  assert.equal(await popup.locator('[data-side-composer] .prompt-queue-mode').count(), 0);
  if (process.env.SIDE_CHAT_QA) await popup.screenshot({ path: process.env.SIDE_CHAT_QA + '/queue-popup.png' });
  await popup.locator('[data-chat-dock]').click();
  await queue.waitFor();
  const viewActiveTurn = () => page.evaluate(() => {
    const active = window.__store.getState().nodes.find(node => node.data.isLoading);
    window.__ui.getState().setPanelOpen(true, active.id);
  });
  await viewActiveTurn();
  const details = page.locator('[data-focus-panel]');
  await details.locator('[data-side-queue]').waitFor();
  assert.deepEqual(await details.locator('.side-queue-message').allTextContents(), [next, last]);
  assert.equal(await details.locator('[data-side-composer] textarea').inputValue(), draft);
  await details.locator('.prompt-queue-mode').first().click();
  assert.equal(await mode.textContent(), '引导');
  if (process.env.SIDE_CHAT_QA) {
    await page.getByText('本轮未接收引导，消息已留在队列中。', { exact: true }).waitFor({ state: 'hidden' });
    await details.screenshot({ path: process.env.SIDE_CHAT_QA + '/queue-details-guide.png' });
  }
  await mode.click();
  await details.locator('[data-side-queue-resume]').click();
  await resume.waitFor({ state: 'detached' });
  await details.locator('[data-node-details-close]').click();
  assert.equal(await page.evaluate(() => window.fixture.guides.length), 2);
  await page.locator('[data-flow-fold]').click();
  await dock.waitFor({ state: 'detached' });
  await page.locator('[data-open-side]').click();
  await queue.waitFor();
  assert.equal(await input.inputValue(), draft, 'Closing and reopening the dock retains both queue and draft');
  assert.equal(await runCount(), 1);
  await viewActiveTurn();
  await details.locator('[data-side-queue]').waitFor();
  await complete(0, '已核对上午记录。');
  await started(1, next);
  await details.locator('[data-activity-id="note-1"]').waitFor();
  assert.equal(await details.locator('[data-side-composer] textarea').inputValue(), draft);
  assert.deepEqual(await details.locator('.side-queue-message').allTextContents(), [last]);
  assert.equal(await input.inputValue(), draft, 'Automatic dispatch preserves an unsent draft');
  assert.deepEqual(await messages(), [last]);
  assert.equal(await runCount(), 2);
  console.log('PASS Send and Enter append in order, magnetic dragging and keyboard reordering agree, Escape cancels');

  await details.locator('.prompt-queue-mode').click();
  await details.locator('[data-side-queue-resume]').click();
  await page.waitForFunction(() => window.fixture.guides.length === 3);
  await details.locator('[data-node-details-close]').click();
  await stop.click();
  await resume.waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.aborts), ['side-1']);
  assert.equal(await mode.isDisabled(), true, 'Stopping cannot unlock guidance while its receipt is pending');
  await page.evaluate(() => window.fixture.acknowledge(false));
  await queue.locator('[data-side-queue-resume]:enabled').waitFor();
  assert.equal(await mode.textContent(), '引导');
  await mode.click();
  assert.equal(await runCount(), 2, 'Stopping pauses the remaining queue');
  assert.equal(await input.inputValue(), draft);
  await resume.click();
  await started(2, last);
  await queue.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), draft);
  await complete(2, '对比完成。');
  await dock.locator('[data-side-answer]').getByText('对比完成。', { exact: true }).waitFor();
  await stop.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), draft);
  assert.equal(await runCount(), 3);
  assert.equal(await page.evaluate(() => window.fixture.guides.length), 3);
  console.log('PASS Stop waits for guidance receipts and keeps pending messages and unsent text until explicit resume');

  await page.locator('[data-flow-fold]').click();
  await page.evaluate(() => {
    const store = window.__store;
    void store.getState().addQuestion('汇总测量结果。', { execution: { executionKind: 'codex', model: 'codex/codex/test' } });
    const owner = store.getState().nodes.find(node => node.data.question === '汇总测量结果。');
    window.__ui.setState({ panelWidth: 380 });
    window.__ui.getState().setPanelOpen(true, owner.id);
  });
  await started(3, '汇总测量结果。', '[data-focus-panel]');
  const panelInput = details.locator('[data-agent-instruction-input]');
  const rows = details.locator('[data-side-queue-item]');
  const panelMessages = () => rows.locator('.side-queue-message').allTextContents();
  const panelResume = details.locator('[data-side-queue-resume]');
  await panelInput.fill(last);
  await panelInput.press('Enter');
  await rows.first().waitFor();
  await panelInput.fill(next);
  await details.locator('[data-agent-instruction-send]').click();
  assert.deepEqual(await panelMessages(), [last, next]);
  assert.equal(await panelResume.count(), 0, 'Appending preserves automatic dispatch');
  await rows.nth(1).locator('.prompt-queue-grip').press('ArrowUp');
  assert.deepEqual(await panelMessages(), [next, last]);
  await panelResume.waitFor();
  assert.equal(await runCount(), 4);
  assert.equal(await details.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  if (process.env.SIDE_CHAT_QA) await details.screenshot({ path: process.env.SIDE_CHAT_QA + '/queue-details.png' });
  await panelResume.click();
  await complete(3, '汇总完成。');
  await started(4, next, '[data-focus-panel]');
  assert.deepEqual(await panelMessages(), [last]);
  await complete(4, '核对完成。');
  await started(5, last, '[data-focus-panel]');
  await rows.first().waitFor({ state: 'detached' });
  await complete(5, '比较完成。');
  await panelInput.waitFor({ state: 'detached' });
  assert.equal(await runCount(), 6);
  console.log('PASS the details queue follows its canvas owner through two ordered follow-ups');
  assert.deepEqual(errors, []);
} catch (error) {
  if (page && process.env.SIDE_CHAT_QA) await page.screenshot({ path: process.env.SIDE_CHAT_QA + '/failure.png' });
  if (page) console.error(errors, await page.locator('body').innerText().then(s => s.slice(-500)).catch(() => ''));
  throw error;
} finally {
  await browser?.close();
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
