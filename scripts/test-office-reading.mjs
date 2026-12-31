// Exercise real side-chat requests and tool receipts with isolated Office and Codex transports.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createOfficeDocumentFixture, seedOfficeDocument } from './fixtures/office-document-fixture.mjs';
import { validateHistory } from '../runtime/agents/codex-history.cjs';
import { resolveCanvasCall } from '../runtime/agents/canvas-tools.cjs';

const home = await mkdtemp(path.join(tmpdir(), 'td-docx-read-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.VITE_API_BASE = '';
const server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-office-agent',
  server: { hmr: false, watch: null } });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const targets = ['先说明为什么选择这些时间尺度。', '不同时间尺度分别描述价格变化的哪些特征？', '比较两组特征对预测误差的影响。'];
const rewritten = '短周期反映价格在几天内的起伏，长周期更适合观察持续一段时间的变化。比较不同时间尺度时，需要说明各组采用相同的样本区间和评价方法。这里希望补充选择这些周期的依据，并简要说明与前文定义的关系，避免同一个概念反复解释。结合后文的例子重新组织这一段。';
async function fixture(stage) {
  const zip = await JSZip.loadAsync(await createOfficeDocumentFixture());
  const labels = Array.from({ length: 134 }, (_, i) => '样本' + (i + 1) + '记录了观测区间、数值范围和缺失情况。各组采用相同的样本划分和评价方法。');
  labels[3] = '周期指一次完整波动所经历的时间，本例选择十二个周期。';
  labels[8] = stage ? '原先的第一处已经改写并取消了高亮。' : '旧稿标记一';
  labels[12] = '特征构建';
  labels[13] = stage ? targets[0] : '旧稿标记二';
  labels[24] = stage >= 3 ? rewritten + '补充说明。' : stage === 2 ? rewritten : targets[1];
  labels[25] = '后文还会比较不同周期的计算成本。';
  labels[42] = targets[2];
  const yellow = stage === 4 ? [13, 42] : stage ? [13, 24, 42] : [8, 13];
  const rows = labels.map((text, i) => {
    const color = yellow.includes(i) ? 'yellow' : i === 18 ? 'cyan' : '';
    const heading = i === 12 ? '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>' : '';
    const fill = color ? '<w:rPr><w:highlight w:val="' + color + '"/></w:rPr>' : '';
    return '<w:p w14:paraId="' + String(i + 1).padStart(8, '0') + '">' + heading +
      (i === 24 ? '<w:r><w:t>问题</w:t><w:tab/></w:r>' : '') +
      '<w:r>' + fill + '<w:t>' + text + '</w:t></w:r></w:p>';
  });
  if (stage >= 2) rows.splice(22, 0, '<w:p><w:r><w:t>在目标之前新插入的一段。</w:t></w:r></w:p>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>' + rows.join('') + '</w:body></w:document>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

let browser;
try {
  const [saved, draft, inserted] = await Promise.all([0, 1, 2].map(fixture));
  let current = draft, reads = 0;
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/office/sessions/read-fixture/save') {
      assert.deepEqual(route.request().postDataJSON(), { purpose: 'reading' });
      reads++;
      return route.fulfill({ json: { baseRevision: hash(saved), draftRevision: hash(current), content: current.toString('base64') } });
    }
    if (url.pathname.startsWith('/__thoughtdag')) return route.fulfill({ status: 404 });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  });
  await page.addInitScript(home => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = {
      models: async runtime => runtime === 'codex' ? { installed: true, default: 'codex/test',
        models: [{ provider: 'codex', id: 'test', name: 'Test' }] } : { installed: false, models: [] },
      canvasWorkspace: async () => home, onEvent: cb => { window.dispatchFixture = cb; },
      run: async req => { window.request = req; return 'read'; },
      answer: async (_, id, receipt) => { window.receipts[id] = receipt; return true; },
      abort: async () => true,
    };
  }, home);
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await seedOfficeDocument(page, saved);
  const savedLength = await page.evaluate(async baseRevision => {
    const { getOfficeSession } = await import('/src/lib/office-document-session.ts');
    const { docxReadingMetadata } = await import('/src/lib/document-highlights.ts');
    const { createSide, ensureSideDraft, sendSide } = await import('/src/lib/side-chat.ts');
    const store = window.__store;
    const original = store.getState().nodes[0];
    const file = original.data.attachments[0];
    let editedText;
    const metadata = await docxReadingMetadata(file.content, [], [], text => { editedText = text; });
    const attachment = { ...file, ...metadata, editedText };
    const node = { ...original, data: { ...original.data, attachments: [attachment] } };
    store.setState({ nodes: [], lastNodeNumber: 2 });
    store.getState().setNodes([node]);
    window.docNumber = store.getState().nodes[0].data.nodeNumber;
    window.side = createSide(node.id);
    window.session = getOfficeSession(window.__projects.getState().activeId, node.id, attachment);
    window.selections = 0;
    Object.assign(window.session, { status: 'ready', dirty: true, epoch: 1,
      remote: { id: 'read-fixture', baseRevision, draftRevision: baseRevision, clientToken: 'fixture' },
      instance: { getSelection: async () => { window.selections++; return { text: '' }; } } });
    window.ask = question => {
      window.request = null;
      window.receipts = {};
      window.turn = ensureSideDraft(window.side);
      window.sent = sendSide(window.side, question, { executionKind: 'codex', model: 'codex/codex/test' });
    };
    return editedText.length;
  }, hash(saved));
  const results = [];
  async function turn(question, args, answer) {
    await page.evaluate(q => window.ask(q), question);
    await page.waitForFunction(() => !!window.request, null, { timeout: 15000 });
    const request = await page.evaluate(() => window.request);
    assert.ok(request.canvasTools && request.reviewOffice);
    validateHistory(request.codexHistory);
    const history = request.codexHistory.items;
    assert.deepEqual(history.filter(i => i.type === 'function_call_output').map(i => i.output.length),
      results.map(turn => turn.output), 'Replay each previous short receipt once');
    const input = [request.instructions, ...history.flatMap(i => i.content?.map(c => c.text) ?? [i.output ?? i.arguments]), request.prompt].filter(Boolean);
    assert.ok(!input.join('').includes('旧稿标记'), 'The saved body must stay out of the native request');
    const invocation = { action: 'canvas_read_office', args: { nodeNumber: await page.evaluate(() => window.docNumber), ...args } };
    const call = resolveCanvasCall('canvas_call', invocation);
    const result = await page.evaluate(async ({ invocation, call, answer }) => {
      const emit = event => window.dispatchFixture({ runId: 'read', event });
      emit({ type: 'canvas_tool_call', id: 'r', callId: 'r', ...call });
      for (let i = 0; i < 1200 && !window.receipts.r; i++) await new Promise(resolve => setTimeout(resolve, 10));
      const { success, text } = window.receipts.r;
      if (!success) throw Error(text);
      const sessionId = window.turn;
      const items = [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: window.request.prompt }] },
        { type: 'function_call', name: 'canvas_call', call_id: 'r', arguments: JSON.stringify(invocation) },
        { type: 'function_call_output', call_id: 'r', output: text },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
      ];
      emit({ type: 'session', sessionId, nativeHistory: { version: 1, threadId: sessionId,
        capture: 'complete', turnId: sessionId, mappings: [], items } });
      emit({ type: 'run_end', how: 'end', text: answer });
      if (!await window.sent) throw Error('Turn was not sent');
      return text;
    }, { invocation, call, answer });
    assert.ok(result.length <= 800 && !result.includes('"fields"') && !result.includes('旧稿标记'), result.slice(0, 200));
    results.push({ question, input: input.join('').length, replay: history.filter(i => i.type === 'function_call_output')
      .reduce((n, i) => n + i.output.length, 0), output: result.length, total: input.join('').length + result.length });
    console.log(JSON.stringify({ question, input: input.map(t => t.length), result: JSON.parse(result) }));
    return JSON.parse(result);
  }
  const initial = await turn('黄色的，执行', { color: 'yellow' }, '有三处黄色，先看第一处吗？');
  assert.deepEqual(initial.candidates.map(x => x.text), targets);
  const first = await turn('黄色的背景怎么说？', { color: 'yellow', offset: 0 }, '先说明选择这些时间尺度的依据。');
  assert.equal(first.source, 'draft');
  assert.equal(first.text, targets[0]);
  assert.equal(first.heading, '特征构建');
  const preceding = await turn('不要与前文重复导致出现大量赘述', { scope: 'before' }, '这里保留动机，省去定义。');
  assert.equal(preceding.matches[0], '特征构建');
  assert.equal((await turn('下一个黄色。', { move: 'next' }, '这里要说明不同时间尺度的区别。')).text, targets[1]);
  current = inserted;
  await page.evaluate(() => { window.session.epoch++; });
  assert.equal(rewritten.length, 121);
  assert.equal((await turn('不是，现在的黄色是' + rewritten, { scope: 'focus' }, '已核对修改后的这段。')).text, rewritten);
  const previous = await turn('它的背景是什么，前面有聊什么是周期吗？', { scope: 'before', search: '周期' }, '前文先解释了周期的定义。');
  assert.deepEqual(previous.matches, ['周期指一次完整波动所经历的时间，本例选择十二个周期。']);
  assert.equal((await turn('再下一个黄色。', { move: 'next' }, '这里讨论预测误差。')).text, targets[2]);
  assert.equal(reads, 2);
  assert.equal(await page.evaluate(() => window.selections), 0);
  console.log(JSON.stringify({ savedLength, reads, results }));
  await page.evaluate(async () => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { createSide } = await import('/src/lib/side-chat.ts');
    const canvas = window.__projects.getState().activeId;
    const doc = window.__store.getState().nodes.find(n => n.data.nodeNumber === window.docNumber);
    window.other = createSide(doc.id);
    window.read = (turn, args, grant = true) => createCanvasNodeTools(canvas, turn,
      grant ? '#' + window.docNumber : '', []).execute('canvas_read_office', { nodeNumber: window.docNumber, ...args });
  });
  const read = (args, other = false) => page.evaluate(({ args, other }) =>
    window.read(other ? window.other : window.turn, args), { args, other });
  await assert.rejects(page.evaluate(() => window.read(window.turn, { scope: 'focus' }, false)), /unavailable/);
  const choices = await read({ color: 'yellow' }, true);
  assert.deepEqual(choices.candidates.map(x => x.text), [targets[0], rewritten.slice(0, 43), targets[2]]);
  assert.ok(JSON.stringify(choices).length <= 300);
  assert.equal((await read({ color: 'yellow', offset: 0 }, true)).text, targets[0]);
  assert.equal((await read({ move: 'previous' }, true)).status, 'start');
  assert.equal((await read({ move: 'next' })).status, 'end');
  assert.equal((await read({ move: 'previous' })).text, rewritten);
  current = await fixture(3);
  await page.evaluate(() => { window.session.epoch++; });
  assert.equal((await read({ scope: 'focus' })).text, rewritten + '补充说明。');
  current = await fixture(4);
  await page.evaluate(() => { window.session.epoch++; });
  assert.equal((await read({ scope: 'focus' })).text, rewritten + '补充说明。');
  assert.equal((await read({ move: 'next' })).text, targets[2]);
  assert.equal((await read({ move: 'previous' })).text, targets[0]);
  assert.equal((await read({ scope: 'focus', context: 0 }, true)).text, targets[0]);
  assert.equal((await read({ scope: 'selection' })).status, 'empty selection');
  await page.evaluate(() => { window.session.instance.getSelection = async () => {
    throw Object.assign(new Error(), { code: 'selection-timeout' });
  }; });
  assert.equal((await read({ scope: 'selection' })).status, 'selection timed out');
  const paragraph = targets[0] + '\r\n';
  await page.evaluate(text => { window.session.instance.getSelection = async () => ({ text }); }, paragraph);
  assert.equal((await read({ scope: 'selection' })).text, paragraph);
  assert.deepEqual((await read({ scope: 'before', search: '周期' })).matches, previous.matches);
  const long = '第"一"段😀\t\r\n'.repeat(410);
  await page.evaluate(text => { window.session.instance.getSelection = async () => ({ text }); }, long);
  let collected = '', offset = 0;
  do {
    const part = await read({ scope: 'selection', offset });
    assert.ok(part.text && JSON.stringify(part).length <= 800);
    collected += part.text;
    offset = part.nextOffset;
    if (offset) assert.equal(offset, collected.length);
  } while (offset);
  assert.equal(collected, long);
  await page.evaluate(() => { window.session.pendingInput = true; });
  await assert.rejects(read({ color: 'yellow' }), /pending/);
  await page.evaluate(() => { Object.assign(window.session, { pendingInput: false, remote: undefined }); });
  await assert.rejects(read({ color: 'yellow' }), /changed/);
  assert.equal(reads, 4);
  console.log('PASS scoped access, separate side chats, highlight removal, boundaries, selection and unavailable drafts');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
  await rm(home, { recursive: true, force: true });
}
