// Isolated connection UI acceptance: discovery and guard writes use an in-memory bridge.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertSettingsModal, clickSettingsBackdrop, openModelConnection, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5185');
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath);
const out = 'local-tests/agent-api-connections';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
page.setDefaultTimeout(10000);
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.pathname === '/api/models') return route.fulfill({ json: { models: [], default: null } });
  if (url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(url.pathname);
    return route.abort('blockedbyclient');
  }
  return route.continue();
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  window.__connectionCalls = [];
  window.__codexAvailable = false;
  window.desktopAgents = {
    capabilities: { nativePicker: false },
    models: async runtime => {
      window.__connectionCalls.push({ type: 'models', runtime });
      return runtime === 'codex' && window.__codexAvailable
        ? { installed: true, models: Array.from({ length: 8 }, (_, i) => ({
          provider: 'codex', id: i ? `fixture-${i}` : 'fixture', name: `Fixture ${i + 1}`, vision: false,
          efforts: ['low', 'high'], defaultEffort: 'low',
        })), default: 'codex/fixture' }
        : { installed: false, models: [], default: null };
    },
    workspace: async () => 'D:/fixture-workspace',
    canvasWorkspace: async id => `D:/workspaces/${id}/external`,
    guardWrite: async (cwd, config) => { window.__connectionCalls.push({ type: 'guard', cwd, config }); return true; },
    run: async () => { window.__connectionCalls.push({ type: 'run' }); throw new Error('No model may run in this fixture'); },
  };
  window.desktopLocal = { open: async path => { window.__openedFolder = path; return { ok: true }; } };
});
const item = name => page.locator(`[data-${name}]`);
const modelPicker = item('project-switcher').locator('[data-model-picker-trigger]');
const activeProject = () => page.evaluate(() => {
  const state = window.__projects.getState();
  return state.projects.find(project => project.id === state.activeId);
});
const pass = name => { checks.push(name); console.log('PASS', name); };
async function checkAgentSettingsLayout() {
  for (const [width, height, lang, theme] of [
    [1440, 1000, 'zh', 'dark'], [1440, 1000, 'en', 'light'],
    [480, 800, 'en', 'light'], [320, 700, 'zh', 'dark'], [320, 700, 'en', 'dark'],
  ]) {
    const scenario = `Agent settings ${width}x${height} ${lang} ${theme}`;
    await page.setViewportSize({ width, height });
    await page.evaluate(async ({ lang, theme }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
    }, { lang, theme });
    const panel = await assertSettingsModal(page);
    const scroll = panel.locator('.settings-page-scroll');
    await scroll.evaluate(element => { element.scrollTop = 0; });
    assert.ok(await scroll.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
      scenario + ': the form has no horizontal overflow');
    assert.match(await panel.locator('.agent-connection-model-count').innerText(), /8/);
    await assertControlLayout(panel.locator('.agent-connection-runtime'), scenario + ': connection action', {
      selector: 'button', required: ['[data-agent-connect]'],
    });
    await assertControlLayout(item('agent-connection-settings'), scenario + ': canvas settings', {
      selector: 'button', required: ['[data-agent-cwd]', '[data-agent-permission-chip]'],
    });
    const effort = item('agent-effort');
    await effort.scrollIntoViewIfNeeded();
    const field = await effort.locator('label.settings-field-row').boundingBox();
    const hint = await effort.locator('.settings-field-hint').boundingBox();
    const select = await item('agent-effort-select').boundingBox();
    assert.ok(field && hint && select && hint.y >= select.y + select.height - 1,
      scenario + ': the explanation follows the complete reasoning control row');
    const hintSpacing = await effort.evaluate(element => {
      const style = getComputedStyle(element);
      return { scale: Number(style.getPropertyValue('--ui-scale')),
        expected: parseFloat(style.getPropertyValue('--settings-space-hint')) };
    });
    const hintGap = (hint.y - field.y - field.height) / hintSpacing.scale;
    assert.ok(Math.abs(hintGap - hintSpacing.expected) < 0.25,
      scenario + ': the reasoning explanation uses the registered hint spacing');
    assert.ok(await item('agent-effort-select').evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const viewport = element.closest('.settings-page-scroll').getBoundingClientRect();
      return bounds.left >= viewport.left && bounds.right <= viewport.right + 1
        && bounds.top >= viewport.top && bounds.bottom <= viewport.bottom + 1;
    }), scenario + ': the reasoning control remains reachable');
    await scroll.evaluate(element => { element.scrollTop = 0; });
    await panel.screenshot({ path: `${out}/agent-layout-${width}-${lang}-${theme}.png`, animations: 'disabled' });

    await item('agent-cwd').click();
    const directory = item('agent-cwd-menu');
    await item('agent-cwd-path').waitFor();
    await directory.scrollIntoViewIfNeeded();
    await assertControlLayout(directory, scenario + ': directory actions', { selector: 'button' });
    await item('agent-permission-chip').click();
    await item('agent-permission-menu').waitFor();
    assert.equal(await directory.count(), 0, scenario + ': one click replaces the directory disclosure');
    const approvals = item('agent-permission-menu');
    await approvals.scrollIntoViewIfNeeded();
    await assertControlLayout(approvals, scenario + ': approval choices', { selector: 'button' });
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), true, scenario + ': nested Escape keeps Settings open');
    assert.ok(await item('agent-permission-chip').evaluate(element => element === document.activeElement),
      scenario + ': nested Escape restores focus to the approval control');
  }
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
  });
  await item('settings-panel').locator('.settings-page-scroll').evaluate(element => { element.scrollTop = 0; });
  pass('Agent connection, canvas settings and device defaults remain readable and operable at desktop, narrow and 320px widths in both languages and themes');
}
async function checkModelCatalog() {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    const api = 'Research API';
    const models = [
      { id: 'flash', name: 'Flash (Research API)', provider: api, vision: true },
      { id: 'standard', name: 'Standard', provider: api, vision: false },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `codex/test/agent-${i}`, name: `Codex · Agent ${i}`, provider: '__agent__', vision: true,
        efforts: ['low', 'high'], defaultEffort: 'low',
      })),
    ];
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache({
      models, default: 'flash', agentsPending: false,
      runtimes: { codex: { installed: true } },
      capabilities: { webSearch: true, searchEngine: 'default', scholarSearch: true, vision: true },
    });
    window.__ui.getState().setSelectedModel(null);
  });
  const api = page.locator('[data-model-source="Research API"]');
  const agent = page.locator('[data-model-source="Codex"]');
  const catalog = item('model-catalog');
  const model = page.locator('[data-model-option="codex/test/agent-9"]');
  await modelPicker.click();
  await catalog.waitFor();
  assert.equal(await item('model-source').count(), 2);
  assert.equal(await api.getAttribute('aria-expanded'), 'true');
  assert.equal(await agent.getAttribute('aria-expanded'), 'false');
  assert.equal(await item('model-option').count(), 2);
  assert.equal(await page.locator('[data-model-option="flash"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-model-option="flash"]').getByText('Flash', { exact: true }).isVisible(), true);
  assert.equal(await catalog.locator('[data-model-option] [data-model-vision="model"]').count(), 1);
  const vision = catalog.locator('[data-model-vision="model"]');
  await vision.hover();
  await page.getByRole('tooltip').filter({ hasText: await vision.textContent() }).waitFor();
  assert.equal(await item('connection-layout-settings').count(), 0);
  assert.equal(await item('model-settings-entry').isVisible(), true);
  await item('model-picker-panel').screenshot({ path: `${out}/catalog-zh-dark.png`, animations: 'disabled' });
  await agent.press('Enter');
  assert.equal(await api.getAttribute('aria-expanded'), 'false');
  assert.equal(await item('model-option').count(), 10);
  assert.equal(await agent.locator('[data-model-vision="source"]').count(), 1);
  assert.equal(await catalog.locator('[data-model-option] [data-model-vision]').count(), 0);
  assert.equal(await model.innerText(), 'Agent 9');
  await agent.press('Space');
  assert.equal(await item('model-option').count(), 0);
  await agent.press('Enter');
  const initialEffort = await page.evaluate(() => window.__ui.getState().agentEffort);
  await model.click();
  await item('model-picker-panel').waitFor({ state: 'detached' });
  const choice = await page.evaluate(() => {
    const { selectedModel, agentEffort } = window.__ui.getState();
    return { selectedModel, agentEffort };
  });
  assert.deepEqual(choice, { selectedModel: 'codex/test/agent-9', agentEffort: initialEffort });
  await modelPicker.click();
  assert.equal(await agent.getAttribute('aria-expanded'), 'true');
  assert.equal(await model.getAttribute('aria-pressed'), 'true');
  await item('model-settings-entry').press('Enter');
  await page.locator('[data-connection-page="api"]').waitFor();
  assert.equal(await catalog.isVisible(), false);
  assert.equal(await item('default-model-select').inputValue(), 'codex/test/agent-9');
  assert.equal(await item('agent-effort-select').count(), 0);
  await openModelConnection(page, 'agents');
  await item('agent-effort-select').selectOption('high');
  assert.equal(await page.evaluate(() => window.__ui.getState().agentEffort), 'high');
  await item('settings-panel').screenshot({ path: `${out}/model-settings-zh-dark.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  assert.ok(await item('settings-entry').evaluate(element => element === document.activeElement),
    'A shortcut from a dismissed picker returns focus to the Settings gear');
  await modelPicker.click();
  await catalog.waitFor();
  assert.equal(await item('model-connection-panel').isVisible(), false);
  const before = await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'models' && call.runtime === 'codex').length);
  await item('model-refresh').click();
  await api.waitFor({ state: 'detached' });
  await page.waitForFunction(n => window.__connectionCalls.filter(call => call.type === 'models' && call.runtime === 'codex').length > n, before);
  await page.locator('[data-model-option="codex/codex/fixture"]').waitFor();
  await page.keyboard.press('Escape');
  pass('The catalog groups available sources, summarizes vision support, retains the chosen model and effort, and refreshes API and Agent catalogs together');
}
try {
  await page.goto(appUrl.href, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui && window.__rf && window.__projects?.getState().activeId);
  await page.evaluate(() => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
  });
  await page.evaluate(() => { window.__ui.getState().setTutorialOpen(false); window.__ui.getState().setReleaseNotesOpen(false); });
  await modelPicker.waitFor();
  assert.equal(await item('connection-entry').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.length), 0);
  const landingSetup = item('quick-subs');
  await landingSetup.click();
  await item('model-connection-panel').waitFor();
  await clickSettingsBackdrop(page);
  assert.ok(await landingSetup.evaluate(element => element === document.activeElement),
    'An entry that remains on the page receives focus after backdrop dismissal');
  await item('settings-entry').click();
  await openSettingsSection(page, 'general');
  await item('interface-preferences').waitFor();
  assert.equal(await item('menu-language').isVisible(), true);
  assert.equal(await item('appearance-lighting').isVisible(), true);
  for (const control of ['wheel-pans', 'show-annotations']) {
    const toggle = item(control);
    const before = await toggle.getAttribute('aria-checked');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), String(before !== 'true'));
    await toggle.click();
  }
  for (const [section, marker] of [['nodes', 'node-preferences'], ['edges', 'routing-settings'], ['judge', 'picker-judge-toggle'], ['tools', 'tools-settings']]) {
    await openSettingsSection(page, section);
    await item(marker).waitFor();
    assert.equal(await item('menu-language').count(), 0);
    assert.equal(await item('appearance-lighting').count(), 0);
    assert.equal(await item('connection-layout-settings').isVisible(), section === 'nodes');
    if (section === 'judge') {
      const toggle = item('picker-judge-toggle');
      const wasEnabled = await toggle.getAttribute('aria-checked') === 'true';
      if (wasEnabled) await toggle.click();
      assert.equal(await item('judge-provider').count(), 0);
      await toggle.click();
      assert.equal(await item('judge-provider').isVisible(), true);
      if (!wasEnabled) await toggle.click();
    }
  }
  await page.keyboard.press('Escape');
  pass('Canvas preferences, agent execution, background checks and tools have separate navigation on an empty canvas');
  await openModelConnection(page, 'api');
  assert.equal(await item('agent-connection-settings').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type !== 'models').length), 0);
  await page.keyboard.press('Escape');
  await item('model-connection-panel').waitFor({ state: 'detached' });
  assert.equal(await item('settings-entry').evaluate(element => element === document.activeElement), true);
  pass('Empty installs reach API setup through Settings and Escape restores focus to the settings button');

  await openModelConnection(page, 'agents');
  await page.locator('[data-agent-connection-status="disconnected"]').waitFor();
  assert.equal(await item('agent-permission-chip').count(), 0);
  await item('agent-cwd').click();
  assert.equal(await item('agent-cwd-path').textContent(), `D:/workspaces/${(await activeProject()).id}/external`);
  await page.keyboard.press('Escape');
  pass('The local canvas directory is available before connecting a model');
  await page.evaluate(() => { window.__codexAvailable = true; });
  await item('agent-connect').click();
  await page.locator('[data-agent-connection-status="connected"]').waitFor();
  await item('agent-cwd').waitFor();
  assert.equal(await item('canvas-header').locator('[data-agent-cwd], [data-agent-permission-chip]').count(), 0);
  assert.equal(await item('provider-add').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type !== 'models').length), 0);
  pass('Codex connection reveals canvas settings only inside the Agent page, without starting a run or changing permissions');
  await checkAgentSettingsLayout();

  await item('agent-cwd').click();
  const canvasPath = `D:/workspaces/${(await activeProject()).id}/external`;
  assert.equal(await item('agent-cwd-path').textContent(), canvasPath);
  assert.equal(await item('agent-cwd-menu').getByRole('textbox').count(), 0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: appUrl.origin });
  await item('agent-cwd-menu').getByRole('button', { name: '复制路径' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), canvasPath);
  await item('agent-cwd-menu').getByRole('button', { name: '打开目录' }).click();
  assert.equal(await page.evaluate(() => window.__openedFolder), canvasPath);
  await page.keyboard.press('Escape');
  assert.equal(await item('agent-connection-page').isVisible(), true);
  assert.equal(await item('agent-cwd').evaluate(element => element === document.activeElement), true);
  await openModelConnection(page, 'api');
  assert.equal(await item('agent-cwd').count(), 0);
  assert.equal(await item('agent-connection-page').count(), 0);
  await openModelConnection(page, 'agents');
  await item('agent-cwd').click();
  assert.equal(await item('agent-cwd-path').textContent(), canvasPath);
  await clickSettingsBackdrop(page);
  assert.equal((await activeProject()).agentCwd, undefined);
  pass('The read-only canvas directory can be copied and survives nested Escape, outside close and page switching');

  await openModelConnection(page, 'agents');
  await item('agent-permission-chip').click();
  assert.match(await page.locator('[data-agent-permission="allow"]').innerText(), /工作区外读写文件、执行命令，无需审批/);
  await page.locator('[data-agent-permission="auto"]').click();
  await item('agent-permission-menu').waitFor({ state: 'hidden' });
  assert.equal((await activeProject()).agentGuard.mode, 'auto');
  const guard = await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'guard'));
  assert.deepEqual(guard, []);
  await item('project-switcher').screenshot({ path: `${out}/project-toolbar.png`, animations: 'disabled' });
  await item('model-connection-panel').screenshot({ path: `${out}/agent-connected-zh.png`, animations: 'disabled' });
  await openModelConnection(page, 'api');
  await item('provider-add').click();
  await page.locator('[data-preset="custom"]').click();
  await item('provider-url').fill('https://example.invalid/v1');
  await openModelConnection(page, 'agents');
  assert.equal(await item('provider-save').count(), 0);
  assert.equal(await item('agent-permission-chip').getAttribute('data-agent-permission-chip'), 'auto');
  await openModelConnection(page, 'api');
  assert.equal(await item('provider-url').inputValue(), 'https://example.invalid/v1');
  await item('model-connection-panel').screenshot({ path: `${out}/api-config-zh.png`, animations: 'disabled' });
  await item('settings-panel').getByRole('button', { name: '取消', exact: true }).click();
  pass('An explicit approval choice updates the active canvas; API drafts survive switching and Agent controls never enter the API page');

  await openModelConnection(page, 'agents');
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await page.setViewportSize({ width: 820, height: 650 });
  await item('agent-permission-chip').click();
  await item('agent-permission-menu').waitFor();
  await page.screenshot({ path: `${out}/agent-dark-en-narrow.png`, animations: 'disabled' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.keyboard.press('Escape');
  assert.equal(await item('agent-connection-page').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await item('model-connection-panel').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'run').length), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'guard').length), 0);
  await checkModelCatalog();
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  pass('Light/Chinese and dark/English narrow layouts render with no overflow, implicit writes, model runs or page errors');
  await writeFile(`${out}/result.json`, JSON.stringify({ checks, errors, writes }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, animations: 'disabled' }).catch(() => {});
  throw error;
} finally { await browser.close(); }
