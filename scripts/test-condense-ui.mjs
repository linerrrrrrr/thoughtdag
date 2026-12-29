// Run on an isolated Vite origin. All model requests use deterministic local responses.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const output = 'local-tests/condense';
await mkdir(output, { recursive: true });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [], writes = [];
let gate, answer = '下午三点在桥北集合。';
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/__thoughtdag_storage**', route => route.fulfill({ status: 404 }));
await page.route('**/api/**', async route => {
  const request = route.request(), url = new URL(request.url());
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push({ method: request.method(), path: url.pathname });
  if (url.pathname === '/api/stream') {
    const text = answer;
    await gate;
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ text }) + '\n\ndata: [DONE]\n\n' });
  }
  if (url.pathname === '/api/models') return route.fulfill({ json: {
    models: [{ id: 'test/status', name: 'Local fixture', provider: 'test', vision: false }], default: 'test/status',
  } });
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [], hits: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lighting', 'light');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

const ui = () => page.evaluate(() => window.__ui.getState().setCondenseDialogOpen(true));
const dialog = page.locator('[data-condense-dialog]');
const build = dialog.locator('[data-condense-build]');
const waitFor = status => page.waitForFunction(status => window.__ui.getState().condenseRun.status === status, status);
const snapshot = () => page.evaluate(() => window.__store.getState().nodes.map(n => [n.id, n.position, n.data.question, n.data.response]));
const streams = () => writes.filter(w => w.path === '/api/stream').length;
let release;
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5201', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  const candidates = await page.evaluate(async () => {
    const { makeNode } = await import('/src/lib/import-chat.ts');
    const { findCandidateSegments } = await import('/src/lib/condense.ts');
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setCanvasDetail('full');
    const nodes = ['起点', '核查时间', '核查路线', '核查地点', '后续安排', '出发', '到达'].map((q, i) => ({
      ...makeNode(q, '第' + i + '条记录'), id: 'turn-' + i, width: 400 + 40 * i,
      position: { x: 2000, y: i * 500 },
    }));
    nodes[0].data.summaryTypes = ['decision'];
    nodes[0].data.attachments = [{ id: 'log', name: 'log.txt', type: 'text/plain', size: 3, content: 'ABC' }];
    nodes[1].data.highlights = [{ id: 'time', text: '第1条记录' }];
    nodes[4].data.graphReferenceIds = ['turn-2'];
    const edges = nodes.slice(1).map((n, i) => ({ id: 'edge' + i, source: nodes[i].id, target: n.id }));
    const extra = { id: 'branch', source: nodes[3].id, target: nodes[5].id };
    const fork = findCandidateSegments(nodes, [...edges, extra]);
    const join = findCandidateSegments(nodes, [...edges, { ...extra, source: nodes[0].id, target: nodes[1].id }]);
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeIds: [] });
    return { fork: fork.length, join: join.length, picked: findCandidateSegments(nodes, edges).map(s => s.nodeIds) };
  });
  assert.deepEqual(candidates, { fork: 0, join: 0, picked: [['turn-1', 'turn-2', 'turn-3']] });
  const before = await snapshot();
  await ui();
  const appearance = (lang, theme) => page.evaluate(async ([lang, theme]) => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, [lang, theme]);
  await build.waitFor();
  for (const lang of ['zh', 'en']) {
    await page.setViewportSize({ width: 390, height: 760 });
    let size;
    for (const theme of ['light', 'dark']) {
      await appearance(lang, theme);
      const rect = await dialog.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 390 && rect.y >= 0 && rect.y + rect.height <= 760);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (size) assert.deepEqual(rect, size, 'Theme changes must preserve the dialog bounds');
      size = rect;
      await build.click({ trial: true });
      await dialog.screenshot({ path: output + '/dialog-' + lang + '-' + theme + '.png' });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await appearance('zh', 'light');
  await dialog.locator('[data-condense-item]').click();
  assert.equal(streams(), 0);
  assert.equal(await dialog.locator('[data-condense-check]').count(), 1);
  console.log('PASS local scan protects decisions, forks, joins and the last three turns');

  gate = new Promise(resolve => { release = resolve; });
  const first = page.waitForRequest(req => req.url().endsWith('/api/stream'));
  await build.click();
  await first;
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await waitFor('building');
  await ui();
  await dialog.locator('[data-condense-cancel]').click();
  release();
  gate = undefined;
  await waitFor('idle');
  assert.deepEqual(await snapshot(), before);
  answer = '';
  await build.click();
  await waitFor('error');
  assert.deepEqual(await snapshot(), before);
  await dialog.getByRole('button', { name: '取消' }).click();
  console.log('PASS close keeps progress, cancel discards late work and empty answers create no partial copy');

  answer = '下午三点在桥北集合。';
  await build.click();
  await waitFor('done');
  assert.equal(streams(), 3);
  const after = await snapshot();
  assert.deepEqual(after.slice(0, before.length), before);
  const result = await page.evaluate(async () => {
    const { searchCanvas } = await import('/src/lib/canvas-search.ts');
    const { nodes, edges } = window.__store.getState();
    const copies = new Set(window.__ui.getState().condenseRun.resultIds);
    const turn = nodes.find(n => n.data.response.includes('桥北集合'));
    const next = nodes.find(n => copies.has(n.id) && n.data.question === '后续安排');
    const start = nodes.find(n => copies.has(n.id) && n.data.question === '起点');
    const wires = edges.slice(6);
    return {
      id: turn.id, width: turn.width, question: turn.data.question, answer: turn.data.response,
      keys: Object.keys(turn.data).sort(),
      expected: Object.keys({ ...nodes[0].data, createdAt: '', layoutDirection: '', edgeRouteDefault: '' })
        .filter(key => key !== 'summaryTypes').sort(),
      kind: searchCanvas(nodes, '桥北集合')[0].kind,
      copied: copies.size, isolated: wires.length === 4 && wires.every(e => copies.has(e.source) && copies.has(e.target)),
      linked: wires.some(e => e.target === turn.id) && wires.some(e => e.source === turn.id && e.target === next.id),
      remapped: next.data.graphReferenceIds[0] === turn.id && start.data.attachments[0].id !== 'log',
      right: Math.min(...nodes.filter(n => copies.has(n.id)).map(n => n.position.x)),
      delta: next.position.y - turn.position.y,
    };
  });
  assert.equal(result.kind, 'qa');
  assert.equal(result.question, '核查时间 → 核查地点');
  assert.match(result.answer, /下午三点在桥北集合。[\s\S]*第1条记录/);
  assert.equal(result.width, 800, 'A new condensed turn uses the default question width');
  assert.deepEqual(result.keys, result.expected);
  assert.equal(result.copied, 5);
  assert.ok(result.isolated && result.linked && result.remapped && result.right > 2640, JSON.stringify(result));
  await page.evaluate(() => window.__store.getState().undo());
  await page.locator('[data-condense-archive-original]:disabled').waitFor();
  assert.deepEqual(await snapshot(), before);
  await page.evaluate(() => window.__store.getState().redo());
  assert.deepEqual(await snapshot(), after);
  await dialog.getByRole('button', { name: '查看副本' }).click();
  await page.keyboard.press('Escape');
  await waitFor('idle');
  await page.waitForTimeout(400);
  await page.evaluate(id => {
    const n = window.__store.getState().nodes.find(n => n.id === id);
    window.__rf.setViewport({ x: 350 - n.position.x, y: 150 - n.position.y, zoom: 1 });
  }, result.id);
  const turn = page.locator('.react-flow__node[data-id="' + result.id + '"]');
  await turn.locator('.thought-node-header').waitFor();
  assert.equal(await turn.locator('.node-header-status').isVisible(), false);
  await turn.screenshot({ path: output + '/ordinary-copy.png' });
  const light = await turn.boundingBox();
  await appearance('en', 'dark');
  assert.equal((await turn.boundingBox()).width, light.width);
  await turn.screenshot({ path: output + '/ordinary-copy-dark.png' });
  await appearance('zh', 'light');
  assert.ok((await turn.boundingBox()).height < result.delta, 'Next node must clear the full rendered answer and quotes');
  console.log('PASS ordinary turn, isolated references, independent attachments, width, search, layout and highlights');

  await page.evaluate(async () => { await window.__store.persist.rehydrate(); });
  assert.deepEqual(await snapshot(), after);
  await ui();
  gate = new Promise(resolve => { release = resolve; });
  const pending = page.waitForRequest(req => req.url().endsWith('/api/stream'));
  await build.click();
  await pending;
  await page.evaluate(async () => { await window.__store.persist.rehydrate(); });
  release();
  await waitFor('idle');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await snapshot(), after);
  const calls = streams();
  assert.ok(await page.evaluate(async parentId => {
    const { createQuestionDraft } = await import('/src/lib/question-draft.ts');
    const id = createQuestionDraft({ parentId });
    return id && window.__store.getState().edges.some(e => e.source === parentId && e.target === id);
  }, result.id));
  assert.equal(streams(), calls, 'An unsent follow-up must not call the model');
  assert.deepEqual(errors, []);
  console.log('PASS one-step undo/redo, reload and ordinary follow-up without generating a new answer');

  // A range whose text disappeared must never turn into a whole-answer reference.
  const horizontal = await page.evaluate(async () => {
    const { planCondensedCopy } = await import('/src/lib/condense-copy.ts');
    const { makeNode } = await import('/src/lib/import-chat.ts');
    const nodes = ['Meeting time', 'Walking route', 'Meeting point', 'Directions'].map((q, i) => ({
      ...makeNode(q, 'Meet by the north entrance.'), id: 'q' + i, position: { x: i * 700, y: 0 }, width: 520,
    }));
    nodes[1].data.highlights = [{ id: 'north', text: 'north entrance' }];
    const edges = nodes.slice(1).map((n, i) => ({ id: 'e' + i, source: nodes[i].id, target: n.id }));
    edges.push({ id: 'range', source: 'q1', target: 'q3', data: { isCrossLink: true, highlightHandle: 'ruler/mark/q1/north' } });
    const copy = await planCondensedCopy(nodes, edges, [{ nodeIds: ['q0', 'q1', 'q2'], answer: 'Meet at the north entrance at 3 pm.' }],
      'en', { direction: 'horizontal', method: 'chains', density: 'standard', route: 'auto' });
    const [a, b] = copy.nodes;
    window.__store.setState({ nodes: copy.nodes, edges: copy.edges });
    window.__rf.setViewport({ x: 350 - a.position.x, y: 150 - a.position.y, zoom: 1 });
    return { id: a.id, wires: copy.edges.length, gap: b.position.x - a.position.x - a.width, aligned: a.position.y === b.position.y };
  });
  assert.ok(horizontal.gap > 0 && horizontal.aligned && horizontal.wires === 1);
  await appearance('en', 'light');
  const english = page.locator('.react-flow__node[data-id="' + horizontal.id + '"]');
  await english.locator('.thought-node-header').waitFor();
  await english.screenshot({ path: output + '/ordinary-copy-en.png' });
  assert.deepEqual(errors, []);
  console.log('PASS horizontal placement and dropped obsolete range reference');
} catch (error) {
  console.log(await dialog.innerText({ timeout: 500 }).catch(() => ''), errors, writes);
  await page.screenshot({ path: output + '/failure.png' });
  throw error;
} finally {
  release?.();
  await browser.close();
}
