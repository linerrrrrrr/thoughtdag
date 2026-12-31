// A single reply on every node-backed chat surface, without a provider or user data.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { algebraDiagram, pixel as dot } from './fixtures/chat-media.mjs';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error' });
await server?.listen();
const origin = process.env.APP_URL || server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync) });
const page = await browser.newPage({ viewport: { width: 1710, height: 1050 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const dir = 'local-tests/chat-media';
await mkdir(dir, { recursive: true });
const issues = [];
const png = await page.evaluate(algebraDiagram);
const viewed = await page.evaluate(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 230;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffaf1';
  ctx.fillRect(0, 0, 480, 230);
  ctx.fillStyle = '#866438';
  ctx.font = 'bold 30px sans-serif';
  ctx.fillText('例题 01　解下列方程组', 30, 51);
  ctx.fillStyle = '#263249';
  ctx.font = 'italic 42px serif';
  ctx.fillText('x + y = 2', 150, 126);
  ctx.fillText('x − y = 0', 150, 189);
  return canvas.toDataURL();
});
const html = '<style>body{padding:10px;font:14px/1.6 sans-serif;color:#304064}p{color:teal;font-weight:bold;margin:0 0 4px}' +
  'img[alt]{border-radius:50%;vertical-align:middle;margin-right:8px;opacity:.65}</style><p>章节示意</p>' +
  '<img alt="内页示意图" width="12" height="12" src="' + dot + '">' +
  '<a href="https://blocked.invalid/visit">A　解多元一次方程组</a><img src="https://blocked.invalid/tracker" onerror="alert(1)">' +
  '<script>parent.document.body.innerHTML=""</script><iframe src="https://blocked.invalid/page"></iframe>';
const response = '## 第一部分 · 基础内容\n\n![章节示例](#tdag-figure-1)\n\n~~~html\n' + html + '\n~~~\n\n两条直线相交于 **(1, 1)**。';
const visualPath = 'D:/example/preview.html';
const marker = '\uE200visualize\uE202' + JSON.stringify({ path: visualPath, title: 'Preview' }) + '\uE201';
const visual = { generatedBy: ['codex/fixture'], response: marker, responses: [marker],
  codexVisuals: [[{ path: visualPath, html: '<html><body><p>已保存的预览</p></body></html>' }]] };
const root = page.locator('.react-flow__node[data-id="sample"]');
const panel = page.locator('[data-focus-panel]');
const reader = page.locator('[data-material-reader]');
const dialog = page.locator('[data-question-attachment-dialog]');
const patch = (data, id = 'sample') => page.evaluate(({ id, data }) => window.__store.setState(state => ({
  nodes: state.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...data } } : node),
})), { id, data });

async function checkAnswer(scope) {
  const image = scope.locator('img[alt="章节示例"]');
  await image.waitFor({ state: 'attached' });
  assert.ok(await image.evaluate(async el => { await el.decode(); return el.naturalWidth > 50; }));
  const frame = scope.locator('iframe[data-chat-html]');
  await frame.contentFrame().getByText('章节示意').waitFor();
  assert.equal(await frame.count(), 1);
  assert.equal(await frame.getAttribute('sandbox'), 'allow-same-origin');
  assert.equal(await frame.contentFrame().locator('script,iframe,[href],[onerror],img[src^="http"]').count(), 0);
  assert.equal(await frame.contentFrame().locator('p').evaluate(el => getComputedStyle(el).color), 'rgb(0, 128, 128)');
  assert.equal(await frame.contentFrame().locator('img[src]').evaluate(el => el.naturalWidth), 1);
  assert.equal(await scope.locator('img[alt="章节示例"]').count(), 1);
}

async function checkLiveFigure(image) {
  await image.waitFor();
  assert.ok(await image.evaluate(async el => {
    await el.decode();
    const box = el.getBoundingClientRect();
    const note = el.closest('[data-live-reasoning]').getBoundingClientRect();
    return box.top >= note.top - 1 && box.bottom <= note.bottom + 1 &&
      box.left >= note.left - 1 && box.right <= note.right + 1;
  }), 'The live summary must not clip its image');
  await image.click();
  await dialog.locator('img').waitFor();
  assert.equal(await dialog.locator('img').getAttribute('src'), viewed);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await image.isVisible());
}

async function checkHistory(scope) {
  const history = scope.locator('[data-activity-history]').first();
  if (await history.getAttribute('aria-expanded') !== 'true') await history.click();
  const image = scope.locator('[data-activity-images="view"] img');
  await image.waitFor();
  assert.equal(await image.getAttribute('src'), viewed);
  assert.equal(await scope.locator('img[alt="章节示例"]').getAttribute('src'), png);
  await image.evaluate(el => el.decode());
  await image.click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await scope.isVisible());
  assert.equal(await scope.locator('[data-activity-images="view"] img').count(), 1);
}

