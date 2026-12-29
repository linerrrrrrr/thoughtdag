// Isolated connection UI acceptance: discovery and guard writes use an in-memory bridge.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertSettingsModal, clickSettingsBackdrop, openModelConnection, openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';

assert.ok(process.env.APP_URL, 'Set APP_URL to an isolated Vite test instance.');
const appUrl = new URL(process.env.APP_URL);
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname) && appUrl.protocol === 'http:' && appUrl.port,
  'UI fixtures must use an explicit loopback test port');
assert.notEqual(appUrl.port, '5174', 'Do not use the working application for this fixture');
const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath);
const out = 'local-tests/agent-api-connections';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
page.setDefaultTimeout(10000);
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.context().routeWebSocket('**', socket => socket.close());
await page.context().route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  // Never allow the app's startup probes or writes to touch a host database,
  // runner, filesystem or live model. Only same-origin static assets pass.
  if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404, body: '' });
  if (url.pathname === '/api/models') return route.fulfill({ json: { models: [], default: null } });
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(request.method());
  if (write || url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) {
    if (write) writes.push(url.pathname);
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
    canvasWorkspace: async (id, _namespace, _name, purpose) => `D:/workspaces/${id}/external${purpose === 'agent' ? '/.thoughtdag/work' : ''}`,
    pickCwd: async () => window.__pickedDirectory ?? null,
    guardWrite: async (cwd, config) => { window.__connectionCalls.push({ type: 'guard', cwd, config }); return true; },
    run: async () => { window.__connectionCalls.push({ type: 'run' }); throw new Error('No model may run in this fixture'); },
  };
});
const item = name => page.locator(`[data-${name}]`);
const modelPicker = item('project-switcher').locator('[data-model-picker-trigger]');
const workspace = page.locator('[data-agent-cwd="workspace"]');
const extras = page.locator('[data-agent-cwd="extra"]');
const permissions = page.locator('[data-agent-permissions="codex"]');
const permissionChip = permissions.locator('[data-agent-permission-chip]');
const permissionMenu = permissions.locator('[data-agent-permission-menu]');
const codexEffort = page.locator('[data-effort-runtime="codex"]');
const tab = scope => page.locator('[data-agent-scope="' + scope + '"]').click();
const expand = async runtime => {
  await tab('tools');
  const trigger = page.locator('[data-runtime="' + runtime + '"] .agent-tool-toggle');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
};
const longPath = 'D:/Projects/' + '城市调研与访谈资料/'.repeat(18) + '访谈记录';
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
    await tab('tools');
    await item('agent-connect').waitFor();
    await expand('codex');
    assert.equal(await panel.locator('[data-runtime="codex"] [data-connection-id]').count(), 1);
    assert.ok(await panel.locator('[data-runtime="codex"] [data-connection-logo]').isVisible());
    await item('agent-connect').scrollIntoViewIfNeeded();
    await assertControlLayout(panel, scenario + ': connection action', {
      selector: '[data-agent-connect]', required: ['[data-agent-connect]'],
    });
    await tab('canvas');
    await item('agent-connect').waitFor({ state: 'hidden' });
    await item('agent-connection-status').waitFor();
    const settings = item('agent-connection-settings');
    assert.equal(await settings.locator('[data-agent-cwd]').first().getAttribute('data-agent-cwd'), 'workspace');
    assert.equal(await workspace.locator('button, input').count(), 0, scenario + ': the fixed directory cannot be edited or removed');
    await extras.scrollIntoViewIfNeeded();
    await assertControlLayout(extras, scenario + ': directory action', {
      selector: 'button', required: ['[data-agent-cwd-remove]'],
    });
    const fixed = await workspace.locator('[data-agent-cwd-fixed]').boundingBox();
    const remove = await extras.locator('[data-agent-cwd-remove]').boundingBox();
    assert.ok(fixed && remove && Math.abs((fixed.x + fixed.width / 2) - (remove.x + remove.width / 2)) < 2,
      scenario + ': fixed and remove occupy one action column');
    const short = extras.locator('[data-agent-cwd-path]');
    await page.waitForFunction(path => {
      const node = document.querySelector('[data-agent-cwd="extra"] [data-agent-cwd-path]');
      return node?.textContent.includes('…') && node.closest('[data-tooltip]')?.getAttribute('data-tooltip') === path;
    }, longPath);
    assert.match(await short.innerText(), /^D:.*….*访谈记录$/, scenario + ': preserve the root and final directory');
    await permissionChip.scrollIntoViewIfNeeded();
    await assertControlLayout(permissions, scenario + ': permission summary', {
      selector: '[data-agent-permission-chip]', required: ['[data-agent-permission-chip]'],
    });
    await expand('codex');
    const effortControl = codexEffort.locator(width > 1000 ? '[data-agent-effort-level="high"]' : '[data-agent-effort-select]');
    await effortControl.waitFor();
    await effortControl.scrollIntoViewIfNeeded();
    assert.ok(await effortControl.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const viewport = element.closest('.settings-page-scroll').getBoundingClientRect();
      return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
        && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1;
    }), scenario + ': the reasoning control remains reachable');
    if (width > 1000) {
      assert.match(await effortControl.innerText(), /high/i, scenario + ': provider labels retain their original language');
      await assertControlLayout(codexEffort, scenario + ': effort choices', {
        selector: '[data-agent-effort-level]', required: ['[data-agent-effort-level="high"]'],
      });
    } else {
      assert.match(await effortControl.locator('option[value="high"]').innerText(), /high/i);
    }
    await scroll.evaluate(element => { element.scrollTop = 0; });
    await panel.screenshot({ path: `${out}/agent-layout-${width}-${lang}-${theme}.png`, animations: 'disabled' });

    await tab('canvas');
    await permissionChip.click();
    await permissionMenu.waitFor();
    await permissionMenu.scrollIntoViewIfNeeded();
    await assertControlLayout(permissionMenu, scenario + ': approval choices', {
      selector: '[data-agent-permission]', required: ['[data-agent-permission="ask"]', '[data-agent-permission="auto"]', '[data-agent-permission="allow"]'],
    });
    await page.keyboard.press('Escape');
    await permissionMenu.waitFor({ state: 'hidden' });
    assert.equal(await panel.isVisible(), true, scenario + ': nested Escape keeps Settings open');
    assert.ok(await permissionChip.evaluate(element => element === document.activeElement),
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
async function checkSharedSettings() {
  const paths = ['D:\\调研\\访谈记录', 'D:\\团队共享\\城市调研\\2026 年度研究项目\\第二阶段\\报告草稿'];
  const root = 'D:\\画布文件\\城市调研';
  await page.setViewportSize({ width: 1480, height: 980 });
  const id = await page.evaluate(async root => {
    const projects = await window.__importLive('/src/store/projects.ts');
    const id = await projects.createProject('城市调研');
    window.desktopAgents.canvasWorkspace = async (key, _ns, _name, purpose) =>
      (id === key ? root : 'D:/workspaces/' + key) + (purpose === 'agent' ? '/.thoughtdag/work' : '');
    window.desktopAgents.capabilities.nativePicker = false;
    window.desktopAgents.models = async runtime => {
      const sources = runtime === 'codex' ? ['codex'] : runtime === 'pi' ? ['OpenAI', 'Anthropic'] : [];
      return { installed: sources.length > 0, default: null, models: sources.map(provider => ({
        provider, id: 'research', name: 'Research', vision: false,
        efforts: runtime === 'pi' ? ['off', 'minimal', 'low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh'],
      })) };
    };
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    window.__ui.getState().resetAgentEffortDefaults(['codex','pi']);
    await (await window.__importLive('/src/lib/use-models.ts')).recheckAgents();
    return id;
  }, root);
  await openModelConnection(page, 'canvas');
  await workspace.locator('[data-agent-cwd-path]').filter({ hasText: root }).waitFor();
  for (const path of paths) {
    await item('agent-cwd-add').click();
    await item('agent-cwd-input').fill(path);
    await item('agent-cwd-submit').click();
    await extras.filter({ hasText: path }).waitFor();
  }
  await permissionChip.click();
  await permissionMenu.locator('[data-agent-permission="ask"]').click();
  await permissions.locator('[data-agent-permission-chip="ask"]').waitFor();
  await item('settings-panel').screenshot({ path: out + '/agent-permissions.png', animations: 'disabled' });
  await permissionChip.click();
  const pi = page.locator('[data-effort-runtime="pi"]');
  const piPermission = page.locator('[data-agent-permissions="pi"] [data-agent-permission-chip]');
  const provider = name => pi.locator('[data-effort-source="' + name + '"]');
  const level = (row, value) => row.locator(':scope > .agent-effort-row [data-agent-effort-level="' + value + '"]');
  const sourceLevel = (name, value) => provider(name).locator('[data-agent-effort-level="' + value + '"]');
  assert.equal(await piPermission.getAttribute('data-agent-permission-chip'), 'native');
  await expand('codex');
  assert.equal(await level(codexEffort, '').getAttribute('aria-pressed'), 'true');
  await expand('pi');
  await level(pi, 'medium').click();
  await pi.locator('[data-agent-sources-toggle]').click();
  await sourceLevel('Anthropic', 'high').click();
  assert.equal(await sourceLevel('OpenAI', '').getAttribute('aria-pressed'), 'true');
  assert.equal(await sourceLevel('Anthropic', 'high').getAttribute('aria-pressed'), 'true');
  await item('settings-panel').locator('.settings-page-scroll').evaluate(el => { el.scrollTop = 0; });
  await page.mouse.move(2, 2);
  await item('settings-panel').screenshot({ path: out + '/agent-shared.png', animations: 'disabled' });
  await level(pi, 'low').click();
  assert.match(await sourceLevel('OpenAI', '').innerText(), /low/);
  assert.equal(await sourceLevel('Anthropic', 'high').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await page.evaluate(async () => (await window.__importLive('/src/store/projects.ts')).createProject('Another canvas'));
  await openModelConnection(page, 'canvas');
  assert.equal(await extras.count(), 0);
  assert.equal(await permissionChip.getAttribute('data-agent-permission-chip'), 'native');
  await expand('pi');
  assert.equal(await level(pi, 'low').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.evaluate(async id => (await window.__importLive('/src/store/projects.ts')).switchProject(id), id);
  await openModelConnection(page, 'canvas');
  assert.deepEqual((await activeProject()).agentDirectories, paths);
  assert.equal(await permissionChip.getAttribute('data-agent-permission-chip'), 'ask');
  await expand('pi');
  await pi.locator('[data-agent-sources-toggle]').click();
  assert.equal(await sourceLevel('Anthropic','high').getAttribute('aria-pressed'), 'true');
  await item('agent-effort-reset').click();
  await page.getByRole('alertdialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await level(pi, 'low').getAttribute('aria-pressed'), 'true');
  await item('agent-effort-reset').click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  assert.equal(await level(pi, '').getAttribute('aria-pressed'), 'true');
  assert.equal(await sourceLevel('Anthropic', '').getAttribute('aria-pressed'), 'true');
  await tab('canvas');
  assert.equal(await permissionChip.getAttribute('data-agent-permission-chip'), 'ask');
  pass('Two canvases keep separate folders and permissions while agent and source defaults follow the device');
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
  const chat = page.locator('[data-default-mode="Chat"]');
  const agent = page.locator('[data-default-mode="Agent"]');
  await modelPicker.click();
  await chat.waitFor();
  assert.equal(await item('default-mode').count(), 2);
  assert.equal(await chat.getAttribute('aria-pressed'), 'true');
  assert.equal(await agent.getAttribute('aria-pressed'), 'false');
  assert.match(await chat.innerText(), /Research API/);
  assert.equal(await item('connection-layout-settings').count(), 0);
  assert.equal(await item('model-settings-entry').count(), 2);
  await item('model-picker-panel').screenshot({ path: `${out}/catalog-zh-dark.png`, animations: 'disabled' });
  const initialEffort = await page.evaluate(() => window.__ui.getState().agentEffortDefaults);
  await page.locator('[data-mode-edit="Agent"]').press('Enter');
  await page.locator('[data-connection-page="providers"]').waitFor();
  assert.equal(await chat.isVisible(), false);
  await page.locator('[data-field="agent-model"]').click();
  assert.equal(await item('connection-option').count(), 10);
  await page.locator('[data-connection-option="codex/test/agent-9"]').click();
  await page.locator('.connection-mode button').last().click();
  assert.equal(await page.evaluate(() => window.__ui.getState().selectedModel), null);
  await item('default-save').click();
  const choice = await page.evaluate(() => {
    const { selectedModel, agentEffortDefaults } = window.__ui.getState();
    return { selectedModel, agentEffortDefaults };
  });
  assert.deepEqual(choice, { selectedModel: 'codex/test/agent-9', agentEffortDefaults: initialEffort });
  await openModelConnection(page, 'agents');
  await expand('codex');
  await codexEffort.locator('[data-agent-effort-level="high"]').click();
  assert.equal(await page.evaluate(() => window.__ui.getState().agentEffortDefaults.codex?.level), 'high');
  await item('settings-panel').screenshot({ path: `${out}/model-settings-zh-dark.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await modelPicker.click();
  await agent.waitFor();
  assert.equal(await agent.getAttribute('aria-pressed'), 'true');
  assert.match(await agent.innerText(), /agent-9/);
  assert.equal(await item('model-connection-panel').isVisible(), false);
  await page.keyboard.press('Escape');
  await openModelConnection(page, 'agents');
  const before = await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'models' && call.runtime === 'codex').length);
  await item('agent-connect').click();
  await page.waitForFunction(n => window.__connectionCalls.filter(call => call.type === 'models' && call.runtime === 'codex').length > n, before);
  await page.locator('[data-runtime="codex"]').waitFor();
  await page.keyboard.press('Escape');
  pass('The toolbar exposes both lanes and their sources, model edits require Save, and changing effort or refreshing tools is independent');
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
  assert.equal(await item('appearance-zoom').isVisible(), true);
  assert.equal(await item('appearance-lighting').count(), 0);
  assert.equal(await item('appearance-paper').count(), 0);
  assert.equal(await item('preview-settings').count(), 0);
  for (const control of ['wheel-pans', 'show-annotations']) {
    const toggle = item(control);
    const before = await toggle.getAttribute('aria-checked');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), String(before !== 'true'));
    await toggle.click();
  }
  await openSettingsSection(page, 'visual');
  await item('visual-preferences').waitFor();
  assert.equal(await item('menu-language').count(), 0);
  assert.equal(await item('appearance-zoom').count(), 0);
  assert.equal(await item('appearance-lighting').isVisible(), true);
  assert.equal(await item('appearance-paper').isVisible(), true);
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
  await item('agent-connect').waitFor();
  assert.equal(await item('agent-permission-chip').count(), 0);
  await tab('canvas');
  const canvasPath = `D:/workspaces/${(await activeProject()).id}/external`;
  await workspace.locator('[data-agent-cwd-path]').filter({ hasText: canvasPath }).waitFor();
  assert.equal(await workspace.locator('[data-agent-cwd-remove], button, input').count(), 0);
  assert.equal(await item('agent-cwd-menu').count(), 0);
  pass('The fixed canvas path and connection details are available before connecting a model');
  await page.evaluate(() => { window.__codexAvailable = true; });
  await tab('tools');
  await item('agent-connect').click();
  await page.locator('[data-agent-connection-status="connected"]').waitFor();
  await tab('canvas');
  await permissionChip.waitFor();
  assert.equal(await item('canvas-header').locator('[data-agent-cwd], [data-agent-permission-chip]').count(), 0);
  assert.equal(await item('provider-add').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type !== 'models').length), 0);
  pass('Codex connection reveals canvas settings only inside the Agent page, without starting a run or changing permissions');

  await item('agent-cwd-add').click();
  await item('agent-cwd-input').fill('D:/not-saved');
  await page.keyboard.press('Escape');
  await item('agent-cwd-input').waitFor({ state: 'hidden' });
  assert.ok(await item('settings-panel').isVisible());
  assert.equal(await extras.count(), 0);
  assert.deepEqual((await activeProject()).agentDirectories ?? [], []);
  await item('agent-cwd-add').click();
  await item('agent-cwd-input').fill(longPath);
  await item('agent-cwd-submit').click();
  await extras.waitFor();
  assert.deepEqual((await activeProject()).agentDirectories, [longPath]);
  assert.equal(await extras.locator('button').count(), 1);
  await extras.locator('[data-agent-cwd-path]').dblclick();
  assert.equal(await extras.locator('input').count(), 0);
  assert.equal(await item('agent-cwd-menu').count(), 0);
  pass('Escape cancels a directory draft, explicit submission adds a path and the folder has only a remove action');
  await checkAgentSettingsLayout();

  await openModelConnection(page, 'api');
  assert.equal(await item('agent-cwd').count(), 0);
  assert.equal(await item('agent-connection-page').count(), 0);
  await openModelConnection(page, 'canvas');
  await extras.waitFor();
  assert.equal(await workspace.locator('[data-agent-cwd-path]').textContent(), canvasPath);
  await clickSettingsBackdrop(page);
  assert.equal((await activeProject()).agentCwd, undefined);
  assert.deepEqual((await activeProject()).agentDirectories, [longPath]);
  await openModelConnection(page, 'canvas');
  const remove = extras.locator('[data-agent-cwd-remove]');
  const confirm = page.getByRole('alertdialog');
  await remove.click();
  await confirm.waitFor();
  assert.ok(await confirm.getByRole('button', { name: '取消', exact: true }).evaluate(button => document.activeElement === button));
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.deepEqual((await activeProject()).agentDirectories, [longPath]);
  await remove.click();
  await confirm.getByRole('button', { name: /移除|删除/ }).click();
  await extras.waitFor({ state: 'detached' });
  assert.deepEqual((await activeProject()).agentDirectories, []);
  assert.equal(await workspace.count(), 1);
  const picked = 'D:/Research/Interview';
  await page.evaluate(path => {
    window.desktopAgents.capabilities.nativePicker = true;
    window.__pickedDirectory = path;
  }, picked);
  await item('agent-cwd-add').click();
  await extras.waitFor();
  assert.equal(await extras.locator('[data-agent-cwd-path]').textContent(), picked);
  assert.equal(await item('agent-cwd-input').count(), 0);
  assert.deepEqual((await activeProject()).agentDirectories, [picked]);
  pass('Only explicit confirmation removes a directory, the canvas stays fixed and the native picker adds a path');

  await permissionChip.click();
  await permissionMenu.waitFor();
  assert.equal(await permissionMenu.locator('[data-agent-permission="native"]').count(), 0);
  assert.match(await permissionMenu.locator('[data-agent-permission="allow"]').innerText(), /可不受限制地访问互联网和你电脑上的任何文件/);
  for (const [mode, label] of [['ask', '请求批准'], ['auto', '帮我批准']]) {
    const choice = permissionMenu.locator(`[data-agent-permission="${mode}"]`);
    await choice.click();
    await permissions.locator(`[data-agent-permission-chip="${mode}"]`).waitFor();
    assert.equal(await permissionMenu.isVisible(), true);
    assert.equal(await choice.getAttribute('aria-pressed'), 'true');
    assert.ok((await permissionChip.innerText()).includes(label), 'the summary remains below the Agent name while expanded');
    assert.equal((await activeProject()).agentPermissionModes.codex, mode);
  }
  await permissions.locator('[data-agent-permission-reset]').click();
  await permissions.locator('[data-agent-permission-chip="native"]').waitFor();
  assert.equal((await activeProject()).agentPermissionModes?.codex ?? 'native', 'native');
  if (!await permissionMenu.isVisible()) await permissionChip.click();
  await permissionMenu.locator('[data-agent-permission="auto"]').click();
  await permissions.locator('[data-agent-permission-chip="auto"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'guard')), []);
  await item('project-switcher').screenshot({ path: `${out}/project-toolbar.png`, animations: 'disabled' });
  await item('model-connection-panel').screenshot({ path: `${out}/agent-connected-zh.png`, animations: 'disabled' });
  await openModelConnection(page, 'api');
  await page.locator('[data-api-preset="custom"]').click();
  await page.locator('[name="baseURL"]').fill('https://example.invalid/v1');
  await openModelConnection(page, 'canvas');
  assert.equal(await item('provider-save').count(), 0);
  assert.equal(await permissionChip.getAttribute('data-agent-permission-chip'), 'auto');
  await openModelConnection(page, 'api');
  await page.locator('[data-api-preset="custom"]').click();
  assert.equal(await page.locator('[name="baseURL"]').inputValue(), 'https://example.invalid/v1');
  await item('model-connection-panel').screenshot({ path: `${out}/api-config-zh.png`, animations: 'disabled' });
  await item('settings-panel').getByRole('button', { name: '取消', exact: true }).click();
  pass('An explicit approval choice updates the active canvas; API drafts survive switching and Agent controls never enter the API page');

  await openModelConnection(page, 'canvas');
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await page.setViewportSize({ width: 820, height: 650 });
  await permissionChip.click();
  await permissionMenu.waitFor();
  await page.screenshot({ path: `${out}/agent-dark-en-narrow.png`, animations: 'disabled' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.keyboard.press('Escape');
  assert.equal(await item('agent-connection-page').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await item('model-connection-panel').count(), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'run').length), 0);
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'guard').length), 0);
  await checkModelCatalog();
  await checkSharedSettings();
  await item('open-agent-rules').click();
  await item('settings-panel').waitFor({ state: 'detached' });
  const ruleEditor = item('markdown-editor');
  await ruleEditor.locator('textarea').fill('Keep the tests reproducible.');
  const rules = () => page.evaluate(async () => {
    const { canvasAgentRules } = await window.__importLive('/src/lib/agents/canvas-rules.ts');
    return canvasAgentRules(window.__projects.getState().activeId);
  });
  assert.equal(await rules(), '');
  await ruleEditor.locator('[data-editor-action="save"]').click();
  assert.match(await rules(), /Keep the tests reproducible\./);
  const boundId = (await activeProject()).agentRulesNodeId;
  assert.equal(await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id)?.data.displayName, boundId), 'AGENTS.md');
  assert.equal(await page.evaluate(() => window.__connectionCalls.filter(call => call.type === 'run').length), 0);
  pass('Settings on an empty browser canvas create an editable Markdown rules node without a local file host');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  pass('Light/Chinese and dark/English narrow layouts render with no overflow, implicit writes, model runs or page errors');
  await writeFile(`${out}/result.json`, JSON.stringify({ checks, errors, writes }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, animations: 'disabled' }).catch(() => {});
  throw error;
} finally { await browser.close(); }
