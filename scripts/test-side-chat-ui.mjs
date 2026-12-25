// The real pointer gesture and a deterministic, isolated chat endpoint.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { alignOfficeCanvas, createOfficeDocumentFixture, readCommittedOfficeDocument, seedOfficeDocument } from './fixtures/office-document-fixture.mjs';

const output = 'local-tests/side-chat';
await mkdir(output, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? null : await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null } });
await server?.listen();
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1340, height: 820 }, locale: 'zh-CN', serviceWorkers: 'block' });
const errors = [], requests = [];
page.setDefaultTimeout(8000);
page.on('pageerror', e => { errors.push(e.message); console.error(e); });
page.on('console', message => {
  if (message.type() === 'error' && message.text().includes('same key')) errors.push(message.text());
});
await page.addInitScript(initNodePickerFixture);
const answer = '叶绿素吸收光能，植物再用这些能量把水和二氧化碳转化为糖。';
const catalog = { default: 'chat-a', models: [
  { id: 'chat-a', name: '通用模型', provider: 'Chat' },
  { id: 'chat-b', name: '轻量模型', provider: 'Chat' },
  { id: 'claude/agent/run', name: 'Agent', provider: '__agent__' },
] };
await page.route('**/api/**', async route => {
  const path = new URL(route.request().url()).pathname;
  if (path === '/api/models' || path === '/api/runtime-providers') return route.fulfill({ json: catalog });
  if (path !== '/api/stream') return route.fulfill({ json: {} });
  const data = route.request().postDataJSON();
  requests.push(data);
  if (data.messages.at(-1).content === 'stop') return;
  const frame = data.messages.at(-1).content === 'fail' ? { error: 'fixture error' } : { text: answer };
  return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n' });
});

const passage = '叶绿素吸收光能';
const entry = page.locator('[data-side-chat-entry="toolbar"]');
const hint = page.locator('[data-side-chat="pick"]');
const panel = page.locator('[data-side-chat="window"]');
const tabs = node => page.locator(`.react-flow__node[data-id="${node}"] [data-node-chats]`);
const threads = panel.locator('[data-chat-switch]');
const camera = async (x, y, zoom) => {
  await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), { x, y, zoom });
  await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const input = panel.locator('textarea[data-side-chat-input]');
