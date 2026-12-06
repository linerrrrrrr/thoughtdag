// Replay the failed #6 edit through the normal question action and a real browser.
// --live replaces the scripted tool caller with the installed, signed-in Codex runtime.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import codex from '../runtime/agents/codex.cjs';
import canvasProtocol from '../runtime/agents/canvas-tools.cjs';

const live = process.argv.includes('--live');
const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-node-edit-'));
process.env.THOUGHTDAG_HOME = root;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
const source = 'print(sum(range(1, 6)))';
const replacement = 'import sympy as sp\nx = sp.symbols("x")\nprint(sp.diff(x**3, x))';
const runtime = live ? codex.createCodexRuntime() : null;
let server, browser, run;
try {
  server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
  await server.listen();
  const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const receipts = new Map(), errors = [], called = [];
  let request, codeExecutions = 0;
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('request', r => { if (r.url().endsWith('/__thoughtdag_run') && r.method() === 'POST') codeExecutions++; });
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  const catalog = live ? await runtime.models() : { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] };
  assert.ok(catalog.installed && catalog.default, 'A local Codex model is required for --live');
  await page.exposeFunction('runTurn', async req => {
    request = req;
    assert.equal(req.canvasTools, true);
    assert.ok(path.resolve(req.cwd).startsWith(root + path.sep));
    run = live ? await runtime.run(req, payload => {
      if (payload.event.type === 'canvas_tool_call') called.push(payload.event.tool);
      if (payload.event.type === 'run_error') console.error(payload.event.message);
      void page.evaluate(event => window.fixtureEvent(event), payload).catch(() => {});
    }) : 'fixture-turn';
    return run;
  });
  await page.exposeFunction('toolAnswer', (id, requestId, reply) => {
    receipts.set(requestId, reply);
    return live ? runtime.answer(id, requestId, reply) : true;
  });
  await page.exposeFunction('stopTurn', id => live ? runtime.abort(id) : true);
  await page.addInitScript(catalog => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = {
      models: async which => which === 'codex' ? catalog : { installed: false, models: [] },
      onEvent: fn => { window.fixtureEvent = fn; }, run: window.runTurn, answer: window.toolAnswer, abort: window.stopTurn,
      steer: async () => true,
    };
  }, catalog);
  const url = server.resolvedUrls.local[0];
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId, undefined, { timeout: 90000 });
  const id = await page.evaluate(async ({ source, model }) => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const store = window.__store;
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    store.setState({ nodes: [], edges: [], lastNodeNumber: 4 });
    const parent = buildContentNode('markdown', { x: 400, y: 20 }, { question: '这是什么？' });
    Object.assign(parent.data, { stepKind: undefined, response: '这是一个计算整数之和的 Python 节点。', responses: ['这是一个计算整数之和的 Python 节点。'], responseIndex: 0 });
    const node = buildContentNode('python', { x: 10, y: 20 }, { question: source });
    Object.assign(node.data, { response: '15', responses: ['15'], responseIndex: 0,
      runResult: { source, status: 'success', exitCode: 0, ranAt: new Date().toISOString() } });
    const unrelated = buildContentNode('markdown', { x: 900, y: 20 }, { question: 'unrelated' });
    store.getState().setNodes([parent, node, unrelated]);
    store.getState().addCrossLink(node.id, parent.id);
    await window.__rf.setViewport({ x: 40, y: 60, zoom: 1 });
    const question = '把上游的 Python 节点原地改成用 SymPy 对 x 的三次方求导，再创建一个 Markdown 节点说明求导结果。直接修改画布，不用执行代码。';
    window.finishedTurn = store.getState().addQuestion(question, { parentId: parent.id, execution: { executionKind: 'codex', model } });
    return node.id;
  }, { source, model: 'codex/' + catalog.default });
  const node = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data, id);
  assert.equal((await node()).nodeNumber, 6);
  await assertEventually(() => !!request, 'Agent did not start');
  const card = page.locator(`.react-flow__node[data-id="${id}"]`);
  if (!live) {
    const access = await page.evaluate(async ownerId => {
      const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
      const material = window.__store.getState().nodes.find(n => n.data.nodeNumber === 7);
      const canvasId = window.__projects.getState().activeId;
      const listed = (tag, text, part = 'question', layer = 'material') => {
        const message = { role: 'user', content: tag + '\n' + text, canvasSource: { nodeId: material.id, part, layer } };
        return createCanvasNodeTools(canvasId, ownerId, '', [message]).execute('canvas_list_nodes', {}).nodes.map(n => n.kind);
      };
      return [
        listed('[Markdown]', material.data.question), listed('[Note]', material.data.question),
        listed('[Note]', 'excerpt'), listed('[Markdown]', material.data.question, 'attachment'),
        listed('[Markdown]', material.data.question, 'question', 'reference'),
      ];
    }, id);
    assert.deepEqual(access, [['markdown'], ['markdown'], [], [], []]);
    let sequence = 0;
    const call = async (tool, args, callId = 'call-' + ++sequence) => {
      const id = 'request-' + ++sequence;
      await page.evaluate(event => window.fixtureEvent({ runId: 'fixture-turn', event }), { type: 'canvas_tool_call', id, callId, tool, arguments: args });
      await assertEventually(() => receipts.has(id), 'Missing tool acknowledgement: ' + id);
      return receipts.get(id);
    };
    const success = reply => { assert.equal(reply.success, true, reply.text); return JSON.parse(reply.text); };
    const list = success(await call('canvas_list_nodes', {})).nodes;
    assert.ok(list.some(n => n.nodeNumber === 6));
    assert.ok(!list.some(n => n.nodeNumber === 7));
    assert.equal((await call('canvas_read_node', { nodeNumber: 7 })).success, false);
    const read = success(await call('canvas_read_node', { nodeNumber: 6 }));
    assert.equal(read.source, source);
    const draftKey = await page.evaluate(id => {
      const key = 'runnable:' + window.__projects.getState().activeId + ':' + id;
      window.__ui.getState().setDraft(key, '', true);
      return key;
    }, id);
    assert.equal((await call('canvas_edit_node', { nodeNumber: 6, revision: read.revision, source: replacement })).success, false);
    assert.equal((await node()).question, source);
    assert.equal(await page.evaluate(key => window.__ui.getState().drafts[key], draftKey), '');
    await page.evaluate(key => window.__ui.getState().setDraft(key, ''), draftKey);
    success(await call('canvas_edit_node', { nodeNumber: 6, revision: read.revision, source: replacement }));
    assert.equal((await node()).question, replacement);
    assert.equal((await call('canvas_edit_node', { nodeNumber: 6, revision: read.revision, source: 'stale' })).success, false);
    const diff = card.locator('[data-runnable-diff]');
    await diff.waitFor();
    assert.ok((await diff.innerText()).includes('-' + source));
    assert.ok((await diff.innerText()).includes('+import sympy'));
    assert.equal(await card.locator('.runnable-source-view').textContent(), replacement);
    assert.equal((await card.locator('[data-runnable-output]').textContent()).trim(), '15');
    const schema = canvasProtocol.canvasTools.find(tool => tool.name === 'canvas_create_node').inputSchema;
    assert.ok(schema.properties.kind.enum.includes('markdown'));
    const args = { kind: 'markdown', source: '3*x**2' };
    const created = success(await call('canvas_create_node', args, 'same-native-call'));
    assert.equal(created.kind, 'markdown');
    assert.deepEqual(success(await call('canvas_create_node', args, 'same-native-call')), created);
    const createdMarkdown = success(await call('canvas_read_node', { nodeNumber: created.nodeNumber }));
    assert.equal(createdMarkdown.source, args.source);
    success(await call('canvas_edit_node', { nodeNumber: created.nodeNumber, revision: createdMarkdown.revision, source: 'Derivative: 3*x**2' }));
    const legacy = success(await call('canvas_create_node', { kind: 'note', source: 'Created by an older client' }));
    assert.equal(legacy.kind, 'markdown');
    assert.equal(success(await call('canvas_read_node', { nodeNumber: legacy.nodeNumber })).kind, 'markdown');
    const cell = success(await call('canvas_create_node', { kind: 'notebook-cell', source: 'x**3' }));
    success(await call('canvas_edit_node', { nodeNumber: cell.nodeNumber, revision: cell.revision, source: '3*x**2' }));
    await page.evaluate(async () => {
      const { steerAgentNode } = await import('/src/lib/agents/agent-runtime.ts');
      const asker = window.__store.getState().nodes.find(n => n.data.isLoading);
      await steerAgentNode(asker.id, '也请查看 #7。');
    });
    assert.equal(success(await call('canvas_read_node', { nodeNumber: 7 })).source, 'unrelated');
    await page.evaluate(() => window.fixtureEvent({ runId: 'fixture-turn', event: { type: 'run_end', text: 'done', how: 'end' } }));
  }
  await page.waitForFunction(() => window.__store.getState().nodes.some(n => n.data.executionKind === 'codex' && !n.data.isLoading),
    undefined, { timeout: live ? 180000 : 15000 });
  await page.evaluate(() => window.finishedTurn);
  const final = await node();
  assert.match(final.question, /sympy/i);
  assert.match(final.question, /diff/);
  assert.equal(final.runResult.source, source);
  assert.equal(final.response, '15');
  if (live) assert.ok(['canvas_read_node', 'canvas_edit_node', 'canvas_create_node'].every(name => called.includes(name)), JSON.stringify(called));
  const countMarkdownNodes = () => page.evaluate(() => window.__store.getState().nodes.filter(n => n.data.stepKind === 'markdown' && n.data.nodeNumber !== 7).length);
  assert.equal(await countMarkdownNodes(), live ? 1 : 2);
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__store.getState().nodes.some(n => n.data.nodeNumber === 6));
  assert.equal((await node()).question, final.question);
  assert.equal(await countMarkdownNodes(), live ? 1 : 2);
  if (!live) assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(n => n.data.stepKind === 'notebook-cell').data.question), '3*x**2');
  assert.equal(codeExecutions, 0);
  assert.deepEqual(errors, []);
  console.log(live ? 'PASS: installed Codex edited the connected Python node and created a Markdown node; both survived reload.'
    : 'PASS: live source edit, scoped reads, conflict detection, idempotent creation, editing the created node, persistence and no implicit execution.');
} finally {
  if (run) runtime?.abort(run);
  runtime?.shutdown();
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function assertEventually(check, message) {
  const deadline = Date.now() + 30000;
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(check(), message);
}
