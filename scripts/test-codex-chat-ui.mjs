// Isolated IPC fixture. No real subscription, model calls, or agent actions.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';

const out = 'local-tests/codex-chat';
await mkdir(out, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const vite = await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null } });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
let browser, page;
const errors = [], unexpected = [];
try {
  await vite.listen();
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({ executablePath });
  page = await browser.newPage({ viewport: { width: 1280, height: 840 }, locale: 'zh-CN', serviceWorkers: 'block' });
  page.setDefaultTimeout(25000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(() => {
    let listener;
    window.sent = [];
    window.stops = [];
    window.online = true;
    window.chatSupported = true;
    window.desktopAgents = {
      models: async runtime => ({
        installed: window.online && runtime === 'codex', localChat: window.chatSupported, default: 'codex/basic',
        models: ['basic', 'shared/v2'].map(id => ({ provider: 'codex', id, name: id, vision: true, efforts: ['low', 'high'] })),
      }),
      canvasWorkspace: async () => 'D:/fixture-workspace',
      onEvent(fn) { listener = fn; },
      run: async request => {
        const runId = 'local-' + window.sent.push(request);
        const emit = event => listener({ runId, event });
        if (!request.codexChat) {
          emit({ type: 'run_end', how: 'end', text: 'Agent reply' });
          return runId;
        }
        const text = request.codexChat.messages.at(-1).content;
        if (text === 'wait') return runId;
        if (text === 'denied') {
          emit({ type: 'run_error', message: 'chat:restricted' });
          return runId;
        }
        emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_replace', text: 'Public **summary**' } });
        emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Chat' } });
        emit({ type: 'run_end', how: 'end', text: 'Chat reply' });
        return runId;
      },
      abort: async id => { window.stops.push(id); return true; },
    };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    if (url.pathname === '/api/models') return route.fulfill({ json: { models: [], default: null, planChat: { accounts: [] } } });
    if (url.pathname.startsWith('/api/')) {
      if (/^\/api\/(plan-chat|stream|claude|agents\/run)/.test(url.pathname)) unexpected.push(url.pathname);
      return route.fulfill({ json: {} });
    }
    return route.continue();
  });
  await page.goto(origin, { timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
  await page.evaluate(() => window.__ui.getState().setReleaseNotesOpen(false));
  const landing = page.locator('[data-landing-page]');
  const lane = id => landing.locator('[data-node-execution-option="' + id + '"]');
  const source = key => page.locator('[data-draft-model-source="' + key + '"]');
  const option = id => page.locator('[data-draft-model-option="' + id + '"]');
  const local = 'codex-chat/shared/v2';
  await landing.getByRole('textbox').fill('First local question');
  await lane('api').click();
  await source('chat/codex').waitFor();
  assert.match(await source('chat/codex').innerText(), /Codex/);
  await page.screenshot({ path: out + '/sources-zh.png' });
  await source('chat/codex').click();
  await option(local).click();
  assert.equal(await lane('api').innerText(), 'Chat');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await landing.locator('[data-web-toggle], [data-scholar-toggle]').count(), 0);
  await lane('codex').click();
  assert.match(await source('agent/Codex').innerText(), /Codex/);
  await source('agent/Codex').click();
  assert.equal(await option('codex/codex/basic').getAttribute('aria-pressed'), 'true', 'Agent keeps its own default');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await lane('api').click();
  await source('chat/codex').click();
  if (await option(local).getAttribute('aria-pressed') !== 'true') await option(local).click();
  assert.equal(await option(local).getAttribute('aria-pressed'), 'true');
  await page.screenshot({ path: out + '/models-en.png' });
  const bounds = await page.locator('[data-model-picker-panel]').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 361);
  await page.locator('[data-agent-effort-slider]').press('End');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.match(await landing.locator('[data-model-picker-trigger]').innerText(), /high/i);
  assert.equal(await landing.getByRole('textbox').inputValue(), 'First local question');
  assert.equal(await page.evaluate(() => window.sent.length), 0);
  await page.setViewportSize({ width: 1280, height: 840 });
  await landing.locator('.landing-send').click();
  await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.response === 'Chat reply');
  const result = await page.evaluate(() => {
    const data = window.__store.getState().nodes[0].data;
    return { kind: data.executionKind, model: data.generatedBy[0], agent: data.agentSession, effort: data.generatedEfforts?.[0], request: window.sent[0], summary: data.reasonings?.[0] };
  });
  assert.equal(result.kind, 'api');
  assert.equal(result.summary, 'Public **summary**');
  assert.equal(result.model, local);
  assert.equal(result.agent, undefined);
  assert.equal(result.request.model.provider, 'codex-chat');
  assert.equal(result.request.model.id, 'shared/v2');
  assert.equal(result.effort, 'high');
  assert.equal(result.request.codexChat.effort, 'high');
  assert.equal(result.request.cwd, '');
  assert.equal(result.request.canvasTools, undefined);
  assert.equal(result.request.codexHistory, undefined);
  assert.match(result.request.codexChat.messages.at(-1).content, /First local question/);
  const repeat = await page.evaluate(async () => {
    const state = window.__store.getState();
    const first = state.nodes[0];
    await state.editQuestion(first.id, first.data.question);
    return { versions: window.__store.getState().nodes[0].data.responses, request: window.sent.at(-1) };
  });
  assert.deepEqual(repeat.versions, ['Chat reply', 'Chat reply']);
  assert.deepEqual(repeat.request.codexChat.messages, result.request.codexChat.messages);
  await page.evaluate(() => window.__ui.getState().setApiKeyModalOpen(true, 'providers'));
  const settings = page.locator('[data-settings-panel]');
  await settings.locator('[data-field="chat-source"]').click();
  await settings.locator('[data-connection-option="local:codex:codex"]').click();
  await settings.locator('[data-field="chat-model"]').click();
  await settings.locator('[data-connection-option="' + local + '"]').click();
  await settings.locator('[data-default-save]').click();
  assert.equal(await page.evaluate(() => window.__ui.getState().selectedModel), local);
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  assert.match(await page.locator('[data-model-picker-trigger]').innerText(), /Chat.*shared\/v2/);
  await page.screenshot({ path: out + '/answered.png' });
  const checks = await page.evaluate(async local => {
    const { llmCallStream, llmCallAnswered, declaresTools } = await window.__importLive('/src/lib/api.ts');
    const { recheckAgents, getCachedModels, reconcileModelId } = await window.__importLive('/src/lib/use-models.ts');
    const msg = content => ({ role: 'user', content });
    const ask = (text, signal, callbacks) => llmCallStream([msg(text)], () => {}, signal, undefined, callbacks, {}, local);
    const previous = [msg('first'), { role: 'assistant', content: 'reply' }, msg('next')];
    const answer = await llmCallAnswered(previous, [{ data: 'AQ==', mimeType: 'image/png' }], local);
    const request = window.sent.at(-1);
    const controller = new AbortController();
    const cancelled = await ask('wait', controller.signal, { onRunStarted: () => controller.abort() }).catch(e => e.name);
    const denied = await ask('denied').catch(e => e.message);
    const agent = await llmCallStream([msg('Agent question')], () => {}, undefined, undefined, undefined,
      { explicitContextOnly: true }, 'codex/codex/shared/v2');
    const native = window.sent.at(-1);
    window.chatSupported = false;
    await recheckAgents();
    const legacyModels = getCachedModels().models.map(m => m.id);
    window.online = false;
    await recheckAgents();
    const missing = await ask('offline').catch(e => e.message);
    return { request, answer, legacyModels, tools: declaresTools(local, { web: true, mcp: true }), cancelled,
      stops: window.stops.length, denied, agent, native, missing, remapped: reconcileModelId(local, getCachedModels().models) };
  }, local);
  assert.equal(checks.tools, false);
  assert.ok(checks.legacyModels.includes('codex/codex/shared/v2') && !checks.legacyModels.includes(local));
  assert.deepEqual(checks.answer, { text: 'Chat reply', model: local });
  assert.deepEqual(checks.request.codexChat.messages.map(item => item.role), ['user', 'assistant', 'user']);
  assert.equal(checks.request.images[0].data, 'AQ==');
  assert.equal(checks.cancelled, 'AbortError');
  assert.equal(checks.stops, 1);
  assert.match(checks.denied, /Chat-only/);
  assert.equal(checks.agent, 'Agent reply');
  assert.equal(checks.native.model.provider, 'codex');
  assert.ok(checks.native.codexWorkspace);
  assert.match(checks.missing, /unavailable/);
  assert.equal(checks.remapped, null);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log('PASS local Chat without subscription, paired models, submission, history and images, cancellation, unavailable host and native Agent.');
} catch (error) {
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  console.error(errors, unexpected);
  throw error;
} finally {
  await browser?.close();
  await vite.close();
}
