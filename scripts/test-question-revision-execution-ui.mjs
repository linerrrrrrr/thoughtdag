// Revise an answered node through both real editors. Only the transports are fixtures.
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false } });
await server?.listen();
const origin = new URL(process.env.APP_URL ?? server.resolvedUrls.local[0]).origin;
const apiModel = 'api-connection:walk:route';
const secondApiModel = 'api-connection:walk:shade';
const agentModel = 'codex/codex/walk-agent';
const question = '从南桥到渡口，哪一段树荫最连贯？';
const oldAnswer = '旧记录指出桥下有连续树荫。';
const replies = { api: 'API 新答复：过桥后的坡道有成排树木。', codex: 'Agent 新答复：石阶以前的树荫最连续。' };
const catalog = { default: apiModel, models: [
  { id: apiModel, sourceId: 'walk', modelId: 'route', name: '路线模型', provider: '踏查连接', vision: false },
  { id: secondApiModel, sourceId: 'walk', modelId: 'shade', name: '树荫模型', provider: '踏查连接', vision: false },
  { id: agentModel, provider: '__agent__', name: 'Codex · walk-agent', vision: false },
] };
const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const start of ['canvas', 'panel']) await checkRevision(start);
} finally {
  await browser.close();
  await server?.close();
}

async function checkRevision(start) {
  const context = await browser.newContext({ viewport: { width: 1460, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [], writes = [], apiRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  const target = 'walk-' + start;
  const originalKind = start === 'canvas' ? 'codex' : 'api';
  const nextKind = originalKind === 'codex' ? 'api' : 'codex';
  const original = originalKind === 'api' ? apiModel : agentModel;
  const next = nextKind === 'api' ? apiModel : agentModel;
  const card = page.locator('.react-flow__node[data-id="' + target + '"]');
  const panel = page.locator('[data-focus-panel]');
  const menu = page.locator('[data-model-picker-panel]');
  const frame = surface => surface === 'canvas' ? card : panel;
  const picker = surface => frame(surface).locator('[data-node-execution-picker]');
  const input = surface => frame(surface).locator('.question-composer textarea');
  const current = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, target);
  const agentRequests = () => page.evaluate(() => window.fixtureAgentRequests);
  async function assertNoRun() {
    assert.deepEqual(apiRequests, []);
    assert.deepEqual(await agentRequests(), []);
    const saved = await current();
    assert.equal(saved.model, original);
    assert.equal(saved.executionKind, originalKind);
    assert.equal(saved.question, question);
    assert.deepEqual(saved.responses, [oldAnswer]);
    assert.deepEqual(saved.generatedBy, [original]);
    assert.equal(saved.responseIndex, 0);
  }
  async function openEditor(surface) {
    if (surface === 'panel' && !await panel.isVisible()) await clickNodeAction(card, '[data-node-details]');
    if (surface === 'canvas' && await panel.isVisible()) await panel.locator('[data-node-details-close]').click();
    await frame(surface).locator('[data-edit-question]').click();
    assert.equal(await input(surface).inputValue(), question);
    await picker(surface).waitFor();
  }
  async function selectNext(surface) {
    await picker(surface).locator('[data-node-execution-option="' + nextKind + '"]').click();
    await menu.locator('[data-draft-model-source]').first().click();
    await menu.locator('[data-draft-model-option="' + next + '"]').click();
    // Agent parameters stay open after a single click. Esc unwinds its two levels.
    for (let i = 0; i < 2 && await menu.isVisible(); i++) await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await picker(surface).locator('[data-node-execution-option="' + nextKind + '"]').getAttribute('aria-pressed'), 'true');
  }
  try {
    await context.addInitScript(initNodePickerFixture);
    await context.addInitScript(installNodeAgentCatalog, catalog.models);
    const installRun = ({ reply }) => {
      window.fixtureAgentRequests = [];
      window.desktopWhy = {};
      let listener;
      Object.assign(window.desktopAgents, {
        canvasWorkspace: async () => 'D:/fixture-workspace', guardWrite: async () => true,
        onEvent: fn => { listener = fn; },
        run: async request => {
          window.fixtureAgentRequests.push(request);
          const runId = 'revision-fixture';
          setTimeout(() => listener({ runId, event: { type: 'run_end', how: 'end', text: reply } }), 0);
          return runId;
        },
      });
    };
    await page.routeWebSocket('**', socket => socket.close());
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
      if (url.pathname === '/api/models' || url.pathname === '/api/runtime-providers') return route.fulfill({ headers, json: catalog });
      if (url.pathname === '/api/stream' && req.method() === 'POST') {
        apiRequests.push(req.postDataJSON());
        return route.fulfill({ headers, contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ text: replies.api }) + '\n\ndata: [DONE]\n\n' });
      }
      if (url.pathname.startsWith('/api/') || url.origin !== origin || !['GET', 'HEAD'].includes(req.method())) {
        if (!['GET', 'HEAD'].includes(req.method())) writes.push(req.method() + ' ' + url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId, null, { timeout: 90000 });
    await page.evaluate(installRun, { reply: replies.codex });
    await page.evaluate(async ({ target, originalKind, original, question, oldAnswer, catalog }) => {
      const { setModelsCache, recheckAgents } = await window.__importLive('/src/lib/use-models.ts');
      setModelsCache(catalog);
      await recheckAgents();
      const ui = window.__ui.getState();
      ui.setSelectedModel(catalog.default); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
      window.__ui.setState({ memoryEnabled: false });
      window.__store.setState({ nodes: [{ id: target, type: 'thought', width: 680, height: 465, dragHandle: '.drag-handle', position: { x: 0, y: 0 },
        data: { question, response: oldAnswer, responses: [oldAnswer], responseIndex: 0, model: original, executionKind: originalKind,
          generatedBy: [original], generatedAts: ['2026-01-05T09:00:00Z'], detailLevel: 'full', attachments: [], highlights: [],
          excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 45, isLoading: false, isEditing: false, isEditingResponse: false },
      }], edges: [], selectedNodeId: null, selectedNodeIds: [] });
    }, { target, originalKind, original, question, oldAnswer, catalog });
    await waitForInitialCamera(page);
    await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 140, zoom: 0.85 }, { duration: 0 }));
    await waitForInitialCamera(page);

    await openEditor(start);
    await input(start).fill(question + '（修订草稿）');
    await selectNext(start);
    await assertNoRun();
    const cancel = frame(start).getByRole('button', { name: '取消修改问题', exact: true });
    if (start === 'canvas') {
      await picker(start).locator('[data-model-picker-trigger]').focus();
      await page.keyboard.press('Tab');
      assert.ok(await cancel.evaluate(button => button === document.activeElement));
      await page.keyboard.press('Enter');
    } else await cancel.click();
    await input(start).waitFor({ state: 'hidden' });
    const focusedPencil = frame(start).locator('[data-edit-question]:focus');
    await focusedPencil.waitFor();
    await openEditor(start);
    await input(start).fill('丢弃这份草稿');
    await input(start).press('Escape');
    await focusedPencil.waitFor();
    await openEditor(start);
    assert.equal(await picker(start).locator('[data-node-execution-option="' + originalKind + '"]').getAttribute('aria-pressed'), 'true');
    await assertNoRun();

    await selectNext(start);
    const finish = start === 'canvas' ? 'panel' : 'canvas';
    await openEditor(finish);
    assert.equal(await picker(finish).locator('[data-node-execution-option="' + nextKind + '"]').getAttribute('aria-pressed'), 'true');
    await assertNoRun();
    await frame(finish).locator('[data-edit-submit]').click();
    await page.waitForFunction(({ target, reply }) => {
      const n = window.__store.getState().nodes.find(n => n.id === target);
      return !n.data.isLoading && n.data.response === reply;
    }, { target, reply: replies[nextKind] });
    const saved = await current();
    assert.equal(saved.model, next);
    assert.equal(saved.executionKind, nextKind);
    assert.equal(saved.responseIndex, 1);
    assert.deepEqual(saved.responses, [oldAnswer, replies[nextKind]]);
    assert.deepEqual(saved.generatedBy, [original, next]);
    assert.deepEqual(saved.questions, [question, question]);
    assert.equal(saved.generatedAts[0], '2026-01-05T09:00:00Z');
    const native = await agentRequests();
    if (nextKind === 'api') {
      assert.deepEqual(native, []);
      assert.deepEqual(apiRequests.map(req => req.model), [next]);
      assert.equal(apiRequests[0].messages.at(-1).content, question);
    } else {
      assert.deepEqual(apiRequests, []);
      assert.deepEqual(native.map(req => [req.runtime, req.model.id]), [['codex', 'walk-agent']]);
      assert.ok(native[0].prompt.includes(question));
    }
    await frame(finish).getByRole('button', { name: '上一个回答版本' }).click();
    assert.equal((await current()).response, oldAnswer);
    assert.equal(await card.locator('[data-node-execution-kind]').getAttribute('data-node-execution-kind'), originalKind);
    await frame(finish).getByRole('button', { name: '下一个回答版本' }).click();
    assert.equal((await current()).response, replies[nextKind]);
    assert.equal(await card.locator('[data-node-execution-kind]').getAttribute('data-node-execution-kind'), nextKind);
    if (nextKind === 'api') {
      // Changing only the model on the same connection is sufficient to ask again.
      await openEditor(finish);
      await picker(finish).locator('[data-model-picker-trigger]').click();
      await menu.locator('[data-draft-model-option="' + secondApiModel + '"]').click();
      assert.equal((await current()).model, apiModel);
      assert.equal(apiRequests.length, 1);
      await input(finish).press('Enter');
      await page.waitForFunction(id => window.__store.getState().nodes.find(n => n.id === id).data.responses.length === 3, target);
      assert.deepEqual(apiRequests.map(req => req.model), [apiModel, secondApiModel]);
      assert.deepEqual((await current()).generatedBy, [original, apiModel, secondApiModel]);
      assert.deepEqual((await current()).questions, [question, question, question]);
    }
    console.log('PASS', start, '→', finish, 'same wording, cancelled selection, transferred draft, explicit', nextKind, 'run, version authors and navigation.');

    // Resubmit from a non-latest version with all previous artifacts still present.
    // An upstream answer is a positive control: only the target's history is private.
    const before = await current();
    const count = before.responses.length;
    const requests = () => nextKind === 'api' ? apiRequests : agentRequests();
    const sent = (await requests()).length;
    await page.evaluate(id => {
      const store = window.__store;
      const node = store.getState().nodes.find(n => n.id === id);
      const parent = { ...node, id: 'upstream', position: { x: 0, y: -600 }, selected: false,
        data: { question: 'Upstream question', response: 'Upstream answer', responses: ['Upstream answer'],
          responseIndex: 0, attachments: [], highlights: [], isLoading: false, isCollapsed: false } };
      const attachments = [
        { id: 'trace', name: 'tool: Read', type: 'text/plain', content: '[call] inspect\n[result]\nOLD_TOOL', size: 30 },
        { id: 'paths', name: 'Changed files', type: 'text/plain', op: 'write', content: 'OLD_PATH', size: 8 },
      ];
      store.setState({ nodes: [parent, { ...node, data: { ...node.data, attachments, includedAttachmentIds: ['trace', 'paths'],
        summary: 'OLD_SUMMARY', reasonings: ['OLD_REASONING'], source: { question: 'OLD_QUESTION', response: 'OLD_SOURCE' },
      } }], edges: [{ id: 'upstream-link', source: parent.id, target: id }] });
      store.getState().navigateVersion(id, 'prev');
    }, target);
    const finishCount = length => page.waitForFunction(({ id, length }) => {
      const d = window.__store.getState().nodes.find(n => n.id === id).data;
      return !d.isLoading && d.responses.length === length;
    }, { id: target, length });
    await openEditor(finish);
    await frame(finish).locator('[data-edit-submit]').click();
    await finishCount(count + 1);
    const another = await current();
    assert.equal(another.responseIndex, count);
    assert.deepEqual(another.responses, [...before.responses, replies[nextKind]]);
    assert.deepEqual(another.questions, [...before.questions, question]);
    assert.equal(another.reasonings[0], 'OLD_REASONING');
    await openEditor(start);
    const revised = question + '请标出起点。';
    await input(start).fill(revised);
    await input(start).press('Enter');
    await finishCount(count + 2);
    await frame(start).getByRole('button', { name: '重新生成', exact: true }).click();
    await finishCount(count + 3);
    const attempts = (await requests()).slice(sent);
    assert.equal(attempts.length, 3);
    for (const [index, req] of attempts.entries()) {
      const prompt = index === 0 ? question : revised;
      if (nextKind === 'api') {
        assert.deepEqual(req.messages, [{ role: 'user', content: 'Upstream question' },
          { role: 'assistant', content: 'Upstream answer' }, { role: 'user', content: prompt }]);
      } else {
        assert.equal(req.prompt, prompt);
        assert.equal(req.sessionPath, undefined);
        assert.equal(req.codexHistory.base, undefined);
        assert.deepEqual(req.codexHistory.items.map(item => item.content[0].text), ['Upstream question', 'Upstream answer']);
      }
      assert.doesNotMatch(JSON.stringify(req), /OLD_/);
      for (const answer of before.responses) assert.ok(!JSON.stringify(req).includes(answer));
    }
    const final = await current();
    assert.deepEqual(final.questions, [...before.questions, question, revised, revised]);
    assert.deepEqual(final.responses, [...before.responses, ...Array(3).fill(replies[nextKind])]);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log('PASS', nextKind, 'unchanged send, revised Enter and Regenerate each append once and isolate prior versions.');
  } finally { await context.close(); }
}
