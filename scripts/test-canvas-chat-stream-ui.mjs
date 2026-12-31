// Keep the upstream request open until each expected answer fragment is visible.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const primary = 'fixture-primary';
const backup = 'fixture-backup';
const catalog = { default: primary, models: [primary, backup].map(id => ({ id, name: id, provider: 'Fixture API' })) };
const requests = [];
const stream = createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
  const write = frame => res.write('data: ' + JSON.stringify(frame) + '\n\n');
  requests.push({ body, write, end: () => res.end('data: [DONE]\n\n') });
  if (requests.length === 1) {
    write({ error: 'First model is unavailable' });
    res.end();
  }
});

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ logLevel: 'error' });
let browser;
try {
  await Promise.all([vite.listen(), new Promise(resolve => stream.listen(0, '127.0.0.1', resolve))]);
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ viewport: { width: 1760, height: 1000 }, locale: 'zh-CN', serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(initNodePickerFixture);
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/stream') return route.continue({ url: `http://127.0.0.1:${stream.address().port}${path}` });
    if (path === '/api/models' || path === '/api/runtime-providers') return route.fulfill({ json: catalog });
    assert.notEqual(path, '/api/claude', 'Canvas question must use the streaming endpoint');
    return route.fulfill({ json: {} });
  });
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`, { timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching);
  const sourceNumber = await page.evaluate(model => {
    window.__ui.getState().setSelectedModel(model);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__store.getState().setNodes([{ id: 'source', type: 'thought', width: 360, height: 240, position: { x: 100, y: 150 }, data: {
      question: '问题材料', response: '材料内容', responses: ['材料内容'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 0, highlights: [], attachments: [],
    } }]);
    return window.__store.getState().nodes.find(node => node.id === 'source').data.nodeNumber;
  }, primary);

  const open = async () => {
    const entry = page.locator('[data-chat-entry]');
    await entry.waitFor({ state: 'attached' });
    if (await entry.isVisible()) await entry.click();
    else {
      await page.locator('[data-toolbar-more]').click();
      await page.locator('[data-menu-chat]').click();
    }
  };
  const panel = page.locator('[data-canvas-chat]');
  const send = async question => {
    await panel.locator('[data-chat-input]').fill(question);
    await panel.locator('[data-chat-send]').click();
  };
  const activeAnswer = panel.locator('[data-chat-turn="assistant"][aria-busy="true"]');
  const savedTurns = () => page.evaluate(async () => {
    const { appSettings } = await import('/src/lib/disk-storage.ts');
    return JSON.parse(appSettings.getItem('thoughtdag.canvasChat.' + window.__projects.getState().activeId));
  });
  const nextRequest = async index => {
    await page.waitForFunction(() => document.querySelector('[data-chat-turn="assistant"][aria-busy="true"]'));
    const deadline = Date.now() + 5000;
    while (!requests[index] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(requests[index], 'Expected another streaming request');
    return requests[index];
  };

  await open();
  const question = '画布里的 **材料** 说明了什么？\n保留 `01`';
  await send(question);
  const answer = await nextRequest(1);
  assert.equal(await panel.locator('[data-chat-turn="user"] strong').innerText(), '材料');
  assert.equal(await panel.locator('[data-chat-turn="user"] code').innerText(), '01');
  assert.equal((await savedTurns())[0].text, question);
  assert.deepEqual(requests.map(request => request.body.model), [primary, backup]);
  assert.equal(answer.body.webSearch, false);
  assert.equal(answer.body.scholarSearch, false);
  assert.equal(answer.body.mcpTools, false);
  const opening = '## 材料\n\n第一段文字 [[#';
  answer.write({ text: opening });
  await activeAnswer.getByText('第一段文字 [[#', { exact: true }).waitFor();
  assert.equal(await panel.locator('[data-chat-drop]').count(), 0);
  assert.deepEqual((await savedTurns()).map(turn => turn.role), ['user']);

  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  const ending = `${sourceNumber}]]。第二段文字\n\n- 第一项\n- 第二项`;
  answer.write({ text: ending });
  await open();
  await activeAnswer.locator('mark[data-node-cite="source"]').waitFor();
  await activeAnswer.getByText(/第二段文字/).waitFor();
  answer.write({ model: 'resolved/actual-model' });
  answer.end();
  await panel.locator('[data-chat-drop]').waitFor();
  const saved = (await savedTurns()).at(-1);
  assert.equal(saved.text, opening + ending);
  assert.equal(saved.model, 'resolved/actual-model');
  assert.deepEqual(saved.cites, ['source']);
  assert.deepEqual(saved.aliases, { [`#${sourceNumber}`]: 'source' });
  const insets = await panel.locator('[data-chat-answer]').evaluate(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    const heading = el.querySelector('h2'), first = el.querySelector('li'), last = el.querySelector('li:last-child');
    return {
      top: (heading.getBoundingClientRect().top - rect.top) / el.currentCSSZoom - parseFloat(style.paddingTop),
      bottom: (rect.bottom - last.getBoundingClientRect().bottom) / el.currentCSSZoom - parseFloat(style.paddingBottom),
      inner: last.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
    };
  });
  assert.ok(Math.abs(insets.top) < 1 && Math.abs(insets.bottom) < 1 && insets.inner > 0,
    'The bubble supplies both outer insets while list items keep their spacing ' + JSON.stringify(insets));
  console.log('PASS canvas chat renders each delta before the response ends, including across panel close and reopen');

  await send('请继续说明。');
  const incomplete = await nextRequest(2);
  incomplete.write({ text: '已经收到的正文' });
  await activeAnswer.getByText('已经收到的正文', { exact: true }).waitFor();
  incomplete.write({ error: 'Gateway disconnected' });
  incomplete.end();
  const last = panel.locator('[data-chat-turn="assistant"]').last();
  await last.getByText(/Gateway disconnected/).waitFor();
  assert.equal(await last.locator('[data-chat-answer]').textContent(), '已经收到的正文');
  assert.equal(await last.locator('[data-chat-drop]').count(), 0);
  assert.equal((await savedTurns()).at(-1).text, '已经收到的正文');
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
  console.log('PASS a failed stream keeps the visible answer and does not splice in another model');

  // A previously visible turn has been put back into a side chat.
  await page.evaluate(() => {
    const source = window.__store.getState().nodes.find(n => n.id === 'source');
    const owner = { ...source, id: 'owner', data: { ...source.data, nodeNumber: undefined } };
    const turn = { ...source, hidden: true, data: { ...source.data, sideChatMember: true, question: 'Private follow-up' } };
    const root = { id: 'side', source: owner.id, target: turn.id, hidden: true, data: { sideDock: 'root', sidePlain: true } };
    window.__store.setState({ nodes: [owner, turn], edges: [root] });
  });
  await panel.locator('mark[data-node-cite="source"]').waitFor({ state: 'detached' });
  await panel.locator('[data-chat-drop]').click();
  const result = await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return { answer: nodes.at(-1).data.response, count: nodes.length, edges: edges.map(e => e.id) };
  });
  assert.equal(result.count, 3);
  assert.doesNotMatch(result.answer, /Private follow-up|data-node-cite="source"/);
  assert.deepEqual(result.edges, ['side']);
  assert.equal(requests.length, 3);
  assert.deepEqual(errors, []);
  console.log('PASS dropping saved answers cannot expose or reconnect a docked side turn');

  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const [diagram, jpeg, webp] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 80;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f4f6fb';
    ctx.fillRect(0, 0, 240, 80);
    ctx.fillStyle = '#403486';
    ctx.font = '22px sans-serif';
    ctx.fillText('240 × 80', 72, 48);
    return ['png', 'jpeg', 'webp'].map(format => canvas.toDataURL('image/' + format));
  });
  const figures = [png, jpeg, gif, webp];
  const preview = async (button, url, key) => {
    const thumb = button.locator('img');
    await thumb.waitFor();
    assert.equal(await thumb.getAttribute('src'), url);
    await thumb.evaluate(el => el.decode());
    if (key) await button.press(key);
    else await thumb.click();
    const dialog = page.locator('[data-question-attachment-dialog]');
    const original = dialog.locator('img[data-attachment-original]');
    await original.waitFor();
    assert.equal(await original.getAttribute('src'), url);
    await original.evaluate(el => el.decode());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await button.isVisible(), 'Escape closes only the image viewer');
  };
  await send('请给出图和预览。');
  const media = await nextRequest(3);
  media.write({ reasoning: '分析样本 **尺寸**', reasoningImage: diagram });
  await preview(activeAnswer.locator('[data-live-reasoning] button[aria-haspopup="dialog"]'), diagram);
  media.write({ text: '图前\n\n' });
  media.write({ image: png });
  const image = activeAnswer.locator('[data-chat-answer] img');
  await image.waitFor({ timeout: 5000 });
  assert.equal(await image.evaluate(async el => { await el.decode(); return el.naturalWidth; }), 1);
  const toggle = activeAnswer.locator('[data-reasoning-toggle]');
  await toggle.click();
  await preview(activeAnswer.locator('[data-reasoning-body] button[aria-haspopup="dialog"]'), diagram, 'Enter');
  await toggle.click();
  for (const image of figures.slice(1)) media.write({ image });
  const buttons = activeAnswer.locator('[data-chat-answer] button[aria-haspopup="dialog"]');
  for (const [i, format] of ['png', 'jpeg', 'gif', 'webp'].entries()) {
    assert.ok(figures[i].startsWith('data:image/' + format + ';base64,'));
    await preview(buttons.nth(i), figures[i], i % 2 ? 'Space' : 'Enter');
  }
  assert.equal(await image.count(), 4);
  console.log('PASS live reasoning and the reply open distinct originals, including keyboard zoom for PNG, JPEG, GIF and WebP');
  media.write({ text: '图后\n\n~~~html\n<style>p { color: teal }</style><p>预览内容</p><script>parent.postMessage("unsafe", "*")</script>\n~~~\n' });
  const frame = activeAnswer.locator('iframe[data-chat-html]');
  await frame.contentFrame().getByText('预览内容').waitFor({ timeout: 5000 });
  assert.equal(await frame.contentFrame().locator('script').count(), 0);
  const mounted = await frame.elementHandle();
  media.write({ text: '\n再补一段文字' });
  await activeAnswer.getByText(/再补一段文字/).waitFor();
  assert.ok(await mounted.evaluate(el => el.isConnected), 'an unrelated delta must not remount the preview');
  media.end();
  await activeAnswer.waitFor({ state: 'detached' });
  await last.locator('[data-reasoning-toggle]').click();
  await last.locator('[data-reasoning-body] strong').getByText('尺寸').waitFor();
  const mediaRecord = (await savedTurns()).at(-1);
  assert.ok(mediaRecord.mediaId);
  assert.doesNotMatch(JSON.stringify(mediaRecord), /base64|分析样本/);
  const savedMedia = await page.evaluate(async () => {
    const { loadCanvasChat } = await window.__importLive('/src/lib/canvas-chat-history.ts');
    return (await loadCanvasChat(window.__projects.getState().activeId)).at(-1);
  });
  assert.deepEqual(savedMedia.reasoningFigures, [diagram]);
  assert.deepEqual(savedMedia.figures, figures);
  assert.ok(!savedMedia.text.includes('base64'));
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  await open();
  const restored = last.locator('[data-chat-answer] img');
  await restored.nth(3).waitFor();
  assert.deepEqual(await restored.evaluateAll(images => images.map(el => el.src)), figures);
  await last.locator('iframe[data-chat-html]').contentFrame().getByText('预览内容').waitFor();
  await send('继续');
  const onlyImage = await nextRequest(4);
  assert.doesNotMatch(JSON.stringify(onlyImage.body), /base64|分析样本/);
  onlyImage.write({ image: png });
  onlyImage.end();
  await activeAnswer.waitFor({ state: 'detached' });
  await last.locator('[data-chat-drop]').waitFor();
  assert.equal(requests.length, 5, 'an image-only answer is successful');
  const beforeReload = (await savedTurns()).at(-1);
  assert.ok(beforeReload.mediaId && beforeReload.mediaId !== mediaRecord.mediaId);
  await last.locator('img').waitFor();
  await page.reload({ timeout: 90000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
    window.__projects?.getState().activeId && !window.__projects.getState().switching);
  assert.equal(await page.evaluate(() => window.__projects.getState().activeId), beforeReload.project);
  assert.deepEqual((await savedTurns()).at(-1), beforeReload);
  assert.equal(await page.evaluate(async () => {
    const { loadCanvasChat } = await window.__importLive('/src/lib/canvas-chat-history.ts');
    return (await loadCanvasChat(window.__projects.getState().activeId)).at(-1)?.figures?.[0];
  }), png);
  await page.evaluate(() => window.__ui.getState().setReleaseNotesOpen(false));
  await open();
  await panel.waitFor();
  await last.waitFor();
  await last.locator('img').waitFor();
  assert.equal(await last.locator('img').evaluate(async el => { await el.decode(); return el.naturalWidth; }), 1);
  await last.locator('[data-chat-drop]').click();
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.at(-1).data.responseMedia[0].figures[0]), png);
  await panel.locator('[data-chat-clear]').click();
  await page.waitForFunction(async () => {
    const { keys } = await window.__importLive('/src/lib/disk-storage.ts');
    return !(await keys()).some(key => String(key).startsWith('canvas-chat-media:'));
  });
  assert.equal(await savedTurns(), null);
  assert.deepEqual(errors, []);
  console.log('PASS canvas chat preserves streamed images, static HTML and model reasoning without sending media back');

  const storage = await page.evaluate(async png => {
    const { CANVAS_CHAT_LIMIT, appendCanvasTurn, loadCanvasChat } = await window.__importLive('/src/lib/canvas-chat-history.ts');
    const { appSettings, keys, del } = await window.__importLive('/src/lib/disk-storage.ts');
    const { createProject, deleteProject } = await window.__importLive('/src/store/projects.ts');
    const project = await createProject('Media lifecycle fixture');
    const key = 'thoughtdag.canvasChat.' + project;
    const count = async () => (await keys()).filter(key => String(key).startsWith('canvas-chat-media:')).length;
    const user = { id: 'legacy', role: 'user', text: '旧消息', at: new Date().toISOString() };
    const answer = { ...user, id: 'photo', role: 'assistant', project, text: '![图](' + png + ')' };
    appSettings.setItem(key, JSON.stringify([user]));
    await appendCanvasTurn(project, answer, user.id);
    const original = await loadCanvasChat(project);
    const slim = !appSettings.getItem(key).includes('base64');
    const storedId = JSON.parse(appSettings.getItem(key)).at(-1).mediaId;
    await del('canvas-chat-media:' + storedId);
    let warned = 0;
    const readable = await loadCanvasChat(project, () => warned++);
    const recovered = readable.length === 2 && readable[0].text === user.text && warned === 1;
    // A pasted HTML question can carry a large embedded picture. A fast
    // reply must still find its question while the original is being saved.
    const question = { ...user, id: 'pasted', text: '<p>看这张图</p><img src="' + png + '">' };
    const fast = { ...answer, id: 'fast', text: '已读' };
    await Promise.all([appendCanvasTurn(project, question), appendCanvasTurn(project, fast, question.id)]);
    const pasted = (await loadCanvasChat(project)).slice(-2);
    const { buildCanvasChat } = await window.__importLive('/src/lib/canvas-chat.ts');
    const followUp = buildCanvasChat([], [], null, '继续', pasted, 'zh').messages;
    const pastedOk = pasted[0].text === question.text && pasted[1].id === fast.id
      && !appSettings.getItem(key).includes('base64') && followUp.at(-3).content.includes('看这张图')
      && !JSON.stringify(followUp).includes('base64');
    await appendCanvasTurn(project, { ...answer, id: 'next' }, user.id);
    for (let i = 0; i < CANVAS_CHAT_LIMIT; i++) await appendCanvasTurn(project, { ...user, id: String(i) });
    const trimmed = (await loadCanvasChat(project)).length;
    const evicted = await count();
    await appendCanvasTurn(project, { ...answer, figures: [png] }, String(CANVAS_CHAT_LIMIT - 1));
    const saved = await count();
    await deleteProject(project);
    await appendCanvasTurn(project, { ...answer, id: 'late' }, String(CANVAS_CHAT_LIMIT - 1));
    return { original: original[0].id === user.id && original[1].text === answer.text, slim, recovered, pastedOk,
      trimmed, evicted, saved, remaining: await count(), deleted: appSettings.getItem(key) === null };
  }, png);
  assert.deepEqual(storage, { original: true, slim: true, recovered: true, pastedOk: true, trimmed: 40, evicted: 0, saved: 1, remaining: 0, deleted: true });
  assert.deepEqual(errors, []);
  console.log('PASS pasted questions, instant replies, legacy chat, bounded media retention, canvas deletion and late replies');
} finally {
  await browser?.close();
  stream.closeAllConnections();
  await Promise.all([vite.close(), new Promise(resolve => stream.close(resolve))]);
}
