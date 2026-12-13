// Exercise a real material -> completed turn through the product's live
// tool bridge. The runtime is scripted. No account, model or user data.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'td-agent-qa-'));
process.env.THOUGHTDAG_HOME = root;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
const output = process.env.QA_SCREENSHOT_DIR;
if (output) await mkdir(output, { recursive: true });
let server, browser;
try {
  server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-agent-qa', server: { hmr: false, watch: null } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 }, locale: 'zh-CN' });
  const errors = [], unintended = [];
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => { errors.push(error.message); console.error(error); });
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    // Stub the application's startup discovery requests even on the separate proxy origin.
    if (request.method() === 'GET' && url.href === 'http://localhost:3001/api/models') {
      return route.fulfill({ json: { models: [], providers: [] } });
    }
    if (request.method() === 'GET' && url.href === 'https://api.github.com/repos/chenxiachan/thoughtdag') {
      return route.fulfill({ json: {} });
    }
    if (url.origin !== origin || /\/(?:figures|outside\.png|missing\.png)/.test(url.pathname)) {
      unintended.push(url.href);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) {
      if (request.method() === 'POST' && /chat|generate|completions/.test(url.pathname)) unintended.push(url.pathname);
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    if (url.pathname === '/__thoughtdag_run' && request.method() === 'POST' && request.postDataJSON()?.op === 'start') unintended.push('run');
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.runs = [];
    const pending = new Map();
    window.desktopAgents = {
      models: async which => which === 'codex' ? { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] }
        : { installed: false, models: [] },
      onEvent: handler => { window.emit = handler; },
      run: async req => { window.runs.push(req); return 'run-' + window.runs.length; },
      answer: async (_, id, reply) => { pending.get(id)?.(reply); pending.delete(id); return true; },
      abort: async () => true,
    };
    window.call = (tool, args, callId = crypto.randomUUID()) => new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error('No receipt for ' + tool)); }, 20000);
      pending.set(id, result => { clearTimeout(timeout); resolve(result); });
      window.emit({ runId: 'run-1', event: { type: 'canvas_tool_call', id, callId, tool, arguments: args } });
    });
  });
  await page.goto(origin);
  const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId,
    undefined, { timeout: 90000 });
  await ready();
  const fixture = await page.evaluate(async () => {
    const { canvasFiles } = await import('/src/lib/managed-document-file.ts');
    const { placeTreeFile } = await import('/src/lib/canvas-files.ts');
    const host = request => canvasFiles(window.__projects.getState().activeId, request);
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    window.__store.setState({ nodes: [], edges: [], lastNodeNumber: 19 });
    await host({ op: 'treeRestore', folders: ['report/figures'] });
    const figures = [];
    for (let i = 0; i < 6; i++) {
      const plot = document.createElement('canvas');
      plot.width = 420 + i;
      plot.height = 90;
      const ctx = plot.getContext('2d');
      ctx.fillStyle = '#f1f4fa';
      ctx.fillRect(0, 0, plot.width, plot.height);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#5745b9';
      ctx.beginPath();
      for (let x = 0; x < plot.width; x++) ctx.lineTo(x, 64 - (x > 200 ? 33 : 0) + Math.sin(x / (10 + i)) * 6);
      ctx.stroke();
      const image = plot.toDataURL();
      if (i) await host({ op: 'treeUpload', path: 'report/figures/图 ' + i + '.png', base64: image.split(',')[1] });
      const src = i ? './figures/图%20' + i + '.png?v=1' : image;
      figures.push('<figure><img src="' + src + '" alt="图 ' + i + '"><figcaption>示例 ' + (i + 1) + '</figcaption></figure>');
    }
    const path = 'report/answer.html';
    const html = '<!doctype html><html><head><base href="https://invalid.test/"><title>Report</title></head><body>' +
      '<h1>价格跃变与几何 Target</h1><p>以下为测试数据。行内公式 <math><semantics><mi>x</mi><annotation encoding="application/x-tex">x_1</annotation></semantics></math>。</p>' +
      '<p><a href="附录%201.pdf">完整材料</a> 和 <a href="examples.zip">复现代码</a></p>' +
      '<table><thead><tr><th>窗口</th><th>高度</th></tr></thead><tbody><tr><td>甲</td><td>1</td></tr></tbody></table>' +
      figures.join('') + '<!--' + 'x'.repeat(2 * 1024 * 1024) + '-->' +
      '<p>最后一行。#39 只是一段原文。</p><script>window.bad=1</script></body></html>';
    const base64 = text => btoa(Array.from(new TextEncoder().encode(text), byte => String.fromCharCode(byte)).join(''));
    await host({ op: 'treeUpload', path, base64: base64(html) });
    for (const name of ['附录 1.pdf', 'examples.zip']) await host({ op: 'treeUpload', path: 'report/' + name, base64: base64('fixture') });
    const file = await placeTreeFile(window.__projects.getState().activeId, path, { x: 0, y: 0 });
    const question = '把它制作成一个问答节点的回答，提问内容是“给我target方法详解”';
    window.finished = window.__store.getState().addQuestion(question, {
      parentId: file.id, execution: { executionKind: 'codex', model: 'codex/codex/test' },
    });
    return { html, id: file.id, path: (await host({ op: 'treeInfo', path })).path };
  });
  assert.ok(path.resolve(fixture.path).startsWith(root + path.sep));
  await page.waitForFunction(() => window.runs.length === 1);
  assert.equal(await page.evaluate(() => window.runs[0].canvasTools), true);
  const call = (tool, args, callId) => page.evaluate(([name, input, key]) => window.call(name, input, key), [tool, args, callId]);
  const success = reply => { assert.equal(reply.success, true, reply.text); return JSON.parse(reply.text); };
  const read = nodeNumber => call('canvas_read_node', { nodeNumber });
  const material = success(await read(20));
  const request = { kind: 'qa', question: '给我target方法详解', answerFrom: { nodeNumber: 20, revision: material.revision } };
  const guards = await page.evaluate(async request => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { extractHtmlAnswer } = await import('/src/lib/html-material.ts');
    const { activeId } = window.__projects.getState();
    const asker = window.__store.getState().nodes.find(n => n.data.isLoading);
    const results = [];
    for (const change of ['not-read', 'out-of-scope', 'abort', 'switch', 'turn-ended', 'locked']) {
      const controller = new AbortController();
      const tools = createCanvasNodeTools(activeId, asker.id, change === 'out-of-scope' ? '' : '#20', [], controller.signal);
      if (!['not-read', 'out-of-scope'].includes(change)) await tools.execute('canvas_read_node', { nodeNumber: 20 });
      let ended = false;
      const guard = () => { if (ended) throw new Error('turn ended'); };
      const pending = tools.execute('canvas_create_node', request, guard);
      const { condenseRun } = window.__ui.getState();
      if (change === 'abort') controller.abort();
      if (change === 'switch') window.__projects.setState({ switching: true });
      if (change === 'turn-ended') ended = true;
      if (change === 'locked') window.__ui.setState({ condenseRun: { status: 'building' } });
      try { await pending; results.push(change); } catch { /* The operation must be rejected. */ }
      finally {
        if (change === 'switch') window.__projects.setState({ switching: false });
        if (change === 'locked') window.__ui.setState({ condenseRun });
      }
    }
    const bad = await extractHtmlAnswer('<p>Visible</p><img src="../outside.png" alt="outside"><img src="https://invalid.test/p.png">' +
      '<img src="missing.png" alt="missing"><img src="data:image/png;base64,AAAAAAAAAAAAAAAA" alt="invalid">' +
      '<a href="file:///outside.pdf">label</a><a href="%2e%2e/file.pdf">also blocked</a>' +
      '<a href="~/private.pdf">home</a><a href=".ThoughtDAG/private.zip">private</a>',
      async () => [null]);
    const paged = await extractHtmlAnswer('<h1>Cover</h1><div class="page">First</div>' +
      '<div class="page">Second</div><p>Outside conclusion</p>', async () => []);
    return { results, bad, paged: paged.markdown, nodes: window.__store.getState().nodes.length };
  }, request);
  assert.deepEqual(guards.results, []);
  assert.equal(guards.nodes, 2);
  assert.equal(guards.bad.omittedImages, 4);
  assert.equal(guards.bad.omittedLinks, 4);
  assert.equal(guards.bad.localLinks, 0);
  assert.doesNotMatch(guards.bad.markdown, /invalid\.test|file:|\.\.\/|private\.|!\[/);
  assert.match(guards.paged, /Cover.*First.*Second.*Outside conclusion/s);
  assert.doesNotMatch(guards.paged, /tdag-page/);
  console.log('PASS scope, read-before-copy, cancellation, canvas switch, turn expiry, edit lock and unsupported assets.');
  const before = await page.evaluate(() => {
    const state = window.__store.getState();
    return { edges: state.edges, selection: state.selectedNodeIds, positions: state.nodes.map(n => n.position) };
  });
  const result = success(await call('canvas_create_node', request, 'insert-pair'));
  assert.deepEqual(success(await call('canvas_create_node', request, 'insert-pair')), result);
  assert.equal(result.nodeNumber, 22);
  assert.equal(result.sourceNumber, 20);
  assert.equal(result.sourceFormat, 'html');
  assert.equal(result.images, 6);
  assert.equal(result.localLinks, 2);
  assert.equal(result.omittedImages, 0);
  assert.equal(result.omittedLinks, 0);
  assert.ok(!('answer' in result));
  const pair = success(await read(22));
  assert.equal(pair.question, request.question);
  assert.match(pair.answer, /价格跃变与几何 Target/);
  assert.match(pair.answer, /窗口\s*\|\s*高度/);
  assert.match(pair.answer, /\$x_1\$/);
  assert.match(pair.answer, /最后一行/);
  assert.doesNotMatch(pair.answer, /base64|invalid\.test|window\.bad|\.thoughtdag|[a-z]:[\\/]/i);
  assert.equal(result.answerLength, pair.answer.length);
  assert.equal((await readFile(fixture.path, 'utf8')), fixture.html);
  const after = await page.evaluate(() => {
    const state = window.__store.getState(), node = state.nodes.at(-1);
    return { count: state.nodes.length, edges: state.edges, selection: state.selectedNodeIds, runs: window.runs.length,
      positions: state.nodes.slice(0, -1).map(n => n.position), id: node.id, data: { ...node.data, insertedAnswers: undefined },
      events: state.events.filter(event => event.id === node.id) };
  });
  assert.equal(after.runs, 1);
  assert.equal(after.count, 3);
  assert.deepEqual(after.edges, before.edges);
  assert.deepEqual(after.selection, before.selection);
  assert.deepEqual(after.positions, before.positions);
  assert.deepEqual(after.events.map(e => e.op), ['insert-qa']);
  assert.doesNotMatch(JSON.stringify(after.events), /价格|target/);
  assert.deepEqual(after.data.questions, [pair.question]);
  assert.deepEqual(after.data.responses, [pair.answer]);
  assert.equal(after.data.responseIndex, 0);
  assert.equal(after.data.isLoading, false);
  for (const key of ['stepKind', 'agentSession', 'generatedBy', 'codexThreadIds', 'approvals', 'lastContextHash']) assert.equal(after.data[key], undefined);
  assert.deepEqual(after.data.attachments, []);
  console.log('PASS #20 HTML -> #22 Q&A, six raster figures, math, two links, one write, unchanged source, focus and topology.');

  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await read(22)).success, false);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2);
  await page.evaluate(() => window.__store.getState().redo());
  assert.deepEqual(success(await read(22)), pair);
  const locator = '.react-flow__node[data-id="' + after.id + '"]';
  const showAnswer = async (zoom, theme, lang) => {
    await page.evaluate(async ({ id, zoom, theme, lang }) => {
      const { useAppearance } = await import('/src/lib/appearance.ts');
      const { useI18n } = await import('/src/i18n/index.ts');
      useAppearance.getState().setLighting(theme, { persist: false });
      useI18n.getState().setLang(lang);
      window.__ui.getState().setCanvasDetail('full');
      // Close the earlier lock-test notification before checking the
      // ordinary reading surface with no selection inspector over it.
      const ui = window.__ui.getState();
      ui.toasts.forEach(toast => ui.dismissToast(toast.id));
      window.__store.getState().setSelectedNodeId(null);
      const node = window.__store.getState().nodes.find(n => n.id === id);
      await window.__rf.setCenter(node.position.x + node.width / 2, node.position.y + 280, { zoom });
    }, { id: after.id, zoom, theme, lang });
    await page.waitForFunction(selector => {
      const figures = document.querySelectorAll(selector + ' [data-conversation-answer] img');
      return figures.length === 6 && [...figures].every((img, i) => img.naturalWidth === 420 + i);
    }, locator);
    const card = page.locator(locator + ' [data-conversation-answer]');
    assert.equal(await page.locator(locator + ' [data-node-execution-kind]').textContent(), lang === 'zh' ? '材料转入' : 'From material');
    assert.equal(await card.locator('.katex').count(), 1);
    assert.equal(await card.locator('thead th').count(), 2);
    const links = await card.locator('a[data-local-path]').evaluateAll(elements => elements.map(e => e.dataset.localPath));
    assert.deepEqual(links.map(p => path.resolve(p)), ['附录 1.pdf', 'examples.zip'].map(name => path.join(path.dirname(fixture.path), name)));
    if (output) await page.locator(locator).screenshot({ path: path.join(output, 'qa-' + theme + '.png'), animations: 'disabled' });
  };
  await showAnswer(1, 'dark', 'zh');
  await page.evaluate(id => window.__ui.getState().setReaderNodeId(id, { conversationTurn: 'response' }), after.id);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-material-reader] img')].filter(img => img.naturalWidth >= 420).length === 6);
  if (output) await page.screenshot({ path: path.join(output, 'qa-reader.png') });
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  const snapshot = await page.evaluate(async id => {
    const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
    const { canvasHtmlAssets } = await import('/src/lib/canvas-html-assets.ts');
    const { canvasRecordPayload } = await import('/src/lib/canvas-record.ts');
    const { buildContext } = await import('/src/store/context-builder.ts');
    const { buildViewerLink, decodeViewerHash } = await import('/src/lib/viewer.ts');
    const { buildCanvasBackup } = await import('/src/lib/export.ts');
    const state = window.__store.getState(), node = state.nodes.find(n => n.id === id);
    const html = await renderNodeReadingHtml(node, false, canvasHtmlAssets(false));
    const record = JSON.parse(canvasRecordPayload().json).nodes.find(n => n.id === id);
    const ctx = buildContext(id, state.nodes, state.edges);
    const share = await decodeViewerHash(new URL(await buildViewerLink([node], [])).hash);
    const copy = await buildCanvasBackup({ name: 'Example', id: null }, { nodes: [node], edges: [], events: [] });
    return { images: html.match(/src="data:image\/png;base64,/g)?.length, record: JSON.stringify(record),
      shared: JSON.stringify(share.nodes[0]), savedFigures: copy.nodes[0].data.insertedAnswers[0].assets.figures.length,
      text: ctx.messages.map(m => [m.role, m.content]), sentImages: ctx.images.length };
  }, after.id);
  assert.equal(snapshot.images, 6);
  assert.equal(snapshot.sentImages, 0);
  assert.doesNotMatch(snapshot.record, /;base64,|linkBase|figures/);
  assert.doesNotMatch(snapshot.shared, /;base64,|linkBase|figures/);
  assert.deepEqual(JSON.parse(snapshot.shared).data.insertedAnswers, [{ origin: 'material' }]);
  assert.equal(snapshot.savedFigures, 6);
  assert.deepEqual(snapshot.text, [['user', pair.question], ['assistant', pair.answer]]);
  console.log('PASS undo/redo, canvas, reader, HTML export, text-only index and clean downstream context.');

  await page.evaluate(id => window.__store.getState().editResponse(id, 'Private user edit'), after.id);
  assert.equal(await page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id).data.insertedAnswers[0].assets, after.id), undefined);
  assert.equal((await read(22)).success, false);
  assert.ok(!success(await call('canvas_list_nodes', {})).nodes.some(n => n.nodeNumber === 22));
  await page.evaluate(() => window.__store.getState().undo());
  const changed = fixture.html.replace('最后一行', '新稿末尾');
  await writeFile(fixture.path, changed);
  assert.equal((await call('canvas_create_node', request)).success, false, 'An old file revision must not be copied');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 3);
  await page.evaluate(async () => {
    window.emit({ runId: 'run-1', event: { type: 'run_end', text: 'done', how: 'end' } });
    await window.finished;
    await (await import('/src/lib/persistence.ts')).flushPendingWrites();
  });
  await page.reload();
  await ready();
  await page.setViewportSize({ width: 1040, height: 790 });
  await showAnswer(0.8, 'light', 'en');
  const restored = await page.evaluate(async id => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const state = window.__store.getState();
    const tools = createCanvasNodeTools(window.__projects.getState().activeId, state.nodes[1].id, '#22', []);
    return { nodes: (await tools.execute('canvas_list_nodes', {})).nodes, answer: state.nodes.find(n => n.id === id).data.response };
  }, after.id);
  assert.deepEqual(restored.nodes, []);
  assert.equal(restored.answer, pair.answer);
  await page.evaluate(id => {
    window.continueTurn = window.__store.getState().addQuestion('继续举例', {
      parentId: id, execution: { executionKind: 'codex', model: 'codex/codex/test' },
    });
  }, after.id);
  await page.waitForFunction(() => window.runs.length === 1);
  const transcript = await page.evaluate(() => window.runs[0].codexHistory.items.flatMap(item => item.content?.map(c => c.text) ?? []).join('\n'));
  assert.ok(transcript.includes(request.question) && transcript.includes('最后一行'));
  assert.doesNotMatch(transcript, /把它制作成|新稿末尾|base64,|answer\.html|Private user edit/);
  await page.evaluate(async id => {
    window.emit({ runId: 'run-1', event: { type: 'run_end', text: 'follow-up', how: 'end' } });
    await window.continueTurn;
    const state = window.__store.getState();
    state.setNodeExecutionKind(id, 'codex');
    state.setNodeModel(id, 'codex/codex/test');
    window.rerun = state.rerunNode(id);
  }, after.id);
  await page.waitForFunction(() => window.runs.length === 2);
  const versions = await page.evaluate(async id => {
    window.emit({ runId: 'run-2', event: { type: 'run_end', text: 'An explicitly generated answer.', how: 'end' } });
    await window.rerun;
    const store = window.__store;
    const current = () => {
      const data = store.getState().nodes.find(n => n.id === id).data;
      const inserted = data.insertedAnswers?.[data.responseIndex];
      return [data.response, inserted?.origin ?? null, inserted?.assets?.figures?.length ?? 0];
    };
    const next = current();
    store.getState().navigateVersion(id, 'prev');
    const prior = current();
    store.getState().deleteVersion(id, 0);
    return [next, prior, current()];
  }, after.id);
  assert.deepEqual(versions, [['An explicitly generated answer.', null, 0], [pair.answer, 'material', 6], ['An explicitly generated answer.', null, 0]]);
  const curated = await page.evaluate(async owner => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { nodeDraftKey } = await import('/src/lib/node-draft-key.ts');
    const { activeId } = window.__projects.getState();
    const store = window.__store;
    const source = store.getState().nodes.find(n => n.data.nodeNumber === 20);
    const fileId = source.data.attachments[0].id;
    const tools = createCanvasNodeTools(activeId, owner, '#20', []);
    const read = () => tools.execute('canvas_read_node', { nodeNumber: 20 });
    const copy = ({ revision }) => tools.execute('canvas_create_node', {
      kind: 'qa', question: 'Use the saved text', answerFrom: { nodeNumber: 20, revision },
    });
    const blocked = async ref => {
      try { await copy(ref); return false; } catch { return true; }
    };
    const key = nodeDraftKey('extraction', activeId, source.id, fileId);
    const before = await read();
    window.__ui.getState().setDraft(key, '', true);
    const draftBlocked = await blocked(before) && window.__ui.getState().drafts[key] === '';
    window.__ui.getState().setDraft(key, '');
    const edit = extractedText => store.getState().setAttachmentData(source.id, fileId, { extractedText, extractedBy: 'manual' });
    edit('Only the approved paragraph.');
    const revisionBlocked = await blocked(before);
    const receipt = await copy(await read());
    const { answer } = await tools.execute('canvas_read_node', { nodeNumber: receipt.nodeNumber });
    edit('');
    const emptyBlocked = await blocked(await read());
    return { draftBlocked, revisionBlocked, emptyBlocked, answer, format: receipt.sourceFormat, images: receipt.images };
  }, after.id);
  assert.deepEqual(curated, { draftBlocked: true, revisionBlocked: true, emptyBlocked: true,
    answer: 'Only the approved paragraph.', format: 'edited-text', images: 0 });
  assert.equal(await readFile(fixture.path, 'utf8'), changed);
  console.log('PASS edited HTML text wins over the original, including empty drafts, redactions and changes without disk revisions.');
  assert.deepEqual(errors, []);
  assert.deepEqual(unintended, []);
  console.log('PASS human edit isolation, revision conflict, reload, clean follow-up, explicit rerun and version removal.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