async function checkQuestion(surfaces, id = 'sample') {
  const question = '![提问图](' + dot + ')\n\n~~~html\n<b>目录样式</b>\n~~~\n\n按原编号';
  await patch({ question }, id);
  for (const surface of surfaces) {
    const bubble = surface.locator('.markdown-body').filter({ has: page.locator('img[alt="提问图"]') }).last();
    await bubble.locator('iframe[data-chat-html]').contentFrame().getByText('目录样式').waitFor();
    assert.equal(await bubble.locator('img[alt="提问图"]').getAttribute('src'), dot);
    assert.doesNotMatch(await bubble.innerText(), /base64|iVBOR/);
  }
  await patch({ question: await page.evaluate(() => window.sample.question) }, id);
}

async function checkPortableCopies() {
  const result = await page.evaluate(async ({ dot }) => {
    const { buildViewerLink, decodeViewerHash } = await window.__importLive('/src/lib/viewer.ts');
    const { canvasRecordPayload } = await window.__importLive('/src/lib/canvas-record.ts');
    const { nodesToMarkdown } = await window.__importLive('/src/lib/export.ts');
    const { renderNodeReadingHtml } = await window.__importLive('/src/lib/canvas-html-content.tsx');
    const { canvasHtmlAssets } = await window.__importLive('/src/lib/canvas-html-assets.ts');
    const native = { version: 1, threadId: 'test', capture: 'complete', items: [{ type: 'image', data: dot }] };
    const question = '![提问图](' + dot + ')';
    const node = { id: 'media', type: 'thought', position: { x: 10, y: 10 }, data: { ...window.sample,
      question, questions: [question],
      promptGuidance: [{ id: 'guide', target: { versionKey: 'v1' }, text: question, receivedAt: '2026-01-01',
        attachments: [{ id: 'guide-file', type: 'image/png', name: 'guide.png', size: 68, content: dot }] }],
      agentSession: { nativeHistory: native }, codexHistories: [native], reasonings: ['![核对图](#tdag-figure-1)'],
      responseMedia: [{ ...window.sample.responseMedia[0], reasoningFigures: [dot] }] } };
    const url = new URL(await buildViewerLink([node], []));
    const slim = await decodeViewerHash(url.hash);
    const index = canvasRecordPayload('fixture', { nodes: [node], edges: [], events: [] }).json;
    const markdown = nodesToMarkdown([node], 'Export');
    const copy = await renderNodeReadingHtml(node, canvasHtmlAssets(false));
    const view = document.createElement('template');
    view.innerHTML = copy;
    return {
      linkHasBytes: JSON.stringify(slim).includes('base64,'),
      indexHasBytes: index.includes('base64,'),
      exported: markdown.includes('![章节示例](' + node.data.responseMedia[0].figures[0] + ')') && !markdown.includes('#tdag-figure-'),
      figure: view.content.querySelector('img[alt="章节示例"]')?.getAttribute('src') === node.data.responseMedia[0].figures[0],
      thought: view.content.querySelector('img[alt="核对图"]')?.getAttribute('src') === dot,
      original: node.data.codexHistories[0].items[0].data === dot && node.data.question === question
        && node.data.promptGuidance[0].attachments[0].content === dot && node.data.response.includes('#tdag-figure-1'),
    };
  }, { dot });
  assert.deepEqual(result, { linkHasBytes: false, indexHasBytes: false, exported: true, figure: true, thought: true, original: true });
  console.log('PASS Markdown and HTML exports keep answer figures while lightweight links and search records omit image bytes');
}

