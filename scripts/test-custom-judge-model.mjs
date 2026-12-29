import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { clickSettingsBackdrop, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const home = await mkdtemp(join(tmpdir(), 'thoughtdag-custom-judge-'));
process.env.THOUGHTDAG_HOME = home;
const requests = [];
async function systemOne(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(body);
  const answers = Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: 'noul', noul: 0.9 }]));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ model: body.model, answers }));
}
let browser, server;
try {
  server = await createTestServer({
    logLevel: 'error', server: { watch: null, hmr: false },
    plugins: [{ name: 'test-judge', configureServer(vite) { vite.middlewares.use('/v1/systemone', systemOne); } }],
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const why = await server.ssrLoadModule('/cli/src/lib.ts');
  await why.setTopics([{ id: 'research', name: 'Research' }]);
  await writeFile(join(home, 'text-index.jsonl'), JSON.stringify({
    k: 'fixture', i: 1, q: 'Which research figure was used for the final comparison?', a: 'Twenty.',
  }) + '\n');
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], topics: [] } }));
  await page.exposeFunction('fixtureLabelStart', (call, opts) => why.labelStart(call, opts));
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'en');
    if (!localStorage.getItem('thoughtdag.judge')) {
      localStorage.setItem('thoughtdag.judge', JSON.stringify({ provider: 'custom', customUrl: location.origin + '/v1/systemone',
        customKey: 'fixture-legacy-secret' }));
    }
    window.desktopWhy = { labelStart: window.fixtureLabelStart };
  });
  async function openApp() {
    await page.goto(origin);
    await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated());
    await page.evaluate(() => {
      window.__ui.getState().setTutorialOpen(false);
      window.__ui.getState().setReleaseNotesOpen(false);
    });
    await openSettingsSection(page, 'judge');
  }
  await openApp();
  const model = page.getByRole('textbox', { name: 'Model ID' });
  const save = page.locator('[data-judge-body]').getByRole('button', { name: 'Save' });
  const test = page.locator('[data-judge-test]');
  const result = page.locator('[data-judge-test-result]');
  const current = () => page.evaluate(() => window.__ui.getState().judge.customModel);
  const secret = page.locator('[data-judge-body] input[type=password]');
  const apply = page.locator('[data-judge-apply]');
  const provider = page.locator('[data-judge-provider]');
  const connection = () => page.evaluate(() => window.__ui.getState().judge);
  const checkPrivate = async () => {
    const stored = await page.evaluate(() => ({
      config: JSON.parse(localStorage.getItem('thoughtdag.judge')),
      drafts: window.__ui.getState().drafts,
    }));
    for (const field of ['openrouterKey', 'typesafeKey', 'cloudflareToken', 'customKey']) {
      assert.ok(!Object.hasOwn(stored.config, field), 'No credential fields in persisted preferences');
    }
    assert.ok(!JSON.stringify(stored).includes('fixture-'));
  };
  async function checkRequest(expected) {
    await test.click();
    await result.waitFor();
    const status = await result.innerText();
    assert.ok(status.includes(expected), status);
    assert.equal(requests.at(-1).model, expected);
  }

  assert.equal(await model.inputValue(), '');
  assert.equal(await secret.inputValue(), 'fixture-legacy-secret');
  await checkPrivate();
  await secret.fill('fixture-cancelled');
  assert.equal((await connection()).customKey, 'fixture-legacy-secret');
  assert.ok(await test.isDisabled());
  await secret.press('Escape');
  assert.equal(await secret.inputValue(), 'fixture-legacy-secret');
  await secret.fill('fixture-unsubmitted');
  await clickSettingsBackdrop(page);
  await openSettingsSection(page, 'judge');
  assert.equal(await secret.inputValue(), 'fixture-legacy-secret');
  await secret.fill('fixture-cleared-by-switch');
  await provider.selectOption('typesafe');
  await provider.selectOption('custom');
  assert.equal(await secret.inputValue(), 'fixture-legacy-secret');
  const url = page.locator('[data-judge-body] input[id$="-judge.url"]');
  const destination = await url.inputValue();
  await url.fill(destination + '/other');
  assert.equal(await secret.inputValue(), '');
  assert.equal((await connection()).customUrl, destination);
  await apply.click();
  assert.equal((await connection()).customKey, '');
  await url.fill(destination);
  await secret.fill(' fixture-session ');
  await checkPrivate();
  await apply.click();
  assert.equal((await connection()).customKey, 'fixture-session');
  await checkPrivate();
  assert.equal(requests.length, 0, 'Editing, cancelling and applying the connection do not test it');
  await openApp();
  assert.equal(await secret.inputValue(), '', 'Reload expires applied credentials');
  assert.equal(await url.inputValue(), destination);
  await checkPrivate();
  console.log('PASS session credentials stay private and are cleared for a changed destination');
  await checkRequest('jev-latest');
  await model.fill('  local/judge-v2  ');
  assert.equal(await current(), '');
  assert.ok(await test.isDisabled());
  await clickSettingsBackdrop(page);
  await openSettingsSection(page, 'judge');
  assert.equal(await model.inputValue(), '  local/judge-v2  ');
  await model.press('Tab');
  assert.ok(await save.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
  await save.click();
  assert.equal(await current(), 'local/judge-v2');
  await checkRequest('local/judge-v2');
  await openApp();
  assert.equal(await model.inputValue(), 'local/judge-v2');
  assert.equal(await page.evaluate(async () => {
    const { decideDetail } = await import('/src/lib/judge.ts');
    return decideDetail('Which figure was used?');
  }), 0.9);
  assert.equal(requests.at(-1).model, 'local/judge-v2');
  assert.ok(requests.at(-1).questions.detail);
  await page.evaluate(async () => {
    const { startLabeling } = await import('/src/lib/topics.ts');
    await startLabeling();
  });
  let progress = await why.topicsJson();
  const deadline = Date.now() + 5000;
  while (progress.status.running && Date.now() < deadline) {
    await delay(30);
    progress = await why.topicsJson();
  }
  assert.equal(progress.topics[0].count, 1, progress.status.lastError);
  assert.equal(requests.at(-1).model, 'local/judge-v2');
  assert.ok(requests.at(-1).questions.t0_research);

  const pendingTest = Promise.withResolvers();
  await page.route('**/v1/systemone', route => pendingTest.resolve(route), { times: 1 });
  await test.click();
  const previousRequest = await pendingTest.promise;
  await model.fill('local/new');
  await save.click();
  await previousRequest.fulfill({ json: { model: 'local/judge-v2', answers: {} } });
  await page.waitForFunction(() => !document.querySelector('[data-judge-test]').disabled);
  assert.equal(await result.count(), 0, 'A result for a replaced model stays hidden');

  await page.setViewportSize({ width: 390, height: 700 });
  await model.fill('');
  await clickSettingsBackdrop(page);
  await openSettingsSection(page, 'judge');
  assert.equal(await model.inputValue(), '');
  await model.focus();
  await model.press('Escape');
  assert.equal(await model.inputValue(), 'local/new');
  const bounds = await save.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await model.fill('  ');
  await save.click();
  await checkRequest('jev-latest');
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: '中文' }).click();
  await openSettingsSection(page, 'visual');
  await page.locator('[data-appearance-lighting] button:has([data-lighting="dark"])').click();
  await openSettingsSection(page, 'judge');
  await page.getByRole('textbox', { name: '模型 ID' }).fill('model/中文');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await current(), 'model/中文');
  for (const [name, field] of [['typesafe', 'typesafeKey'], ['openrouter', 'openrouterKey'], ['cloudflare', 'cloudflareToken']]) {
    await provider.selectOption(name);
    if (name === 'cloudflare') await page.locator('[data-judge-body] input[type=text]').fill('account');
    await secret.fill('fixture-' + field);
    assert.equal((await connection())[field], '');
    await checkPrivate();
    await apply.click();
    assert.equal((await connection())[field], 'fixture-' + field);
    await checkPrivate();
  }
  await page.locator('[data-judge-body] input[type=text]').fill('another-account');
  assert.equal(await secret.inputValue(), '');
  await apply.scrollIntoViewIfNeeded();
  const applyBounds = await apply.boundingBox();
  assert.ok(applyBounds.x >= 0 && applyBounds.x + applyBounds.width <= 390);
  await mkdir('local-tests/judge-settings', { recursive: true });
  await page.screenshot({ path: 'local-tests/judge-settings/session-narrow-zh.png' });
  await apply.click();
  assert.equal((await connection()).cloudflareToken, '');
  await checkPrivate();
  console.log('PASS all connection fields require Apply and changing the account clears its token');
  console.log('PASS custom judge model: legacy defaults, explicit save, drafts, reload, in-flight settings changes, ordinary decisions, host labelling and narrow settings');
} finally {
  await browser?.close();
  await server?.close();
  await rm(home, { recursive: true, force: true });
}
