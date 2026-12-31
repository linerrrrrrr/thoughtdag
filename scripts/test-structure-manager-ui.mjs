import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { apiConnectionModelId } from '../runtime/api-model-sources.mjs';
import { algebraDiagram, pixel } from './fixtures/chat-media.mjs';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import { serveOfficeFixture } from './fixtures/office-ui-transport.mjs';

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const chrome = process.env.CHROME_PATH || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null, open: false } });
await server?.listen();
const app = process.env.APP_URL || server.resolvedUrls.local[0];
const { context, close } = await documentBrowser(app, { executablePath: chrome, viewport: { width: 1410, height: 900 },
  locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(8500);
const errors = [];
const calls = [];
const discussions = [];
const connections = ['甲站', '乙站'].map((connectionName, i) => {
  const modelId = 'shared/reader', sourceId = 'fixture-' + i;
  return { id: apiConnectionModelId(sourceId, modelId), modelId, sourceId, connectionName, name: 'Reader',
    provider: 'Fixture', sourceLabel: 'Fixture (' + (i + 1) + ')', vision: false };
});
const [wholeId, chapterId] = connections.map(model => model.id);
let pendingReply;
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
  if (url.pathname === '/api/models') return route.fulfill({ json: { default: 'fixture',
    models: [{ id: 'fixture', name: 'Fixture', provider: 'Default', vision: false }, ...connections] } });
  if (url.pathname === '/api/stream') {
    const body = route.request().postDataJSON();
    assert.equal(body.explicitContextOnly, true);
    assert.deepEqual([body.webSearch, body.scholarSearch, body.mcpTools], [false, false, false]);
    const respond = (reply, complete = true) => {
      const text = typeof reply === 'string' ? reply : JSON.stringify(reply);
      const frames = [{ model: body.model }, { text: text.slice(0, 12) }, { text: text.slice(12) }];
      return route.fulfill({ contentType: 'text/event-stream', body: frames.map(value =>
        'data: ' + JSON.stringify(value) + '\n\n').join('') + (complete ? 'data: [DONE]\n\n' : '') });
    };
    const payload = JSON.parse(body.messages.at(-1).content);
    if (['这节讲什么？', '小节连续用两个 01', '中断测试'].includes(payload.question)) {
      discussions.push({ ...payload, model: body.model, messages: body.messages.length });
      const response = payload.headings.length > 1
        ? { reply: '可以重号。', plans: [{ name: '保留字母', labels: ['C', '01', '01', 'D2'] }] }
        : '只讨论当前小节。';
      if (payload.question === '中断测试') return respond({ ...response, reply: '## 未完成\n\n**保留这段**' }, false);
      return respond(response);
    }
    calls.push({ model: body.model, ...payload });
    if (payload.question === '测试接口失败') return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
    if (payload.question === '测试接口') return respond({ reply: '需要读取完整原文。', instructions: payload.question });
    if (payload.instructions === '测试接口' || payload.question === '测试本章') {
      const sections = !payload.part || payload.part === 1 ? [{ row: 1, title: '气温采样', level: 1 }] : [];
      return respond({ sections });
    }
    if (payload.question === '测试停止') await new Promise(resolve => { pendingReply = resolve; });
    else assert.equal(payload.question, '按观察地点划分');
    return respond('可以分为两个地点。\n```json\n' + JSON.stringify({ sections: [
      { row: 0, title: '街道温度', level: 1 },
      { row: 1, title: '河岸风速', level: 2, confidence: 0.6 },
    ] }) + '\n```');
  }
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { providers: [], models: [], sessions: [], topics: [] } });
  if (url.origin !== new URL(app).origin && !['data:', 'blob:'].includes(url.protocol)) return route.abort();
  await route.continue();
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.lang', 'zh');
  localStorage.setItem('thoughtdag.lighting', 'light');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.seeded', 'yes');
});
const q = selector => page.locator(selector).first();
const button = name => q('[data-structure-' + name + ']');
const dialog = button('manager').locator('.st-dialog');
const card = q('.react-flow__node[data-id=paper]');
const items = page.locator('[data-structure-item]');
const ticks = card.locator('[data-overview-ruler-mark]');
const waitFor = (selector, count) => page.waitForFunction(([query, n]) => document.querySelectorAll(query).length === n, [selector, count]);
const open = async () => { await clickNodeAction(card, '[data-structure-open]'); await dialog.waitFor(); };
const quit = async () => { await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); };
const offline = () => page.evaluate(async () => {
  const { canvasHtmlAssets } = await import('/src/lib/canvas-html-assets.ts');
  const { renderNodeReadingHtml } = await import('/src/lib/canvas-html-content.tsx');
  const html = await renderNodeReadingHtml(window.__store.getState().nodes[0], canvasHtmlAssets(false));
  const copy = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(copy.querySelectorAll('[data-ruler-target]'), el =>
    [el.dataset.rulerTarget, el.closest('[data-pdf-page]')?.dataset.page ?? null]);
});
const select = async (file, data) => {
  await page.evaluate(({ file, data }) => {
    const ui = window.__ui.getState();
    ui.setReaderNodeId(null); ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full'); ui.setReaderMode('dock');
    const nodes = [{ id: 'paper', type: 'thought', position: { x: 130, y: 108 }, width: 700, height: 550, dragHandle: '.drag-handle',
      data: { stepKind: file ? 'file' : undefined, question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0, highlights: [],
        highlightMode: 'off', detailLevel: 'full', attachments: file ? [{ size: file.content.length, ...file }] : [], ...data } }];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0, selectedNodeId: null, selectedNodeIds: [] });
    window.__rf.setViewport({ x: 12, y: 38, zoom: 1 }, { duration: 0 });
  }, { file, data });
  await card.locator('[data-node-header-menu], [data-structure-open]').first().waitFor();
};
try {
  await page.goto(app, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId,
    null, { timeout: 60000 });
  const md = [
    '# 第一章　城市里的微气候', '在同一个街区，不同材质的地面和植被会改变行人感受到的温度。沿街设置三个测点，在同一时间记录读数。',
    '## 树荫与路面温度', '午后两点，露天步道的表面温度为 34°C，草地为 31°C，树荫下为 28°C。树冠能减少地面接收的太阳辐射。为了比较树荫的影响，尽量选择相同铺装、朝向和坡度的路面。每隔十分钟记录一次温度，连续观测一小时，最后分别计算各个测点的平均值。',
    '## 街道走向与通风', '沿河路段的风速高于背街小巷。观测时需要同时记录街道走向、楼高与相邻建筑物的间距。',
    '# 第二章　如何比较两次测量', '除温度以外，云量、风速以及测量的时刻也会影响结果。选择两次测量共同使用的标记，避免混淆。',
    '## 仪器与测点', '固定传感器离地高度，在每个测点连续读取三次，按顺序记录。',
    '## 分析测量结果', '把各处的温差与当日风向放在一起比较。', '# 第三章　复测与记录', '在下一次测量中核对上次的异常数据。',
  ].join('\n\n');
  const esc = () => page.keyboard.press('Escape');
  const closePanel = async () => { await button('close').click(); await dialog.waitFor({ state: 'hidden' }); };
  const apply = async () => { await button('apply').click(); await dialog.waitFor({ state: 'hidden' }); };
  const saved = () => page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].readingStructure);
  const tickCount = n => waitFor('[data-overview-ruler-mark]', n);
  const level = n => q('.st-levels input[data-level="' + n + '"]');
  const toggle = q('.st-ruler [role=switch]');
  const canvasUndo = () => page.evaluate(() => window.__store.getState().undo());
  const canvasRedo = () => page.evaluate(() => window.__store.getState().redo());
  const item = name => items.filter({ hasText: name }).first();
  const choose = name => item(name).locator('[data-chapter]').click();
  const dismiss = async () => { await esc(); await q('.st-panel').waitFor({ state: 'hidden' }); };
  const discard = async () => { await button('discard').click(); await q('[data-confirm-action]').click(); };
  const read = async (file, count) => {
    await select(file);
    await open();
    await q('.st-tree').waitFor();
    await waitFor('[data-structure-item]', count);
  };
  const drag = async (from, to, steps = 6) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps });
    await page.mouse.up();
  };
  const point = async (el, x = .5, y = .5) => {
    const r = await el.boundingBox();
    assert.ok(r);
    return { x: r.x + r.width * x, y: r.y + r.height * y };
  };
  const row = text => page.locator('.st-text-row').filter({ hasText: text }).first();
  const scroll = () => q('.st-scroll').evaluate(el => el.scrollTop);
  const tracks = () => page.locator('[data-track]').evaluateAll(lines => lines.map(el => ({
    depth: +el.dataset.depth, id: el.dataset.track, top: +el.getAttribute('y1'), bottom: +el.getAttribute('y2'),
  })));
  const layout = async (width, height, mode) => {
    await page.setViewportSize({ width, height });
    await q('.st-deck[data-display=' + mode + ']').waitFor();
    await page.waitForTimeout(160);
    const overflow = await dialog.evaluate(d => [...d.querySelectorAll('.st-head, .st-ruler, .st-foot, .st-panel, .st-main-tools'), d]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return el.clientWidth && (el.scrollWidth > el.clientWidth + 2 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
      }).map(el => el.className));
    assert.deepEqual(overflow, []);
  };
  const openRecognition = async () => {
    if (!await button('chat').isVisible()) {
      await button('ai').click();
      await q('[data-chat-input]').waitFor();
      assert.equal(await button('ai').getAttribute('aria-expanded'), 'true');
      assert.equal(await dialog.locator('[data-structure-chat-toggle]').count(), 0);
    }
    assert.equal(await dialog.locator('.st-shield').count(), 0);
    assert.equal(await button('chat').locator('[data-ai-divide], [data-ai-discuss], [data-chat-prompt], [data-chat-scope]').count(), 0);
  };
  const checkComposer = async () => {
    const editor = dialog.locator('[data-structure-chat] .question-composer[data-editor-frame="composer"]');
    assert.ok(await editor.locator('textarea[data-editor="embedded"][data-chat-input]').isVisible());
    const bar = editor.locator('.question-composer-bar');
    assert.equal(await bar.locator('select').count(), 1);
    assert.ok(await bar.locator('[data-chat-model]').isVisible());
    assert.ok(await bar.locator('[data-chat-send]').isVisible());
    assert.ok(await bar.evaluate(el => {
      const frame = el.closest('.question-composer').getBoundingClientRect();
      return [el, ...el.querySelectorAll('select, button')].every(child => {
        const r = child.getBoundingClientRect();
        return r.left >= frame.left - 1 && r.top >= frame.top - 1 && r.right <= frame.right + 1 && r.bottom <= frame.bottom + 1;
      });
    }), 'Recognition controls stay inside the composer');
  };

  {
    const question = '按照 **原编号** 划分\n保留 `01`';
    // Use different images in the public summary and the answer. The
    // answer's figure is deliberately wider than the entire side panel.
    const image = await page.evaluate(algebraDiagram);
    const html = '\n\n~~~html\n<style>body{color:#304064;font:14px/1.7 sans-serif;padding:8px}div{border-left:2px solid #7868eb;padding-left:8px}</style>' +
      '<b>第一部分 · 基础内容</b><div>A　解多元一次方程组</div><script>window.injected = true</script>\n~~~';
    const first = '## 章节划分规则\n\n采用 **四级目录**，例如 $x^2$。\n\n' +
      '| 层级 | 类型 | 标题示例 | 标签 |\n|---|---|---|---|\n| 一级 | 部分 | 基础内容 | `01` |\n| 二级 | 大章 | 解多元一次方程组 | A |' + html;
    const rest = '\n\n```ts\nconst level = 4;\n```\n\n- 先分章\n- 再分节\n\n<script>window.injected = 1</script>';
    const notes = '\n\n```mermaid\nflowchart TD\n A[Part] --> B[Section]\n```\n\n' + '每章保留书中的编号和标题。\n\n'.repeat(25) +
      '| 列 '.repeat(22) + '|\n' + '|---'.repeat(22) + '|\n' + '| 10 '.repeat(22) + '|\n\n';
    const plan = '\n\n```json\n{"labels":["01"]}\n```';
    let stream;
    const frame = text => 'data: ' + JSON.stringify({ text }) + '\n\n';
    const fixture = createServer((req, res) => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS' };
      if (req.method === 'OPTIONS') return res.writeHead(204, headers).end();
      stream = res;
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ reasoning: '核对 **层级**', reasoningImage: pixel }) + '\n\n');
    });
    await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
    const routeStream = route => route.continue({ url: 'http://127.0.0.1:' + fixture.address().port + '/api/stream' });
    await page.route('**/api/stream', routeStream);
    const chat = button('chat');
    const preview = async body => {
      const page = body.frameLocator('iframe[data-chat-html]');
      await page.getByText('第一部分 · 基础内容').waitFor();
      assert.equal(await page.locator('script').count(), 0);
    };
    const formatted = async body => {
      await preview(body);
      assert.ok(await body.evaluate(el => !!(el.querySelector('img').compareDocumentPosition(el.querySelector('pre')) &
        Node.DOCUMENT_POSITION_FOLLOWING)), 'Keep the image between the HTML sample and the following code block');
      assert.equal(await body.locator('h2').textContent(), '章节划分规则');
      assert.equal(await body.locator('strong').textContent(), '四级目录');
      assert.equal(await body.locator('.katex').count(), 1);
      assert.equal(await body.locator('table td code').textContent(), '01');
      assert.equal(await body.locator('table td code').evaluate(el => el.getClientRects().length), 1, 'Keep short codes on one line');
      assert.ok(await body.locator('table').last().evaluate(table => {
        const viewport = table.parentElement;
        viewport.scrollLeft = 50;
        return viewport.scrollLeft > 0;
      }), 'A wide table scrolls independently');
      if (await body.getAttribute('aria-busy')) assert.equal(await body.locator('[data-diagram-placeholder]').count(), 1);
      else await body.locator('[data-diagram] svg').waitFor({ state: 'attached', timeout: 60000 });
      assert.equal(await body.locator('pre code').count(), 1);
      assert.equal(await body.locator('li').count(), 2);
      assert.equal(await body.locator('script').count(), 0);
      assert.doesNotMatch(await body.innerText(), /labels|<script>|window.injected/);
      assert.ok(await chat.locator('[role=log]').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    };
    try {
      await read({ id: 'format', name: '代数.md', type: 'text/markdown', content: '# 基础内容\n\n引言。' }, 1);
      await openRecognition();
      await page.setViewportSize({ width: 786, height: 692 });
      await chat.locator('[data-chat-input]').fill(question);
      await chat.locator('[data-chat-send]').click();
      await chat.locator('[data-live-reasoning] img').waitFor();
      stream.write(frame(first));
      stream.write('data: ' + JSON.stringify({ image }) + '\n\n');
      const figure = chat.locator('[data-chat-figures] img');
      await figure.waitFor();
      assert.ok(await figure.evaluate(async el => {
        await el.decode();
        const box = el.getBoundingClientRect();
        const viewport = el.closest('[role=log]').getBoundingClientRect();
        return el.naturalWidth === 480 && box.width > 140 && box.left >= viewport.left && box.right <= viewport.right;
      }), 'The live figure fits the narrow conversation without horizontal clipping');
      const live = chat.locator('[data-chat-stream]');
      await live.waitFor();
      await preview(live);
      await page.screenshot({ path: 'local-tests/chat-media/chapter-live.png' });
      assert.equal(await live.locator('table').count(), 1, 'Render the table before the stream finishes');
      assert.equal(await chat.locator('.question-md strong').innerText(), '原编号');
      assert.match(await chat.locator('.question-md').innerText(), /划分\n保留/);
      stream.write(frame(rest + notes));
      await live.locator('li').last().waitFor();
      await formatted(live);
      const log = chat.locator('[role=log]');
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-structure-chat] [role=log]');
        return el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 16;
      });
      await log.evaluate(el => { el.scrollTop = 0; });
      await page.waitForFunction(() => !document.querySelector('[data-structure-chat] [role=log]').scrollTop);
      stream.write(frame('保留原顺序。' + plan));
      await live.getByText('保留原顺序。').waitFor();
      assert.equal(await log.evaluate(el => el.scrollTop), 0, 'Reading earlier text suspends automatic scrolling');
      assert.equal(await chat.locator('[data-chat-plan]').count(), 0);
      stream.end('data: [DONE]\n\n');
      await chat.locator('[data-chat-plan]').waitFor();
      await formatted(chat.locator('[data-chat-answer]'));
      await chat.locator('[data-reasoning-toggle]').click();
      assert.equal(await chat.locator('[data-reasoning-body] strong').innerText(), '层级');
      await chat.locator('[data-reasoning-body] img').waitFor();
      assert.equal(await chat.locator('[data-reasoning-body] img').getAttribute('src'), pixel);
      await chat.locator('[data-chat-request]').click();
      assert.equal(await q('[data-raw-response]').textContent(), first + rest + notes + '保留原顺序。' + plan);
      await dismiss();
      await chat.locator('[data-chat-close]').click();
      await openRecognition();
      await chat.locator('[data-chat-plan]').waitFor();
      await formatted(chat.locator('[data-chat-answer]'));
      assert.equal(await figure.getAttribute('src'), image);
      await chat.locator('[data-chat-close]').click();
      await closePanel();
      console.log('PASS chapter chat renders streamed and saved Markdown, HTML and ordered figures, keeps the original request and defers structured actions');
    } finally {
      await page.unroute('**/api/stream', routeStream);
      fixture.closeAllConnections();
      await new Promise(resolve => fixture.close(resolve));
      await page.setViewportSize({ width: 1410, height: 900 });
    }
  }

  const response = '## 清早从东岸出发\n\n清晨的树影落在另一侧。\n\n---\n\n\\[\n\\begin{aligned}x &= 1 + 2\\end{aligned}\n\\]\n\n### 阴影跟着时间移动\n\n五点半，树影移到了座位后面。';
  const prompt = '如果将观察时间提前到七点，有哪些判断可能改变？';
  await select(null, { question: prompt, response, responses: [response],
    highlightMode: 'tag', highlights: [{ id: 'shade', text: '清晨的树影' }] });
  await tickCount(3);
  const sectionHandle = await ticks.nth(2).getAttribute('data-overview-ruler-mark');
  await open();
  await waitFor('[data-structure-item]', 2);
  await waitFor('[data-flow]', 2);
  await q('.st-markdown .katex-display').waitFor();
  assert.equal(await q('.st-markdown h2').innerText(), '清早从东岸出发');
  assert.equal(await q('.st-markdown mark').innerText(), '清晨的树影');
  assert.equal(await page.locator('.st-markdown hr').count(), 1);
  const headingPosition = await point(q('.st-markdown h3'));
  await page.mouse.click(headingPosition.x, headingPosition.y);
  assert.equal(await item('阴影跟着时间移动').getAttribute('data-selected'), 'true');
  assert.deepEqual((await tracks()).map(track => track.depth).sort(), [2, 3]);
  await button('visibility').click();
  for (const kind of ['chapter', 'section', 'highlight']) {
    const box = q('.st-levels input[data-mark-kind=' + kind + ']');
    await box.uncheck();
    await tickCount(2);
    await box.check();
    await tickCount(3);
  }
  await toggle.click();
  await tickCount(0);
  await toggle.click();
  await tickCount(3);
  await esc();
  await esc();
  assert.ok(await dialog.isVisible());
  assert.equal(await page.locator('[data-structure-item][data-selected=true]').count(), 0);
  await choose('阴影跟着时间移动');
  await button('edit').click();
  await button('name').fill('树影位置');
  await button('save').click();
  await apply();
  const updated = await page.evaluate(() => window.__store.getState().nodes[0].data);
  assert.equal(updated.question, prompt);
  assert.equal(updated.response, response);
  assert.deepEqual(updated.responses, [response]);
  assert.deepEqual(updated.attachments, []);
  assert.equal(Object.values(updated.conversationStructure)[0][1].title, '树影位置');
  assert.equal(await ticks.nth(2).getAttribute('data-overview-ruler-mark'), sectionHandle);
  for (const [i, label] of ['清早从东岸出发', '清晨的树影', '阴影跟着时间移动'].entries()) {
    await ticks.nth(i).click();
    await page.waitForFunction(text => Array.from(CSS.highlights.get('ruler-destination') ?? []).join('').includes(text), label);
  }
  const destination = await page.evaluate(() => {
    for (let x = innerWidth - 100; x > 0; x -= 120) {
      for (let y = 200; y < innerHeight - 50; y += 120) {
        if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return { x, y };
      }
    }
  });
  assert.ok(destination);
  await drag(await point(ticks.nth(2)), destination, 20);
  await page.waitForFunction(id => window.__rf.getEdges().some(e => e.source === 'paper' && e.sourceHandle === id), sectionHandle);
  console.log('PASS conversation Markdown and math, source and tree selection, nested Escape, three mark filters, nondestructive rename, original destinations and section wire');

  await read({ id: 'notes', name: '城市微气候观察.md', type: 'text/markdown', content: md }, 7);
  await tickCount(7);
  const original = await ticks.nth(1).getAttribute('data-overview-ruler-mark');
  await layout(1410, 900, 'both');
  assert.equal(calls.length, 0);
  assert.ok(await button('apply').isDisabled());
  await waitFor('[data-flow]', 7);
  await waitFor('[data-track]', 7);
  assert.equal(await page.locator('[data-cover]').count(), 7);
  const [parent] = (await tracks()).filter(track => track.depth === 1);
  const children = (await tracks()).filter(track => track.depth === 2);
  assert.ok(parent.top <= children[0].top && parent.bottom === children[1].bottom);
  const stairs = await q('.st-tree').evaluate(tree => {
    const rows = [...tree.querySelectorAll('[data-structure-item]')].map(el => el.getBoundingClientRect());
    const flows = [...tree.querySelectorAll('[data-flow-fill]')].map(el => new Path2D(el.getAttribute('d')));
    const ctx = document.createElement('canvas').getContext('2d');
    const svg = tree.querySelector('.st-flows');
    const minX = Math.floor(Math.min(...[...svg.querySelectorAll('[data-flow-fill]')].map(el => el.getBBox().x)));
    for (let x = minX; x < svg.clientWidth; x += 3) {
      for (let y = 0; y < svg.clientHeight; y += 3) {
        if (flows.filter(p => ctx.isPointInPath(p, x, y)).length > 1) return { overlap: [x, y] };
      }
    }
    return {
      singleStems: [...svg.querySelectorAll('[data-flow]')].every(path => {
        const start = path.getPointAtLength(0), point = path.getPointAtLength(12);
        return Math.abs(point.y - start.y) < .01 && path.isPointInStroke(point)
          && !path.isPointInFill(new DOMPoint(point.x, point.y - 1))
          && !path.isPointInFill(new DOMPoint(point.x, point.y + 1));
      }),
      gaps: rows.slice(1).map((r, i) => r.top - rows[i].bottom),
      indent: rows[1].left - rows[0].right,
      zoom: tree.closest('.st-chapter-card').querySelector('.st-source-zoom').getBoundingClientRect().top,
      bottom: tree.getBoundingClientRect().bottom,
    };
  });
  assert.equal(stairs.overlap, undefined, 'Visible chapter and section ribbons do not overlap');
  assert.ok(stairs.singleStems, 'Each chapter and section begins with a single unfilled line');
  assert.ok(stairs.indent > 0 && stairs.gaps.every(gap => gap > 0), 'Every section starts below the previous row');
  assert.ok(stairs.gaps[2] > stairs.gaps[1] && stairs.gaps[5] > stairs.gaps[4], 'Chapters have extra separation');
  assert.ok(stairs.zoom > stairs.bottom, 'Desktop source zoom stays below the reading surface');
  console.log('PASS staircase rows, sibling chapter spacing, separate ribbon fills and docked source zoom');
  const assertFront = async id => {
    assert.equal(await q('[data-structure-item][data-selected=true]').getAttribute('data-structure-item'), id);
    const layers = await q('.st-flows').evaluate(svg => {
      const group = svg.querySelector('.st-flow-fill');
      const fills = [...svg.querySelectorAll('[data-flow-fill], [data-track-fill]')];
      const lines = [...svg.querySelectorAll('[data-flow], [data-track]')];
      return {
        opacity: +getComputedStyle(group).opacity,
        shared: fills.every(el => el.parentNode === group && +getComputedStyle(el).opacity === 1 && +getComputedStyle(el).fillOpacity === 1),
        above: lines.every(el => group.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
        counts: [fills.length, lines.length],
        front: [fills.at(-2).dataset.flowFill, fills.at(-1).dataset.trackFill],
      };
    });
    assert.ok(layers.opacity > 0 && layers.opacity < 1 && layers.shared, 'All ribbon colors share one translucent layer');
    assert.ok(layers.above, 'Every contour and rail line stays above the fills');
    const expected = 2 * (await tracks()).length;
    assert.deepEqual(layers.counts, [expected, expected]);
    assert.deepEqual(layers.front, [id, id], 'The selected ribbon and its rail continuation paint last');
  };
  const stem = await q('[data-flow]').evaluate(path => {
    const p = path.getPointAtLength(12).matrixTransform(path.getScreenCTM());
    return { x: p.x, y: p.y, id: path.dataset.flow };
  });
  const topBeforeStem = await scroll();
  await page.mouse.click(stem.x, stem.y);
  await assertFront(stem.id);
  assert.equal(await scroll(), topBeforeStem, 'A narrow line remains selectable without moving the source');
  await choose('第一章');
  await assertFront(parent.id);
  await choose('树荫与路面温度');
  await assertFront(children[0].id);
  // Hit a visible part of the next chapter's ribbon, outside any overlapping nodes or siblings.
  const nextChapter = await item('第二章').getAttribute('data-structure-item');
  const spot = await page.locator('[data-flow-fill]').evaluateAll((flows, id) => {
    const path = flows.find(el => el.dataset.flowFill === id);
    const box = path.getBoundingClientRect();
    for (let x = box.right - 2; x > box.left; x -= 3) {
      for (let y = box.top + 2; y < box.bottom; y += 3) {
        if (document.elementFromPoint(x, y) === path) return { x, y };
      }
    }
  }, nextChapter);
  assert.ok(spot, 'The second chapter has an exposed flow');
  const readingTop = await scroll();
  // A pan that returns to its origin must not become a click on release.
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x - 24, spot.y, { steps: 3 });
  await page.mouse.move(spot.x, spot.y, { steps: 3 });
  await page.mouse.up();
  await assertFront(children[0].id);
  await page.mouse.click(spot.x, spot.y);
  await assertFront(nextChapter);
  assert.equal(await scroll(), readingTop, 'A ribbon click selects without scrolling the source');
  console.log('PASS parent, child and direct ribbon selection promote only the matching fills');
  const fold = item('第一章').locator('[data-branch]');
  const stay = () => item('第二章').boundingBox();
  const before = await stay();
  await fold.click();
  await waitFor('[data-structure-item]', 5);
  const foldedSource = await point(row('午后两点'));
  await page.mouse.click(foldedSource.x, foldedSource.y);
  await assertFront(parent.id);
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await stay(), before);
  await fold.click();
  await waitFor('[data-structure-item]', 7);
  assert.deepEqual(await stay(), before);
  await page.keyboard.press('Control+f');
  const search = q('.st-finder input');
  await search.fill('测量');
  const results = q('.st-finder output');
  assert.match(await results.innerText(), /1 \/ [2-9]/);
  await search.press('Enter');
  assert.match(await results.innerText(), /2 \//);
  await esc();
  await search.waitFor({ state: 'hidden' });
  assert.ok(await dialog.isVisible());
  await button('visibility').click();
  const cssSize = el => el.evaluate(n => [getComputedStyle(n).width, getComputedStyle(n).height].map(parseFloat));
  const [width] = await cssSize(q('.st-ruler'));
  assert.ok(Math.abs(width - 292 * 1.3) < .2);
  assert.deepEqual(await cssSize(q('.ruler-preview svg')), [86, 84]);
  await level(2).uncheck();
  await tickCount(3);
  await waitFor('[data-tick-depth]', 3);
  await toggle.click();
  await tickCount(0);
  assert.ok(await level(1).isDisabled());
  await toggle.click();
  await tickCount(3);
  await level(2).check();
  await level(1).uncheck();
  await tickCount(4);
  await esc();
  await canvasUndo();
  await tickCount(7);
  await canvasRedo();
  await tickCount(4);
  await canvasUndo();
  await tickCount(7);
  console.log('PASS nested coverage, stable tree, search, ruler width and independent levels with undo');

  await choose('树荫与路面温度');
  await button('edit').click();
  await button('name').fill('');
  await dismiss();
  await button('edit').click();
  assert.equal(await button('name').inputValue(), '');
  assert.ok(await button('save').isDisabled());
  await button('name').fill('树荫的降温作用');
  await dismiss();
  await closePanel();
  assert.equal(await saved(), undefined);
  await open();
  await button('edit').click();
  assert.equal(await button('name').inputValue(), '树荫的降温作用');
  await button('save').click();
  await button('undo').click();
  await item('树荫与路面温度').waitFor();
  await button('redo').click();
  await item('树荫的降温作用').waitFor();
  await apply();
  assert.equal(await ticks.nth(1).getAttribute('data-overview-ruler-mark'), original);
  await canvasUndo();
  assert.equal(await saved(), undefined);
  await canvasRedo();
  assert.equal((await saved()).sections[1].title, '树荫的降温作用');
  assert.equal((await offline()).length, 7);
  console.log('PASS empty and renamed session drafts, apply, stable link identity and offline locations');

  await clickNodeAction(card, '[data-open-export-reader]');
  await waitFor('[data-reader-tick]', 7);
  assert.equal(await page.locator('[data-reader-tick]').nth(1).getAttribute('data-reader-tick'), original);
  await page.locator('[data-reader-tick]').nth(1).click();
  await page.waitForFunction(() => Array.from(CSS.highlights.get('ruler-destination') ?? []).join('').includes('树荫与路面温度'));
  await q('[data-reader-heading] [data-structure-open]').click();
  await button('visibility').click();
  await level(2).uncheck();
  await waitFor('[data-reader-tick]', 3);
  await tickCount(3);
  await level(2).check();
  await esc();
  await waitFor('[data-reader-tick]', 7);
  await closePanel();
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  console.log('PASS reader entry, chapter navigation and live shared visibility');

  await open();
  await waitFor('[data-structure-item]', 7);
  const add = button('add');
  const title = q('[data-cut-name]');
  const end = q('[data-endpoint=end]');
  await add.click();
  const startPoint = await point(row('午后两点'), .45);
  const endPoint = await point(row('沿河路段'), .4);
  await drag(startPoint, endPoint);
  await q('[data-cut-area]').waitFor();
  const sibling = await q('[data-cut-parent]').inputValue();
  assert.equal(sibling, await item('第一章').getAttribute('data-structure-item'));
  const contiguous = async () => {
    const siblings = (await tracks()).filter(track => track.depth === 2).sort((a, b) => a.top - b.top);
    assert.equal(siblings.length, 5);
    assert.equal(siblings[0].bottom, siblings[1].top);
    assert.equal(siblings[1].bottom, siblings[2].top);
    return siblings[1].bottom;
  };
  const prior = await contiguous();
  await drag(await point(end), await point(row('街道走向与通风')));
  assert.notEqual(await contiguous(), prior);
  await q('[data-preview-text]').click();
  assert.match(await q('.st-quote textarea').inputValue(), /树冠/);
  await esc();
  assert.ok(await title.isVisible());
  await title.fill('午后对照观察');
  await page.mouse.click(3, 3);
  await dialog.waitFor({ state: 'hidden' });
  await open();
  assert.equal(await title.inputValue(), '午后对照观察');
  await q('[data-create-chapter]').click();
  await item('午后对照观察').waitFor();
  await button('undo').click();
  await waitFor('[data-structure-item]', 7);
  await button('redo').click();
  await item('午后对照观察').waitFor();
  await button('adjust').click();
  await q('[data-cut-area]').waitFor();
  await esc();
  await q('[data-cut-area]').waitFor({ state: 'hidden' });
  await discard();
  await waitFor('[data-structure-item]', 7);
  assert.equal((await saved()).sections.length, 7);
  console.log('PASS live neighboring range boundaries, text preview, cut restore, create, adjust, cancel and discard');

  await layout(930, 690, 'both');
  await layout(390, 750, 'tree');
  await button('visibility').click();
  await layout(390, 750, 'tree');
  await esc();
  await q('[data-switch-reading]').click();
  await layout(390, 750, 'source');
  await page.evaluate(async () => {
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await layout(1180, 770, 'both');
  await openRecognition();
  await checkComposer();
  await page.setViewportSize({ width: 390, height: 750 });
  await checkComposer();
  await page.setViewportSize({ width: 1180, height: 770 });
  await dismiss();
  await closePanel();
  await page.evaluate(async () => {
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
  });
  await page.setViewportSize({ width: 1410, height: 900 });
  console.log('PASS narrow screen, original/tree switch, dark theme and English');

  const nestedText = ['# 第一部分', '## 第一章', '### 第一节', '#### 第一项', '选出这一行中间的几个汉字。', '#### 第二项', '继续观察。'].join('\n\n');
  await read({ id: 'nested', name: '章节层级.md', type: 'text/markdown', content: nestedText }, 5);
  assert.deepEqual([...new Set((await tracks()).map(track => track.depth))], [2, 3, 4]);
  await button('visibility').click();
  const bookIcon = q('.ruler-preview svg');
  const [bookWidth, bookHeight] = await cssSize(bookIcon);
  assert.ok(Math.abs(bookWidth - 86) < .1 && Math.abs(bookHeight - 118) < .1);
  await level(3).uncheck();
  await level(1).uncheck();
  await waitFor('[data-tick-depth]', 3);
  assert.deepEqual(await cssSize(bookIcon), [bookWidth, bookHeight]);
  await esc();
  await add.click();
  const sameLine = row('中间的几个汉字');
  await drag(await point(sameLine, .2), await point(sameLine, .62));
  await q('[data-cut-area]').waitFor();
  const partial = (await tracks()).filter(t => t.depth === 4);
  assert.equal(partial.length, 4);
  assert.equal(partial[0].bottom, partial[1].top);
  assert.ok(partial[1].top < partial[1].bottom);
  assert.equal(partial[1].bottom, partial[2].top);
  assert.equal(await page.locator('[data-flow][stroke-dasharray]').count(), 1);
  await esc();
  const treeZoom = q('.st-tree-zoom button:nth-child(2)');
  const beforeResize = await treeZoom.innerText();
  const canvas = await point(q('.st-tree'), .08, .16);
  await drag(canvas, { x: canvas.x - 10, y: canvas.y - 60 });
  await layout(980, 740, 'both');
  assert.notEqual(await treeZoom.innerText(), beforeResize, 'An automatically fitted tree adapts to the narrower pane after panning');
  await q('.st-tree-zoom button:nth-child(3)').click();
  const manualZoom = await treeZoom.innerText();
  await layout(1410, 900, 'both');
  assert.equal(await treeZoom.innerText(), manualZoom, 'An explicit zoom survives a pane resize');
  await closePanel();
  console.log('PASS four independent levels, fixed-size book preview, three visible ranks and same-line drag');

  await read({ id: 'manual', name: '观察.txt', type: 'text/plain', content: '先走树荫路段。再走露天路段。' }, 0);
  assert.ok(await button('gap').isVisible());
  await button('gap').click();
  await q('.st-panel [data-button="primary"]').click();
  await title.fill('步行路线');
  await q('[data-create-chapter]').click();
  await item('步行路线').waitFor();
  await button('edit').click();
  await button('remove').click();
  await q('[data-confirm-remove]').waitFor();
  assert.ok(await q('[data-confirm-remove]').evaluate(el => el === document.activeElement));
  await q('[data-confirm-remove]').click();
  await waitFor('[data-structure-item]', 0);
  assert.ok(await button('gap').isVisible());
  await button('undo').click();
  await item('步行路线').waitFor();
  await discard();
  await waitFor('[data-structure-item]', 0);
  await closePanel();
  assert.equal(calls.length, 0);
  await read({ id: 'html', name: '观察记录.html', type: 'text/html', content: '<h1>山地</h1><p>向阳面</p><h2>河谷</h2><p>背阴面</p>' }, 2);
  assert.match(await items.last().innerText(), /河谷/);
  await choose('河谷');
  await button('edit').click();
  await button('remove').click();
  await q('[data-confirm-remove]').click();
  await waitFor('[data-structure-item]', 1);
  await button('read').click();
  await q('[data-add-proposal]').waitFor();
  await dismiss();
  assert.equal(await items.count(), 1);
  await button('read').click();
  await q('[data-add-proposal]').click();
  await waitFor('[data-structure-item]', 2);
  await closePanel();
  console.log('PASS manual coverage, removal, gap handling and local HTML heading recovery with preview');

  await read({ id: 'plain', name: '观察记录.txt', type: 'text/plain', content: '午后测量街道温度。傍晚测量河岸风速。' }, 0);
  await openRecognition();
  const instructions = q('[data-chat-input]'), model = q('[data-chat-model]'), sendMessage = q('[data-chat-send]');
  const globalModel = () => page.evaluate(() => window.__ui.getState().selectedModel);
  const originalModel = await globalModel();
  assert.ok(await instructions.evaluate(el => document.activeElement === el), 'Focus begins in the message input');
  assert.equal(await button('chat').locator('[role=log]').innerText(), '');
  assert.ok(await sendMessage.isDisabled());
  await instructions.press('Shift+Enter');
  assert.equal(await instructions.inputValue(), '\n', 'Shift+Enter adds a line without sending text');
  assert.equal(calls.length, 0);
  assert.equal(await model.inputValue(), '');
  await model.selectOption(wholeId);
  await instructions.fill('按观察地点划分');
  await q('[data-chat-preview]').click();
  const preparedSystem = await q('[data-prepared-role=system]').textContent();
  assert.ok(preparedSystem.includes('概览标尺标签规则') && preparedSystem.includes('^[A-Za-z0-9]+$'));
  const preparedRequest = JSON.parse(await q('[data-prepared-role=user]').textContent());
  assert.equal(preparedRequest.question, '按观察地点划分');
  assert.equal(preparedRequest.rows.length, preparedRequest.totalRows);
  await dismiss();
  assert.ok(await button('chat').isVisible());
  await dismiss();
  await button('chat').waitFor({ state: 'hidden' });
  assert.equal(calls.length, 0);
  await openRecognition();
  assert.equal(await model.inputValue(), '', 'Escape must not save the model preference');
  assert.equal(await instructions.inputValue(), '按观察地点划分');
  await instructions.press('Enter');
  await q('[data-chat-sections]').waitFor();
  assert.equal(await q('[data-chat-answer]').innerText(), '可以分为两个地点。');
  assert.equal(await items.count(), 0, 'A complete reply alone cannot edit the draft');
  await q('[data-chat-sections]').click();
  await q('[data-add-proposal]').waitFor();
  assert.deepEqual(calls.map(call => call.model), ['fixture'], 'Automatic recognition keeps the default model');
  assert.deepEqual(calls[0], { model: 'fixture', ...preparedRequest });
  assert.ok(await button('chat').locator('[data-ai-review] [data-add-proposal]').isVisible());
  assert.match(await button('answered').innerText(), /Fixture/);
  assert.equal(await items.count(), 0);
  assert.equal(await page.locator('.st-suggestions li').count(), 2);
  await q('[data-proposal-request]').click();
  assert.equal(await q('[data-prompt-role=system]').textContent(), preparedSystem);
  await dismiss();
  await q('[data-add-proposal]').click();
  await waitFor('[data-structure-item]', 2);
  await button('review').click();
  assert.match(await q('[data-structure-item][data-selected=true]').innerText(), /河岸风速/);
  await button('edit').click();
  await button('save').click();
  await waitFor('[data-structure-review]', 0);
  await button('undo').click();
  await waitFor('[data-structure-review]', 1);
  await openRecognition();
  await instructions.fill('测试停止');
  const request = page.waitForRequest(req => req.url().endsWith('/api/stream'));
  await sendMessage.click();
  await request;
  await q('[data-chat-stop]').click();
  pendingReply();
  await q('[data-request-state=stopped]').waitFor();
  await waitFor('[data-structure-item]', 2);
  assert.equal(calls.length, 2);
  await apply();
  await tickCount(1);
  console.log('PASS explicit model request with fixture response, preview, cancellation, review and unconfirmed candidates excluded');
  await page.evaluate(handle => {
    const paper = window.__store.getState().nodes[0];
    const nodes = [paper, { id: 'branch', type: 'thought', position: { x: 910, y: 150 }, width: 240, height: 220,
      data: { question: '何时测量？', response: '午后', responses: ['午后'], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full', attachments: [] } }];
    const edges = [{ id: 'link', type: 'smoothstep', source: 'paper', sourceHandle: handle, target: 'branch', data: { chapterHandle: handle } }];
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
  }, await ticks.first().getAttribute('data-overview-ruler-mark'));
  const branch = q('.react-flow__node[data-id=branch]');
  await branch.waitFor();
  await open();
  await button('visibility').click();
  await toggle.click();
  await branch.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__store.getState().edges[0].id), 'link');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[1].data.response), '午后');
  await toggle.click();
  await branch.waitFor();
  await page.keyboard.press('Escape');
  await quit();
  console.log('PASS live branch folding and reopening without mutating the referenced node or removing its wire');
  await page.evaluate(() => window.__store.getState().setAttachmentData('paper', 'plain', { content: '导言\n午后测量街道温度。傍晚测量河岸风速。' }));
  await waitFor('[data-overview-ruler-mark]', 0);
  await open();
  assert.ok(await button('apply').isDisabled());
  await button('read').click();
  await apply();
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].readingStructure.sections[0].start), 3);
  await tickCount(1);
  console.log('PASS stale document boundaries are withheld until re-reading and applying');

  // Exceed one recognition batch and distinguish two connections serving the same model.
  await read({ id: 'scope', name: '测点.md', type: 'text/markdown', content: md + '\n\n' + '复测记录。'.repeat(1800) }, 7);
  await choose('树荫与路面温度');
  await openRecognition();
  await checkComposer();
  const labels = await model.evaluate((el, ids) => ids.map(id => {
    const option = [...el.options].find(item => item.value === id);
    return [option.closest('optgroup')?.label, option.label].join(' ');
  }), [wholeId, chapterId]);
  assert.notEqual(labels[0], labels[1], 'Same-name models must be visibly distinguishable');
  const unselect = q('[data-chat-unselect]');
  assert.match(await q('[data-chat-source]').innerText(), /树荫与路面温度/);
  await unselect.click();
  await model.selectOption(wholeId);
  await instructions.fill('测试接口');
  const beforeQuestion = calls.length;
  await sendMessage.click();
  await q('[data-chat-recognize]').waitFor();
  assert.equal(calls.length, beforeQuestion + 1, 'A suggestion does not dispatch follow-up requests');
  assert.ok(calls.at(-1).totalRows > calls.at(-1).rows.length);
  const beforeFull = calls.length;
  await q('[data-chat-recognize]').click();
  await q('[data-add-proposal]').waitFor();
  const full = calls.slice(beforeFull);
  assert.match(await button('answered').innerText(), /甲站/);
  assert.ok(full.length > 1);
  assert.ok(full.every((call, i) => call.model === wholeId && call.part === i + 1 && call.total === full.length));
  await q('[data-proposal-request]').click();
  const batches = q('[data-chapter-requests] select');
  assert.equal(await batches.locator('option').count(), full.length);
  await batches.selectOption('0');
  const sentSystem = await q('[data-prompt-role=system]').textContent();
  assert.ok(sentSystem.endsWith(preparedSystem.slice(preparedSystem.indexOf('概览标尺标签规则'))));
  assert.equal(JSON.parse(await q('[data-prompt-role=user]').textContent()).part, 1);
  assert.equal(JSON.parse(await q('[data-raw-response]').textContent()).sections[0].title, '气温采样');
  await page.keyboard.press('Escape');
  await q('[data-add-proposal]').waitFor();
  const sourceText = call => call.rows.map(([, text]) => text).join('');
  assert.match(full.map(sourceText).join(''), /树荫与路面温度.*仪器与测点.*复测记录/);
  await dismiss();
  await openRecognition();
  assert.equal(await model.inputValue(), wholeId);
  await choose('树荫与路面温度');
  await unselect.waitFor();
  assert.equal(await model.inputValue(), '', 'The chapter preference starts independently');
  await model.selectOption(chapterId);
  await instructions.fill('测试本章');
  const beforeChapter = calls.length;
  await sendMessage.click();
  await q('[data-chat-sections]').click();
  await q('[data-add-proposal]').waitFor();
  assert.deepEqual(calls.slice(beforeChapter).map(call => call.model), [chapterId]);
  assert.equal(calls.at(-1).question, '测试本章');
  assert.match(await button('answered').innerText(), /乙站/);
  const chapterText = sourceText(calls.at(-1));
  assert.match(chapterText, /午后两点/);
  assert.doesNotMatch(chapterText, /同一个街区|沿河路段|仪器与测点|复测记录/);
  await dismiss();
  await closePanel();
  await open();
  await choose('树荫与路面温度');
  await openRecognition();
  assert.equal(await model.inputValue(), chapterId);
  await model.selectOption(wholeId);
  await q('[data-chat-close]').click();
  await button('chat').waitFor({ state: 'hidden' });
  assert.equal(calls.length, beforeChapter + 1, 'Cancel must not make a request');
  await openRecognition();
  assert.equal(await model.inputValue(), chapterId, 'Cancel must preserve the previously used connection');
  await instructions.fill('测试接口失败');
  const beforeFailure = calls.length;
  await sendMessage.click();
  await q('[data-request-state=failed]').waitFor();
  assert.deepEqual(calls.slice(beforeFailure).map(call => call.model), [chapterId], 'No fallback after an explicit choice fails');
  await button('chat').locator('[data-chat-request]').last().click();
  await q('[data-chapter-requests] [data-request-state=failed]').waitFor();
  assert.equal(await page.locator('[data-chapter-requests] [data-raw-response]').count(), 0);
  await dismiss();
  assert.match(await q('.st-foot .st-count').innerText(), /7 个章节/, 'The draft still includes collapsed chapters');
  assert.equal(await globalModel(), originalModel, 'Recognition must not change the default chat model');
  assert.equal(await instructions.inputValue(), '测试接口失败');
  await page.evaluate(async id => {
    const { getCachedModels, setModelsCache } = await import('/src/lib/use-models.ts');
    const catalog = getCachedModels();
    setModelsCache({ ...catalog, models: catalog.models.filter(item => item.id !== id) });
  }, chapterId);
  await q('[data-chat-send]:disabled').waitFor();
  assert.equal(await model.inputValue(), chapterId, 'A missing connection must not silently select the other Reader');
  await model.selectOption('');
  await q('[data-chat-send]:enabled').waitFor();
  await dismiss();
  assert.equal(calls.length, beforeFailure + 1, 'Changing models or dismissing never sends source text');
  await closePanel();
  console.log('PASS automatic and scoped recognition, same-name connections, batch routing, cancellation and no cross-provider retries');

  {
    const file = { id: 'discussion', type: 'text/markdown', name: '线性空间.md',
      content: '# 第 C 大章\n\n引言。\n\n## 空间的定义\n\n定义加法。\n\n## 多项式空间\n\n次数不超过二。\n\n# D2 线性变换\n\n映射。' };
    await read(file, 4);
    await choose('空间的定义');
    const pane = button('chat'), input = q('[data-chat-input]'), send = q('[data-chat-send]');
    const chatModel = q('[data-chat-model]');
    const clear = q('[data-chat-clear]'), plan = q('[data-chat-plan]');
    const openChat = async () => { await button('ai').click(); await input.waitFor(); };
    await openChat();
    const geometry = await dialog.evaluate(root => {
      const chat = root.querySelector('.card-chat[data-structure-chat]'), sheet = root.querySelector('.card-sheet');
      const left = chat.getBoundingClientRect(), right = sheet.getBoundingClientRect();
      return { gap: right.left - left.right, top: left.top - right.top, bottom: left.bottom - right.bottom,
        radii: [chat, sheet].map(card => parseFloat(getComputedStyle(card).borderRadius)),
        hasActions: !!sheet.querySelector('.st-head') && !!sheet.querySelector('.st-foot') };
    });
    assert.ok(Math.abs(geometry.gap - 4) < 0.6, 'Chapter chat is a separate card four visible pixels to the left');
    assert.ok(Math.abs(geometry.top) < 1 && Math.abs(geometry.bottom) < 1);
    assert.ok(geometry.radii[0] > 0 && geometry.radii[0] === geometry.radii[1] && geometry.hasActions);
    assert.equal(await pane.locator('[role=log]').innerText(), '');
    assert.equal(await input.inputValue(), '');
    assert.equal(discussions.length, 0);
    assert.match(await q('[data-chat-source]').innerText(), /空间的定义/);
    await chatModel.selectOption(wholeId);
    await input.fill('这节讲什么？');
    await send.click();
    await pane.getByText('只讨论当前小节。').waitFor();
    assert.equal(discussions[0].headings.length, 1);
    assert.match(sourceText(discussions[0]), /定义加法/);
    assert.doesNotMatch(sourceText(discussions[0]), /多项式|引言|映射/);
    await unselect.click();
    await chatModel.selectOption(wholeId);
    await input.fill('中断测试');
    await send.click();
    await pane.locator('[data-chat-partial]').waitFor();
    assert.equal(await pane.locator('[data-chat-partial] strong').innerText(), '保留这段');
    assert.equal(await plan.count(), 0, 'No proposal from a stream missing its completion marker');
    assert.equal(await input.inputValue(), '中断测试');
    await input.fill('小节连续用两个 01');
    await send.click();
    await plan.waitFor();
    assert.equal(discussions[2].model, wholeId);
    assert.equal(discussions[2].messages, 2, 'Do not include another scope or an interrupted reply');
    await pane.locator('[data-chat-request]').last().click();
    assert.equal(JSON.parse(await q('[data-raw-response]').textContent()).reply, '可以重号。');
    assert.equal(JSON.parse(await q('[data-prompt-role=user]').textContent()).question, '小节连续用两个 01');
    await dismiss();
    assert.deepEqual(await plan.locator('[data-chat-label]').allTextContents(), ['C', '01', '01', 'D2']);
    assert.equal(await pane.locator('[data-chat-recognize]').count(), 0);
    await plan.click();
    const preview = page.locator('[data-proposed-label]'), adopt = q('[data-adopt-labels]');
    await preview.first().fill('C-1');
    assert.ok(await adopt.isDisabled());
    await dismiss();
    await pane.waitFor();
    await esc();
    await pane.waitFor({ state: 'hidden' });
    await dialog.waitFor();
    assert.equal(await saved(), undefined);
    await closePanel();
    await open();
    await openChat();
    await plan.click();
    assert.deepEqual(await preview.evaluateAll(fields => fields.map(field => field.value)), ['C', '01', '01', 'D2']);
    await adopt.click();
    await waitFor('[data-structure-label]', 4);
    assert.equal(await saved(), undefined);
    await q('[data-chat-close]').click();
    await apply();
    await tickCount(4);
    const savedChapters = (await saved()).sections;
    assert.deepEqual(savedChapters.map(c => c.rulerLabel), ['C', '01', '01', 'D2']);
    assert.deepEqual(savedChapters.map(c => c.title), ['第 C 大章', '空间的定义', '多项式空间', 'D2 线性变换']);
    const repeated = card.locator('[data-ruler-number="01"]');
    assert.equal(await repeated.count(), 2);
    for (const [i, title] of ['空间的定义', '多项式空间'].entries()) {
      await repeated.nth(i).click();
      await page.waitForFunction(text => Array.from(CSS.highlights.get('ruler-destination') ?? []).join('').includes(text), title);
    }
    await open();
    await openChat();
    await clear.click();
    await dismiss();
    await plan.waitFor();
    await clear.click();
    await q('[data-confirm-action]').click();
    await plan.waitFor({ state: 'hidden' });
    await q('[data-chat-close]').click();
    await openChat();
    assert.equal(await pane.locator('[role=log]').innerText(), '');
    assert.equal(await plan.count(), 0);
    assert.equal(discussions.length, 3);
    assert.deepEqual((await saved()).sections, savedChapters);
    await q('[data-chat-close]').click();
    await closePanel();
    console.log('PASS scoped chapter chat, persistence, review, two distinct 01 destinations and clearing only the conversation');
  }

  const pdf = await PDFDocument.create();
  const first = pdf.addPage([460, 540]);
  first.drawText('Chapter 1 First locations', { x: 48, y: 480, size: 18 });
  first.drawText('Section 1 Street', { x: 48, y: 410, size: 15 });
  first.drawText('Walk from the river to the street.', { x: 48, y: 370, size: 12 });
  first.drawText('Another observation.', { x: 48, y: 340, size: 12 });
  const second = pdf.addPage([460, 540]);
  second.drawText('Chapter 2 Street temperatures', { x: 48, y: 440, size: 18 });
  second.drawText('Walk in the shade.', { x: 48, y: 395, size: 12 });
  await read({ id: 'pdf', name: 'Observation.pdf', type: 'application/pdf', content: Buffer.from(await pdf.save()).toString('base64'), numPages: 2 }, 3);
  await q('[data-page-canvas="1"]').waitFor();
  const map = q('[data-overview]'), peek = q('[data-page-preview]');
  const at = await scroll();
  await map.hover({ position: { x: 10, y: 15 } });
  await peek.waitFor();
  assert.equal(await scroll(), at);
  const source = await q('.st-scroll').boundingBox(), preview = await peek.boundingBox();
  assert.ok(preview.x > source.x && preview.x - source.x < 20);
  assert.ok(Math.abs(preview.width - source.width) < 30);
  assert.ok(await q('.st-map-cross').isVisible());
  const hover = await point(map, .32, .37);
  await page.mouse.move(hover.x, hover.y);
  await page.waitForFunction(() => {
    const line = document.querySelector('.st-peek-line')?.getBoundingClientRect();
    const pin = document.querySelector('.st-map-cross')?.getBoundingClientRect();
    return line && pin && Math.abs(line.top + line.height / 2 - pin.top - pin.height / 2) < 2;
  });
  assert.equal(await scroll(), at);
  await page.mouse.move(0, 0);
  await peek.waitFor({ state: 'hidden' });
  await button('page').fill('2');
  await button('page').press('Enter');
  await page.waitForFunction(() => document.querySelector('.st-scroll').scrollTop > 0);
  await q('[data-page-canvas="2"]').waitFor();
  await button('visibility').click();
  await waitFor('[data-tick-depth]', 2);
  await esc();
  await apply();
  await tickCount(2);
  assert.deepEqual(await offline(), [['0', '1'], ['1', '1'], ['2', '2']]);
  const sharedTick = ticks.first();
  assert.equal(await sharedTick.getAttribute('data-pdf-count'), '2');
  assert.match(await sharedTick.getAttribute('aria-label'), /2/);
  assert.equal(await sharedTick.evaluate(el => getComputedStyle(el, '::before').content), 'none');
  assert.equal(await sharedTick.locator('[data-ruler-stack]').getAttribute('data-ruler-stack'), '2');
  await ticks.first().click();
  await waitFor('[data-pdf-layer]', 2);
  const secondHeading = page.locator('[data-pdf-layer]').nth(1);
  const secondId = await secondHeading.getAttribute('data-pdf-layer');
  assert.notEqual(secondId, await sharedTick.getAttribute('data-overview-ruler-mark'));
  const portBefore = await sharedTick.boundingBox();
  const pageY = () => card.locator('.pdf-page-viewport').first().evaluate(el => el.scrollTop);
  const originalY = await pageY();
  const startHeadingWire = async () => {
    const pos = await point(secondHeading);
    await page.mouse.move(pos.x, pos.y);
    await page.mouse.down();
    await page.mouse.move(pos.x + 2, pos.y + 1);
    assert.ok(await secondHeading.isVisible());
    await page.mouse.move(destination.x, destination.y, { steps: 12 });
    await page.locator('body.tdag-connecting .react-flow__connection').waitFor();
    assert.equal(await secondHeading.isVisible(), false);
    assert.equal(await pageY(), originalY);
  };
  await startHeadingWire();
  await esc();
  await page.mouse.up();
  await waitFor('body.tdag-connecting', 0);
  assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 0);
  await sharedTick.click();
  await startHeadingWire();
  await page.mouse.up();
  const waitForHeadingWire = () => page.waitForFunction(id => window.__store.getState().edges.some(edge =>
    edge.source === 'paper' && edge.sourceHandle === id && edge.data?.chapterHandle === id), secondId);
  await waitForHeadingWire();
  assert.equal(await pageY(), originalY);
  const savedAppearance = await page.evaluate(async () =>
    (await import('/src/lib/overview-ruler-style.ts')).getRulerAppearance());
  for (const style of ['number-line', 'number', 'dual-track', 'single-gradient', 'minimap', 'marginalia']) {
    await page.evaluate(async style => (await import('/src/lib/overview-ruler-style.ts')).setRulerAppearance({ style }), style);
    await card.locator('[data-ruler-style="' + style + '"]').waitFor();
    const mark = await sharedTick.evaluate(el => {
      const alias = el.closest('[data-overview-ruler]').querySelector('[data-ruler-alias]');
      const ink = el.querySelector('[data-ruler-stack]');
      const box = el.getBoundingClientRect();
      return { id: alias?.dataset.handleid, aligned: alias?.getBoundingClientRect().right === box.right,
        rows: ink?.dataset.rulerStack, shadow: ink && getComputedStyle(ink).boxShadow };
    });
    assert.equal(mark.id, secondId, style);
    assert.ok(mark.aligned && mark.rows === '2' && mark.shadow !== 'none', style);
    assert.equal(await page.evaluate(() => window.__store.getState().edges[0]?.sourceHandle), secondId);
    assert.equal(await pageY(), originalY);
  }
  await page.evaluate(async pref => (await import('/src/lib/overview-ruler-style.ts')).setRulerAppearance(pref), savedAppearance);
  await canvasUndo();
  await page.waitForFunction(() => window.__store.getState().edges.length === 0);
  assert.deepEqual(await sharedTick.boundingBox(), portBefore);
  await sharedTick.click();
  await secondHeading.click();
  await waitFor('[data-pdf-layer]', 0);
  assert.equal(await sharedTick.getAttribute('data-overview-ruler-mark'), secondId);
  console.log('PASS same-page row drag, cancel, exact section reference across six presets, undo and click');
  await ticks.nth(1).click();
  await page.waitForFunction(() => document.querySelector('[data-pdf-page][data-page="2"]')?.getBoundingClientRect().top < innerHeight * .7);
  if (!await q('[data-material-reader]').isVisible()) await clickNodeAction(card, '[data-open-export-reader]');
  await waitFor('[data-reader-tick]', 2);
  await q('[data-reader-tick]').click();
  await waitFor('[data-pdf-layer]', 2);
  assert.equal(await page.locator('[data-pdf-layer][data-cursor="draggable"]').count(), 0);
  await page.locator('[data-pdf-layer]').nth(1).click();
  await waitFor('[data-pdf-layer]', 0);
  console.log('PASS PDF originals, overview preview without jumping, same-page chapter picker, offline anchors and navigation');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId(null));
  await canvasRedo();
  await waitForHeadingWire();
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId,
    null, { timeout: 60000 });
  await tickCount(2);
  assert.equal((await saved()).sections.length, 3);
  await waitForHeadingWire();
  assert.equal(await card.locator('[data-ruler-alias]').getAttribute('data-handleid'), secondId);
  await page.evaluate(() => window.__rf.setViewport({ x: 12, y: 38, zoom: 1 }, { duration: 0 }));
  await open();
  await q('.st-scroll [data-page-canvas="1"][data-complete]').waitFor({ timeout: 30000 });
  assert.ok(await button('apply').isDisabled());
  await closePanel();
  console.log('PASS chapter ranges, stored original and the selected same-page wire after redo and reopening the canvas');

  const doc = new Document({ sections: [{ children: [
    new Paragraph({ text: 'Street observations', heading: HeadingLevel.HEADING_1 }), new Paragraph('Sunlight and shade.'),
    new Table({ rows: [new TableRow({ children: ['Left', 'Right'].map(text => new TableCell({ children: [new Paragraph(text)] })) })] }),
    new Paragraph({ text: 'Summary', heading: HeadingLevel.HEADING_2 }), new Paragraph('A six degree difference.'),
  ] }] });
  const content = (await Packer.toBuffer(doc)).toString('base64');
  await serveOfficeFixture(page, { pages: ['Street observations\nSunlight and shade.\nLeft             Right', 'Summary\nA six degree difference.'] });
  let available = false;
  const requests = [];
  await page.route('**/api/office/sessions', route => {
    const req = route.request();
    if (req.method() === 'POST' && req.postDataJSON().previewOnly) {
      const { mode, content: bytes } = req.postDataJSON();
      requests.push({ mode, same: bytes === content });
      if (!available) return route.abort();
    }
    return route.fallback();
  });
  await read({ id: 'office', name: 'Observation.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content, documentFrozen: true }, 2);
  assert.match(await items.first().innerText(), /Street observations/);
  // The background vault transfer can restart a failed projection. Let it settle
  // before intercepting exactly one coordinate lookup for the retry.
  await page.waitForFunction(() => window.__store.getState().nodes[0].data.attachments[0].contentInVault);
  await button('retry-preview').waitFor();
  await row('Sunlight and shade.').waitFor();
  // A readable PDF with no matching text must not publish misleading coordinates.
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (Array.isArray(message?.rows) && typeof message.body === 'string') {
        Worker.prototype.postMessage = post;
        return post.call(this, { ...message, rows: [] }, ...args);
      }
      return post.call(this, message, ...args);
    };
  });
  available = true;
  await button('retry-preview').click();
  await q('[data-structure-preview="unmapped"]').waitFor();
  // The status and the lazy reading pane can commit in separate frames.
  await row('Sunlight and shade.').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.st-scroll [data-page-canvas]').count(), 0);
  const projected = requests.length;
  // Hold just the coordinate worker. Original pages must be readable while matching,
  // and a chapter selected now must take effect when its physical bounds arrive.
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (Array.isArray(message?.rows) && typeof message.body === 'string') {
        window.__finishMapping = () => {
          Worker.prototype.postMessage = post;
          post.call(this, message, ...args);
        };
        return;
      }
      return post.call(this, message, ...args);
    };
  });
  await button('retry-preview').click();
  await q('.st-scroll [data-page-canvas="1"][data-complete]').waitFor();
  assert.equal(requests.length, projected, 'Coordinate retry reuses the saved preview');
  await q('[data-page-thumbnail="2"][data-complete]').waitFor();
  assert.equal(await page.locator('.st-scroll .st-text-row').count(), 0);
  await q('[data-structure-preview="mapping"]').waitFor();
  assert.ok(await button('add').isDisabled());
  await page.waitForFunction(() => !!window.__finishMapping);
  await waitFor('[data-page-thumbnail][data-complete]', 2);
  // Observe the actual thumbnail pixels separately from the chapter overlay.
  const watchStrip = await page.evaluateHandle(() => {
    const strip = () => Array.from(document.querySelectorAll('[data-page-thumbnail]'));
    const pages = strip();
    let copies = 0;
    for (const canvas of pages) {
      const ctx = canvas.getContext('2d'), draw = ctx.drawImage;
      ctx.drawImage = function (...args) { copies++; return draw.apply(this, args); };
    }
    return () => {
      const current = strip();
      for (const canvas of pages) delete canvas.getContext('2d').drawImage;
      return [current.length, pages.every((el, i) => el === current[i]), copies];
    };
  });
  await choose('Summary');
  await page.evaluate(() => window.__finishMapping());
  await q('.st-reader[data-located=true]').waitFor();
  await page.waitForFunction(() => document.querySelector('.st-scroll').scrollTop > 0);
  assert.match(await item('Summary').innerText(), /第\s*2\s*页/);
  await choose('Street observations');
  await page.waitForFunction(() => document.querySelector('.st-scroll').scrollTop < 1);
  // A repeated vault sweep must not disturb the mapped pages or the zoom controls.
  await page.evaluate(async () => (await import('/src/lib/attachment-vault-boot.ts')).migrateActiveCanvasToVault());
  await page.waitForFunction(() => window.__store.getState().nodes[0].data.attachments[0].contentInVault);
  const scaleControls = page.locator('.st-source-zoom button');
  await q('.st-read-tools').hover();
  for (let i = 0; i < 7; i++) await scaleControls.nth(2).click();
  assert.equal(await scaleControls.nth(1).innerText(), '170%');
  await q('.st-scroll [data-page-canvas="1"][data-complete]').waitFor();
  assert.deepEqual(await watchStrip.evaluate(read => read()), [2, true, 0], 'Mapping and zoom reuse completed thumbnails');
  await watchStrip.dispose();
  await scaleControls.nth(1).click();
  await q('.st-scroll [data-page-canvas="1"][data-complete]').waitFor();
  const originalScroll = await scroll();
  await map.hover({ position: { x: 10, y: (await map.boundingBox()).height * .57 } });
  await q('.st-peek [data-page-canvas="2"][data-complete]').waitFor();
  assert.equal(await scroll(), originalScroll);
  await choose('Summary');
  await page.waitForFunction(() => document.querySelector('.st-scroll').scrollTop > 0);
  await apply();
  const chapters = await saved();
  assert.equal(chapters.body, 'Street observations\nSunlight and shade.\nLeft\nRight\nSummary\nA six degree difference.\n');
  assert.equal(chapters.sections[1].start, chapters.body.indexOf('Summary'));
  assert.equal(chapters.lines, undefined);
  assert.equal(chapters.pageRatios, undefined);
  const opened = requests.length;
  await open();
  await q('.st-scroll [data-page-canvas="1"][data-complete]').waitFor();
  assert.ok(await button('apply').isDisabled());
  assert.ok(requests.length >= 2 && requests.every(r => r.mode === 'view' && r.same));
  assert.equal(requests.length, opened, 'Reopening the saved revision must not resend the document');
  assert.deepEqual(await saved(), chapters);
  assert.ok(!errors.length, errors.join('\n'));
  console.log('PASS DOCX projection and mapping retries, early pages, thumbnail reuse across zoom and unchanged offsets on reopen');
} catch (error) {
  console.error('Page errors', errors, (await page.locator('body').innerText()).slice(-550));
  throw error;
} finally {
  pendingReply?.();
  await close();
  await server?.close();
}