try {
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => issues.push(error.message));
  // Native visualization guests deliberately have opaque origins. Install
  // the fixture only in the app, without probing guest storage or workers.
  await page.addInitScript({ content: `if (window === window.top) (${initNodePickerFixture})();` });
  await page.route('https://blocked.invalid/**', route => { issues.push(route.request().url()); return route.abort(); });
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], items: [], sessions: [] } }));
  await page.goto(origin, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId && !window.__projects.getState().switching);
  await page.evaluate(({ png, viewed, response }) => {
    window.__ui.setState({ tutorialOpen: false, releaseNotesOpen: false, panelWidth: 420 });
    const activity = [
      { id: 'instruction', kind: 'user', text: '按原编号', status: 'completed', startedAt: 0 },
      { id: 'view', kind: 'tool', title: 'view_image', sourceType: 'mcpToolCall', status: 'completed', startedAt: 1, images: [{ dataUrl: viewed }] },
      { id: 'message', kind: 'message', text: response, status: 'completed', startedAt: 2 },
    ];
    const base = { responseIndex: 0, tokenCount: 0, attachments: [], highlights: [], isLoading: false, isEditing: false,
      isCollapsed: false, detailLevel: 'full', roleMode: 'inherit' };
    window.sample = { ...base, question: '如何划分？\n\n按原编号', response, responses: [response],
      responseMedia: [{ figures: [png] }], agentActivities: [activity] };
    window.__store.getState().setNodes([
      { id: 'sample', type: 'thought', width: 560, height: 770, position: { x: 0, y: 0 }, data: window.sample },
      { id: 'owner', type: 'thought', width: 400, height: 520, position: { x: 0, y: 1200 },
        data: { ...base, question: '课本', response: '正文', responses: ['正文'] } },
    ]);
    window.__store.getState().setEdges([]);
    window.__store.getState().setSelectedNodeId('sample');
    window.__ui.getState().setPanelOpen(true, 'sample');
    window.__rf.setViewport({ x: 470, y: 108, zoom: 1 });
  }, { png, viewed, response });
  await checkAnswer(root);
  await checkAnswer(panel);
  await checkPortableCopies();
  await panel.locator('img[alt="章节示例"]').click();
  await dialog.locator('img').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  const embeddedFrame = panel.locator('iframe[data-chat-html]');
  const embeddedPicture = embeddedFrame.contentFrame().locator('img[alt="内页示意图"]');
  // CSS zoom on the app and the iframe have separate coordinate spaces.
  const point = await embeddedFrame.evaluate(frame => {
    const box = frame.getBoundingClientRect();
    const target = frame.contentDocument.querySelector('img[src]').getBoundingClientRect();
    return {
      x: box.left + (frame.clientLeft + target.left + target.width / 2) * box.width / frame.offsetWidth,
      y: box.top + (frame.clientTop + target.top + target.height / 2) * box.height / frame.offsetHeight,
    };
  });
  for (const action of [() => page.mouse.click(point.x, point.y), () => embeddedPicture.press('Enter'), () => embeddedPicture.press('Space')]) {
    await action();
    await dialog.locator('img').waitFor();
    assert.equal(await dialog.locator('img').getAttribute('src'), dot);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await embeddedPicture.isVisible());
  }
  assert.equal(await embeddedPicture.getAttribute('aria-haspopup'), 'dialog');
  console.log('PASS static HTML images open in the shared viewer by mouse or keyboard, and Escape preserves the conversation');
  await panel.locator('[data-chat-html-toggle]').focus();
  await page.keyboard.press('Enter');
  assert.ok((await panel.locator('[data-chat-html-block] pre').textContent()).includes('<script>'));
  await panel.locator('[data-chat-html-toggle]').press('Enter');
  await checkAnswer(panel);
  await page.screenshot({ path: dir + '/answer.png' });
  await panel.screenshot({ path: dir + '/detail.png' });
  console.log('PASS canvas and details render the same static HTML and image, with source, zoom and Escape');
  await checkQuestion([root, panel]);

  await patch({ isLoading: true, restreaming: true, agentActivity: [], reasoning: '确认图表\n\n![过程图](#tdag-figure-1)',
    agentTrace: [{ id: 'tool', name: 'read', query: 'notes', status: 'ok' }], liveResponseMedia: { reasoningFigures: [viewed] } });
  for (const surface of [root, panel]) {
    await checkLiveFigure(surface.locator('[data-live-reasoning] img[alt="过程图"]'));
    assert.equal(await surface.locator('img[alt="章节示例"]').count(), 0);
  }
  await patch({ isLoading: false, restreaming: false, agentActivity: null, agentTrace: null, reasoning: null, liveResponseMedia: null });
  await checkAnswer(panel);

  await page.evaluate(() => {
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setReaderMode('full');
    window.__ui.getState().setReaderNodeId('owner', { threadId: 'sample', conversationTurn: 'response' });
  });
  const rail = reader.locator('[data-reader-turn="sample"]');
  await checkAnswer(rail);
  await checkHistory(rail);
  assert.equal(await rail.getByText('按原编号', { exact: true }).count(), 1);
  await reader.screenshot({ path: dir + '/reader.png' });
  await checkQuestion([rail]);
  await patch(visual);
  await rail.locator('[data-codex-visual]').waitFor();
  assert.equal(await rail.locator('[data-chat-html]').count(), 0);
  await patch({ response, responses: [response], generatedBy: null, codexVisuals: null });
  await checkAnswer(rail);
  await reader.locator('[data-material-reader-close]').click();
  await reader.waitFor({ state: 'detached' });

  const sideId = await page.evaluate(async () => {
    const { createSide } = await window.__importLive('/src/lib/side-chat.ts');
    const { showSide } = await window.__importLive('/src/components/side-chat/side-chat-view.ts');
    const id = createSide('sample');
    if (!id) throw new Error('Expected a side turn');
    window.__store.setState(state => ({ nodes: state.nodes.map(n => n.id === id ?
      { ...n, data: { ...n.data, ...window.sample, sideChatMember: true } } : n) }));
    showSide('sample', id);
    return id;
  });
  const side = root.locator('[data-side-placement="left"]');
  await checkAnswer(side);
  await checkHistory(side);
  await page.evaluate(() => window.__rf.setViewport({ x: 570, y: 110, zoom: 1 }));
  await side.screenshot({ path: dir + '/side.png' });
  await side.locator('[data-activity-history]').first().click();
  await side.locator('iframe[data-chat-html]').scrollIntoViewIfNeeded();
  await side.screenshot({ path: dir + '/side-answer.png' });
  await checkQuestion([side], sideId);
  console.log('PASS sent questions use the same HTML and image rules on the canvas, in details, in the reader and in side chat');
  await patch(visual, sideId);
  await side.locator('[data-codex-visual]').waitFor();
  assert.equal(await side.locator('[data-chat-html]').count(), 0);
  await patch({ response, responses: [response], generatedBy: null }, sideId);
  await patch({ isLoading: true, restreaming: true, agentActivity: [], reasoning: '核对配图\n\n![](#tdag-figure-1)',
    liveResponseMedia: { reasoningFigures: [viewed] } }, sideId);
  await checkLiveFigure(side.locator('[data-live-reasoning] img'));
  assert.equal(await side.locator('img[alt="章节示例"], [data-activity-history]').count(), 0);
  const activity = await page.evaluate(() => window.sample.agentActivities[0]);
  await patch({ restreaming: false, agentActivity: activity, liveResponseMedia: { figures: [png] } }, sideId);
  await checkAnswer(side);
  await checkHistory(side);
  await patch({ isLoading: false, agentActivity: null, liveResponseMedia: null, responseIndex: 1,
    response: '另一个版本\n\n![缺失](#tdag-figure-1)', responses: [response, '另一个版本\n\n![缺失](#tdag-figure-1)'] }, sideId);
  await side.getByText(/另一个版本/).waitFor();
  assert.equal(await side.locator('img, iframe, [data-activity-history]').count(), 0);
  console.log('PASS reading rail and side chat display the correct activity once, including live images and version changes');

  await patch({ isLoading: true, agentActivity: [], response: '图示\n\n![内嵌](' + dot.slice(0, -8) });
  await root.getByText(/图示/).waitFor();
  assert.doesNotMatch(await root.innerText(), /base64|iVBOR/);
  const inline = '图示\n\n![内嵌](' + dot + ')\n\n<img alt="原图" src="' + dot + '">\n\n' +
    '![丢弃](data:image/svg+xml;base64,PHN2Zy8+)\n\n[文档](data:text/html,unsafe)';
  await patch({ response: inline });
  const embedded = root.locator('img[alt="内嵌"],img[alt="原图"]');
  await embedded.last().waitFor();
  assert.equal(await embedded.count(), 2);
  assert.equal(await root.locator('a[href^="data:"],img[src^="data:image/svg"]').count(), 0);
  await patch({ response: '<!doctype html><html><body>' + html });
  assert.equal(await root.locator('iframe[data-chat-html]').count(), 0);
  const document = '<!doctype html><html><body>' + html + '</body></html>';
  await patch({ response: document });
  const preview = root.locator('iframe[data-chat-html]');
  await preview.contentFrame().getByText('章节示意').waitFor();
  const mounted = await preview.elementHandle();
  await patch({ response: document + '\n\n**图注**\n\n![尾图](#tdag-figure-1)', liveResponseMedia: { figures: [dot] } });
  await root.locator('strong').getByText('图注').waitFor();
  await root.locator('img[alt="尾图"]').waitFor();
  assert.ok(await mounted.evaluate(el => el.isConnected), 'additional content must not reload the document');
  await patch({ response: '~~~htm\n<p>未完成</p>~~~' });
  await root.locator('[data-chat-html-block]').waitFor();
  assert.equal(await preview.count(), 0);
  await patch({ response: '~~~htm\n<p>已完成</p>\n~~~~' });
  await preview.contentFrame().getByText('已完成').waitFor();
  await patch({ isLoading: false, response: '~~~html\n<canvas></canvas><script>void 0</script>\n~~~' });
  await root.locator('pre').getByText(/canvas/).first().waitFor();
  assert.equal(await preview.count(), 0);
  assert.deepEqual(issues, []);
  console.log('PASS partial data does not spill into prose, inline raster Markdown/HTML works and unsafe URLs stay inert');
} catch (error) {
  await page.screenshot({ path: dir + '/failure.png' });
  console.error(issues);
  throw error;
} finally {
  await browser.close();
  await server?.close();
}
