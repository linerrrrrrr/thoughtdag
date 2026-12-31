// Replay the failed #6 edit through the normal question action and a real browser.
// --live replaces the scripted tool caller with the installed, signed-in Codex runtime.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import codex from '../runtime/agents/codex.cjs';
import canvasProtocol from '../runtime/agents/canvas-tools.cjs';

const { canvasTools, canvasToolInstructions, resolveCanvasCall } = canvasProtocol;
const startupChars = JSON.stringify(canvasTools).length + canvasToolInstructions.length;
assert.ok(startupChars <= 1300, 'Keep action-specific schemas, examples and instructions out of the startup prompt.');
const groups = resolveCanvasCall('canvas_help', {}).help;
assert.ok(JSON.stringify(groups).length < 650);
const lists = Object.keys(groups).map(action => resolveCanvasCall('canvas_help', { action }).help);
assert.ok(lists.every(list => JSON.stringify(list).length < 750));
const actions = Object.assign({}, ...lists);
assert.ok(Object.keys(actions).length >= 59);
for (const action of Object.keys(actions)) {
  const help = resolveCanvasCall('canvas_help', { action }).help;
  assert.ok(JSON.stringify(help).length < 1800, 'Oversized help: ' + action);
  const { example } = help;
  assert.deepEqual(resolveCanvasCall('canvas_call', example), { tool: action, arguments: example.args });
  assert.throws(() => resolveCanvasCall('canvas_call', { action, args: { ...example.args, confirmed: true } }));
}
const officeAction = 'canvas_read_office';
const officeHelp = resolveCanvasCall('canvas_help', { action: officeAction }).help;
for (const key of ['scope', 'move', 'color', 'context']) assert.ok(officeHelp.properties[key]);
for (const extra of [{ scope: 'selection' }, { scope: 'focus', context: 0 },
  { scope: 'before', search: 'example' }, { move: 'previous', color: 'yellow', context: 3, offset: 2 }]) {
  const args = { nodeNumber: 1, ...extra };
  assert.deepEqual(resolveCanvasCall('canvas_call', { action: officeAction, args }), { tool: officeAction, arguments: args });
}
for (const extra of [{ scope: 'unknown' }, { context: 4 }, { context: -1 }, { move: 'other' }, { offset: -1 }]) {
  assert.throws(() => resolveCanvasCall('canvas_call', { action: officeAction, args: { nodeNumber: 1, ...extra } }));
}
for (const action of ['__proto__', 'constructor', 'canvas_delete_node']) {
  assert.throws(() => resolveCanvasCall('canvas_call', { action, args: {} }));
}
for (const extra of [{ inherit: 'yes' }, { send: true }, { gap: -1 }, { side: 'elsewhere' }, { canvasId: 'other' }]) {
  assert.throws(() => resolveCanvasCall('canvas_call', { action: 'canvas_create_draft', args: { kind: 'codex-chat', ...extra } }));
}
console.log('PASS:', Object.keys(actions).length, 'action examples and strict inputs,', startupChars, 'startup characters.');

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
  const fileReceipts = [], fileBytes = new Map();
  let request, draftNumber, codeExecutions = 0, runCount = 0;
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('request', r => {
    if (r.url().endsWith('/__thoughtdag_run') && r.method() === 'POST' && r.postDataJSON()?.op === 'start') codeExecutions++;
  });
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  const catalog = live ? await runtime.models() : { installed: true, localChat: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] };
  assert.ok(catalog.installed && catalog.default, 'A local Codex model is required for --live');
  await page.exposeFunction('runTurn', async req => {
    runCount++;
    request = req;
    assert.equal(req.canvasTools, true);
    assert.equal(req.canvasFiles, true);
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
      const listed = async (tag, text, part = 'question', layer = 'material') => {
        const message = { role: 'user', content: tag + '\n' + text, canvasSource: { nodeId: material.id, part, layer } };
        return (await createCanvasNodeTools(canvasId, ownerId, '', [message]).execute('canvas_list_nodes', {})).nodes.map(n => n.kind);
      };
      return Promise.all([
        listed('[Markdown]', material.data.question), listed('[Note]', material.data.question),
        listed('[Note]', 'excerpt'), listed('[Markdown]', material.data.question, 'attachment'),
        listed('[Markdown]', material.data.question, 'question', 'reference'),
      ]);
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
    assert.equal(success(await call('canvas_files', { action: 'roots' })).entries[0].root, 'canvas');
    assert.equal((await call('canvas_files', { action: 'list', path: '../' })).success, false);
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
    await page.evaluate(id => {
      const node = window.__store.getState().nodes.find(node => node.id === id);
      return window.__rf.setCenter(node.position.x + node.width / 2, node.position.y + 220, { zoom: 1 });
    }, id);
    const diff = card.locator('[data-runnable-diff]');
    await diff.waitFor();
    const summary = diff.locator('summary');
    // Sending the question can leave another card selected. Its dismissal owns
    // the first pointer gesture, including a click on a nested disclosure.
    const elsewhere = await page.evaluate(id => {
      const { selectedNodeId, selectedNodeIds } = window.__store.getState();
      return selectedNodeId !== id && !selectedNodeIds.includes(id) && (!!selectedNodeId || selectedNodeIds.length > 0);
    }, id);
    if (elsewhere) {
      await summary.click();
      assert.ok(await page.evaluate(() => {
        const { selectedNodeId, selectedNodeIds } = window.__store.getState();
        return !selectedNodeId && selectedNodeIds.length === 0;
      }), 'The first click dismisses the other selection');
      assert.equal(await diff.evaluate(element => element.open), false);
    }
    await summary.click();
    await diff.locator('pre').waitFor();
    assert.ok((await diff.innerText()).includes('-' + source));
    assert.ok((await diff.innerText()).includes('+import sympy'));
    assert.equal(await card.locator('[data-runnable-source-view] code').textContent(), replacement);
    assert.equal((await card.locator('[data-runnable-output]').textContent()).trim(), '15');
    const schema = canvasProtocol.resolveCanvasCall('canvas_help', { action: 'canvas_create_node' }).help;
    assert.ok(schema.properties.kind.enum.includes('qa'));
    assert.deepEqual(schema.properties.answerFrom.required, ['nodeNumber', 'revision']);
    assert.ok(schema.properties.kind.enum.includes('markdown'));
    assert.ok(schema.properties.kind.enum.includes('file'));
    assert.equal(schema.properties.filePath.type, 'string');
    const invoke = (action, args, id) => {
      const resolved = canvasProtocol.resolveCanvasCall('canvas_call', { action, args });
      return call(resolved.tool, resolved.arguments, id);
    };
    const metadata = success(await invoke('canvas_read_node', { nodeNumber: 6, metadataOnly: true }));
    assert.equal(metadata.sourceLength, replacement.length);
    assert.ok(!('source' in metadata));
    const lazy = await page.evaluate(async () => {
      const { agentFileContext } = await import('/src/lib/agents/node-file-context.ts');
      const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
      const owner = window.__store.getState().nodes.find(n => n.data.isLoading);
      const canvas = window.__projects.getState().activeId;
      const files = await agentFileContext(owner.id, '#5', new Set(), false, undefined, canvas, undefined, true);
      const tools = createCanvasNodeTools(canvas, owner.id, '#5', []);
      const question = await tools.execute('canvas_read_node', { nodeNumber: 5, questionOnly: true });
      const controller = new AbortController();
      const cancelled = createCanvasNodeTools(canvas, owner.id, '', [], controller.signal);
      const pending = cancelled.execute('canvas_create_draft', { kind: 'codex-chat' });
      controller.abort();
      return { note: files.note, question, cancelled: await pending.then(() => false, e => e.name === 'AbortError') };
    });
    assert.ok(!lazy.note.includes('这是什么'));
    assert.deepEqual(lazy.question, { nodeNumber: 5, question: '这是什么？' });
    assert.equal(lazy.cancelled, true);
    const scene = success(await invoke('canvas_geometry', {}));
    const owner = scene.nodes.find(n => n.nodeNumber === scene.ownerNumber);
    assert.ok(owner && scene.nodes.some(n => n.nodeNumber === 6));
    assert.equal(owner.center.x, owner.x + owner.width / 2);
    assert.equal(owner.bottom, owner.y + owner.height);
    assert.ok(!scene.nodes.some(n => n.nodeNumber === 7));
    assert.ok(!JSON.stringify(scene).includes('sympy'));
    const sourceX = scene.nodes.find(n => n.nodeNumber === 6).x;
    const movePreview = success(await invoke('canvas_transform', { changes: [{ target: 6, x: sourceX + 30 }] }));
    assert.ok(movePreview.planId && !movePreview.humanReview);
    const receiptArgs = { planId: movePreview.planId };
    const moved = success(await invoke('canvas_apply', receiptArgs, 'same-preview'));
    assert.ok(moved.applied);
    assert.deepEqual(success(await invoke('canvas_apply', receiptArgs, 'same-preview')), moved);
    assert.equal((await invoke('canvas_apply', receiptArgs)).success, false);
    assert.equal(success(await invoke('canvas_geometry', { nodeNumbers: [6] })).nodes[0].x, sourceX + 30);
    assert.equal((await invoke('canvas_geometry', { nodeNumbers: [7] })).success, false);
    const context = success(await invoke('canvas_context', {}));
    assert.ok(context.sources.some(s => s.nodeNumber === 6 && s.estimatedTextTokens > 0));
    assert.ok(!JSON.stringify(context).includes('print'));
    assert.equal((await invoke('canvas_create_draft', { kind: 'codex-chat', anchorNumber: 7 })).success, false);
    assert.equal((await invoke('canvas_create_draft', { kind: 'codex-chat', model: 'codex/codex/test' })).success, false);
    const models = success(await invoke('canvas_models', { kind: 'codex-chat' }));
    assert.equal(models.defaultModel, 'codex-chat/test');
    const snapshot = () => page.evaluate(() => {
      const { nodes, edges, selectedNodeId, selectedNodeIds } = window.__store.getState();
      return { count: nodes.length, edges: edges.length, selectedNodeId, selectedNodeIds };
    });
    const beforeDraft = await snapshot();
    const placement = { side: 'right', gap: 64, inherit: true };
    const preview = success(await invoke('canvas_placement', placement));
    const draft = { kind: 'codex-chat', ...placement, question: '草稿 #7' };
    const receipt = success(await invoke('canvas_create_draft', draft, 'same-draft'));
    assert.deepEqual(success(await invoke('canvas_create_draft', draft, 'same-draft')), receipt);
    assert.equal(receipt.sent, false);
    assert.equal(receipt.model, models.defaultModel);
    assert.deepEqual(receipt.reserved, preview.reserved);
    assert.equal(receipt.reserved.y, owner.y);
    assert.ok(receipt.reserved.x >= owner.right + 64);
    draftNumber = receipt.nodeNumber;
    assert.deepEqual(await snapshot(), { ...beforeDraft, count: beforeDraft.count + 1, edges: beforeDraft.edges + 1 });
    const links = success(await invoke('canvas_relations', { nodeNumber: draftNumber }));
    assert.deepEqual(links.edges, [{ source: scene.ownerNumber, target: draftNumber, relation: 'continue' }]);
    assert.equal((await invoke('canvas_read_node', { nodeNumber: draftNumber })).success, false);
    assert.equal((await invoke('canvas_geometry', { nodeNumbers: [7] })).success, false);
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(await snapshot(), beforeDraft);
    await page.evaluate(() => window.__store.getState().redo());
    const independent = success(await invoke('canvas_create_draft', { kind: 'codex-chat', anchorNumber: 6 }));
    const blocked = await page.evaluate(() => {
      const n = window.__store.getState().nodes.find(n => n.data.nodeNumber === 7);
      return n.position.x + n.width;
    });
    assert.ok(independent.reserved.x >= blocked, 'Placement clears a card whose contents are unavailable.');
    assert.equal(independent.questionLength, 0);
    assert.equal(independent.inherit, false);
    assert.equal((await snapshot()).edges, beforeDraft.edges + 1);
    assert.deepEqual(success(await invoke('canvas_relations', { nodeNumber: independent.nodeNumber })).edges, []);
    assert.equal(runCount, 1);
    console.log('PASS: scoped geometry, context, preview, draft routing, replay, undo, explicit inheritance and zero extra sends.');
    const args = { kind: 'markdown', source: '3*x**2' };
    const created = success(await call('canvas_create_node', args, 'same-native-call'));
    assert.equal(created.kind, 'markdown');
    assert.deepEqual(success(await call('canvas_create_node', args, 'same-native-call')), created);
    const createdMarkdown = success(await call('canvas_read_node', { nodeNumber: created.nodeNumber }));
    assert.equal(createdMarkdown.source, args.source);
    success(await call('canvas_edit_node', { nodeNumber: created.nodeNumber, revision: createdMarkdown.revision, source: 'Derivative: 3*x**2' }));
    const asAnswer = revision => ({ kind: 'qa', question: 'What is the derivative?',
      answerFrom: { nodeNumber: created.nodeNumber, revision } });
    assert.equal((await call('canvas_create_node', asAnswer(createdMarkdown.revision))).success, false);
    const latest = success(await call('canvas_read_node', { nodeNumber: created.nodeNumber }));
    const blankDraft = await page.evaluate(async request => {
      const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
      const { nodeDraftKey } = await import('/src/lib/node-draft-key.ts');
      const { activeId } = window.__projects.getState();
      const { nodes } = window.__store.getState();
      const { nodeNumber } = request.answerFrom;
      const key = nodeDraftKey('markdown', activeId, nodes.find(n => n.data.nodeNumber === nodeNumber).id);
      const tools = createCanvasNodeTools(activeId, nodes.find(n => n.data.isLoading).id, '#' + nodeNumber, []);
      const { revision } = await tools.execute('canvas_read_node', { nodeNumber });
      const pending = tools.execute('canvas_create_node', { ...request, answerFrom: { nodeNumber, revision } });
      window.__ui.getState().setDraft(key, '', true);
      try { await pending; return null; }
      catch (error) { return { message: error.message, draft: window.__ui.getState().drafts[key] }; }
      finally { window.__ui.getState().setDraft(key, ''); }
    }, asAnswer(latest.revision));
    assert.match(blankDraft.message, /draft/i);
    assert.equal(blankDraft.draft, '');
    const copied = success(await call('canvas_create_node', asAnswer(latest.revision)));
    assert.equal(copied.sourceFormat, 'markdown');
    assert.equal(success(await call('canvas_read_node', { nodeNumber: copied.nodeNumber })).answer, 'Derivative: 3*x**2');
    const pair = { kind: 'qa', question: '  给我 #7 的示例  ', answer: 'First line\n\n**Second line**\n' };
    const inserted = success(await call('canvas_create_node', pair, 'same-qa-call'));
    assert.deepEqual(success(await call('canvas_create_node', pair, 'same-qa-call')), inserted);
    const original = success(await call('canvas_read_node', { nodeNumber: inserted.nodeNumber }));
    assert.equal(original.question, pair.question);
    assert.equal(original.answer, pair.answer);
    assert.equal((await call('canvas_edit_node', { nodeNumber: inserted.nodeNumber, revision: inserted.revision, source: 'overwrite' })).success, false);
    assert.equal((await call('canvas_read_node', { nodeNumber: 7 })).success, false, 'Text in a new question never expands scope');
    const qaNodes = success(await call('canvas_list_nodes', {})).nodes.filter(n => n.kind === 'qa');
    assert.deepEqual(qaNodes.map(n => n.nodeNumber), [copied.nodeNumber, inserted.nodeNumber]);
    for (const invalid of [{ ...pair, source: pair.answer }, { ...pair, filePath: 'answer.md' },
      { ...pair, parentId: 5 }, { ...pair, generate: true }, { ...pair, answer: '   ' }, { ...pair, question: '' },
      { ...pair, question: 'q'.repeat(16385) }, { ...pair, answer: 'a'.repeat(262145) },
      { ...asAnswer(latest.revision), answerFrom: { ...asAnswer(latest.revision).answerFrom, filePath: 'outside.html' } },
      { ...pair, answerFrom: asAnswer(latest.revision).answerFrom }, { kind: 'qa', question: 'empty' },
      { kind: 'qa', question: 'unsupported', answerFrom: { nodeNumber: 6, revision: read.revision } },
      { ...pair, kind: 'markdown', source: 'wrong kind' }]) {
      assert.equal((await call('canvas_create_node', invalid)).success, false, JSON.stringify(invalid).slice(0, 160));
    }
    assert.equal((await call('canvas_read_node', { nodeNumber: 5 })).success, false, 'A prior conversation is not a material');
    assert.deepEqual(success(await call('canvas_list_nodes', {})).nodes.filter(n => n.kind === 'qa'), qaNodes);
    console.log('PASS: complete Q&A, saved Markdown, stale sources, scoped readback, replay and rejected extra authority.');
    const legacy = success(await call('canvas_create_node', { kind: 'note', source: 'Created by an older client' }));
    assert.equal(legacy.kind, 'markdown');
    assert.equal(success(await call('canvas_read_node', { nodeNumber: legacy.nodeNumber })).kind, 'markdown');
    const cell = success(await call('canvas_create_node', { kind: 'notebook-cell', source: 'x**3' }));
    success(await call('canvas_edit_node', { nodeNumber: cell.nodeNumber, revision: cell.revision, source: '3*x**2' }));

    // Generated files already live in the visible canvas folder. Importing
    // them must bind that exact file, preserve its binary source, and create
    // one native material per file without an application-shell handoff.
    const fileRoot = path.resolve(request.cwd, '../..');
    const chapterNames = ['00 封面与摘要.docx', '01 第一章.docx', '02 第二章.docx', '03 第三章.docx',
      '04 第四章.docx', '05 第五章.docx', '06 参考文献.docx'];
    const chapterPaths = chapterNames.map(name => 'chapters/' + name);
    await mkdir(path.join(fileRoot, 'chapters'), { recursive: true });
    for (const [index, filePath] of chapterPaths.entries()) {
      const bytes = await chapterDocument(index);
      fileBytes.set(filePath, bytes);
      await writeFile(path.join(fileRoot, filePath), bytes);
    }
    const fileArgs = chapterPaths.map((filePath, index) => ({ kind: 'file', filePath,
      ...(index && { displayName: `  Chapter ${index}\n  document  ` }) }));
    fileReceipts.push(success(await call('canvas_create_node', fileArgs[0], 'first-native-file')));
    fileReceipts.push(...await Promise.all(fileArgs.slice(1).map(async args => success(await call('canvas_create_node', args)))));
    assert.deepEqual(success(await call('canvas_create_node', fileArgs[0], 'first-native-file')), fileReceipts[0],
      'Replaying a native call returns the original receipt without a duplicate file node');
    assert.equal(new Set(fileReceipts.map(file => file.nodeNumber)).size, 7);
    assert.equal(new Set(fileReceipts.map(file => file.attachmentId)).size, 7);
    for (const [index, file] of fileReceipts.entries()) {
      const expected = fileBytes.get(chapterPaths[index]);
      assert.equal(file.kind, 'file');
      assert.equal(file.filePath, chapterPaths[index]);
      assert.equal(file.name, chapterNames[index]);
      assert.equal(file.mimeType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      assert.equal(file.size, expected.length);
      assert.equal(file.revision, hash(expected));
      assert.equal(file.opaqueFile, false);
      assert.equal(file.displayName, index ? `Chapter ${index} document` : '');
      assert.ok(!Object.hasOwn(file, 'source'), 'A binary document must not masquerade as editable node source');
      const current = success(await call('canvas_read_node', { nodeNumber: file.nodeNumber }));
      assert.deepEqual(current, file);
      const rejected = await call('canvas_edit_node', { nodeNumber: file.nodeNumber, revision: file.revision, source: 'not a document' });
      assert.equal(rejected.success, false, 'File edits use the native document rather than the text-node API');
      assert.match(rejected.text, /file|document/i);
    }
    const listedFiles = success(await call('canvas_list_nodes', {})).nodes.filter(node => node.kind === 'file');
    assert.equal(listedFiles.length, 7);
    assert.deepEqual(listedFiles.map(node => node.nodeNumber).sort((a, b) => a - b), fileReceipts.map(node => node.nodeNumber).sort((a, b) => a - b));
    assert.deepEqual(listedFiles.map(node => node.preview).sort(), [...chapterNames].sort());
    assert.ok(listedFiles.every(node => !Object.hasOwn(node, 'filePath')), 'Listing is a summary; read resolves the current native path');
    const fileAccess = await page.evaluate(async ({ ownerId, number }) => {
      const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
      const file = window.__store.getState().nodes.find(node => node.data.nodeNumber === number);
      const canvasId = window.__projects.getState().activeId;
      const listed = async (question = '', attachmentId, role = 'user') => {
        const messages = attachmentId ? [{ role, content: 'A document excerpt',
          canvasSource: { nodeId: file.id, part: 'attachment', attachmentId, layer: 'material' } }] : [];
        return (await createCanvasNodeTools(canvasId, ownerId, question, messages).execute('canvas_list_nodes', {}))
          .nodes.filter(node => node.kind === 'file').map(node => node.nodeNumber);
      };
      return Promise.all([listed(), listed(`#${number}`), listed('', file.data.attachments[0].id),
        listed('', 'unrelated-attachment'), listed('', file.data.attachments[0].id, 'assistant')]);
    }, { ownerId: id, number: fileReceipts[0].nodeNumber });
    assert.deepEqual(fileAccess, [[], [fileReceipts[0].nodeNumber], [fileReceipts[0].nodeNumber], [], []],
      'File discovery remains limited to explicit references, supplied attachments, and this turn\'s outputs');
    const placedFiles = await page.evaluate(async () => {
      const { nodeHeight } = await import('/src/lib/layout.ts');
      return window.__store.getState().nodes.filter(node => node.data.stepKind === 'file').map(node => ({
        id: node.id, number: node.data.nodeNumber, x: node.position.x, y: node.position.y,
        width: node.width, height: nodeHeight(node), attachments: node.data.attachments,
      }));
    });
    assert.equal(placedFiles.length, 7, 'Seven chapter files create exactly seven native file nodes');
    assert.ok(placedFiles.every(node => node.attachments.length === 1));
    for (let index = 0; index < placedFiles.length; index++) {
      for (const other of placedFiles.slice(index + 1)) {
        const node = placedFiles[index];
        assert.ok(node.x + node.width <= other.x || other.x + other.width <= node.x
          || node.y + node.height <= other.y || other.y + other.height <= node.y,
        `File nodes #${node.number} and #${other.number} must not overlap`);
      }
    }
    await assertFileBytes(page, fileBytes);
    for (const [filePath, expected] of fileBytes) assert.deepEqual(await readFile(path.join(fileRoot, filePath)), expected);
    if (process.env.SCREENSHOT_PATH) {
      await page.evaluate(number => {
        window.__store.getState().setSelectedNodeId(null);
        window.__ui.getState().setPanelOpen(false);
        const node = window.__store.getState().nodes.find(node => node.data.nodeNumber === number);
        return window.__rf.setCenter(node.position.x + node.width / 2, node.position.y + 220, { zoom: 1 });
      }, fileReceipts[0].nodeNumber);
      const document = page.locator(`[data-document-card="${fileReceipts[0].attachmentId}"]`);
      await document.getByText('中文正文、格式和原始文件均须保留。', { exact: false }).first().waitFor();
      await page.screenshot({ path: process.env.SCREENSHOT_PATH });
    }

    // Each import is one undo step and redo restores the same attachment,
    // rather than leaving an empty card or copying the source file again.
    const lastFile = fileReceipts.reduce((latest, file) => file.nodeNumber > latest.nodeNumber ? file : latest);
    await page.evaluate(() => window.__store.getState().undo());
    assert.equal(await page.evaluate(number => window.__store.getState().nodes.some(node => node.data.nodeNumber === number), lastFile.nodeNumber), false);
    await page.evaluate(() => window.__store.getState().redo());
    assert.deepEqual(success(await call('canvas_read_node', { nodeNumber: lastFile.nodeNumber })), lastFile);
    await assertFileBytes(page, fileBytes);

    // A later native save must be visible through the file read tool and
    // retained in the application's binary vault before success is returned.
    const editedBytes = await chapterDocument(0, 'Edited in the native file');
    await writeFile(path.join(fileRoot, chapterPaths[0]), editedBytes);
    fileBytes.set(chapterPaths[0], editedBytes);
    const editedFile = success(await call('canvas_read_node', { nodeNumber: fileReceipts[0].nodeNumber }));
    assert.equal(editedFile.revision, hash(editedBytes));
    assert.notEqual(editedFile.revision, fileReceipts[0].revision);
    assert.equal(editedFile.attachmentId, fileReceipts[0].attachmentId);
    assert.equal(editedFile.filePath, chapterPaths[0]);
    fileReceipts[0] = editedFile;
    await assertFileBytes(page, fileBytes);

    // Resolve a moved disk file by its stable binding, not a stale path
    // copied from the canvas graph. Restore it for the remaining fixtures.
    const movedPath = 'chapters/01 renamed chapter.docx';
    await rename(path.join(fileRoot, chapterPaths[1]), path.join(fileRoot, movedPath));
    try {
      const moved = success(await call('canvas_read_node', { nodeNumber: fileReceipts[1].nodeNumber }));
      assert.equal(moved.filePath, movedPath);
      assert.equal(moved.attachmentId, fileReceipts[1].attachmentId);
      assert.equal(moved.revision, fileReceipts[1].revision);
    } finally { await rename(path.join(fileRoot, movedPath), path.join(fileRoot, chapterPaths[1])); }
    assert.equal(success(await call('canvas_read_node', { nodeNumber: fileReceipts[1].nodeNumber })).filePath, chapterPaths[1]);

    const graphSize = () => page.evaluate(() => window.__store.getState().nodes.length);
    const beforeFailures = await graphSize();
    for (const args of [
      { kind: 'file' }, { kind: 'file', filePath: '' }, { kind: 'file', filePath: 42 },
      { kind: 'file', filePath: chapterPaths[0], source: 'not binary input' },
      { kind: 'markdown', source: 'text', filePath: chapterPaths[0] },
      ...['chapters/missing.docx', '../escape.docx', '/tmp/external.docx', 'C:\\outside\\file.docx',
        'file:///tmp/external.docx', 'https://example.com/file.docx', '.thoughtdag/work/private.docx',
        'chapters/../00.docx', 'chapters\\00.docx', 'chapters'].map(filePath => ({ kind: 'file', filePath })),
    ]) {
      const reply = await call('canvas_create_node', args);
      assert.equal(reply.success, false, JSON.stringify(args));
      assert.equal(await graphSize(), beforeFailures, 'A rejected file import must not publish an empty node');
    }

    const storageRoute = '**/__thoughtdag_storage';
    const rejectBind = async route => {
      const body = route.request().postDataJSON();
      if (body?.op === 'document' && body.request?.op === 'treeBind') {
        await route.fulfill({ json: { treeError: 'changed' } });
      } else await route.continue();
    };
    await page.route(storageRoute, rejectBind);
    try {
      assert.equal((await call('canvas_create_node', { kind: 'file', filePath: chapterPaths[0] })).success, false);
      assert.equal(await graphSize(), beforeFailures, 'Binding failure must not publish a node or report success');
    } finally { await page.unroute(storageRoute, rejectBind); }

    // A post-publication persistence failure is different from an import
    // failure: retain its applied receipt so replay never repeats the write.
    let boundBeforeFailure = false;
    const rejectGraphSave = async route => {
      const body = route.request().postDataJSON();
      if (body?.op === 'document' && body.request?.op === 'treeBind') boundBeforeFailure = true;
      if (boundBeforeFailure && body?.op === 'compareSet' && body.key?.startsWith('thoughtdag:project:')) {
        await route.fulfill({ status: 500, json: { error: 'Fixture canvas save failure' } });
      } else await route.continue();
    };
    await page.route(storageRoute, rejectGraphSave);
    try {
      const args = { kind: 'file', filePath: chapterPaths[0] };
      const reply = await call('canvas_create_node', args, 'save-failure-file');
      assert.equal(reply.success, false);
      assert.match(reply.text, /live canvas changed but saving failed/i);
      assert.match(reply.text, /Do not repeat the mutation/);
      const applied = JSON.parse(reply.text.split('\n').at(-1));
      assert.equal(applied.kind, 'file');
      assert.equal(applied.filePath, chapterPaths[0]);
      assert.equal(await graphSize(), beforeFailures + 1);
      assert.deepEqual(await call('canvas_create_node', args, 'save-failure-file'), reply);
      assert.equal(await graphSize(), beforeFailures + 1, 'A failed persistence receipt is replayed without another node');
    } finally { await page.unroute(storageRoute, rejectGraphSave); }
    await page.evaluate(async () => {
      const { flushPendingWrites } = await import('/src/lib/persistence.ts');
      await flushPendingWrites();
      window.__store.getState().undo();
      await flushPendingWrites();
    });
    assert.equal(await graphSize(), beforeFailures);

    // Pause real host replies at both asynchronous boundaries. A turn that
    // loses its canvas, owner or abort signal cannot publish after the reply.
    for (const operation of ['treeRead', 'treeBind']) {
      for (const change of ['switch', 'abort', 'delete-owner']) {
        const intercepted = Promise.withResolvers(), release = Promise.withResolvers();
        const timeout = setTimeout(() => intercepted.reject(new Error(`Missing ${operation} request for ${change}`)), 30000);
        const hold = async route => {
          const body = route.request().postDataJSON();
          if (body?.op === 'document' && body.request?.op === operation && body.request.path === chapterPaths[0]) {
            const response = await route.fetch();
            intercepted.resolve();
            await release.promise;
            await route.fulfill({ response });
          } else await route.continue();
        };
        await page.route(storageRoute, hold);
        try {
          await page.evaluate(async filePath => {
            const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
            const { buildContentNode } = await import('/src/lib/content.ts');
            const owner = buildContentNode('markdown', { x: 0, y: 0 });
            delete owner.data.stepKind;
            window.fileGuardOwner = owner.id;
            window.fileGuardController = new AbortController();
            window.__store.setState(state => ({ nodes: [...state.nodes, owner] }));
            const tools = createCanvasNodeTools(window.__projects.getState().activeId, owner.id, '', [], window.fileGuardController.signal);
            window.pendingFileTool = Promise.resolve().then(() => tools.execute('canvas_create_node', { kind: 'file', filePath }))
              .then(result => ({ success: true, result }), error => ({ success: false, message: error.message }));
          }, chapterPaths[0]);
          await intercepted.promise;
          await page.evaluate(change => {
            if (change === 'switch') window.__projects.setState({ switching: true });
            if (change === 'abort') window.fileGuardController.abort();
            if (change === 'delete-owner') window.__store.setState(state => ({ nodes: state.nodes.filter(node => node.id !== window.fileGuardOwner) }));
          }, change);
          release.resolve();
          const reply = await page.evaluate(() => window.pendingFileTool);
          assert.equal(reply.success, false, `${change} during ${operation} must reject the import`);
        } finally {
          clearTimeout(timeout);
          release.resolve();
          await page.unroute(storageRoute, hold);
          await page.evaluate(() => {
            window.__projects.setState({ switching: false });
            window.__store.setState(state => ({ nodes: state.nodes.filter(node => node.id !== window.fileGuardOwner) }));
          });
        }
        assert.equal(await graphSize(), beforeFailures, `${change} during ${operation} must not leave a file node`);
      }
    }

    // Cancellation after publication keeps the native material and lets its
    // preview finish, rather than stranding a permanent extraction spinner.
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('A document published before its preview finishes.');
    const pdfBytes = Buffer.from(await pdf.save());
    const pdfPath = 'chapters/published-preview.pdf';
    await writeFile(path.join(fileRoot, pdfPath), pdfBytes);
    const extraction = Promise.withResolvers(), finishExtraction = Promise.withResolvers();
    const extractionTimeout = setTimeout(() => extraction.reject(new Error('Missing PDF extraction request')), 30000);
    const holdExtraction = async route => {
      extraction.resolve();
      await finishExtraction.promise;
      await route.fulfill({ json: { text: 'A document published before its preview finishes.', numPages: 1 } });
    };
    await page.route('**/api/pdf-extract', holdExtraction);
    try {
      await page.evaluate(async filePath => {
        const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
        const { buildContentNode } = await import('/src/lib/content.ts');
        const owner = buildContentNode('markdown', { x: 0, y: 0 });
        delete owner.data.stepKind;
        window.fileGuardOwner = owner.id;
        window.fileGuardController = new AbortController();
        window.__store.setState(state => ({ nodes: [...state.nodes, owner] }));
        const tools = createCanvasNodeTools(window.__projects.getState().activeId, owner.id, '', [], window.fileGuardController.signal);
        window.pendingFileTool = Promise.resolve().then(() => tools.execute('canvas_create_node', { kind: 'file', filePath }))
          .then(result => ({ success: true, result }), error => ({ success: false, message: error.message }));
      }, pdfPath);
      await extraction.promise;
      await page.waitForFunction(filePath => window.__store.getState().nodes.some(node => node.data.stepKind === 'file'
        && node.data.attachments[0]?.treePath === filePath && node.data.attachments[0].isExtracting), pdfPath);
      await page.evaluate(() => window.fileGuardController.abort());
      finishExtraction.resolve();
      const published = await page.evaluate(() => window.pendingFileTool);
      assert.equal(published.success, true, published.message);
      assert.equal(published.result.filePath, pdfPath);
      const imported = await page.evaluate(async filePath => {
        const { nodeAttachmentBytes } = await import('/src/lib/node-files.ts');
        const nodes = window.__store.getState().nodes.filter(node => node.data.stepKind === 'file' && node.data.attachments[0]?.treePath === filePath);
        const attachment = nodes[0].data.attachments[0];
        return { nodeId: nodes[0].id, count: nodes.length, extracting: attachment.isExtracting, text: attachment.extractedText, base64: await nodeAttachmentBytes(attachment) };
      }, pdfPath);
      assert.equal(imported.count, 1);
      assert.equal(imported.extracting, false);
      assert.equal(imported.text, 'A document published before its preview finishes.');
      assert.deepEqual(Buffer.from(imported.base64, 'base64'), pdfBytes);
      await page.evaluate(nodeId => window.__store.setState(state => ({ nodes: state.nodes.filter(node => node.id !== nodeId) })), imported.nodeId);
    } finally {
      clearTimeout(extractionTimeout);
      finishExtraction.resolve();
      await page.unroute('**/api/pdf-extract', holdExtraction);
      await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.filter(node => node.id !== window.fileGuardOwner) })));
    }
    assert.equal(await graphSize(), beforeFailures);
    console.log('PASS: seven native chapter documents, binary fidelity, scoped metadata, replay, collision-free placement, undo/redo and asynchronous import guards.');
    await page.evaluate(async () => {
      const { steerAgentNode } = await import('/src/lib/agents/agent-runtime.ts');
      const asker = window.__store.getState().nodes.find(n => n.data.isLoading);
      await steerAgentNode(asker.id, '也请查看 #7。');
    });
    assert.equal(success(await call('canvas_read_node', { nodeNumber: 7 })).source, 'unrelated');
    const originalCanvas = await page.evaluate(async () => {
      const { createProject } = await import('/src/store/projects.ts');
      const { activeId } = window.__projects.getState();
      const nodes = window.__store.getState().nodes.filter(n => n.data.nodeNumber === 7 || n.data.isLoading);
      await createProject('Another canvas');
      window.__store.setState({ nodes: nodes.map(n => ({ ...n, data: {
        ...n.data, question: 'unrelated copy', isLoading: false, livePromptVersion: undefined,
      } })) });
      return { projectId: activeId, nodeId: nodes.find(n => n.data.isLoading).id };
    });
    const background = success(await call('canvas_read_node', { nodeNumber: 7 }));
    assert.equal(background.source, 'unrelated');
    success(await call('canvas_edit_node', { nodeNumber: 7, revision: background.revision, source: 'background edit' }));
    const pairInBackground = success(await call('canvas_create_node', { kind: 'qa', question: 'Still here?', answer: 'Yes.' }));
    assert.deepEqual(success(await call('canvas_read_node', { nodeNumber: fileReceipts[0].nodeNumber })), fileReceipts[0]);
    const approvalId = 'background-approval';
    await page.evaluate(id => window.fixtureEvent({ runId: 'fixture-turn', event: { type: 'question', id, kind: 'confirm', title: 'Fixture' } }), approvalId);
    assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(n =>
      [n.data.question, !!n.data.pendingApprovals?.length])), [['unrelated copy', false], ['unrelated copy', false]]);
    await page.locator('[data-project-switcher] [data-task-monitor-trigger]').click();
    const runningTask = page.locator(`[data-running-task][data-project-id="${originalCanvas.projectId}"]`);
    await runningTask.locator('[data-awaiting]').waitFor({ state: 'visible' });
    assert.equal(await runningTask.getAttribute('data-node-id'), originalCanvas.nodeId);
    await runningTask.click();
    await page.waitForFunction(({ projectId, nodeId }) => {
      if (window.__projects.getState().activeId !== projectId || window.__store.getState().selectedNodeId !== nodeId) return false;
      const bounds = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`)?.getBoundingClientRect();
      return bounds && bounds.top > 0 && bounds.top < innerHeight && bounds.left > 0 && bounds.right < innerWidth;
    }, originalCanvas);
    assert.equal(receipts.has(approvalId), false, 'Navigating to a pending approval cannot submit it');
    assert.deepEqual(await page.evaluate(async number => {
      const { submitApproval } = await import('/src/lib/agents/approval-response.ts');
      const nodes = window.__store.getState().nodes;
      const owner = nodes.find(n => n.data.isLoading);
      await submitApproval(owner.id, owner.data.pendingApprovals[0], { confirmed: false }, 'rejected');
      return [nodes.find(n => n.data.nodeNumber === 7).data.question, nodes.find(n => n.data.nodeNumber === number).data.response];
    }, pairInBackground.nodeNumber), ['background edit', 'Yes.']);
    assert.deepEqual(receipts.get(approvalId), { confirmed: false });
    await page.evaluate(id => window.fixtureEvent({ runId: 'fixture-turn', event: { type: 'question_answered', id, outcome: 'rejected' } }), approvalId);
    console.log('PASS background tools, native file reads and task monitor navigation to a pending approval on the original canvas.');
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
  if (!live) {
    const draft = await page.evaluate(number => window.__store.getState().nodes.find(n => n.data.nodeNumber === number)?.data, draftNumber);
    assert.equal(draft.initialDraftText, '草稿 #7');
    assert.equal(draft.model, 'codex-chat/test');
    assert.equal(draft.executionKind, 'api');
    assert.equal(draft.question, '');
    assert.equal(draft.agentSession, undefined);
    assert.equal(draft.isLoading, false);
    const draftId = await page.evaluate(async number => {
      const n = window.__store.getState().nodes.find(n => n.data.nodeNumber === number);
      window.__ui.getState().setCanvasDetail('full');
      await window.__rf.setCenter(n.position.x + n.width / 2, n.position.y + 180, { zoom: 1 });
      return n.id;
    }, draftNumber);
    const reopened = page.locator(`.react-flow__node[data-id="${draftId}"]`);
    assert.equal(await reopened.locator('[data-canvas-question-editor]').inputValue(), draft.initialDraftText);
    assert.equal(await reopened.locator('[data-node-execution-option="api"]').getAttribute('aria-pressed'), 'true');
    if (process.env.DRAFT_SCREENSHOT_PATH) await reopened.screenshot({ path: process.env.DRAFT_SCREENSHOT_PATH });
    assert.equal(runCount, 1);
    await assertFileBytes(page, fileBytes);
    const restoredFiles = await page.evaluate(() => window.__store.getState().nodes.filter(node => node.data.stepKind === 'file')
      .map(node => ({ nodeNumber: node.data.nodeNumber, attachmentId: node.data.attachments[0].id, filePath: node.data.attachments[0].treePath })));
    assert.deepEqual(restoredFiles.sort((a, b) => a.nodeNumber - b.nodeNumber), fileReceipts.map(({ nodeNumber, attachmentId, filePath }) =>
      ({ nodeNumber, attachmentId, filePath })).sort((a, b) => a.nodeNumber - b.nodeNumber));
    await checkTopicInputs(page);
    await checkMapToolTurn(page, receipts);
    await checkInheritedImage(page);
  }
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

async function checkTopicInputs(page) {
  const histories = await page.evaluate(async () => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const store = window.__store;
    const make = (question, x) => buildContentNode('markdown', { x, y: 40 }, { question });
    const agent = make('', 50), root = make('ROOT_TOPIC_INPUT', 550), leaf = make('LEAF_TOPIC_INPUT', 950);
    agent.data.stepKind = undefined;
    root.data.mindMap = { color: '#123456', folded: true };
    leaf.data.mindMap = { color: '#123456' };
    const edges = [
      { id: 'branch', source: root.id, target: leaf.id, data: { mindMap: true, isBidirectional: true } },
      { id: 'mixed', source: agent.id, target: leaf.id, data: { isAssociation: true } },
    ];
    const history = [];
    window.desktopAgents.run = async req => {
      history.push(req.codexHistory.items.flatMap(item => item.content).map(part => part.text).join('\n'));
      const runId = crypto.randomUUID();
      setTimeout(() => window.fixtureEvent({ runId, event: { type: 'run_end', how: 'end', text: 'Earlier answer.' } }), 10);
      return runId;
    };
    store.setState({ nodes: [agent, root, leaf], edges });
    if (store.getState().edges.length !== 1) throw Error('Agent-to-graph wire survived');
    for (const target of [root, leaf]) {
      const number = store.getState().nodes.find(n => n.id === target.id).data.nodeNumber;
      await store.getState().editQuestion(agent.id, 'Read #' + number, { executionKind: 'codex', model: 'codex/codex/test' });
      if (store.getState().edges.length !== 1) throw Error('Graph reference created a wire');
    }
    if (history.length !== 2) throw Error(JSON.stringify(window.__ui.getState().toasts));
    const { buildQuestionContext } = await import('/src/store/context-builder.ts');
    const checkVersion = expected => {
      const { nodes, edges } = store.getState();
      const current = nodes.find(n => n.id === agent.id);
      const payload = buildQuestionContext(current, nodes, edges, [], false);
      if (payload.messages.some(m => m.content.includes('LEAF_TOPIC_INPUT')) !== expected) {
        throw Error('Graph reference did not follow the selected question version');
      }
    };
    store.getState().navigateVersion(agent.id, 'prev');
    checkVersion(true);
    store.getState().navigateVersion(agent.id, 'next');
    checkVersion(false);
    store.getState().deleteVersion(agent.id, 1);
    checkVersion(true);
    await store.getState().regenerate(agent.id);
    const copy = store.getState().nodes.at(-1);
    if (copy.data.graphReferenceIds?.[0] !== root.id || store.getState().edges.length !== 1) throw Error('Wrong regeneration inputs');
    return history;
  });
  assert.equal(histories.length, 3, 'Only explicit questions or regeneration may start a run');
  for (const topic of ['ROOT_TOPIC_INPUT', 'LEAF_TOPIC_INPUT']) {
    for (const index of [0, 2]) assert.equal(histories[index].split(topic).length, 2);
  }
  assert.doesNotMatch(histories[1], /ROOT_TOPIC_INPUT|LEAF_TOPIC_INPUT|Earlier answer/);
  console.log('PASS Agent reads the folded graph once via its root and cannot reference a child.');
}

async function checkMapToolTurn(page, receipts) {
  for (const name of ['canvas_read_mindmap', 'canvas_edit_mindmap', 'canvas_research']) {
    assert.ok(resolveCanvasCall('canvas_help', { action: name }).help.properties.rootNumber);
  }
  const rootNumber = await page.evaluate(async () => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { buildMapTopic, branchWire } = await import('/src/lib/mind-map.ts');
    const agent = buildContentNode('markdown', { x: 20, y: 400 }, { question: '' });
    agent.data.stepKind = undefined;
    const root = buildMapTopic('Research question', { x: 20, y: 20 }, '#336699', true);
    const leaf = buildMapTopic('First direction', { x: 420, y: 20 }, '#336699', false, { body: 'PRIVATE_NOTE' });
    const store = window.__store;
    store.setState({ nodes: [agent, root, leaf], edges: [branchWire(root.id, leaf.id, '#336699')] });
    const number = store.getState().nodes[1].data.nodeNumber;
    window.desktopAgents.run = async request => {
      window.fixtureMapTools = request.canvasTools;
      return 'fixture-map';
    };
    window.finishedTurn = store.getState().editQuestion(agent.id, 'Add a direction to #' + number,
      { executionKind: 'codex', model: 'codex/codex/test' });
    return number;
  });
  await page.waitForFunction(() => window.fixtureMapTools);
  let sequence = 0;
  const call = async (tool, args, callId) => {
    const id = 'map-request-' + ++sequence;
    await page.evaluate(event => window.fixtureEvent({ runId: 'fixture-map', event }),
      { type: 'canvas_tool_call', id, callId: callId || id, tool, arguments: args });
    await assertEventually(() => receipts.has(id), 'Missing map receipt ' + id);
    const receipt = receipts.get(id);
    assert.equal(receipt.success, true, receipt.text);
    return JSON.parse(receipt.text);
  };
  const map = await call('canvas_read_mindmap', { rootNumber });
  assert.equal(map.topics.length, 2);
  assert.doesNotMatch(JSON.stringify(map), /PRIVATE_NOTE/);
  const add = { action: 'add', rootNumber, revision: map.revision, nodeNumber: rootNumber, title: 'Control group' };
  const result = await call('canvas_edit_mindmap', add, 'add-control');
  assert.deepEqual(await call('canvas_edit_mindmap', add, 'add-control'), result);
  assert.equal((await call('canvas_read_mindmap', { rootNumber })).topics.length, 3);
  assert.equal((await call('canvas_research', { action: 'status', rootNumber, revision: result.revision,
    nodeNumber: result.nodeNumber })).status, 'idle');
  await page.evaluate(() => {
    window.fixtureEvent({ runId: 'fixture-map', event: { type: 'run_end', text: 'Done.', how: 'end' } });
    return window.finishedTurn;
  });
  console.log('PASS native turn grants the compiled root and acknowledges a retried mind map operation once.');
}

// A parent question already supplied its image to the model. Losing the
// working copy during that turn or before the next one must not lose answers.
async function checkInheritedImage(page) {
  const image = await page.evaluate(async () => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { openNodeFile } = await import('/src/lib/node-files.ts');
    const store = window.__store;
    store.setState({ nodes: [], edges: [], lastNodeNumber: 39 });
    const parent = buildContentNode('markdown', { x: 0, y: 0 }, { question: 'Review this image' });
    const content = document.createElement('canvas').toDataURL().split(',')[1];
    const attachment = { id: crypto.randomUUID(), name: 'image.png', treePath: 'image (3).png',
      type: 'image/png', size: atob(content).length, content };
    Object.assign(parent.data, { stepKind: undefined, attachments: [attachment], response: 'Reviewed', responses: ['Reviewed'], responseIndex: 0 });
    store.getState().setNodes([parent]);
    const file = await openNodeFile(window.__projects.getState().activeId, parent.id, attachment);
    return { path: file.path, content, parentId: parent.id, number: store.getState().nodes[0].data.nodeNumber };
  });
  assert.ok(path.resolve(image.path).startsWith(root + path.sep));
  assert.equal(path.basename(image.path), 'image (3).png');
  const outside = path.join(root, 'moved.png');
  await page.exposeFunction('moveImageOutsideCanvas', () => rename(image.path, outside));
  const ask = (question, move = false, exclude = false) => page.evaluate(async ({ question, parentId, move, exclude }) => {
    const store = window.__store;
    window.__ui.setState({ toasts: [] });
    let request;
    window.desktopAgents.run = async req => {
      request = req;
      if (move) await window.moveImageOutsideCanvas();
      const runId = crypto.randomUUID();
      setTimeout(() => window.fixtureEvent({ runId, event: { type: 'run_end', how: 'end', text: 'Completed.' } }), 10);
      return runId;
    };
    let id;
    await store.getState().addQuestion(question, { parentId, excludeAllInheritedAttachments: exclude,
      execution: { executionKind: 'codex', model: 'codex/codex/test' }, onCreated: created => { id = created; } });
    const data = store.getState().nodes.find(n => n.id === id).data;
    return { response: data.response, failed: !!data.generationFailed, request, toasts: window.__ui.getState().toasts };
  }, { question, parentId: image.parentId, move, exclude });

  const during = await ask('Check the requirements', true);
  const before = await ask('Anything missing?');
  if (during.failed || before.failed) console.error('Image fixture failures', during.toasts, before.toasts, !!during.request, !!before.request);
  assert.deepEqual([during.response, before.response], ['Completed.', 'Completed.'],
    'Moving an inherited image during a turn or before the next turn must preserve both answers: ' +
    JSON.stringify([during.toasts, before.toasts]));
  for (const turn of [during, before]) {
    assert.equal(turn.failed, false);
    const parts = turn.request.codexHistory.items.flatMap(item => item.content);
    assert.deepEqual(parts.filter(p => p.type === 'input_image').map(p => p.image_url), ['data:image/png;base64,' + image.content]);
    assert.ok(turn.toasts.some(t => t.kind === 'info' && t.message.includes('image (3).png')));
  }
  assert.ok(during.request.managedFileDirs?.length);
  assert.equal(before.request.managedFileDirs, undefined);
  assert.ok(!JSON.stringify(before.request).includes('image (3).png'));
  const explicit = await ask('Edit #' + image.number);
  assert.equal(explicit.request, undefined);
  assert.equal(explicit.failed, true);
  assert.ok(explicit.toasts.some(t => t.kind === 'error' && t.message.includes('image (3).png')));
  const excluded = await ask('Ignore the image', false, true);
  assert.equal(excluded.failed, false);
  assert.doesNotMatch(JSON.stringify(excluded.request), /input_image|image\.png/);
  assert.ok(!existsSync(image.path));
  await rename(outside, image.path);
  const restored = await ask('Edit #' + image.number);
  assert.ok(restored.request.managedFileDirs?.length);
  assert.equal(restored.failed, false);
  console.log('PASS inherited image loss before dispatch and during completion, explicit edit, exclusion and restoration.');
}

function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

async function chapterDocument(index, text = 'Original native document') {
  return Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun({ text: `Chapter ${index}: ${text}`, bold: true })] }),
    new Paragraph('中文正文、格式和原始文件均须保留。'),
    new Table({ rows: [new TableRow({ children: [
      new TableCell({ children: [new Paragraph('Chapter')] }),
      new TableCell({ children: [new Paragraph(String(index))] }),
    ] })] }),
  ] }] }));
}

async function assertFileBytes(page, expected) {
  const files = await page.evaluate(async () => {
    const { nodeAttachmentBytes } = await import('/src/lib/node-files.ts');
    return Promise.all(window.__store.getState().nodes.filter(node => node.data.stepKind === 'file').map(async node => {
      const attachment = node.data.attachments[0];
      return { filePath: attachment.treePath, base64: await nodeAttachmentBytes(attachment) };
    }));
  });
  assert.equal(files.length, expected.size);
  for (const file of files) assert.deepEqual(Buffer.from(file.base64, 'base64'), expected.get(file.filePath),
    `${file.filePath}: importing and saving a file node must preserve the native bytes`);
}
