// Drive production controls with isolated catalogs, never the user's accounts or database.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { apiConnectionModelId } from '../runtime/api-model-sources.mjs';
import { assertSettingsModal, openSettingsSection } from './fixtures/canvas-model-picker.mjs';

if (!process.env.APP_URL) {
  const { runBrowserChecks } = await import('./fixtures/browser-checks.mjs');
  await runBrowserChecks([['model connections', 'scripts/test-model-connections-ui.mjs']]);
  process.exit(process.exitCode ?? 0);
}
const url = new URL(process.env.APP_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port && !['5173', '5174'].includes(url.port));
const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const out = 'local-tests/model-connections';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1504, height: 876 }, deviceScaleFactor: Number(process.env.SHOT_DPR || 1), reducedMotion: 'reduce', serviceWorkers: 'block' });
page.setDefaultTimeout(10000);
const errors = [], checks = [], commits = [], signIns = [], directCalls = [];
let cancelled = false;
page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
const account = 'plan_1_00000000-0000-0000-0000-000000000001';
const github = 'copilot_1_00000000-0000-0000-0000-000000000002';
const email = 'ming@example.org';
const first = apiConnectionModelId(account, 'gpt-5.4');
const api = { id: 'deep', preset: 'deepseek', name: 'DeepSeek', apiKey: 'fixture-only',
  baseURL: 'https://models.invalid/v1', models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] };
