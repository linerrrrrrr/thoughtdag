import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { planFixture } from './fixtures/plan-chat.mjs';
import { planModel, planModelId } from '../runtime/api-model-sources.mjs';

const out = 'local-tests/plan-chat';
await mkdir(out, { recursive: true });
const fixture = await planFixture();
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const vite = await createTestServer({
  logLevel: 'error', server: { proxy: { '/api': { target: fixture.origin, changeOrigin: false } } },
});
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
let browser;
try {
  await vite.listen();
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 }, locale: 'zh-CN', serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  const context = page.context();
  const errors = [];
  let client = 'client-a';
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(() => {
    window.fixtureAgentSends = [];
    window.desktopWhy = {};
    let listener;
    window.desktopAgents = {
      models: async runtime => ({
        installed: runtime === 'codex', default: 'codex/local',
        models: [{ provider: 'codex', id: 'local', name: 'Local' },
          { provider: 'codex', id: 'shared', name: 'Shared model', efforts: ['low', 'high'], defaultEffort: 'low' }],
      }),
      canvasWorkspace: async () => 'D:/fixture-workspace',
      onEvent(fn) { listener = fn; },
      run: async request => {
        window.fixtureAgentSends.push(request);
        const runId = 'plan-agent-' + window.fixtureAgentSends.length;
        setTimeout(() => listener({ runId, event: { type: 'run_end', how: 'end', text: 'Agent answer' } }), 0);
        return runId;
      },
    };
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && url.pathname.startsWith('/open/')) {
      const redirect = await fetch(url, { redirect: 'manual' });
      const cb = fixture.callback(redirect.headers.get('location'), client);
      return route.fulfill({ status: 302, headers: { location: cb.href } });
    }
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    if (url.pathname.startsWith('/api/') && !/^\/api\/(plan-chat\/|models|runtime-providers|stream|claude)/.test(url.pathname)) {
      return route.fulfill({ json: {} });
    }
    return route.continue();
  });
  const settings = page.locator('[data-settings-panel]');
  const accounts = settings.locator('[data-plan-account]');
  const open = async () => {
    await page.evaluate(() => window.__ui.getState().setApiKeyModalOpen(true, 'providers'));
    await settings.locator('[data-plan-chat]').waitFor();
  };
  const selected = () => page.evaluate(() => window.__ui.getState().selectedModel);
  const connect = settings.locator('[data-plan-connect]');
  const dialog = page.getByRole('alertdialog');
  const landing = page.locator('[data-landing-page]');
  try {
    await page.goto(origin);
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
    await page.evaluate(() => window.__ui.getState().setReleaseNotesOpen(false));
    await open();
    assert.equal(fixture.grants.size, 0);
    await connect.click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await accounts.first().waitFor();
    await accounts.first().locator('[data-plan-switch]').click();
    const a = await selected();
    assert.match(a, /plan_1_/);
    client = 'client-b';
    await connect.click();
    await accounts.nth(1).waitFor();
    assert.equal(await selected(), a, 'Adding another registration must not replace the default');
    await accounts.first().locator('[data-plan-alias]').click();
    await accounts.first().getByRole('textbox').fill('Personal');
    await accounts.first().getByRole('textbox').press('Escape');
    assert.doesNotMatch(await accounts.first().innerText(), /Personal/);
    await accounts.first().locator('[data-plan-alias]').click();
    await accounts.first().getByRole('textbox').fill('Research');
    await settings.locator('[data-plan-chat] h4').click();
    assert.match(await accounts.first().innerText(), /Research/);
    await accounts.nth(1).locator('[data-plan-alias]').click();
    await accounts.nth(1).getByRole('textbox').fill('Personal');
    await accounts.nth(1).getByRole('textbox').press('Enter');
    await accounts.nth(1).locator('[data-plan-switch]').click();
    const b = await selected();
    assert.match(b, /plan_2_/);
    const agentA = planModelId(a, 'codex'), agentB = planModelId(b, 'codex');
    const defaults = settings.locator('[data-default-model-select]');
    await defaults.selectOption(agentB);
    assert.match(await accounts.nth(1).innerText(), /默认账号/);
    await accounts.first().locator('[data-plan-switch]').click();
    assert.equal(await selected(), agentA, 'Switching accounts preserves Agent mode and model');
    assert.deepEqual(await page.evaluate(async () => {
      const { backgroundModels } = await window.__importLive('/src/lib/background-model.ts');
      return backgroundModels();
    }), [a]);
    await accounts.nth(1).locator('[data-plan-switch]').click();
    assert.equal(await selected(), agentB);
    assert.doesNotMatch(await defaults.innerText(), /plan_\d+_|undefined/);
    await defaults.selectOption(b);
    for (const [width, lang, theme] of [[1360, 'zh', 'light'], [360, 'en', 'dark'], [320, 'zh', 'dark']]) {
      await page.setViewportSize({ width, height: width > 500 ? 950 : 780 });
      await page.evaluate(async ({ lang, theme }) => {
        (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
        (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      }, { lang, theme });
      await connect.scrollIntoViewIfNeeded();
      await settings.screenshot({ path: out + '/' + width + '.png', animations: 'disabled' });
      assert.ok(await settings.locator('.settings-page-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    await page.setViewportSize({ width: 1360, height: 950 });
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    const sources = page.locator('[data-draft-model-source]');
    await landing.locator('[data-node-execution-option="codex"]').click();
    await sources.first().waitFor();
    assert.match(await sources.first().innerText(), /Personal.*沿用当前账号/s);
    await sources.first().click();
    await page.locator('[data-draft-model-option]').waitFor();
    assert.equal(await page.locator('[data-draft-model-option]').count(), 1, 'CLI-only models are excluded');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.match(await landing.locator('[data-model-picker-trigger]').innerText(), /#2/);
    assert.equal(await selected(), b, 'A single-question switch must leave the default unchanged');
    const sent = await page.evaluate(async model => {
      const { llmCallStream } = await window.__importLive('/src/lib/api.ts');
      await llmCallStream([{ role: 'user', content: 'Agent test' }], () => {}, undefined, undefined, undefined, { explicitContextOnly: true }, model);
      return window.fixtureAgentSends[0].model;
    }, agentB);
    assert.deepEqual(sent, { provider: planModel(b).sourceId, id: 'shared' });
    await landing.locator('[data-node-execution-option="api"]').click();
    await sources.first().waitFor();
    assert.equal(await sources.count(), 2);
    assert.match(await sources.first().innerText(), /Personal.*沿用当前账号/s);
    await sources.filter({ hasText: 'Research' }).click();
    await page.locator('[data-draft-model-option]').click();
    assert.equal(await selected(), b);
    await landing.getByRole('textbox').fill('Check account A');
    await landing.locator('.landing-send').click();
    await page.waitForFunction(() => window.__store.getState().nodes[0]?.data.response === '测试回答');
    assert.equal(fixture.calls[0].account, 'client-a-access-0');
    assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.generatedBy[0]), a);
    await open();
    await defaults.selectOption(agentB);
    const disconnect = accounts.nth(1).locator('[data-plan-sign-out]');
    await disconnect.click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    assert.equal(fixture.revoked.length, 0);
    await disconnect.click();
    await dialog.getByRole('button', { name: '退出登录' }).click();
    await accounts.nth(1).locator('[data-plan-reauthorize]').waitFor();
    assert.equal(await selected(), agentB);
    assert.equal(await defaults.inputValue(), agentB);
    assert.equal(await defaults.locator('option:checked').evaluate(option => option.disabled), true);
    assert.equal(await defaults.locator('option').evaluateAll((options, b) =>
      options.some(option => !option.disabled && option.value.includes(b)), planModel(b).sourceId), false);
    assert.equal(fixture.revoked[0].client_id, 'client-b');
    assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.generatedBy[0]), a);
    await accounts.nth(1).locator('[data-plan-reauthorize]').click();
    await disconnect.waitFor();
    assert.equal(await accounts.count(), 2);
    assert.match(await accounts.nth(1).innerText(), /Personal/);
    assert.equal(await selected(), agentB);
    await defaults.selectOption(b);
    assert.equal(await selected(), b);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /-access-|-refresh-|same@example/);
    await page.evaluate(async () => {
      const { llmCallStream } = await window.__importLive('/src/lib/api.ts');
      await llmCallStream([{ role: 'user', content: 'limit' }], () => {}).then(
        () => { throw new Error('A partial response is not a completion'); },
        err => { if (!err.message.includes('上限')) throw err; },
      );
    });
    await accounts.nth(1).getByText(/上限/).waitFor();
    assert.doesNotMatch(await accounts.first().innerText(), /上限/);
    assert.equal(await selected(), b);
    const candidates = await page.evaluate(async a => {
      const { backgroundModels } = await window.__importLive('/src/lib/background-model.ts');
      return [await backgroundModels(), await backgroundModels([a])];
    }, a);
    assert.deepEqual(candidates, [[], [a]]);
    const histories = await page.evaluate(async ({ agentA, agentB }) => {
      const { llmCallStream } = await window.__importLive('/src/lib/api.ts');
      const { historyFingerprint, toolAttachmentsFingerprint } = await window.__importLive('/src/lib/agents/codex-history.ts');
      const { resolveNodeModel } = await window.__importLive('/src/lib/node-execution.ts');
      const { nodes } = window.__store.getState();
      const [node] = nodes;
      const { question, response } = node.data;
      const items = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'native-only' }] }];
      const history = {
        version: 1, capture: 'complete', threadId: 'thread-a', turnId: 'turn-a', checkpoint: 'checkpoint-a',
        question, response, items, itemCount: 1, outputFingerprint: await historyFingerprint(items, ''),
        toolAttachmentsFingerprint: await toolAttachmentsFingerprint(node),
      };
      const source = { layer: 'chain', nodeId: node.id };
      const messages = [
        { role: 'user', content: question, canvasSource: { ...source, part: 'question' } },
        { role: 'assistant', content: response, canvasSource: { ...source, part: 'response' } },
        { role: 'user', content: 'Continue' },
      ];
      try {
        window.__store.setState({ nodes: [{ ...node, data: {
          ...node.data, generatedBy: [agentA], codexHistories: [history],
          agentSession: { runtime: 'codex', sessionId: history.threadId, sessionFile: 'a.jsonl', cwd: 'D:/fixture-workspace' },
        } }] });
        for (const model of [agentA, agentB, 'codex/codex/shared']) {
          await llmCallStream(messages, () => {}, undefined, undefined, undefined, undefined, model);
        }
        return { calls: window.fixtureAgentSends.slice(-3).map(request => request.codexHistory),
          paired: resolveNodeModel({ executionKind: 'api' }, agentB) };
      } finally {
        window.__store.setState({ nodes });
      }
    }, { agentA, agentB });
    assert.equal(histories.paired, b);
    assert.equal(histories.calls[0].base?.threadId, 'thread-a');
    for (const other of histories.calls.slice(1)) {
      assert.equal(other.base, undefined);
      assert.doesNotMatch(JSON.stringify(other.items), /native-only/);
      assert.match(JSON.stringify(other.items), /测试回答/);
    }
    assert.deepEqual(errors, []);
    console.log('PASS shared chat/agent accounts, default and per-question switches, saved answer attribution, sign-out/Escape, reauthorization and responsive layout');
  } catch (err) {
    await page.screenshot({ path: out + '/failure.png' });
    console.error(errors, 'authorizations:', fixture.grants.size);
    throw err;
  }
} finally {
  await browser?.close();
  await vite.close();
  await fixture.close();
}
