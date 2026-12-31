// Run against a local Storybook with STORYBOOK_URL and optional CHROME_PATH.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6006');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath });

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', serviceWorkers: 'block',
  });
  const apiCalls = [];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__thoughtdag_') || url.port === '3001') {
      apiCalls.push(request.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (url.origin !== base.origin && /^https?:$/.test(url.protocol)) return route.abort();
    return route.continue();
  });

  const page = await context.newPage();
  const preview = page.frameLocator('#storybook-preview-iframe');
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  async function openCard(storyId, cardId) {
    const url = new URL(base);
    url.searchParams.set('path', '/story/' + storyId);
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await preview.locator('[data-workbench-card="' + cardId + '"] h1').waitFor();
  }

  const trigger = preview.locator('[data-workbench-picker] [data-node-execution-option="codex"]');
  const modelTrigger = preview.locator('[data-workbench-picker] [data-model-picker-trigger]');
  const panel = preview.locator('[data-model-picker-panel]');
  const sourceRow = panel.locator('[data-draft-model-source="agent/Codex"]');
  const models = panel.locator('[data-agent-model-options]');

  await openCard('source-picker--closed', 'source-picker');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.click();
  await sourceRow.waitFor();
  await panel.locator('[data-draft-manage-connections]').click();
  await preview.getByRole('status').filter({ hasText: '订阅账号' }).waitFor();
  await panel.waitFor({ state: 'detached' });
  await preview.getByRole('button', { name: '关闭', exact: true }).click();
  await trigger.click();
  await panel.locator('[data-configure-agent]').click();
  await preview.getByRole('status').filter({ hasText: 'Agent 执行' }).waitFor();
  await panel.waitFor({ state: 'detached' });

  await openCard('source-picker--source-row', 'source-row');
  await sourceRow.waitFor();
  assert.equal(await sourceRow.getAttribute('aria-pressed'), 'true');

  await openCard('source-picker--via-source', 'model-panel');
  await models.waitFor();
  await page.keyboard.press('Escape');
  await sourceRow.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.ok(await trigger.evaluate(button => document.activeElement === button));

  await openCard('source-picker--direct', 'model-panel');
  await models.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.ok(await modelTrigger.evaluate(button => document.activeElement === button));

  await openCard('setting-switch--off', 'setting-switch');
  const toggle = preview.getByRole('switch');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');

  await preview.getByRole('link', { name: '--color-accent', exact: true }).click();
  await page.waitForURL(url => url.searchParams.get('path') === '/story/design-rules--index');
  const results = preview.getByRole('region', { name: '规则使用位置' });
  await results.getByRole('heading', { name: '--color-accent', exact: true }).waitFor();
  assert.equal(await results.locator('a[href*="setting-switch--off"]').count(), 1);
  await preview.getByRole('searchbox').fill('--radius-control');
  await results.getByRole('heading', { name: '--radius-control', exact: true }).waitFor();
  const destinations = ['source-picker--closed', 'source-picker--source-row', 'source-picker--via-source', 'setting-switch--off'];
  for (const storyId of destinations) {
    await results.locator('a[href*="' + storyId + '"]').first().waitFor();
  }
  await results.locator('a[href*="source-picker--source-row"]').first().click();
  await preview.locator('[data-workbench-card="source-row"] h1').waitFor();
  await sourceRow.waitFor();

  await preview.getByRole('button', { name: '源码', exact: true }).click();
  const code = preview.locator('details').filter({ hasText: '.agent-options-model {' });
  await code.locator('summary').click();
  assert.match(await code.locator('pre').innerText(), /border-radius: var\(--radius-control\)/);

  await openCard('setting-switch--on', 'setting-switch');
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await openCard('setting-switch--disabled', 'setting-switch');
  assert.ok(await toggle.isDisabled());

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(new URL('iframe.html?id=source-picker--direct&viewMode=story&globals=theme:dark', base).href);
  const narrowPanel = page.locator('[data-model-picker-panel]');
  await narrowPanel.waitFor();
  const bounds = await narrowPanel.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375, 'The model settings must fit the narrow viewport');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  assert.deepEqual(apiCalls, [], 'Unexpected application API or storage request');
  assert.deepEqual(runtimeErrors, [], 'Unexpected browser runtime error');
  console.log('PASS · four component cards, both model Escape paths, rule reverse lookup and API isolation');
} finally {
  await browser.close();
}