const options = panel.locator('[data-side-chat-options]');
const settings = page.locator('[data-side-chat-settings]');
const press = key => page.keyboard.press(key);
const capture = name => page.screenshot({ path: output + '/' + name + '.png' });
const open = async () => {
  if (await entry.isVisible()) await entry.click();
  else {
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-side-chat-entry="menu"]').click();
  }
  await hint.waitFor();
};
const resume = async () => {
  await open();
  await hint.locator('[data-side-chat-resume]').click();
  await input.waitFor();
};
const selectText = async (root, text) => {
  await root.waitFor();
  const point = await root.evaluate((element, needle) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const offset = node.textContent.indexOf(needle);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + needle.length);
      const lines = [...range.getClientRects()];
      const { left, top, height } = lines[0];
      const { right, top: lastTop, height: lastHeight } = lines.at(-1);
      const y = top + height / 2;
      const hit = document.elementFromPoint(left + 1, y);
      return { left, right, y, endY: lastTop + lastHeight / 2, cursor: hit && getComputedStyle(hit).cursor, hit: hit?.outerHTML.slice(0, 140) };
    }
    throw new Error('Missing passage');
  }, text);
  assert.equal(point.cursor, 'text', JSON.stringify(point));
  await page.mouse.move(point.left + 1, point.y);
  await page.mouse.down();
  await page.mouse.move(point.right - 1, point.endY, { steps: 14 });
  await page.mouse.up();
  await input.waitFor();
  assert.equal(await panel.locator('blockquote').textContent(), text);
  assert.ok(await input.evaluate(el => el === document.activeElement));
};
const layout = async () => {
  const { x, y, width, height } = await panel.boundingBox();
  const size = page.viewportSize();
  assert.ok(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await panel.evaluate(el => {
    const button = el.querySelector('[data-side-chat-send]');
    if (!button) return true;
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), 'composer stays above canvas controls');
};

try {
  await page.goto(process.env.APP_URL || 'http://127.0.0.1:' + server.httpServer.address().port, { timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId, null, { timeout: 60000 });
  await page.evaluate(() => {
    const node = (id, x, question, response, stepKind) => ({
      id, type: 'thought', position: { x, y: 0 }, width: 430, height: 390,
      data: { question, stepKind, response, responses: response ? [response] : [], responseIndex: 0,
        isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 0, highlights: [], attachments: [] },
    });
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setSelectedModel('chat-a');
    window.__store.getState().setNodes([
      node('qa', 0, '植物是怎样获得能量的？', '在光合作用中，叶绿素吸收光能，驱动一系列化学反应。'),
      node('note', 720, '## 观察笔记\n\n蓝光与红光的吸收率较高。', '', 'markdown'),
    ]);
    window.__store.getState().setSelectedNodeId('note');
  });
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 142, zoom: 1 }, { duration: 0 }));
  const prose = page.locator('.react-flow__node[data-id="qa"] [data-highlight-turn="response"]');
  const marks = page.locator('.react-flow__node[data-id="qa"] [data-chat-mark]');
  await prose.waitFor();
  const context = () => page.evaluate(async () => {
    const { semanticSnapshot } = await window.__importLive('/src/lib/context-bundle.ts');
    const { nodes, edges } = window.__store.getState();
    return semanticSnapshot(nodes, edges);
  });
  const originalContext = await context();
  const initial = await entry.boundingBox();
  await open();
  await capture('picker');
  assert.deepEqual(await entry.boundingBox(), initial);
  await selectText(prose, passage);
  await layout();
  assert.equal(await page.evaluate(() => CSS.highlights.get('side-chat')?.size), 1);
  await marks.first().waitFor();
  assert.equal(await marks.first().getAttribute('aria-expanded'), 'true');
  const checkUnderline = () => marks.first().evaluate(button => {
    const range = [...CSS.highlights.get('side-chat')][0];
    const text = range.getBoundingClientRect(), mark = button.getBoundingClientRect();
    const x = (text.left + text.right) / 2;
    return Math.abs(text.left - mark.left) < 2 && Math.abs(text.right - mark.right) < 2
      && Math.abs(text.bottom - (mark.top + mark.bottom) / 2) < 4
      && !button.contains(document.elementFromPoint(x, text.top + text.height * .5))
      && button.contains(document.elementFromPoint(x, mark.top + mark.height * .5));
  });
  assert.ok(await checkUnderline());
  await capture('chat');
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'note');
  assert.equal(requests.length, 0);
  await input.fill('这是什么意思？');
  await press('Enter');
  assert.equal(await input.inputValue(), '这是什么意思？\n');
  await input.evaluate(el => {
    for (const key of ['Enter', 'Escape']) el.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, isComposing: true, bubbles: true }));
  });
  await options.click();
  await settings.waitFor();
  assert.equal(await settings.locator('[data-side-chat-model] option').count(), 3);
  await settings.locator('[data-side-chat-model]').selectOption('chat-b');
  await settings.locator('textarea').fill('用一句话解释。');
  await capture('settings');
  await press('Escape');
  await input.waitFor();
  assert.equal(await input.inputValue(), '这是什么意思？\n');
  assert.ok((await options.innerText()).includes('通用模型'));
  await options.click();
  assert.equal(await settings.locator('textarea').inputValue(), '用一句话解释。');
  await settings.locator('[data-editor-action="save"]').click();
  assert.equal(requests.length, 0);
  assert.equal(await page.evaluate(() => window.__ui.getState().selectedModel), 'chat-a');
  await input.press('Control+Enter');
  await panel.locator('[data-side-chat-answer]').waitFor();
  assert.equal(requests.length, 1);
  const first = requests[0];
  assert.equal(first.model, 'chat-b');
  assert.equal(first.explicitContextOnly, true);
  for (const key of ['webSearch', 'scholarSearch', 'mcpTools']) assert.equal(first[key], false);
  assert.ok(first.messages[0].content.includes('用一句话解释。'));
  assert.deepEqual(JSON.parse(first.messages[1].content), { passage, question: '这是什么意思？' });
  assert.equal(first.messages.length, 2);
  await capture('answer');
  const before = await panel.boundingBox();
  await panel.locator('header h3').hover();
  await page.mouse.down();
  await page.mouse.move(before.x + 275, before.y - 60, { steps: 8 });
  await page.mouse.up();
  const after = await panel.boundingBox();
  assert.ok(after.y < before.y - 45 && Math.abs(after.x - before.x) < 1);
  const qa = page.locator('.react-flow__node[data-id="qa"]');
  const tab = tabs('qa').first();
  const attached = async zoom => {
    const [nodeBox, mark, sheet] = await Promise.all([qa.boundingBox(), tab.boundingBox(), panel.boundingBox()]);
    assert.ok(mark.x >= nodeBox.x && mark.x + mark.width <= nodeBox.x + nodeBox.width);
    assert.ok(Math.abs(sheet.width - before.width * zoom) < 1, JSON.stringify(sheet));
    assert.ok(Math.abs(sheet.x - nodeBox.x - nodeBox.width - 16 * zoom) < 1);
    assert.ok(mark.y >= nodeBox.y && mark.y < nodeBox.y + nodeBox.height);
    const body = panel.locator('blockquote');
    const rendered = await body.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().height;
    });
    return rendered;
  };
  const naturalType = await attached(1);
  await camera(200, 170, 0.65);
  assert.equal(await marks.count(), 0, 'the summary has no full-text positions');
  assert.equal(await qa.evaluate(node => getComputedStyle(node).opacity), '1');
  assert.ok(Math.abs((await attached(0.65)) / naturalType - 0.65) < 0.08);
  await capture('zoom-out');
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('full'));
  await camera(200, 170, 0.65);
  assert.ok(await checkUnderline());
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('auto'));
  await camera(32, 76, 1.25);
  assert.ok(await checkUnderline());
  assert.ok(Math.abs((await attached(1.25)) / naturalType - 1) < 0.08);
  await capture('zoom-in');
  await camera(100, 142, 1);
  await attached(1);
  const oldBox = await panel.boundingBox();
  await camera(125, 160, 1);
  const panned = await panel.boundingBox();
  assert.equal(panned.x - oldBox.x, 25);
  assert.equal(panned.y - oldBox.y, 18);
  await camera(100, 142, 1);
  const moveOwner = async (x, y) => {
    await page.evaluate(({ x, y }) => {
      const store = window.__store.getState();
      store.setNodes(store.nodes.map(n => n.id === 'qa' ? { ...n, position: { x, y } } : n));
    }, { x, y });
    await page.waitForFunction(x => Math.abs(document.querySelector('[data-side-chat="window"]').getBoundingClientRect().left - x) < 1, 546 + x);
  };
  await moveOwner(45, 28);
  await attached(1);
  const moved = await panel.boundingBox();
  assert.equal(moved.x - oldBox.x, 45);
  assert.equal(moved.y - oldBox.y, 28);
  await moveOwner(0, 0);
  console.log('PASS node-relative dragging, pan, reading scale and overview tiers');
  await input.fill('能举个例子吗？');
  await panel.locator('[data-side-chat-send]').click();
  await panel.locator('[data-side-chat-answer]').nth(1).waitFor();
  assert.deepEqual(requests[1].messages.slice(2), [{ role: 'assistant', content: answer }, { role: 'user', content: '能举个例子吗？' }]);
  await input.fill('保留草稿');
  const outside = await page.evaluate(() => {
    const pane = document.querySelector('.react-flow__pane');
    for (let x = 200; x < innerWidth - 120; x += 100) {
      if (document.elementFromPoint(x, innerHeight - 60) === pane) return { x, y: innerHeight - 60 };
    }
  });
  assert.ok(outside);
  await page.mouse.click(outside.x, outside.y);
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => CSS.highlights.has('side-chat')), false);
  assert.equal(await marks.locator('[data-chat-line]').count(), 1);
  await capture('collapsed');
  await marks.first().click();
  assert.equal(await input.inputValue(), '保留草稿');
  assert.equal(await panel.locator('blockquote').textContent(), passage);
  await press('Escape');
  await tab.click();
  assert.equal(await input.inputValue(), '保留草稿');
  await input.fill('');
  await press('Escape');
  await resume();
  assert.equal(await input.inputValue(), '');
  assert.equal(await panel.locator('[data-side-chat-answer]').count(), 2);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2);
  assert.deepEqual(await context(), originalContext, 'side conversations do not enter downstream context');
  assert.ok(await page.evaluate(value => !JSON.stringify(localStorage).includes(value), answer));
  console.log('PASS selection, IME, explicit settings, isolated requests, follow-ups and drafts');

  await press('Escape');
  await open();
  await selectText(prose, '光合作用');
  await input.fill('另一条草稿');
  await press('Escape');
  assert.equal(await tabs('qa').count(), 1);
  assert.equal(await page.locator('[data-side-chat-anchor], [data-side-chat-tab]').count(), 0);
  await capture('node-action');
  await tab.click();
  assert.equal(await threads.locator('option').count(), 2);
  assert.equal(await input.inputValue(), '另一条草稿');
  await threads.selectOption({ index: 0 });
  assert.equal(await input.inputValue(), '');
  assert.equal(await panel.locator('[data-side-chat-answer]').count(), 2);
  await threads.selectOption({ index: 1 });
  assert.equal(await input.inputValue(), '另一条草稿');
  await press('Escape');
  const conversations = await page.evaluate(async () => {
    await (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites();
    return window.__store.getState().nodes.find(n => n.id === 'qa').data.sideChats;
  });
  assert.equal(conversations[0].turns.length, 2);
  assert.equal(conversations[0].passage, passage);
  assert.ok(!JSON.stringify(conversations).includes('另一条草稿'));
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf, null, { timeout: 60000 });
  await waitForInitialCamera(page);
  await camera(100, 142, 1);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'qa').data.sideChats), conversations);
  assert.equal(await marks.count(), 2);
  const positions = await marks.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().left));
  assert.ok(positions[0] + 16 < positions[1]);
  await marks.last().click();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('side-chat')][0].toString()), passage);
  await threads.selectOption({ index: 1 });
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('side-chat')][0].toString()), '光合作用');
  await threads.selectOption({ index: 0 });
  assert.equal(await panel.locator('[data-side-chat-answer]').count(), 2);
  assert.equal(await panel.locator('blockquote').textContent(), passage);
  assert.equal(requests.length, 2);
  await press('Escape');
  await page.evaluate(() => window.__store.getState().deleteNode('qa'));
  await tabs('qa').first().waitFor({ state: 'detached' });
  await page.evaluate(() => window.__store.getState().undo());
  await tab.waitFor({ state: 'visible' });
  assert.equal(await tabs('qa').count(), 1);
  // Restoring the second node starts the app's normal camera recenter.
  await waitForInitialCamera(page);
  await camera(100, 142, 1);
  await tab.click();
  assert.equal(await panel.locator('[data-side-chat-answer]').count(), 2);
  console.log('PASS multiple attached threads, isolated drafts and full reload with saved answers');

  await input.fill('fail');
  await input.press('Control+Enter');
  await panel.locator('[role="alert"]').waitFor();
  assert.equal(await input.inputValue(), 'fail');
  await input.fill('stop');
  await input.press('Control+Enter');
  await panel.locator('[data-side-chat-stop]').click();
  assert.equal(await input.inputValue(), 'stop');
  await entry.click();
  await panel.waitFor({ state: 'hidden' });
  await open();
  await page.locator('[data-chat-entry]').click();
  await page.locator('[data-canvas-chat]').waitFor();
  await hint.waitFor({ state: 'hidden' });
  assert.equal(await entry.getAttribute('aria-expanded'), 'false');
  await page.locator('[data-settings-entry]').click();
  await page.locator('[data-settings-section="sideChat"]').click();
  await settings.waitFor();
  assert.equal(await settings.locator('textarea').inputValue(), '用一句话解释。');
  await capture('workspace-settings');
  await settings.locator('[data-side-chat-history]').selectOption('0');
  await settings.locator('[data-editor-action="save"]').click();
  await press('Escape');

  await open();
  await selectText(page.locator('[data-id="note"] .material-preview'), '红光');
  assert.equal(await page.locator('[data-markdown-editor]').count(), 0);
  assert.equal(await input.inputValue(), '');
  await input.fill('为何？');
  await input.press('Control+Enter');
  await panel.locator('[data-side-chat-answer]').waitFor();
  await input.fill('再说一次');
  await input.press('Control+Enter');
  await panel.locator('[data-side-chat-answer]').nth(1).waitFor();
  assert.equal(requests.at(-1).messages.length, 2);
  await panel.getByRole('button', { name: '重新选文，开始新聊天' }).click();
  await hint.waitFor();
  await hint.locator('[data-side-chat-resume]').click();
  await input.waitFor();
  await page.setViewportSize({ width: 370, height: 560 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await panel.getByText('Side chat', { exact: true }).waitFor();
  await layout();
  await capture('narrow');
  await press('Escape');
  await resume();
  await options.click();
  await layout();
  await capture('narrow-settings');
  await press('Escape');
  const trash = panel.getByRole('button', { name: 'Delete this chat' });
  await trash.click();
  const confirmDelete = page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true });
  await confirmDelete.waitFor();
  assert.ok(await confirmDelete.evaluate(el => document.activeElement === el));
  await press('Escape');
  assert.equal(await tabs('note').count(), 1);
  await trash.click();
  await confirmDelete.click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await tabs('note').count(), 0);
  await page.evaluate(() => window.__store.getState().undo());
  await tabs('note').waitFor({ state: 'attached' });
  await page.evaluate(() => window.__store.getState().redo());
  await tabs('note').waitFor({ state: 'detached' });
  await open();
  assert.equal(await hint.locator('[data-side-chat-resume]').count(), 0);
  await press('Escape');
  assert.ok(await page.locator('[data-toolbar-more]').evaluate(el => document.activeElement === el));
  console.log('PASS stop, failure, workspace settings, Markdown, history limit, overflow and clear');

  const count = requests.length;
  await page.setViewportSize({ width: 1340, height: 820 });
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setPanelOpen(true, 'qa');
  });
  const detail = page.locator('[data-focus-panel]');
  await detail.locator('[data-highlighter-toggle]').click();
  await open();
  await selectText(detail.locator('[data-highlight-turn="question"]'), '能量');
  await detail.locator('[data-chat-mark][aria-expanded="true"]').waitFor();
  assert.ok(await detail.locator('[data-chat-mark][aria-expanded="true"]').isDisabled());
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.highlights.length), 0);
  await press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await detail.isVisible());
  await press('Escape');
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setPanelOpen(false);
    ui.setReaderMode('full');
    ui.setReaderNodeId('note');
  });
  const reader = page.locator('[data-material-reader]');
  await reader.locator('[data-side-chat-entry="reader"]').click();
  await hint.waitFor();
  await selectText(reader.locator('[data-reader-highlight-content]').first(), '蓝光');
  await reader.locator('[data-chat-mark][aria-expanded="true"]').waitFor();
  assert.equal(await page.locator('[data-reader-askbar], [data-reader-markdown-editor]').count(), 0);
  await press('Escape');
  assert.ok(await reader.isVisible());
  await reader.locator('[data-material-reader-close]').click();
  console.log('PASS focus panel, pen isolation, full reader, layered Escape');

  await page.evaluate(() => {
    const node = window.__store.getState().nodes.find(node => node.id === 'note');
    const data = { ...node.data, stepKind: 'link', linkTitle: 'Field notes',
      linkSnapshotHtml: '<html><body><p>Light powers photosynthesis.</p></body></html>' };
    window.__store.getState().setNodes([{ ...node, id: 'snapshot', data, position: { x: 0, y: 0 } }]);
  });
  await waitForInitialCamera(page);
  await page.evaluate(() => window.__rf.setViewport({ x: 130, y: 150, zoom: 1.3 }, { duration: 0 }));
  const frame = page.locator('iframe[data-html-material][data-html-loaded]').first();
  await frame.waitFor();
  await open();
  const coords = await frame.evaluate(el => {
    const doc = el.contentDocument;
    const r = doc.createRange();
    r.selectNodeContents(doc.querySelector('p'));
    const line = r.getBoundingClientRect(), box = el.getBoundingClientRect(), k = box.width / el.offsetWidth;
    return { x: box.left + (line.left + 1) * k, y: box.top + (line.top + 0.5 * line.height) * k, end: box.left + (line.right - 1) * k };
  });
  const mouse = await page.context().newCDPSession(page);
  const move = (type, x, buttons) => mouse.send('Input.dispatchMouseEvent', { type, x, y: coords.y, button: 'left', buttons, clickCount: 1 });
  await move('mouseMoved', coords.x, 0);
  await move('mousePressed', coords.x, 1);
  for (let i = 1; i <= 10; i++) await move('mouseMoved', coords.x + i * (coords.end - coords.x) / 10, 1);
  await move('mouseReleased', coords.end, 0);
  await input.waitFor();
  assert.equal(await panel.locator('blockquote').textContent(), 'Light powers photosynthesis.');
  assert.equal(await frame.evaluate(el => el.contentWindow.CSS.highlights.get('side-chat')?.size), 1);
  await layout();
  assert.equal(requests.length, count);
  console.log('PASS original HTML passage at 130% zoom, no automatic generation');
  await press('Escape');
  const pdf = await PDFDocument.create();
  pdf.addPage([440, 540]).drawText('The visible spectrum', { x: 24, y: 475, size: 16 });
  const bytes = await pdf.saveAsBase64();
  await page.evaluate(content => {
    const data = { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
      highlights: [], detailLevel: 'full', attachments: [{ id: 'pdf', name: 'Lab.pdf', type: 'application/pdf',
        content, size: content.length, numPages: 1, pdfAnnotations: [{ id: 'note', kind: 'highlight',
          page: 1, rects: [[.06, .095, .15, .029]], text: 'The visible', comment: 'Saved annotation' }] }] };
    window.__store.getState().setNodes([{ id: 'document', type: 'thought', position: { x: 0, y: 0 }, width: 500, height: 560, data }]);
    window.__rf.setViewport({ x: 130, y: 140, zoom: 1 }, { duration: 0 });
  }, bytes);
  const glyphs = page.locator('.tdag-textlayer span').first();
  await glyphs.waitFor({ timeout: 15000 });
  await open();
  await selectText(glyphs, 'visible');
  const pdfMark = page.locator('[data-id="document"] [data-chat-page]');
  await pdfMark.waitFor();
  await capture('pdf-mark');
  await press('Escape');
  await pdfMark.click();
  assert.equal(await panel.locator('blockquote').textContent(), 'visible');
  await press('Escape');
  await page.evaluate(() => {
    const store = window.__store.getState();
    const [node] = store.nodes;
    store.setNodes([node, { id: 'thread', type: 'thought', position: { x: 650, y: 40 }, width: 420,
      data: { question: 'What is light?', response: 'An answer', responses: ['An answer'], responseIndex: 0, tokenCount: 0,
        highlights: [], attachments: [], anchor: { page: 1, attId: 'pdf', rects: [[.09, .095, .16, .029]] } } }]);
    window.__ui.getState().setReaderNodeId('document');
  });
  const pageChat = reader.locator('[data-chat-page]');
  const pdfComment = reader.locator('[data-pdf-comment-pin="note"]');
  const pdfThread = reader.locator('[data-anchor-bubble="thread"]');
  for (const control of [pageChat, pdfComment, pdfThread]) {
    await control.waitFor();
    assert.ok(await control.evaluate(el => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }));
  }
  await capture('pdf-tools');
  const pdfScroll = reader.locator('[data-reader-body]');
  const oldY = (await pageChat.boundingBox()).y;
  await pdfScroll.evaluate(body => { body.scrollTop = 65; });
  await page.waitForFunction(oldY => {
    const mark = document.querySelector('[data-material-reader] [data-chat-page]');
    return mark && mark.getBoundingClientRect().y < oldY - 35;
  }, oldY);
  await pdfScroll.evaluate(body => { body.scrollTop = body.scrollHeight; });
  await pageChat.waitFor({ state: 'hidden' });
  await pdfScroll.evaluate(body => { body.scrollTop = 0; });
  await pageChat.waitFor();
  await reader.locator('[data-pdf-mode="highlight"]').click();
  await pageChat.waitFor({ state: 'hidden' });
  await reader.locator('[data-pdf-mode="read"]').click();
  await pageChat.click();
  assert.equal(await panel.locator('blockquote').textContent(), 'visible');
  assert.equal(await reader.locator('[data-pdf-comment-editor], [data-reader-rail]').count(), 0);
  await pdfScroll.evaluate(body => { body.scrollTop = body.scrollHeight; });
  await pageChat.waitFor({ state: 'hidden' });
  await panel.locator('[data-chat-locate]').click();
  await pageChat.waitFor();
  await press('Escape');
  await pdfComment.click();
  await reader.locator('[data-pdf-comment-editor]').waitFor();
  await press('Escape');
  await pdfThread.click();
  await reader.locator('[data-reader-rail]').waitFor();
  assert.equal(await panel.count(), 0);
  await reader.locator('[data-material-reader-close]').click();
  console.log('PASS original PDF chat, saved comment and canvas thread have separate targets');

  // Exercise the actual read-only DOCX host, with a deterministic conversion service.
  const docx = await createOfficeDocumentFixture('The visible spectrum');
  const revision = 'a'.repeat(64);
  const officeCalls = [];
  await page.route('**/api/office/sessions**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Headers': 'content-type,x-thoughtdag-office,authorization',
      'Access-Control-Allow-Methods': 'POST,GET,OPTIONS', 'Access-Control-Expose-Headers': 'x-document-revision' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith('/preview')) return route.fulfill({ headers: { ...headers, 'x-document-revision': revision },
      contentType: 'application/pdf', body: Buffer.from(bytes, 'base64') });
    const body = req.postDataJSON();
    officeCalls.push(body.mode);
    return route.fulfill({ headers, json: { id: 'chat-preview', clientToken: 'preview', apiUrl: '', config: {
      documentType: 'word', document: { key: 'chat', fileType: 'docx', title: body.name, url: '' },
      editorConfig: { mode: 'view' }, token: '' }, baseRevision: revision, draftRevision: revision, recoveredDraft: false } });
  });
  await seedOfficeDocument(page, docx);
  await waitForInitialCamera(page);
  await alignOfficeCanvas(page);
  const docxSource = page.locator('[data-office-preview] .tdag-textlayer span').first();
  await docxSource.waitFor({ timeout: 20000 });
  await open();
  await selectText(docxSource, 'visible');
  await press('Escape');
  const docxMark = page.locator('[data-id="office-node"] [data-chat-page]');
  await docxMark.waitFor();
  await capture('docx-mark');
  await docxMark.click();
  assert.equal(await panel.locator('blockquote').textContent(), 'visible');
  await press('Escape');
  assert.equal(await page.locator('[data-office-host] [data-chat-mark], [data-office-ready="true"]').count(), 0);
  assert.deepEqual(officeCalls, ['view']);
  assert.deepEqual(await readCommittedOfficeDocument(page), docx);
  assert.equal(requests.length, count);
  console.log('PASS DOCX reading projection reopens the question without starting an editor or changing the file');

  await page.evaluate(() => {
    const response = 'First example.\n\n[Second example.](https://example.org/)';
    const data = { question: 'Another example.', response, responses: [response], responseIndex: 0, detailLevel: 'full',
      tokenCount: 0, highlights: [], attachments: [], isCollapsed: false, isEditing: false, isLoading: false };
    window.__store.getState().setNodes([{ id: 'repeated', type: 'thought', position: { x: 0, y: 0 }, width: 460, data }]);
  });
  await waitForInitialCamera(page);
  await camera(125, 120, 1);
  const repeated = page.locator('[data-id="repeated"]');
  const line = repeated.locator('[data-highlight-turn="response"] p').last();
  await open();
  await selectText(line, 'example');
  await press('Escape');
  const repeatedMark = repeated.locator('[data-chat-mark]');
  assert.ok(await line.locator('a').evaluate(link => {
    const rect = link.getBoundingClientRect();
    return link.contains(document.elementFromPoint(rect.right - 12, rect.top + rect.height / 2));
  }), 'the chat underline leaves the linked words clickable');
  await repeatedMark.hover();
  await page.waitForFunction(() => [...CSS.highlights.get('side-chat') ?? []].some(range =>
    range.startContainer.textContent === 'Second example.'));
  await repeatedMark.focus();
  await press('Enter');
  await input.waitFor();
  await press('Escape');
  await page.mouse.move(65, 100);
  await page.evaluate(() => {
    const store = window.__store.getState();
    const node = store.nodes[0];
    store.setNodes([{ ...node, data: { ...node.data, response: 'First example.', responses: ['First example.'] } }]);
  });
  await repeatedMark.waitFor({ state: 'detached' });
  await tabs('repeated').click();
  assert.equal(await panel.locator('blockquote').textContent(), 'example');
  assert.equal(await page.evaluate(() => CSS.highlights.has('side-chat')), false);
  await press('Escape');
  console.log('PASS repeated text follows its original occurrence and a removed passage keeps only the saved chat');

  await page.evaluate(async () => {
    const data = { question: 'Question', response: 'Long passage '.repeat(35) + 'end', responses: [], responseIndex: 0,
      tokenCount: 0, highlights: [], attachments: [], isCollapsed: false, isEditing: false, isLoading: false };
    window.__store.getState().setNodes([{ id: 'long', type: 'thought', position: { x: 0, y: 0 }, width: 460, height: 790, data }]);
    window.__rf.setViewport({ x: 120, y: 85, zoom: 0.88 }, { duration: 0 });
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache({ default: null, models: [] });
  });
  await open();
  await selectText(page.locator('[data-id="long"] [data-highlight-turn="response"]'), 'Long passage '.repeat(35) + 'end');
  const wrapped = page.locator('[data-id="long"] [data-chat-mark]');
  assert.equal(await wrapped.count(), 1);
  assert.equal(await wrapped.locator('.side-chat-dots').count(), 1);
  assert.ok(await wrapped.locator('[data-chat-line]').count() > 2);
  await input.fill('unsent');
  assert.ok(await panel.locator('[data-side-chat-send]').isDisabled());
  assert.ok(await panel.locator('blockquote').evaluate(el => el.scrollHeight > el.clientHeight));
  await page.setViewportSize({ width: 304, height: 334 });
  await layout();
  await capture('no-model');
  await options.click();
  await settings.getByRole('button', { name: 'Manage connections' }).click();
  await page.locator('[data-settings-panel]').waitFor();
  assert.equal(await panel.count(), 0);
  await press('Escape');
  await resume();
  assert.equal(await input.inputValue(), 'unsent');
  assert.equal(requests.length, count);
  const original = await page.evaluate(async () => {
    const { createProject, switchProject, useProjects } = await window.__importLive('/src/store/projects.ts');
    const id = useProjects.getState().activeId;
    const other = await createProject('Other canvas');
    await switchProject(other);
    return id;
  });
  await panel.waitFor({ state: 'hidden' });
  await tabs('long').waitFor({ state: 'detached' });
  await page.evaluate(async id => (await window.__importLive('/src/store/projects.ts')).switchProject(id), original);
  await tabs('long').waitFor({ state: 'attached' });
  assert.equal(await panel.count(), 0);
  await page.setViewportSize({ width: 1340, height: 820 });
  await waitForInitialCamera(page);
  await camera(120, 85, 1);
  await tabs('long').click();
  assert.equal(await input.inputValue(), 'unsent');
  assert.deepEqual(errors, []);
  console.log('PASS long text, unavailable model, 304px window, canvas isolation');
} catch (error) {
  await capture('failure');
  throw error;
} finally {
  await browser.close();
  await server?.close();
}
