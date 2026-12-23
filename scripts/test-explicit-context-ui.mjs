// Real canvas, ephemeral storage, intercepted model calls and a simulated desktop bridge.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false } });
await server?.listen();
const origin = new URL(process.env.APP_URL ?? server.resolvedUrls.local[0]).origin;
const model = 'api-connection:fixture:fixture-chat';
const agent = 'codex/codex/fixture-agent';
const catalog = { default: model, models: [
  { id: model, provider: 'Fixture', sourceId: 'fixture', modelId: 'fixture-chat', name: 'Fixture chat' },
  { id: agent, provider: '__agent__', name: 'Fixture agent' },
] };
const browser = await chromium.launch({ executablePath });
const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
const page = await newIsolatedCanvasPage(context);
const errors = [], streams = [], background = [], direct = [];
let answer = 'A long answer. '.repeat(45);
page.on('pageerror', error => errors.push(error.message));
try {
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(installNodeAgentCatalog, [catalog.models[1]]);
  await page.addInitScript(() => {
    window.lookups = 0;
    window.desktopWhy = {
      dossiers: async () => [], topics: async () => ({ topics: [] }),
      find: async () => { window.lookups++; return { hits: [] }; },
    };
    let listener;
    window.runs = [];
    Object.assign(window.desktopAgents, {
      canvasWorkspace: async () => 'D:/fixture', guardWrite: async () => true,
      onEvent(fn) { listener = fn; },
      async run(request) {
        window.runs.push(request);
        const runId = 'fixture-' + window.runs.length;
        setTimeout(() => listener({ runId, event: { type: 'run_end', how: 'end', text: 'Agent reply' } }), 0);
        return runId;
      },
    });
  });
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
    if (['/api/models', '/api/runtime-providers'].includes(url.pathname)) return route.fulfill({ headers, json: catalog });
    const sse = data => route.fulfill({ headers, contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n' });
    if (url.pathname === '/api/stream') {
      streams.push(req.postDataJSON());
      return sse({ text: answer });
    }
    if (url.hostname === 'direct.invalid') {
      direct.push(req.postDataJSON());
      return sse({ choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] });
    }
    if (req.method() === 'POST') {
      background.push(url.pathname);
      return route.fulfill({ headers, json: { text: '{"action":"none"}' } });
    }
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort();
    return route.continue();
  });
  const load = async () => {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId, null, { timeout: 90000 });
    await page.evaluate(async catalog => {
      const { setModelsCache, recheckAgents } = await window.__importLive('/src/lib/use-models.ts');
      setModelsCache(catalog);
      await recheckAgents();
      const ui = window.__ui.getState();
      ui.setSelectedModel(catalog.default);
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
    }, catalog);
  };
  await load();
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setMemoryEnabled(true);
    ui.setRecallEnabled(true);
    ui.setMemoryManagerOpen(true);
  });
  const toggle = key => page.locator('[data-mp-toggle="' + key + '"]');
  await toggle('explicit').click();
  for (const key of ['memory', 'recall']) {
    assert.equal(await toggle(key).getAttribute('aria-checked'), 'false');
    assert.ok(await toggle(key).isDisabled());
  }
  for (const [width, lang, lighting] of [[1280, 'zh', 'light'], [390, 'en', 'dark']]) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate(async ({ lang, lighting }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(lighting);
    }, { lang, lighting });
    const group = page.locator('[data-memory-preference]').first();
    assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok((await toggle('explicit').boundingBox()).x < width);
    if (process.env.CONTEXT_PREVIEW) await group.screenshot({ path: process.env.CONTEXT_PREVIEW + '-' + lang + '.png' });
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await load();
  assert.equal(await page.evaluate(() => window.__ui.getState().explicitContextOnly), true);
  await page.evaluate(() => window.__ui.getState().setApiKeyModalOpen(true, 'tools'));
  const switchInTools = page.locator('[data-explicit-context-only]');
  assert.equal(await switchInTools.getAttribute('aria-checked'), 'true');
  await switchInTools.click();
  assert.deepEqual(await page.evaluate(() => {
    const s = window.__ui.getState();
    return [s.explicitContextOnly, s.memoryEnabled, s.recallEnabled];
  }), [false, true, true]);
  await switchInTools.click();
  await page.evaluate(() => window.__ui.getState().setApiKeyModalOpen(false));
  console.log('PASS both settings surfaces, persistence, prior preferences, narrow and wide layouts');

  const seed = (dirty, agentTurn = false) => page.evaluate(({ dirty, model, agentTurn }) => {
    const ui = window.__ui.getState();
    ui.setProfile({ ...ui.profile, preferences: { ...ui.profile.preferences, text: dirty ? '- PROFILE_ONLY' : '' } });
    const node = (id, question, response, extra) => ({
      id, type: 'thought', width: 560, height: 300, position: { x: 0, y: id === 'child' ? 400 : 0 },
      data: { question, response, responses: [response], responseIndex: 0, highlights: [], attachments: [],
        excludedAttachmentIds: [], includedAttachmentIds: [], model, executionKind: agentTurn ? 'codex' : 'api',
        tokenCount: 10, isLoading: false, ...extra },
    });
    const record = { id: 'tool', name: 'tool: Read', type: 'text/plain', content: '[call] TOOL_ONLY', op: 'read', paths: ['/private/PATH_ONLY'] };
    const file = { id: 'file', name: 'input.txt', type: 'text/plain', content: 'Current attachment' };
    const recallItems = [{ id: 'hit', runner: 'fixture', title: 'History', session: 'old', turn: 1, text: 'RECALL_ONLY', tokens: 10 }];
    const projects = window.__projects.getState();
    window.__projects.setState({ projects: projects.projects.map(p => p.id === projects.activeId ? { ...p, agentRulesNodeId: 'rules' } : p) });
    window.__store.setState({ nodes: [
      node('parent', 'Connected question', 'Connected answer', { attachments: dirty ? [record] : [] }),
      node('child', 'Current question', 'Previous answer', { attachments: [file], recall: true,
        ...(dirty && { recallItems }), webSearch: true, scholarSearch: true }),
      node('rules', 'UNLINKED_RULES', '', { stepKind: 'markdown' }),
    ], edges: [{ id: 'link', source: 'parent', target: 'child', type: 'smoothstep' }] });
  }, { dirty, model: agentTurn ? agent : model, agentTurn });
  const rerun = () => page.evaluate(() => window.__store.getState().rerunNode('child'));
  const expected = [
    { role: 'user', content: 'Connected question' }, { role: 'assistant', content: 'Connected answer' },
    { role: 'user', content: '[File: input.txt]\nCurrent attachment' }, { role: 'user', content: 'Current question' },
  ];
  await seed(true);
  await rerun();
  await seed(false);
  await rerun();
  assert.equal(streams.length, 2);
  for (const body of streams) {
    assert.deepEqual(body.messages, expected);
    assert.deepEqual([body.explicitContextOnly, body.webSearch, body.scholarSearch, body.mcpTools], [true, false, false, false]);
  }
  await page.evaluate(async () => {
    const st = window.__store.getState();
    await st.addQuestion('New question', { parentId: 'parent' });
    await st.editQuestion('child', 'Revised question');
    const { memoryTokens } = await window.__importLive('/src/lib/memory.ts');
    const { recallTokens } = await window.__importLive('/src/lib/recall.ts');
    if (memoryTokens(() => 100) || recallTokens([{ tokens: 100 }])) throw new Error('Disabled token estimate');
  });
  assert.deepEqual(streams[2].messages, [...expected.slice(0, 2), { role: 'user', content: 'New question' }]);
  assert.deepEqual(streams[3].messages, [...expected.slice(0, 3), { role: 'user', content: 'Revised question' }]);
  await page.evaluate(async messages => {
    const { directLlmStream } = await window.__importLive('/src/lib/direct-llm.ts');
    await directLlmStream({ baseURL: 'https://direct.invalid', apiKey: 'fixture' }, 'fixture-chat', messages,
      () => {}, undefined, undefined, undefined, true, true);
  }, expected);
  assert.deepEqual(direct[0].messages, expected);
  await seed(true, true);
  await rerun();
  const [run] = await page.evaluate(() => window.runs);
  assert.equal(run?.prompt, 'Current question');
  assert.equal(run.codexWorkspace.explicitContextOnly, true);
  assert.ok(!run.canvasTools && !run.instructions && !run.codexHistory.base);
  assert.deepEqual(run.codexHistory.items.map(item => item.content[0].text), expected.slice(0, -1).map(m => m.content));
  assert.equal(await page.evaluate(() => window.lookups), 0);
  assert.deepEqual(background, []);
  console.log('PASS identical clean and populated requests, no extra calls for long answers, direct and agent transports');

  answer = 'Short answer';
  await seed(true);
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setExplicitContextOnly(false);
    ui.setMemoryEnabled(false);
    ui.setRecallEnabled(false);
  });
  await rerun();
  const last = () => streams.at(-1).messages.map(m => m.content).join('\n');
  assert.doesNotMatch(last(), /PROFILE_ONLY|RECALL_ONLY|\[Memory\]|\[Recall\]/);
  assert.match(last(), /TOOL_ONLY/);
  assert.deepEqual(background, []);
  await page.evaluate(() => window.__ui.getState().setRecallEnabled(true));
  await rerun();
  assert.match(last(), /RECALL_ONLY/);
  assert.doesNotMatch(last(), /PROFILE_ONLY/);
  // Turning recall off in the middle of a lookup invalidates even an immediate re-enable.
  await seed(false);
  const late = await page.evaluate(async () => {
    const bridge = window.desktopWhy;
    const topics = bridge.topics;
    let finish;
    const started = new Promise(resolve => {
      bridge.topics = () => new Promise(done => { finish = done; resolve(); });
    });
    const pending = window.__store.getState().rerunNode('child');
    await started;
    const ui = window.__ui.getState();
    ui.setRecallEnabled(false);
    ui.setRecallEnabled(true);
    bridge.topics = topics;
    finish({ topics: [] });
    await pending;
    return window.__store.getState().nodes.find(n => n.id === 'child').data.recallItems;
  });
  assert.equal(late, undefined);
  assert.equal(await page.evaluate(() => window.lookups), 0);
  assert.deepEqual(streams.at(-1).messages, expected);
  await seed(true);
  await page.evaluate(() => window.__ui.getState().setMemoryEnabled(true));
  await rerun();
  assert.match(last(), /PROFILE_ONLY/);
  assert.match(last(), /RECALL_ONLY/);
  await page.evaluate(() => {
    const projectId = window.__projects.getState().activeId;
    const ui = window.__ui.getState();
    const notes = ['SELF_PROFILE', 'OTHER_PROFILE'].map((text, i) => ({
      evidence: 'inferred', text, sourceNode: { projectId, nodeId: i ? 'parent' : 'child' },
    }));
    ui.setProfile({ ...ui.profile, preferences: { ...ui.profile.preferences,
      text: '- SELF_PROFILE\n- OTHER_PROFILE\n- USER_PREFERENCE', notes } });
    window.__store.setState(state => ({ nodes: state.nodes.map(n => {
      if (n.id !== 'child') return n;
      const [hit] = n.data.recallItems;
      const previous = [projectId, 'first-thread', 'second-thread', 'imported-session', 'older-session'];
      const summaries = [['first-thread', 'unrelated'], undefined, ['unrelated']].map((sourceSessions, i) => ({
        ...hit, id: 'dossier-' + i, session: 'dossier:' + i, runner: 'thoughtdag',
        dossier: { topicId: String(i), name: 'Topic', updatedAt: '2026-01-02', sourceSessions },
        text: i === 2 ? 'OTHER_TOPIC' : 'SELF_TOPIC',
      }));
      return { ...n, data: { ...n.data, codexThreadIds: previous.slice(1, 3),
        previousAgentSessions: ['older-session'], importSource: { runner: 'pi', sessionId: 'imported-session', itemIds: [] },
        recallItems: [hit, ...summaries, ...previous.map((session, i) => ({ ...hit, id: 'old-' + i,
          session, runner: i ? 'codex' : 'thoughtdag', card: 'SELF_RECALL_' + i }))] } };
    }) }));
  });
  await rerun();
  assert.match(last(), /OTHER_PROFILE/);
  assert.match(last(), /USER_PREFERENCE/);
  assert.match(last(), /RECALL_ONLY/);
  assert.match(last(), /OTHER_TOPIC/);
  assert.doesNotMatch(last(), /SELF_PROFILE|SELF_RECALL_|SELF_TOPIC|Previous answer|Short answer/);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'child').data.recallItems.length), 9);
  console.log('PASS same-node session hits, cached cards and derived profile notes stay out of re-answers');
  const lookup = await page.evaluate(async () => {
    const { fetchRecallItems } = await window.__importLive('/src/lib/recall.ts');
    const bridge = window.desktopWhy;
    const saved = { ...bridge };
    const reads = [];
    const topics = [{ id: 'one', name: 'Alpha' }, { id: 'two', name: 'Beta' }];
    try {
      bridge.topics = async () => ({ topics });
      bridge.dossiers = async () => topics.map(t => ({ topicId: t.id, name: t.name, built: true }));
      bridge.dossier = async id => ({
        sections: { what: [{ text: id, src: ['a'] }], decisions: [], now: [], open: [] },
        sources: { a: { session: id === 'one' ? 'first-thread' : 'unrelated', runner: 'codex' } },
      });
      bridge.find = async () => ({ turns: 25, hits: [{ session: 'first-thread', runner: 'codex', turn: 1 }] });
      bridge.recall = async session => { reads.push(session); return null; };
      const out = await fetchRecallItems('Alpha Beta', { excludeAgentSessions: new Set(['first-thread']), reach: 'light' });
      return { reads, topics: out.items.map(i => i.dossier?.topicId), pool: out.meta.pool };
    } finally { Object.assign(bridge, saved); }
  });
  assert.deepEqual(lookup, { reads: [], topics: ['two'], pool: 0 });
  console.log('PASS fresh lookup drops earlier sessions before ranking and keeps independent topic summaries');
  // Simulate a transport that still returns an accepted memory after cancellation.
  const cancellation = await page.evaluate(async () => {
    const { judgeMemory } = await window.__importLive('/src/lib/memory.ts');
    const ui = window.__ui.getState();
    const before = JSON.stringify(ui.profile);
    const fetch = window.fetch;
    let complete, signal, calls = 0;
    const started = new Promise(resolve => {
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/api/claude')) return fetch(url, init);
        calls++;
        if (calls > 1) return Promise.resolve(Response.json({ text: '- A late write' }));
        return new Promise(done => { signal = init.signal; complete = done; resolve(); });
      };
    });
    try {
      judgeMemory('I prefer shorter replies', 'OK');
      await started;
      ui.setMemoryEnabled(false);
      ui.setMemoryEnabled(true);
      complete(Response.json({ text: JSON.stringify({ action: 'add', category: 'preference', evidence: 'stated', text: 'A late write' }) }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { aborted: signal.aborted, calls, unchanged: before === JSON.stringify(window.__ui.getState().profile) };
    } finally { window.fetch = fetch; }
  });
  assert.deepEqual(cancellation, { aborted: true, calls: 1, unchanged: true });
  assert.deepEqual(errors, []);
  console.log('PASS global switches override old node settings and cached recall without deleting data');
} finally {
  await browser.close();
  await server?.close();
}