const catalog = providers => ({
  planChat: { copilot: true, accounts: [{ id: account, email, connected: true }, { id: github, handle: '@studio', connected: true }] }, default: first,
  models: [{ id: 'gpt-5.4' }, { id: 'gpt-5.4-mini' }, { id: 'gpt-5.3-codex' }, { id: 'gpt-5.2' }]
    .map(m => ({ id: apiConnectionModelId(account, m.id), modelId: m.id, provider: 'ChatGPT', name: m.id,
      sourceId: account, efforts: ['low','medium','high','xhigh'], defaultEffort: 'medium' }))
    .concat(['gpt-5.4', 'gpt-5.4-mini'].map(id => ({ id: apiConnectionModelId(github, id), modelId: id, provider: 'GitHub Copilot',
      name: id, sourceId: github, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' })))
    .concat(providers.flatMap(p => p.models.map(m => ({ ...m, id: apiConnectionModelId(p.id, m.id),
      modelId: m.id, sourceId: p.id, provider: p.name, connectionName: p.connectionName, name: m.id + ' (' + p.name + ')' })))),
});
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const req = route.request(), path = new URL(req.url());
  if (['https://openrouter.ai', 'https://api.deepseek.com'].includes(path.origin)
      && path.pathname === '/fixture/chat/completions') {
    const headers = { 'access-control-allow-origin': url.origin, 'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'authorization,content-type,x-title' };
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    directCalls.push(req.postDataJSON());
    const result = { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] };
    return route.fulfill({ headers, contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(result) + '\n\ndata: [DONE]\n\n' });
  }
  if (path.origin !== url.origin) return route.abort();
  if (path.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
  if (path.pathname === '/api/models') return route.fulfill({ json: catalog([api]) });
  if (path.pathname === '/api/runtime-providers') {
    const { providers } = req.postDataJSON();
    commits.push(providers);
    return route.fulfill({ json: catalog(providers) });
  }
  if (path.pathname.startsWith('/api/plan-chat/')) {
    const action = path.pathname.split('/').pop();
    signIns.push([action, req.postDataJSON()]);
    if (action === 'start') return route.fulfill({ json: { ticket: 'copilot-test', userCode: 'DEMO-TEST', url: 'https://github.com/login/device' } });
    if (action === 'cancel') cancelled = true;
    return route.fulfill({ json: cancelled ? { status: 'failed', error: 'cancelled' } : { status: 'waiting' } });
  }
  if (path.pathname === '/api/agent-connection/check') {
    const check = req.postDataJSON();
    checks.push(check);
    return route.fulfill({ json: { ok: check.connection.model.id !== 'deepseek-v4-pro' } });
  }
  if (path.pathname === '/api/probe-models') return route.fulfill({ json: { models: [
    { id: 'gpt-5.4', vision: true, efforts: ['low', 'medium', 'high'] }, { id: 'gpt-5.4-mini' }, { id: 'gpt-5.2' },
  ] } });
  if (path.pathname.startsWith('/api/') || req.method() !== 'GET') return route.fulfill({ status: 404, json: {} });
  return route.continue();
});
await page.addInitScript(({ account, email, api, first, github }) => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.planAlias.' + account, '个人');
  localStorage.setItem('thoughtdag.planAlias.' + github, '工作室');
  localStorage.setItem('thoughtdag.providers', JSON.stringify([api]));
  localStorage.setItem('thoughtdag.model', first);
  localStorage.setItem('thoughtdag.answerModels', JSON.stringify({ chat: first, agent: 'codex/codex/gpt-5.4', mode: 'chat' }));
  window.desktopAgents = {
    capabilities: { copilot: true },
    canvasWorkspace: async () => 'D:/Work/城市漫步',
    workspace: async () => 'D:/Work/城市漫步',
    guardWrite: async () => true,
    models: async runtime => {
      if (runtime === 'copilot') return { installed: true, bundled: true, models: [], default: null };
      const info = runtime === 'codex' ? { kind: 'account', service: 'ChatGPT', email, plan: 'plus' }
        : runtime === 'claude-code' ? { kind: 'account', service: 'Claude', plan: 'pro' } : undefined;
      const list = runtime === 'codex' ? ['gpt-5.4', 'gpt-5.4-mini','gpt-5.3-codex','gpt-5.2']
        : runtime === 'pi' ? ['gpt-5.4','gpt-5.4-mini'] : ['sonnet','opus'];
      return { installed: true, apiConnections: runtime !== 'claude-code', connection: info,
        localChat: runtime === 'codex', models: list.map(id => ({
          id, name: id, provider: runtime === 'pi' ? 'openai' : runtime,
          efforts: ['low', 'medium', 'high'], defaultEffort: 'medium',
        })) };
    },
  };
}, { account, email, api, first, github });
const shot = async name => {
  await page.waitForTimeout(100);
  await page.screenshot({ path: out + '/' + name + '.png', animations: 'disabled', caret: 'hide' });
};
const click = selector => page.locator(selector).click();
const esc = () => page.keyboard.press('Escape');
const open = section => openSettingsSection(page, section);
const checkLogos = async selector => {
  const result = await page.locator(selector).evaluateAll(items => items.map(item => {
    const logo = item.querySelector('[data-connection-logo]');
    const { width, height } = logo?.getBoundingClientRect() ?? {};
    return [logo?.dataset.connectionLogo, width / item.currentCSSZoom, height / item.currentCSSZoom, logo instanceof HTMLImageElement ? logo.complete && !!logo.naturalWidth : !!logo?.style.mask];
  }));
  for (const key of ['codex','pi','claude-code','copilot']) assert.ok(result.some(([id,w,h,loaded]) => id === key && w >= 16 && h === w && loaded), JSON.stringify(result));
};
async function checkDirectAndIdentity() {
  const result = await page.evaluate(async ({ account, email }) => {
    const { directLlmStream } = await window.__importLive('/src/lib/direct-llm.ts');
    const { modelConnections } = await window.__importLive('/src/lib/model-connections.ts');
    const { getCachedModels, setModelsCache } = await window.__importLive('/src/lib/use-models.ts');
    const calls = [];
    for (const [host, effort] of [['openrouter.ai', 'high'], ['api.deepseek.com', 'low'], ['api.deepseek.com', 'invalid']]) {
      const provider = { apiKey: 'fixture', baseURL: 'https://' + host + '/fixture',
        models: [{ id: 'm', efforts: ['low', 'high'] }] };
      const resolved = [];
      const text = await directLlmStream(provider, 'm', [{ role: 'user', content: 'hello' }],
        () => {}, undefined, undefined, { onEffortResolved: value => resolved.push(value) }, false, false, effort);
      calls.push([text, ...resolved]);
    }
    const accounts = [account, account.replace('plan_1_', 'plan_2_')].map(id => ({ id, alias: '个人', connected: true, email }));
    const connections = modelConnections({ models: [], planChat: { accounts } });
    const original = getCachedModels();
    let inactive;
    try {
      // A delayed response can retain entries for an account that is already signed out.
      setModelsCache({ ...original, planChat: { ...original.planChat, accounts:
        original.planChat.accounts.map(row => row.id === account ? { ...row, connected: false } : row) } });
      inactive = getCachedModels().models.some(m => m.id.includes(account));
    } finally { setModelsCache(original); }
    return { calls, inactive, names: connections.map(item => item.name), aliases: accounts.map(item => item.alias) };
  }, { account, email });
  assert.deepEqual(result.calls, [['done','high'],['done','low'],['done']]);
  assert.equal(result.inactive, false);
  assert.equal(new Set(result.names).size, 2);
  assert.deepEqual(result.aliases, ['个人','个人']);
  assert.deepEqual(directCalls[0].reasoning, { effort: 'high' });
  assert.equal(directCalls[1].reasoning_effort, 'low');
  assert.equal(directCalls[2].reasoning_effort, undefined);
}
async function checkPicker() {
  await page.waitForFunction(() => window.__ui.getState().toasts.length === 0);
  const card = page.locator('.react-flow__node[data-id="walk-0"]');
  await card.locator('[data-edit-question]').click();
  const edit = card.locator('[data-node-execution-picker]');
  const menu = page.locator('[data-model-picker-panel]');
  await edit.locator('[data-node-execution-option="api"]').click();
  const source = selector => menu.locator('[data-connection-id="' + selector + '"]');
  await source(account).locator('[data-connection-logo="openai"]').waitFor();
  await source('local:codex:codex').locator('[data-connection-logo="codex"]').waitFor();
  assert.ok(!(await menu.innerText()).includes(email));
  await shot('node-sources');
  await source(account).click();
  await menu.locator('[data-agent-effort-slider]').waitFor();
  await shot('node-chat');
  await esc();
  await esc();
  await edit.locator('[data-node-execution-option="codex"]').click();
  assert.equal(await menu.locator('[data-connection-id="' + github + '"]').count(), 1);
  assert.ok(!(await menu.innerText()).includes(email));
  await shot('node-agent');
  await click('[data-configure-agent]');
  await page.locator('[data-settings-panel] [data-runtime="codex"]').waitFor();
  await page.getByRole('button', { name: '返回节点', exact: true }).click();
  await page.locator('[data-settings-panel]').waitFor({ state: 'detached' });
  if (!await edit.isVisible()) await card.locator('[data-edit-question]').click();
  await edit.locator('[data-model-picker-trigger]').click();
  await menu.locator('[data-agent-effort-slider]').waitFor();
  await esc();
  await esc();
  await page.evaluate(() => window.__store.setState({ nodes: [], edges: [], selectedNodeIds: [], selectedNodeId: null }));
  const landing = page.locator('[data-landing-execution]');
  await landing.waitFor();
  await landing.locator('[data-node-execution-option="api"]').click();
  await source(account).click();
  await menu.locator('[data-agent-effort-slider]').waitFor();
  await shot('home');
  await esc();
  await click('[data-draft-manage-connections]');
  await page.locator('[data-info-id="' + account + '"]').waitFor();
  await page.getByRole('button', { name: '返回首页', exact: true }).click();
  await page.locator('[data-settings-panel]').waitFor({ state: 'detached' });
  assert.ok(await landing.isVisible());
}

async function checkDefaultPositions() {
  const defaults = page.locator('[data-default-model-settings]');
  const positions = () => defaults.evaluate(root => {
    // The page may scroll to the next picker at high zoom.
    const top = root.getBoundingClientRect().top;
    return Array.from(root.querySelectorAll('[data-pref] h4, [data-field]'), item =>
      [item.dataset.field ?? item.textContent, item.getBoundingClientRect().top - top]);
  });
  const initial = await positions();
  for (const lane of ['chat', 'agent']) {
    const status = defaults.locator(`[data-pref="${lane}"] .connection-heading .text-meta`);
    assert.equal(await status.isVisible(), false);
    await click(`[data-field="${lane}-model"]`);
    // Match the saved label's width so wrapping the model name cannot move the next group.
    await page.locator('[data-connection-option]').getByText('gpt-5.2', { exact: true }).click();
    assert.ok(await status.isVisible());
    assert.deepEqual(await positions(), initial, lane + ' draft must not move titles or controls');
  }
  await click('.connection-footer [data-button="quiet"]');
  assert.equal(await defaults.locator('.connection-heading .text-meta:visible').count(), 0);
  assert.deepEqual(await positions(), initial, 'Discarding drafts must keep both groups in place');
}

async function checkNarrow() {
  await page.setViewportSize({ width: 320, height: 690 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    window.__ui.getState().setApiKeyModalOpen(true, 'agents');
  });
  const panel = await assertSettingsModal(page);
  const inspect = async key => {
    await shot('narrow-' + key);
    const overflow = await panel.locator('.settings-page, .settings-page-scroll, .connection-stack, .connection-record, .connection-sheet, .connection-footer, .agent-tool').evaluateAll(rows =>
      rows.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => [el.className, el.clientWidth, el.scrollWidth]));
    assert.deepEqual(overflow, [], key + ' should fit the narrow panel: ' + JSON.stringify(overflow));
  };
  await click('[data-runtime="codex"] .agent-tool-toggle');
  await inspect('tools');
  const overlaps = await panel.locator('[data-agent-notifications]').evaluateAll(rows => rows.some(row => {
    const button = row.querySelector('button')?.getBoundingClientRect();
    if (!button) return false;
    const title = row.querySelector('.settings-field-title').getBoundingClientRect();
    const hint = row.querySelector('.settings-field-hint').getBoundingClientRect();
    return title.bottom > button.top || button.bottom > hint.top;
  }));
  assert.equal(overlaps, false, 'No overlap between notification text and the action');
  await click('[data-agent-scope="canvas"]');
  await click('[data-agent-permissions="codex"] [data-agent-permission-chip]');
  await inspect('permissions');
  await esc();
  for (const key of ['providers','accounts','apis']) {
    await open(key);
    await inspect(key);
    if (key === 'providers') {
      await checkDefaultPositions();
      await open('general');
      const zoom = panel.locator('[data-appearance-zoom]');
      for (let i = 0; i < 4; i++) await zoom.getByRole('button', { name: 'Zoom in the entire app' }).click();
      await open('providers');
      await checkDefaultPositions();
      await open('general');
      await zoom.getByRole('button', { name: 'Reset to 100%' }).click();
    }
    if (key === 'accounts') {
      await click('[data-connection-id="local:codex:codex"] .connection-record-open');
      await inspect('account');
      await esc();
    }
  }
  await click('[data-api-preset="openai"]');
  await page.locator('[data-api-editor]').waitFor();
  await inspect('editor');
}

try {
  await page.goto(url.href, { timeout: 60000, waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId && window.__rf);
  await page.evaluate(async first => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(resource => new URL(resource.name).pathname === path)?.name ?? path);
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    const projects = window.__projects.getState();
    const meta = await window.__importLive('/src/store/projects.ts');
    await meta.renameProject(projects.activeId, '城市漫步');
    await meta.editProjectAgentSettings(projects.activeId, () => ({ agentPermissionModes: { codex: 'auto' } }));
    const cards = [
      ['从早市出发，半天的散步路线怎么安排？','从早市出发，顺着河边走到石桥，过桥后沿老街折返。中途可以在茶馆歇脚，最后回到街口。', first, 'low'],
      ['中午在哪里休息比较合适？','可以在桥北的小广场停一会儿。树荫下有长椅，顺着巷子还能找到几家小店。','codex/codex/gpt-5.4','medium'],
      ['拍摄时怎样表现这条街的生活感？','先用远景交代街口和两侧的店铺，走近一点拍摊主递东西的动作。等人群散去，再拍一次同一个路口。',first,'high'],
      ['如何把它整理成一个小故事？','从街口的一声叫卖开始，跟着一个买菜的人走到桥头，再让镜头回到远处。','pi/openai/gpt-5.4','low'],
    ];
    const nodes = cards.map(([question,response,model,effort], i) => ({
      id: 'walk-' + i, type: 'thought', width: 575, height: 358,
      position: { x: 145 + i % 2 * 724, y: 94 + Math.floor(i/2) * 432 },
      data: { question, response, responses: [response], responseIndex: 0, isCollapsed: false,
        isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 82, highlights: [], highlightMode: 'tag',
        attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit', detailLevel: 'full',
        generatedBy: [model], generatedEfforts: [effort], nodeNumber: i + 1, width: 575, height: 358 },
    }));
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0, selectedNodeIds: [], selectedNodeId: null });
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    await (await window.__importLive('/src/lib/use-models.ts')).recheckAgents();
    await document.fonts.ready;
  }, first);
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 0.94 }, { duration: 0 }));
  await checkDirectAndIdentity();
  await shot('canvas');
  await open('agents');
  const panel = await assertSettingsModal(page);
  await page.locator('[data-agent-connection-status="connected"]').waitFor();
  assert.ok(await panel.evaluate(root =>
    getComputedStyle(root.querySelector('.settings-page-heading')).backgroundColor === getComputedStyle(root).backgroundColor
  ), 'The inset heading must blend into the page up to the close button.');
  await checkLogos('.agent-tool-toggle');
  await click('[data-runtime="copilot"] .agent-tool-toggle');
  assert.ok((await panel.locator('[data-runtime="copilot"]').innerText()).includes('工作室'));
  assert.equal(await panel.locator('[data-runtime="copilot"] [data-connection-id]').count(), 1);
  await click('[data-runtime="pi"] .agent-tool-toggle');
  await shot('tools');
  await click('[data-agent-scope="canvas"]');
  await click('[data-agent-permissions="claude-code"] [data-agent-permission-chip]');
  await checkLogos('[data-agent-permission-chip]');
  assert.equal(await panel.locator('[data-agent-permissions="codex"] [data-agent-permission-summary] svg').count(), 1);
  await shot('permissions');
  const permissions = panel.locator('[data-agent-permissions="claude-code"]');
  for (const level of ['ask', 'auto', 'allow']) {
    const option = permissions.locator('[data-agent-permission="' + level + '"]');
    await option.click();
    await permissions.locator('[data-agent-permission-chip="' + level + '"]').waitFor();
    const icon = element => element.querySelector('svg')?.innerHTML;
    assert.equal(await permissions.locator('[data-agent-permission-summary]').evaluate(icon), await option.evaluate(icon));
    assert.equal(await permissions.locator('[data-connection-logo="claude-code"]').count(), 1);
  }
  await permissions.locator('[data-agent-permission-reset]').click();
  await permissions.locator('[data-agent-permission-chip="native"]').waitFor();
  assert.equal(await permissions.locator('[data-agent-permission-summary] svg').count(), 0);
  await esc();
  assert.ok(await panel.isVisible());
  await open('providers');
  await shot('defaults');
  await checkDefaultPositions();
  await click('[data-field="agent-source"]');
  await shot('source-menu');
  await click('[data-connection-option="' + account + '"]');
  const readDefaults = () => page.evaluate(() => window.__ui.getState().answerDefaults);
  const initial = await readDefaults();
  assert.equal(initial.agent, 'codex/codex/gpt-5.4');
  await click('[data-field="agent-model"]');
  const agent = 'codex/' + account + '/gpt-5.4-mini';
  await click('[data-connection-option="' + agent + '"]');
  await panel.locator('.connection-mode button').last().click();
  assert.deepEqual(await readDefaults(), initial);
  await click('[data-default-save]');
  assert.deepEqual(await readDefaults(), { mode: 'agent', chat: first, agent });
  await click('[data-field="agent-tool"]');
  await click('[data-tool="copilot"]');
  await panel.locator('[data-field="agent-source"]').getByText('工作室').waitFor();
  await click('[data-field="agent-tool"]');
  await click('[data-tool="codex"]');
  await click('[data-field="agent-source"]');
  await click('[data-connection-option="local:codex:codex"]');
  await click('[data-field="agent-model"]');
  await click('[data-connection-option="' + initial.agent + '"]');
  await panel.locator('.connection-mode button').first().click();
  await click('[data-default-save]');
  assert.deepEqual(await readDefaults(), initial);
  await open('accounts');
  await shot('accounts');
  assert.equal(await panel.locator('.connection-record').count(), 4);
  assert.ok(!(await panel.innerText()).includes(email));
  assert.ok(!(await panel.innerText()).includes('@studio'));
  await click('[data-field="subscription"]');
  await page.locator('[data-copilot-connect]').waitFor();
  await shot('subscriptions');
  assert.deepEqual(signIns, []);
  await click('[data-copilot-connect]');
  await panel.locator('[data-device-code]').waitFor();
  assert.equal(await panel.locator('[data-device-code]').textContent(), 'DEMO-TEST');
  assert.deepEqual(signIns[0], ['start', { service: 'copilot' }]);
  await click('[data-device-code] ~ button');
  await panel.locator('[data-device-code]').waitFor({ state: 'detached' });
  assert.ok(cancelled);
  await click('[data-plan-account="' + github + '"] .connection-record-open');
  await click('[aria-label="显示用户名"]');
  assert.ok((await panel.innerText()).includes('@studio'));
  await esc();
  await click('[data-plan-account="' + account + '"] .connection-record-open');
  await shot('account');
  await click('[aria-label="显示邮箱"]');
  assert.ok((await panel.innerText()).includes(email));
  await esc();
  await open('apis');
  await shot('apis');
  assert.equal(await panel.locator('[data-api-preset]').count(), 11);
  await click('[data-api-preset="openai"]');
  await shot('add');
  await page.fill('[name="apiKey"]', 'not-a-real-key');
  await click('[data-provider-probe]');
  await page.locator('[data-api-model]').first().waitFor();
  await shot('edit');
  await esc();
  await click('[data-api-preset="openai"]');
  assert.equal(await page.locator('[name="apiKey"]').inputValue(), 'not-a-real-key');
  await esc();
  await open('agents');
  await click('[data-runtime="pi"] .agent-tool-toggle');
  await click('[data-runtime="pi"] [data-check-connection]');
  await shot('verify');
  await esc();
  assert.equal(checks.length, 0);
  await click('[data-runtime="pi"] [data-check-connection]');
  await click('[data-confirm-check]');
  await page.locator('[data-confirm-check]').waitFor({ state: 'detached' });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].runtime, 'pi');
  assert.ok(!JSON.stringify(checks).includes('城市漫步'));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('thoughtdag.providers'))[0].verifiedModels), { pi: ['deepseek-flash'] });
  await open('apis');
  await click('[data-connection-id="deep"] .connection-record-open');
  await page.locator('[data-info-id="deep"]').getByText('Pi Agent').waitFor();
  await click('[data-provider-edit]');
  const key = page.locator('[name="apiKey"]');
  assert.equal(await key.inputValue(), '', 'The saved key is missing from the DOM');
  await page.fill('[name="connectionName"]', '项目');
  await click('[data-provider-save]');
  await panel.locator('[data-info-id="deep"]').waitFor();
  assert.deepEqual(commits.at(-1)[0].verifiedModels, { pi: ['deepseek-flash'] });
  await click('[data-provider-edit]');
  await key.fill('replacement-fixture');
  await click('[data-provider-save]');
  await panel.locator('[data-info-id="deep"]').waitFor();
  assert.equal(commits.at(-1)[0].verifiedModels, undefined);
  assert.equal(checks.length, 1);
  await esc();
  await esc();
  await panel.waitFor({ state: 'detached' });
  await checkPicker();
  await checkNarrow();
  assert.deepEqual(errors, []);
  console.log('PASS source identity, stale accounts, direct effort, logos and approval icons, device cancel, staged defaults, API drafts, verification invalidation, node, home and narrow layouts');
} catch (error) {
  await shot('failure').catch(() => {});
  console.error(await page.locator('body').innerText().then(text => text.slice(0, 480)));
  throw error;
} finally { await browser.close(); }
