// Exercise the real canvas, editor and project storage in a fresh browser profile.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import { setInitialCamera, waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { assertActionGroup, assertControlLayout } from './fixtures/control-layout.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const model = 'fixture/chat';
const agent = 'codex/codex/shade';
const catalog = { default: model, models: [
  { id: model, name: 'Local fixture', provider: 'fixture', vision: false },
  { id: agent, name: 'Agent · shade', provider: '__agent__', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
] };
const quote = '树荫下的路面温度低了 6 °C';
const reply = '这里测量的是地表温度。空气温度需要用另一组数据判断。';
const formattedReply = '## 测量对象\n\n' + reply + '\n\n| 位置 | 温度 |\n|---|---|\n| 树荫 | **28 °C** |';
async function checkReply(body) {
  assert.equal(await body.locator('h2').innerText(), '测量对象');
  assert.equal(await body.locator('table td strong').innerText(), '28 °C');
}
const calls = [], errors = [];
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-side-chat',
  server: { hmr: false, watch: null } });
let browser, page;
const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf &&
  window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 90000 });
const snapshot = async name => {
  if (process.env.SIDE_CHAT_QA) await page.screenshot({ path: process.env.SIDE_CHAT_QA + '/' + name + '.png' });
};
async function checkComposer(surface, label, disabled) {
  const bar = surface.locator('.question-composer-bar');
  const model = bar.locator('[data-model-picker-trigger]');
  const send = bar.locator('[data-ask-submit]');
  const agent = bar.locator('[data-node-execution-option="codex"]');
  await page.mouse.move(0, 0);
  assert.equal(await send.isDisabled(), disabled, label);
  await assertActionGroup(bar, label, { count: 6, sameRow: true });
  const painted = (a, b) => visualGap(a, b, { axis: 'x', scale: 1, minChannelDelta: 5 });
  assertVisualGap(label + ' model to Send', await painted(model, send), 8, 1);
  // The selected mode has a fill. The idle mode and tool buttons paint only icons.
  if (await agent.getAttribute('aria-pressed') === 'true') {
    assertVisualGap(label + ' Agent to model', await painted(agent, model), 8, 1);
  } else {
    assertVisualGap(label + ' idle Agent icon to model', await painted(agent.locator('svg').first(), model), 17, 2);
  }
  const tools = await painted(bar.locator('.question-composer-more svg'), bar.locator('button[aria-haspopup="dialog"] svg'));
  assertVisualGap(label + ' attachment and settings icons', tools, 23, 2);
}

async function checkLiveTimeline(card) {
  await card.locator('[data-flow-resume]').click();
  const dock = card.locator('[data-side-placement="left"]');
  const composer = dock.locator('[data-side-composer]');
  const input = composer.locator('textarea');
  const id = await composer.getAttribute('data-side-composer');
  const timeline = dock.locator('.activity-timeline');
  const scroll = timeline.locator('.activity-scroll');
  const follow = timeline.locator('.activity-follow');
  const stop = dock.locator('.side-chat-stop');
  const events = Array.from({ length: 28 }, (_, i) => ({
    id: 'task-' + i, kind: 'reasoning', status: 'completed', startedAt: i + 1,
    text: '对照第 ' + (i + 1) + ' 组记录，检查测量时间和温度。',
  }));
  const update = fields => page.evaluate(({ id, fields }) => window.__store.setState(state => ({
    nodes: state.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...fields } } : n),
  })), { id, fields });
  const resize = async height => {
    await card.evaluate((el, height) => {
      const state = window.__store.getState();
      state.setNodes(state.nodes.map(n => n.id === el.dataset.id ? { ...n, height } : n));
    }, height);
    await page.waitForFunction(h => document.querySelector('[data-side-placement="left"]').offsetHeight === h, height);
  };
  const aligned = async () => {
    await page.waitForFunction(el => {
      const log = el.closest('.branch-log');
      const list = el.querySelector('.activity-scroll');
      const atEnd = region => Math.abs(region.scrollHeight - region.clientHeight - region.scrollTop) < 2;
      return list.clientHeight > 0 && atEnd(log) && atEnd(list);
    }, await timeline.elementHandle());
    const [end, box] = await Promise.all([timeline.boundingBox(), composer.boundingBox()]);
    const scale = end.height / await timeline.evaluate(el => el.offsetHeight);
    assert.ok(Math.abs(box.y - end.y - end.height - 12 * scale) < 2, 'Activity ends just above the composer');
  };
  await setInitialCamera(page, { x: 520, y: 76, zoom: .8 });
  await resize(985);
  const question = '请分别比较两条步道的温度，区分路面和气温。将上午和下午分开，记录每个时段的最高温和最低温。';
  await update({ isLoading: true, question, agentActivity: events.slice(0, 1) });
  await scroll.waitFor();
  assert.equal(await scroll.locator('.activity-status').count(), 0, 'The dock has no trailing status column');
  const heading = scroll.locator('.activity-item-heading');
  const arrow = heading.locator('[data-disclosure-indicator]');
  const opacity = () => arrow.evaluate(el => getComputedStyle(el).opacity);
  await page.mouse.move(10, 10);
  assert.equal(await opacity(), '0');
  const idle = await heading.boundingBox();
  await heading.hover();
  assert.equal(await opacity(), '1');
  assert.deepEqual(await heading.boundingBox(), idle, 'Showing the arrow preserves the hit area');
  assertVisualGap('Activity title to hover arrow', await visualGap(heading.locator('.activity-item-title'), arrow,
    { axis: 'x', scale: .8, minChannelDelta: 5 }), 8, 2);
  await page.mouse.move(10, 10);
  assert.equal(await opacity(), '0');
  assert.ok(await scroll.evaluate(el => el.scrollHeight === el.clientHeight && el.clientHeight < 200),
    'One event keeps its natural height');
  await update({ agentActivity: events.slice(0, -1) });
  await dock.locator('[data-activity-id="task-26"]').waitFor();
  await aligned();
  const full = await timeline.boundingBox();
  assert.ok(await scroll.evaluate(el => el.clientHeight > 340), 'A tall dock can show more than the compact timeline');
  await scroll.hover();
  await page.mouse.wheel(0, -280);
  await follow.waitFor();
  await page.mouse.move(10, 10);
  assertVisualGap('Activity follow fill to composer edge', await visualGap(follow, composer, { scale: .8, minChannelDelta: 5 }), 12, 2);
  const paused = await scroll.evaluate(el => el.scrollTop);
  await update({ agentActivity: events });
  await dock.locator('[data-activity-id="task-27"]').waitFor();
  await snapshot('activity-paused');
  assert.deepEqual(await timeline.boundingBox(), full, 'The follow button shares the timeline height');
  assert.equal(await scroll.evaluate(el => el.scrollTop), paused, 'New events preserve the paused reading position');
  await follow.click();
  await follow.waitFor({ state: 'detached' });
  await aligned();
  const draft = '继续核对下午的数据。\n补上测量时间。\n各组分开。';
  await input.fill(draft);
  await aligned();
  assert.ok((await timeline.boundingBox()).height < full.height - 20, 'Writing grows upward into the activity area');
  const size = composer.locator('[data-side-composer-size]');
  const long = (draft + '\n').repeat(10);
  await input.fill(long);
  await aligned();
  const normal = await input.evaluate(el => {
    el.setSelectionRange(8, 17);
    return el.clientHeight;
  });
  assert.ok(await input.evaluate(el => el.scrollHeight > el.clientHeight), 'Long messages scroll inside the input');
  await size.click();
  assert.ok(await input.evaluate((el, height) => el.clientHeight > height * 2 &&
    el.selectionStart === 8 && el.selectionEnd === 17 && document.activeElement === el, normal),
  'Expanding preserves the selection and focus');
  await snapshot('activity-expanded');
  await input.press('Escape');
  assert.equal(await size.getAttribute('aria-expanded'), 'false');
  assert.equal(await input.evaluate(el => el.clientHeight), normal);
  assert.equal(await input.inputValue(), long);
  await input.fill('');
  await aligned();
  assert.deepEqual(await timeline.boundingBox(), full, 'Clearing text restores the full activity height');
  await resize(540);
  await setInitialCamera(page, { x: 600, y: 90, zoom: 1 });
  await aligned();
  await update({ question: question.repeat(8) });
  await resize(240);
  await aligned();
  await snapshot('activity-short');
  await assertControlLayout(dock, 'Short running dock', { selector: '.side-chat-stop, [data-ask-submit], textarea' });
  await input.fill('等这一轮答完再问');
  await update({ isLoading: false, response: reply, responses: [reply], responseIndex: 0, agentActivity: undefined });
  await stop.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), '等这一轮答完再问', 'Completion preserves unsent text');
  console.log('PASS dock activity fits the remaining height across follow, resize and long questions');
}

async function select(locator, text) {
  const r = await locator.evaluate((el, text) => {
    // A complete line of syntax-highlighted code can span multiple tokens.
    if (el.textContent === text) {
      const line = document.createRange();
      line.selectNodeContents(el);
      const box = line.getBoundingClientRect();
      return { x: box.left, right: box.right, y: (box.top + box.bottom) / 2 };
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode, i = node.data.indexOf(text);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + text.length);
      const box = range.getBoundingClientRect();
      return { x: box.left, right: box.right, y: (box.top + box.bottom) / 2 };
    }
    throw new Error('Missing sentence: ' + text);
  }, text);
  await page.mouse.move(r.x + 1, r.y);
  await page.mouse.down();
  await page.mouse.move(r.right - 1, r.y, { steps: 9 });
  await page.mouse.up();
}
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath, ignoreDefaultArgs: ['--hide-scrollbars'] });
  page = await browser.newPage({ viewport: { width: 1660, height: 950 }, reducedMotion: 'reduce', locale: 'zh-CN', serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(90000);
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  await page.addInitScript(initNodePickerFixture);
  await page.addInitScript(installNodeAgentCatalog, catalog.models);
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/__thoughtdag_storage**', route => route.abort());
  await page.route('**/api/**', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname === '/api/stream') {
      calls.push(req.postDataJSON());
      const text = calls.length === 1 ? formattedReply : reply;
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ text }) + '\n\ndata: [DONE]\n\n' });
    }
    if (url.pathname === '/api/models' || url.pathname === '/api/runtime-providers') return route.fulfill({ json: catalog });
    return route.fulfill({ json: { sessions: [], items: [], providers: [], models: [] } });
  });
  await page.goto(origin);
  await ready();
  await page.evaluate(({ model, quote }) => {
    window.__ui.getState().setSelectedModel(model);
    window.__ui.getState().setReleaseNotesOpen(false);
    const response = '### 正午，树下比露天凉多少？\n\n同一条街，两段步道铺着一样的砖，一段露天，一段有树荫。\n\n' +
      quote + '。两处分别是 34 °C 和 28 °C。\n\n树冠拦截了部分阳光，路面吸收的热量也随之减少。';
    const nodes = [{ id: 'walk', type: 'thought', dragHandle: '.drag-handle', width: 710, height: 628, position: { x: 0, y: 0 }, data: {
      question: '正午走在树荫下，路面能比露天凉多少？', response, responses: [response], responseIndex: 0,
      detailLevel: 'full', isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 148,
      highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit',
    } }];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
  }, { model, quote });
  const owner = page.locator('.react-flow__node[data-id="walk"]');
  const ask = page.locator('[data-canvas-ask]'), resume = owner.locator('[data-flow-resume]');
  const tip = page.locator('[data-side-ask]'), picking = page.locator('[data-side-pick]');
  const answer = owner.locator('[data-conversation-answer]');
  const popup = owner.locator('[data-side-placement="passage"]'), dock = owner.locator('[data-side-placement="left"]');
  const rail = owner.locator('.side-chat-rail'), switches = rail.locator('[data-open-side]');
  const fold = rail.locator('[data-flow-fold]');
  const addChat = rail.locator('[data-rail-new]');
  const grip = dock.locator('[data-side-width]');
  const camera = { x: 545, y: 131, zoom: 1 };
  const branches = () => page.evaluate(() => window.__store.getState().edges
    .filter(edge => edge.data?.sideDock === 'root').map(edge => [edge.source, edge.target]));
  const entrySettings = () => page.evaluate(() => {
    const { askInToolbar, askOnSelection } = window.__ui.getState();
    return [askInToolbar, askOnSelection];
  });
  async function checkEntries(toolbar, selection) {
    assert.deepEqual(await entrySettings(), [toolbar, selection]);
    assert.equal(await page.locator('[data-flow-ask]').count(), 0, 'No repeated ask button in node footers');
    assert.equal(await ask.count(), toolbar ? 1 : 0);
    if (!toolbar) return;
    await page.locator('[data-content-palette] [data-canvas-ask]').waitFor();
    assert.equal(await ask.getAttribute('aria-pressed'), 'false');
  }
  async function setEntries(toolbar, selection) {
    const current = await entrySettings();
    await page.locator('[data-settings-entry]').click();
    const settings = page.locator('[data-settings-panel]');
    await settings.locator('[data-settings-section="general"]').click();
    const fields = ['[data-ask-in-toolbar]', '[data-ask-on-selection]'].map(selector =>
      settings.locator('button[role="switch"]' + selector));
    const readFields = () => Promise.all(fields.map(field => field.getAttribute('aria-checked')));
    assert.deepEqual(await readFields(), current.map(String));
    for (const [i, value] of [toolbar, selection].entries()) {
      if (current[i] === value) continue;
      await fields[i].click();
      current[i] = value;
      assert.deepEqual(await readFields(), current.map(String), 'Each switch changes only its own entry');
    }
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    await checkEntries(toolbar, selection);
  }
  async function checkPicking(active) {
    await picking.waitFor({ state: active ? 'visible' : 'detached' });
    assert.equal(await ask.getAttribute('aria-pressed'), String(active));
    assert.equal(await tip.count(), 0, 'The one-shot tool never adds a second prompt');
  }
  await resume.waitFor();
  await setInitialCamera(page, camera);
  await checkEntries(true, true);
  await select(answer, quote);
  await tip.waitFor();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), quote);
  assert.deepEqual(await branches(), [], 'Selection alone must not create a branch');
  assert.equal(await popup.count(), 0);
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'detached' });
  await page.mouse.click(1400, 250);
  const pen = owner.locator('[data-highlighter-toggle]');
  await pen.click();
  assert.equal(await pen.getAttribute('aria-pressed'), 'true');
  await ask.click();
  await checkPicking(true);
  assert.equal(await pen.getAttribute('aria-pressed'), 'false', 'The pen and passage tool cannot both claim a drag');
  await page.keyboard.press('Escape');
  await checkPicking(false);
  assert.deepEqual(await branches(), []);
  assert.equal(await resume.locator('b').count(), 0);
  await ask.click();
  await select(answer, quote);
  await popup.waitFor();
  await checkPicking(false);
  assert.ok((await popup.innerText()).includes(quote), 'The original passage must be visible');
  await checkComposer(popup, 'Passage composer', true);
  await snapshot('passage');
  const question = '树下的空气也低了 6 °C 吗？';
  await popup.locator('textarea').fill(question);
  const firstBranch = await popup.getAttribute('data-branch');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'detached' });
  await select(answer, quote);
  await tip.waitFor();
  await ask.click();
  assert.equal(await popup.getAttribute('data-branch'), firstBranch, 'The toolbar can use an existing selection');
  await checkPicking(false);
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'detached' });
  await select(answer, quote);
  await tip.click();
  assert.equal(await popup.getAttribute('data-branch'), firstBranch);
  assert.deepEqual(await branches(), [['walk', firstBranch]], 'The same quote reopens the existing branch');
  assert.equal(await popup.locator('textarea').inputValue(), question);
  assert.equal(calls.length, 0);
  console.log('PASS default toolbar, native selection, layered cancellation and draft reuse');
  await popup.locator('[data-chat-dock]').click();
  await dock.waitFor();
  assert.equal(await dock.locator('textarea').inputValue(), question);
  assert.equal(calls.length, 0);
  const branch = await dock.getAttribute('data-branch');
  const geometry = async (width, zoom = 1) => {
    const [a, b] = await Promise.all([owner.boundingBox(), dock.boundingBox()]);
    assert.ok(Math.abs(b.width - width * zoom) < 1, JSON.stringify({ width, zoom, a, b }));
    assert.ok(Math.abs(b.height - a.height) < 1 && Math.abs(b.y - a.y) < 1);
    const gap = (a.x - b.x - b.width) / zoom;
    assert.ok(Math.abs(gap - 8) < 1 || Math.abs(gap - 14) < 1, 'Unexpected clearance: ' + gap);
  };
  await geometry(320);
  await checkComposer(dock, 'Draft in dock', false);
  for (let i = 0; i < 5; i++) await grip.press('Shift+ArrowRight');
  await geometry(270);
  assert.ok(await grip.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'),
    'The width control keeps its keyboard focus indicator');
  await checkComposer(dock, 'Narrow dock with model text', false);
  await grip.press('Shift+ArrowRight');
  await grip.press('Shift+ArrowRight');
  await geometry(256);
  await checkComposer(dock, 'Minimum dock width', false);
  // Squeeze the bar past the last width that fits six full-size targets.
  const compactBar = dock.locator('.question-composer-bar');
  await compactBar.evaluate(el => { el.style.inlineSize = '217px'; });
  await assertActionGroup(compactBar, 'Overflow tools', { count: 3, sameRow: true });
  await compactBar.locator('.question-composer-more').click();
  const overflowPicker = page.locator('[data-question-tools-popup] [data-node-execution-picker]');
  await overflowPicker.waitFor();
  await assertActionGroup(overflowPicker, 'Overflow model picker', { count: 3, sameRow: true });
  await page.keyboard.press('Escape');
  await overflowPicker.waitFor({ state: 'detached' });
  await compactBar.evaluate(el => { el.style.removeProperty('inline-size'); });
  await grip.press('Home');
  await geometry(320);
  const checkQuoteInset = async () => {
    const gap = await visualGap(dock.locator('.side-chat-head'), dock.locator('[data-highlight-branch-for]'),
      { scale: 1, firstTrack: true });
    assertVisualGap('Dock header to quote', gap, 12, 1);
    console.log('PASS dock header to quote: ' + gap.gap + 'px');
  };
  await checkQuoteInset();
  console.log('PASS native selection, cancel, quote, undelivered draft and docking');
  async function checkBounds(surface, label, source = owner) {
    const [box, canvas, card] = await Promise.all([surface.boundingBox(), page.locator('.react-flow').boundingBox(), source.boundingBox()]);
    if (await surface.getAttribute('data-side-placement') === 'left') {
      const top = Math.max(card.y, canvas.y);
      const bottom = Math.min(card.y + card.height, canvas.y + canvas.height);
      const zoom = card.height / await source.evaluate(el => el.offsetHeight);
      const minimum = Math.min(card.height, 240 * zoom);
      const end = box.y + box.height;
      const detail = label + ' ' + JSON.stringify({ box, card, top, bottom, minimum });
      assert.ok(box.y >= card.y - 1 && end <= card.y + card.height + 1, 'Outside owner: ' + detail);
      if (bottom - top >= minimum) {
        assert.ok(Math.abs(box.y - top) < 1 && Math.abs(end - bottom) < 1, 'Must fill intersection: ' + detail);
      } else {
        assert.ok(Math.abs(box.height - minimum) < 1 && box.y <= top + 1 && end >= bottom - 1, 'Lost minimum: ' + detail);
        if (card.y >= canvas.y) assert.ok(Math.abs(box.y - card.y) < 1, 'Unpinned top: ' + detail);
        if (card.y + card.height <= canvas.y + canvas.height) assert.ok(Math.abs(end - bottom) < 1, 'Unpinned bottom: ' + detail);
      }
      const switches = source.locator('.side-chat-rail');
      const strip = await switches.boundingBox();
      assert.ok(Math.abs(strip.y - box.y) < 1 && strip.y + strip.height <= end + 1, label + ' misaligned rail');
      if (box.y < canvas.y - 1 || end > canvas.y + canvas.height + 1 || box.height / zoom < 218) return;
      await assertControlLayout(switches, label + ' switches', { required: ['[data-open-side]', '[data-rail-new]', '[data-flow-fold]'] });
    } else {
      assert.ok(box.y >= canvas.y - 1 && box.y + box.height <= canvas.y + canvas.height + 1 && box.height >= 200, label);
    }
    await assertControlLayout(surface, label, {
      selector: '.side-chat-head button, textarea, [data-ask-submit]', required: ['[data-side-options]', 'textarea', '[data-ask-submit]'],
    });
  }
  // Cross the minimum from both directions, without moving the camera to reveal the dock.
  const originalHeight = await owner.evaluate(el => el.offsetHeight);
  const above = 100 - originalHeight;
  const viewport = page.viewportSize();
  for (const [y, zoom] of [[-70, 1], [580, 1], [above, 1], [840, 1], [above * .8, .8], [810, 1.5],
    [240 - originalHeight, 1], [viewport.height - 240, 1]]) {
    await setInitialCamera(page, { x: 630, y, zoom });
    await checkBounds(dock, 'Partial owner at ' + y);
    assert.ok(Math.abs((await owner.boundingBox()).y - y) < 1, 'The viewport must stay where the user left it');
    if (y === -70 || y === 580) await snapshot(y < 0 ? 'upper-edge' : 'lower-edge');
    if (y === above || y === 840) {
      const selector = y === above ? '[data-ask-submit]' : '[data-side-options]';
      await assertControlLayout(dock, 'Visible end of overflowing dock', { selector });
      await snapshot(y === above ? 'overflow-top' : 'overflow-bottom');
    }
    if (y === 240 - originalHeight) {
      await dock.locator('textarea').fill((question + '\n').repeat(5));
      await checkBounds(dock, 'Multiline draft at minimum height');
      const composer = dock.locator('[data-side-composer]');
      await composer.evaluate(el => window.__store.getState().addAttachment(el.dataset.sideComposer, {
        id: 'height-sample', name: 'sample.txt', type: 'text/plain', size: 4, content: 'test',
      }));
      await composer.locator('[data-attachment-remove]').waitFor();
      await checkBounds(dock, 'Attachment and multiline draft at minimum height');
      const space = await dock.evaluate(el => {
        const field = el.querySelector('textarea');
        const log = el.querySelector('.branch-log');
        const style = getComputedStyle(log);
        return {
          input: field.clientHeight, line: parseFloat(getComputedStyle(field).lineHeight),
          messages: log.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
        };
      });
      console.log('Minimum dock with attachment', space);
      assert.ok(space.input >= space.line - 1 && space.messages >= 2 * space.line - 1, JSON.stringify(space));
      await snapshot('minimum-height-attachment');
      await composer.locator('[data-attachment-remove]').click();
      await dock.locator('textarea').fill(question);
    }
  }
  // Pan through the threshold in one gesture, then retrace the same pixels.
  // While crossing the canvas edge the dock keeps the height it had at exit.
  for (const direction of [-1, 1]) {
    const y = direction < 0 ? 250 - originalHeight : viewport.height - 250;
    await setInitialCamera(page, { ...camera, y });
    await page.mouse.move(160, 450);
    await page.mouse.down({ button: 'middle' });
    for (const visible of [242, 241, 240, 239, 238, 100, 1, 100, 238, 239, 240, 241, 242, 250]) {
      const dy = direction * (250 - visible);
      await page.mouse.move(160, 450 + dy);
      const [card, panel] = await Promise.all([owner.boundingBox(), dock.boundingBox()]);
      assert.ok(Math.abs(card.y - y - dy) < 1, 'The actual canvas must follow the drag');
      const message = JSON.stringify({ direction, visible, panel, card });
      assert.ok(Math.abs(panel.height - Math.max(240, visible)) < 1, 'Height jumped: ' + message);
      const pinned = direction < 0 ? panel.y + panel.height - card.y - card.height : panel.y - card.y;
      assert.ok(Math.abs(pinned) < 1, 'Dock slipped off its owner: ' + message);
    }
    await page.mouse.up({ button: 'middle' });
  }
  console.log('PASS continuous pan across both edges retains the exit height until the visible span grows again');
  for (const y of [-originalHeight, viewport.height]) {
    await setInitialCamera(page, { ...camera, y });
    await dock.waitFor({ state: 'hidden' });
    await rail.waitFor({ state: 'hidden' });
    await setInitialCamera(page, camera);
    await dock.waitFor();
    assert.equal(await dock.locator('textarea').inputValue(), question);
  }
  await page.setViewportSize({ ...viewport, height: 520 });
  await setInitialCamera(page, { x: 825, y: -65, zoom: 1.5 });
  const tall = await owner.boundingBox();
  assert.ok(tall.y < 0 && tall.y + tall.height > 520);
  await checkBounds(dock, 'Owner spans both canvas edges');
  await setInitialCamera(page, { ...camera, x: 630, y: -70 });
  await page.setViewportSize({ ...viewport, height: 310 });
  await waitForInitialCamera(page);
  await checkBounds(dock, 'Short canvas');
  await snapshot('short-canvas');
  await page.setViewportSize({ ...viewport, height: 200 });
  await setInitialCamera(page, { ...camera, x: 630, y: -100 });
  await checkBounds(dock, 'Canvas shorter than minimum');
  assert.ok(Math.abs((await dock.boundingBox()).y + 20) < 1, 'Split the 40px overflow across both edges');
  await page.setViewportSize(viewport);
  await setInitialCamera(page, camera);
  for (const height of [250, 210, originalHeight]) {
    await page.evaluate(height => {
      const s = window.__store.getState();
      s.setNodes(s.nodes.map(n => n.id === 'walk' ? { ...n, height } : n));
    }, height);
    await page.waitForFunction(h => document.querySelector('.react-flow__node[data-id="walk"]').offsetHeight === h, height);
    await checkBounds(dock, 'Resized owner at ' + height);
  }
  await geometry(320);
  await dock.locator('[data-chat-dock]').click();
  for (const y of [above, 840]) {
    await setInitialCamera(page, { ...camera, y });
    await checkBounds(popup, 'Passage window at ' + y);
  }
  await setInitialCamera(page, camera);
  await popup.locator('[data-chat-dock]').click();
  await geometry(320);
  assert.equal(await dock.locator('textarea').inputValue(), question);
  assert.equal(calls.length, 0);
  console.log('PASS dock fills the intersection down to 240, follows either edge, and preserves the draft under pan, zoom and resize');
  await dock.locator('textarea').press('Enter');
  await dock.locator('[data-side-answer]').getByText(reply).waitFor();
  await checkReply(dock.locator('[data-side-answer]'));
  await dock.locator('textarea').waitFor();
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls[0]).includes(quote) && JSON.stringify(calls[0]).includes(question));
  await checkComposer(dock, 'Empty follow-up', true);
  await snapshot('docked');
  await select(dock.locator('[data-side-answer]'), '地表温度');
  await tip.waitFor();
  const tipOffset = await tip.evaluate(button => {
    const ink = getSelection().getRangeAt(0).getBoundingClientRect();
    return button.getBoundingClientRect().top - ink.bottom;
  });
  assert.ok(tipOffset > 0 && tipOffset < 10, 'The action stays next to the selected text: ' + tipOffset);
  await tip.click();
  await popup.locator('textarea').fill('新问题草稿');
  await popup.locator('[data-chat-dock]').click();
  await popup.waitFor({ state: 'detached' });
  assert.equal(await switches.count(), 2);
  assert.equal(await dock.locator('textarea').inputValue(), '新问题草稿');
  const firstSwitch = switches.first(), nextSwitch = switches.last();
  const caption = firstSwitch.locator('span');
  const iconCenters = () => switches.locator('svg').evaluateAll(items => items.map(el => {
    const box = el.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  }));
  const tileSizes = () => switches.evaluateAll(items => items.map(el => [
    getComputedStyle(el, '::before').height, el.querySelector('svg').getBoundingClientRect().width,
  ]));
  await page.mouse.move(0, 0);
  const idleIcons = await iconCenters();
  const idleDock = await dock.boundingBox();
  assert.deepEqual(await firstSwitch.evaluate(el => {
    const fill = getComputedStyle(el, '::before');
    return [fill.width, fill.height, el.offsetWidth, el.offsetHeight];
  }), ['28px', '28px', 44, 40]);
  assert.equal(await firstSwitch.evaluate(el => getComputedStyle(el, '::before').borderRadius), '50%');
  assertVisualGap('Side switch fills', await visualGap(firstSwitch, nextSwitch, { scale: 1, minChannelDelta: 5 }), 12, 1);
  const firstBox = await firstSwitch.boundingBox(), nextBox = await nextSwitch.boundingBox();
  assert.equal(firstBox.y + firstBox.height, nextBox.y, 'Consecutive hit targets meet without overlap');
  await page.mouse.click(firstBox.x + 2, firstBox.y + 2);
  assert.equal(await firstSwitch.getAttribute('aria-pressed'), 'true');
  await page.mouse.click(nextBox.x + nextBox.width - 2, nextBox.y + nextBox.height - 2);
  assert.equal(await nextSwitch.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await tileSizes(), [['28px', 15], ['36px', 18]]);
  await firstSwitch.hover();
  await page.waitForTimeout(100);
  assert.equal(await caption.isVisible(), false, 'Passing over an icon should not show a title');
  assert.deepEqual(await tileSizes(), [['36px', 18], ['28px', 15]], 'Only the hovered switch grows');
  await page.mouse.move(firstBox.x - 2, firstBox.y + firstBox.height / 2);
  assert.ok(await firstSwitch.evaluate(el => el.matches(':hover')), 'The enlarged hit area tolerates sideways drift');
  await caption.waitFor();
  assert.ok((await caption.innerText()).endsWith(question));
  assert.equal(await nextSwitch.locator('span').isVisible(), false, 'Only the hovered chat expands');
  assert.equal(await nextSwitch.getAttribute('aria-pressed'), 'true', 'Hovering preserves the active thread');
  assert.deepEqual(await iconCenters(), [idleIcons[0], [idleIcons[1][0], idleIcons[1][1] + 4]],
    'The hovered icon stays in place and the next icon clears its larger radius');
  assertVisualGap('Expanded first switch to next switch', await visualGap(firstSwitch, nextSwitch, { scale: 1, minChannelDelta: 5 }), 12, 1);
  assert.deepEqual(await nextSwitch.boundingBox(), nextBox, 'The enlarged fill does not move the next hit target');
  assert.deepEqual(await dock.boundingBox(), idleDock);
  assert.deepEqual(await caption.evaluate(el => {
    const fill = getComputedStyle(el.parentElement, '::before');
    return [getComputedStyle(el).fontSize, fill.height, fill.borderRadius];
  }), ['12px', '36px', '18px']);
  assertVisualGap('Switch icon to title', await visualGap(firstSwitch.locator('svg'), caption, { axis: 'x', scale: 1 }), 10, 2);
  await caption.hover();
  assert.equal(await page.locator('.tdag-tooltip').count(), 0);
  await snapshot('switch-title');
  await page.keyboard.press('Escape');
  await caption.waitFor({ state: 'hidden' });
  assert.equal(await nextSwitch.getAttribute('aria-pressed'), 'true', 'Escape closes only the expanded title');
  await nextSwitch.hover();
  await nextSwitch.locator('span').waitFor();
  assert.equal(await caption.isVisible(), false);
  assert.deepEqual(await iconCenters(), [[idleIcons[0][0], idleIcons[0][1] - 4], idleIcons[1]]);
  assertVisualGap('Previous switch to expanded last switch', await visualGap(firstSwitch, nextSwitch, { scale: 1, minChannelDelta: 5 }), 12, 1);
  await firstSwitch.hover();
  assert.equal(await nextSwitch.locator('span').isVisible(), false, 'Leaving a row collapses it without waiting for the next title');
  await page.mouse.move(0, 0);
  await caption.waitFor({ state: 'hidden' });
  await firstSwitch.hover();
  await caption.click();
  assert.equal(await dock.getAttribute('data-branch'), branch);
  console.log('PASS side chat edge clicks, stable painted gaps, fixed hit targets and selection from delayed titles');
  await page.evaluate(async () => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  // The formatted answer can push the quote above the viewport. Measure its
  // header gap at the start of the log, then return to the tail for resizing.
  const log = dock.locator('.branch-log');
  await log.evaluate(el => { el.scrollTop = 0; });
  await checkQuoteInset();
  await snapshot('dark-switches');
  await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.evaluate(async () => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en'));
  await setInitialCamera(page, { ...camera, x: 630, y: 320 - originalHeight });
  await checkBounds(dock, 'Dock after switching language and theme');
  await checkComposer(dock, 'Dark English follow-up', true);
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-side-placement="left"] .branch-log');
    return el && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  await snapshot('upper-edge-dark-en');
  await log.evaluate(el => { el.scrollTop = 0; });
  await setInitialCamera(page, { ...camera, x: 630, y: 350 - originalHeight });
  assert.equal(await log.evaluate(el => el.scrollTop), 0, 'Keep the reading position when browsing earlier messages');
  await setInitialCamera(page, camera);
  await page.evaluate(async () => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh'));
  await page.evaluate(async () => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light'));
  await dock.locator('[data-chat-dock]').click();
  assert.equal(await popup.locator('[data-chat-hide]').getAttribute('aria-label'), '关闭小窗');
  await checkReply(popup.locator('[data-side-answer]'));
  await popup.locator('[data-chat-dock]').click();
  assert.equal(await dock.locator('[data-chat-hide]').count(), 0);
  assert.equal(await fold.getAttribute('aria-label'), '收起侧聊');
  assert.equal(await resume.getAttribute('aria-label'), '收起侧聊');
  await fold.click();
  await dock.waitFor({ state: 'detached' });
  assert.equal(await fold.getAttribute('aria-label'), '收起工具栏');
  assert.equal(await resume.getAttribute('aria-label'), '收起工具栏');
  await fold.press('ArrowUp');
  await addChat.locator('span').waitFor();
  assert.equal(await addChat.getAttribute('aria-label'), '新建侧聊');
  await addChat.press('ArrowUp');
  await nextSwitch.locator('span').waitFor();
  assert.ok(await nextSwitch.evaluate(el => {
    const box = el.getBoundingClientRect(), edge = el.closest('.react-flow__node').getBoundingClientRect().left;
    return el.matches(':focus-visible') && el.contains(document.elementFromPoint(edge, box.top + box.height / 2));
  }), 'A folded rail keeps the focused title above the left port');
  await page.keyboard.press('Enter');
  assert.equal(await dock.locator('textarea').inputValue(), '新问题草稿');
  assert.equal(await fold.getAttribute('data-tooltip'), '收起侧聊');
  await fold.click();
  await dock.waitFor({ state: 'detached' });
  assert.equal(await fold.getAttribute('data-tooltip'), '收起工具栏');
  await fold.click();
  await rail.waitFor({ state: 'detached' });
  await setInitialCamera(page, { ...camera, x: 390, y: 300 });
  await resume.click();
  assert.equal(await dock.locator('textarea').inputValue(), '新问题草稿');
  await page.waitForFunction(() => document.querySelector('.side-chat-rail').getBoundingClientRect().left
    >= document.querySelector('[data-content-palette]').getBoundingClientRect().right);
  await switches.first().click();
  await setInitialCamera(page, camera);
  console.log('PASS send, nested branch, switching, two-way popup, folding and reopening');
  async function setWidth(width) {
    await page.evaluate(width => {
      const s = window.__store.getState();
      s.setNodes(s.nodes.map(n => n.id === 'walk' ? { ...n, width } : n));
    }, width);
    await page.waitForFunction(w => document.querySelector('.react-flow__node[data-id="walk"]').offsetWidth === w, width);
  }
  await setWidth(1000);
  await geometry(382);
  await setWidth(1240);
  await geometry(448);
  await setWidth(710);
  await setInitialCamera(page, { ...camera, zoom: .8 });
  await geometry(320, .8);
  const bar = await grip.boundingBox();
  const x = bar.x + bar.width / 2, y = bar.y + bar.height / 2;
  const checkGrip = async active => {
    const state = await grip.evaluate(el => ({
      active: el.hasAttribute('data-active'), cursor: getComputedStyle(el).cursor,
      line: getComputedStyle(el, '::before').content, outline: getComputedStyle(el).outlineStyle,
    }));
    assert.deepEqual(state, { active, cursor: 'ew-resize', line: 'none', outline: 'none' });
  };
  await page.mouse.move(x, y);
  await checkGrip(false);
  await snapshot('resize-hover');
  await page.mouse.down();
  await checkGrip(true);
  await snapshot('resize-held');
  await page.mouse.move(x - 64, y, { steps: 5 });
  await geometry(400, .8);
  await checkGrip(true);
  await page.mouse.up();
  await checkGrip(false);
  await resume.click();
  await dock.waitFor({ state: 'detached' });
  assert.ok(await rail.isVisible());
  await resume.click();
  await rail.waitFor({ state: 'detached' });
  await resume.click();
  await geometry(400, .8);
  await grip.dblclick();
  await geometry(320, .8);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 64, y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await geometry(320, .8);
  await setInitialCamera(page, camera);
  const header = await owner.locator('.thought-node-header').boundingBox();
  await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
  await page.mouse.down();
  for (const dx of [25, 70, 115]) {
    await page.mouse.move(header.x + header.width / 2 + dx, header.y + header.height / 2 + dx / 2);
    await geometry(320);
  }
  await page.mouse.up();
  assert.ok((await owner.boundingBox()).x > header.x + 70, 'Owner must move during the drag');
  console.log('PASS live owner movement, automatic limits, zoom, manual sizing and reset');
  await dock.locator('[data-side-options]').click();
  await page.locator('[data-chat-detach]').click();
  const detached = page.locator('.react-flow__node[data-id="' + branch + '"]');
  await detached.locator('[data-back-chat]').waitFor();
  await checkReply(detached.locator('[data-conversation-answer]'));
  assert.ok((await detached.innerText()).includes(question));
  await waitForInitialCamera(page);
  await snapshot('detached');
  await detached.locator('[data-back-chat]').click();
  await dock.waitFor();
  assert.equal(await dock.getAttribute('data-branch'), branch);
  await grip.press('ArrowLeft');
  await waitForInitialCamera(page);
  await setEntries(false, false);
  await page.reload();
  await ready();
  await resume.waitFor();
  await checkEntries(false, false);
  assert.equal(await resume.locator('b').textContent(), '2');
  await resume.click();
  await switches.first().click();
  assert.equal(await dock.getAttribute('data-branch'), branch);
  assert.ok((await dock.innerText()).includes(reply));
  await checkReply(dock.locator('[data-side-answer]'));
  assert.equal(await dock.evaluate(el => el.offsetWidth), 321);
  await setInitialCamera(page, { ...camera, zoom: 1.5, x: 385, y: 12 });
  const scale = await owner.evaluate(el => {
    const inkHeight = selector => {
      const line = el.querySelector(selector);
      const r = document.createRange();
      r.selectNodeContents(line);
      return r.getClientRects()[0].height;
    };
    return [inkHeight('[data-conversation-answer] p'), inkHeight('[data-side-answer] p')];
  });
  assert.ok(Math.abs(scale[0] - scale[1]) < 1, 'Prose scale must match the owner: ' + scale);
  await setInitialCamera(page, camera);
  await clickNodeAction(owner, '[data-new-chat]');
  await page.waitForFunction(() => document.querySelectorAll('[data-open-side]').length === 3);
  assert.ok(await dock.locator('textarea').evaluate(el => el === document.activeElement), 'A new chat takes focus');
  assert.equal(await dock.locator('[data-chat-locate]').count(), 0);
  await dock.locator('[data-side-options]').click();
  assert.equal(await dock.locator('[data-discussion-locate]').count(), 0, 'Plain chats have no passage to locate');
  await dock.locator('[data-side-options]').click();
  await dock.locator('textarea').fill('直接提问');
  const lockOwner = level => page.evaluate(detailLevel => {
    const s = window.__store.getState();
    s.setNodes(s.nodes.map(n => n.id === 'walk' ? { ...n, data: { ...n.data, detailLevel } } : n));
  }, level);
  const chapter = owner.locator('[data-overview-ruler-mark][data-ruler-kind="chapter"]').first();
  const chapterId = await chapter.getAttribute('data-overview-ruler-mark');
  const checkSide = async level => {
    await owner.locator('[data-node-detail-level="' + level + '"]').waitFor();
    await dock.waitFor({ state: level === 'full' ? 'visible' : 'detached' });
    await rail.waitFor({ state: level === 'full' ? 'visible' : 'detached' });
    assert.equal(await owner.locator('[data-flow-actions]').count(), level === 'full' ? 1 : 0);
    assert.equal(await owner.locator('[data-side-chat-available]').count(), level === 'full' ? 1 : 0);
    await chapter.waitFor();
    assert.equal(await chapter.getAttribute('data-overview-ruler-mark'), chapterId);
    if (level === 'full') assert.equal(await dock.locator('textarea').inputValue(), '直接提问');
    assert.equal(calls.length, 1, 'Changing detail must never send the draft');
  };
  for (const level of ['summary', 'compact', 'full']) {
    await lockOwner(level);
    await checkSide(level);
  }
  const globalDetail = level => page.evaluate(value => window.__ui.getState().setCanvasDetail(value), level);
  await globalDetail('summary');
  await checkSide('full');
  await lockOwner(undefined);
  await checkSide('summary');
  await globalDetail('auto');
  for (const [zoom, level] of [[.22, 'compact'], [.6, 'summary'], [1, 'full']]) {
    await setInitialCamera(page, { ...camera, zoom });
    await checkSide(level);
  }
  await lockOwner('full');
  await owner.locator('[data-edit-response]').click();
  const editor = owner.locator('[data-canvas-response-editor]');
  await editor.fill('未提交的正文改动');
  await lockOwner('compact');
  await dock.waitFor({ state: 'detached' });
  await rail.waitFor({ state: 'detached' });
  assert.equal(await editor.inputValue(), '未提交的正文改动');
  assert.equal(await owner.locator('[data-flow-actions], [data-side-chat-available]').count(), 0);
  await lockOwner('full');
  await dock.waitFor();
  assert.ok(await editor.evaluate(el => el === document.activeElement), 'Restoring a dock keeps the response editor active');
  assert.equal(await editor.inputValue(), '未提交的正文改动');
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await checkSide('full');
  console.log('PASS only full detail shows side chat, keeping the draft and chapter tick across locks, global settings and zoom');
  console.log('PASS detach, return, fresh page hydration, saved width and no duplicate sends');
  const aboveStack = rail.locator('[data-rail-stack="above"]'), belowStack = rail.locator('[data-rail-stack="below"]');
  const visibleSwitches = () => switches.evaluateAll(items => items.flatMap((el, i) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + 15, box.top + box.height / 2)) ? [i + 1] : [];
  }));
  await addChat.hover();
  await addChat.locator('span').click();
  assert.equal(await switches.count(), 4);
  assert.equal(await dock.locator('textarea').inputValue(), '');
  assert.ok(await dock.locator('textarea').evaluate(el => el === document.activeElement));
  for (let i = 4; i < 14; i++) await addChat.click();
  await page.mouse.move(0, 0);
  await aboveStack.waitFor();
  assert.equal(await switches.count(), 14);
  assert.equal(await switches.last().getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await visibleSwitches(), [9, 10, 11, 12, 13, 14]);
  assert.equal(await aboveStack.innerText(), '');
  assert.equal(await aboveStack.getAttribute('aria-label'), '向上翻看，还有 8 项');
  assert.equal(await belowStack.count(), 0);
  const stackFace = stack => stack.locator('span').evaluate(el => {
    const style = getComputedStyle(el);
    return [style.width, style.height, style.borderRadius];
  });
  assert.deepEqual(await stackFace(aboveStack), ['28px', '28px', '50%']);
  await switches.last().hover();
  await switches.last().locator('span').waitFor();
  const list = rail.locator('.side-chat-list');
  assert.deepEqual(await list.evaluate(el => [
    el.scrollHeight > el.clientHeight, el.offsetWidth - el.clientWidth,
    getComputedStyle(el).scrollbarWidth, getComputedStyle(el, '::-webkit-scrollbar').display,
  ]), [true, 0, 'none', 'none'], 'The navigation scrollbar must never paint across the active chat');
  await aboveStack.hover();
  assert.deepEqual(await stackFace(aboveStack), ['34px', '34px', '50%']);
  const fixedAdd = await addChat.boundingBox();
  async function checkEnd(stack, last, selected, expected) {
    const box = await stack.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await stack.click();
    await stack.waitFor({ state: 'detached' });
    await page.mouse.dblclick(x, y);
    await page.waitForTimeout(420);
    assert.deepEqual(await last.boundingBox(), box, 'The final chat takes over the entire paging slot');
    assert.deepEqual(await visibleSwitches(), expected);
    assert.equal(await last.evaluate(el => getComputedStyle(el, '::before').height), '28px');
    assert.equal(await last.locator('span').isVisible(), false);
    assert.equal(await page.locator('.tdag-tooltip').count(), 0);
    assert.equal(await selected.getAttribute('aria-pressed'), 'true', 'Extra clicks cannot select a chat');
    assert.deepEqual(await addChat.boundingBox(), fixedAdd);
    await page.mouse.click(x, y);
    assert.equal(await last.getAttribute('aria-pressed'), 'true', 'A fresh click at the same point opens the chat');
  }
  await aboveStack.click();
  await belowStack.waitFor();
  assert.deepEqual(await visibleSwitches(), [4, 5, 6, 7, 8]);
  assert.equal(await belowStack.getAttribute('data-current'), 'true', 'Paging keeps the selected chat in the stack');
  assert.deepEqual(await addChat.boundingBox(), fixedAdd);
  await checkEnd(aboveStack, switches.first(), switches.last(), [1, 2, 3, 4, 5, 6]);
  await page.mouse.wheel(0, 120);
  await aboveStack.waitFor();
  await page.waitForFunction(() => document.querySelector('.side-chat-list').scrollTop >= 119);
  await checkEnd(belowStack, switches.last(), switches.first(), [9, 10, 11, 12, 13, 14]);
  await switches.last().press('ArrowDown');
  assert.ok(await addChat.evaluate(el => document.activeElement === el), 'Add follows the final chat');
  await page.mouse.move(0, 0);
  await aboveStack.press('Enter');
  await belowStack.waitFor();
  assert.ok(await switches.nth(7).evaluate(el => document.activeElement === el), 'Paging up focuses the nearest newly revealed chat');
  await belowStack.press('Enter');
  await belowStack.waitFor({ state: 'detached' });
  assert.ok(await switches.nth(8).evaluate(el => document.activeElement === el), 'Paging down keeps keyboard focus on a chat when the arrow disappears');
  assert.equal(await switches.last().getAttribute('aria-pressed'), 'true', 'Keyboard paging does not switch chats');
  await aboveStack.hover();
  await page.mouse.down();
  await aboveStack.waitFor({ state: 'detached', timeout: 3200 });
  await page.mouse.up();
  assert.equal(await switches.last().getAttribute('aria-pressed'), 'true', 'Holding the arrow does not open the first chat');
  await addChat.press('Home');
  assert.ok(await switches.first().evaluate(el => document.activeElement === el), 'Home reaches the first chat');
  await switches.nth(2).click();
  assert.equal(await dock.locator('textarea').inputValue(), '直接提问');
  const remove = rail.locator('[data-rail-delete]');
  const confirmation = page.locator('dialog, [role="dialog"], [role="alertdialog"]').filter({ hasText: '删除侧聊' }).last();
  await switches.nth(4).hover();
  await remove.waitFor();
  assert.equal(await remove.count(), 1, 'A previously clicked row does not retain its delete action');
  assert.equal(await remove.getAttribute('data-rail-delete'), await switches.nth(4).getAttribute('data-rail-chat'));
  await remove.hover();
  assertVisualGap('Above expanded chat over Delete', await visualGap(switches.nth(3), switches.nth(4), { scale: 1, minChannelDelta: 5 }), 12, 1);
  assertVisualGap('Below expanded chat over Delete', await visualGap(switches.nth(4), switches.nth(5), { scale: 1, minChannelDelta: 5 }), 12, 1);
  await remove.click();
  await confirmation.waitFor();
  assert.ok((await confirmation.innerText()).includes('侧聊 5'));
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'hidden' });
  assert.equal(await switches.count(), 14);
  await switches.nth(4).hover();
  await remove.click();
  await confirmation.getByRole('button', { name: '删除', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  assert.equal(await switches.count(), 13);
  assert.equal(await dock.locator('textarea').inputValue(), '直接提问');
  await page.keyboard.press('Control+z');
  await switches.nth(13).waitFor({ state: 'attached' });
  assert.equal(await dock.locator('textarea').inputValue(), '直接提问');
  assert.equal(calls.length, 1);
  console.log('PASS pinned Add, paging, press and hold, selectable end rows, reverse wheel, keyboard, single-row deletion, undo and drafts');
  await rail.locator('[data-flow-fold]').click();
  await page.evaluate(agent => {
    const state = window.__store.getState();
    const root = state.nodes.find(n => n.id === 'walk');
    const answer = '在同一个时刻、同一个高度测量两处的气温。';
    const node = { id: 'follow-up', type: 'thought', dragHandle: '.drag-handle', width: 780, height: 520, position: { x: 0, y: 850 },
      data: { ...root.data, executionKind: 'codex', model: agent, agentOptions: { effort: 'high' }, question: '怎样比较？',
        response: answer, responses: [answer], responseIndex: 0, highlights: [], sideChatWidth: undefined } };
    window.__store.setState({ nodes: [...state.nodes.map(n => ({ ...n, selected: false })), node],
      edges: [...state.edges, { id: 'continue', source: root.id, target: node.id, type: 'thought' }],
      selectedNodeId: null, selectedNodeIds: [] });
  }, agent);
  await setInitialCamera(page, { x: 520, y: -590, zoom: 1 });
  const follow = page.locator('.react-flow__node[data-id="follow-up"]');
  const followAnswer = follow.locator('[data-conversation-answer]');
  const followPopup = follow.locator('[data-side-placement="passage"]');
  const sample = '同一个高度';
  async function checkOrdinarySelection() {
    const before = await branches();
    await select(followAnswer, sample);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), sample);
    assert.equal(await tip.count(), 0, 'No floating button when selection prompts are off');
    assert.equal(await followPopup.count(), 0);
    assert.deepEqual(await branches(), before, 'Native selection cannot start a side chat');
    await page.mouse.click(1400, 250);
  }
  await checkEntries(false, false);
  await checkOrdinarySelection();
  await setEntries(true, false);
  await checkOrdinarySelection();
  await ask.click();
  await checkPicking(true);
  await select(followAnswer, sample);
  await followPopup.waitFor();
  await checkPicking(false);
  const followBranch = await followPopup.getAttribute('data-branch');
  assert.ok((await followPopup.innerText()).includes(sample));
  await follow.locator('[data-chat-dock]').click();
  const controls = follow.locator('[data-side-composer]');
  assert.equal(await controls.locator('[data-node-execution-option="codex"]').getAttribute('aria-pressed'), 'true');
  await checkComposer(controls, 'Agent composer', true);
  const trigger = controls.locator('[data-model-picker-trigger]');
  const captions = trigger.locator(':scope > span:visible');
  const checkCaptions = async count => {
    assert.equal(await captions.count(), count);
    assert.equal(await captions.first().textContent(), 'shade');
    assert.ok(await captions.evaluateAll(els => els.every(el => el.clientWidth >= el.scrollWidth)), 'Agent captions fit');
  };
  await checkCaptions(2);
  const agentGrip = follow.locator('[data-side-width]');
  for (let i = 0; i < 5; i++) await agentGrip.press('Shift+ArrowRight');
  await checkComposer(controls, 'Narrow Agent composer', true);
  await checkCaptions(1);
  assert.match(await trigger.getAttribute('aria-label'), /高|high/i);
  await trigger.click();
  const picker = page.locator('[data-model-picker-panel]');
  await picker.locator('[data-agent-effort-field]').waitFor();
  const effort = picker.locator('[data-agent-effort-label]');
  assert.match(await effort.textContent(), /高|high/i);
  await snapshot('agent-controls');
  await page.keyboard.press('Escape');
  await agentGrip.press('Home');
  await controls.locator('textarea').waitFor();
  assert.equal(calls.length, 1);
  console.log('PASS Agent continuation, inherited model and reasoning effort');
  const followDraft = '测量时需要避开阳光直射吗？';
  await controls.locator('textarea').fill(followDraft);
  await follow.locator('[data-flow-fold]').click();
  await controls.waitFor({ state: 'detached' });
  const prior = await branches();
  await setEntries(false, true);
  await select(followAnswer, sample);
  await tip.waitFor();
  assert.equal(await followPopup.count(), 0);
  await tip.click();
  assert.equal(await followPopup.getAttribute('data-branch'), followBranch);
  assert.equal(await followPopup.locator('textarea').inputValue(), followDraft);
  await page.keyboard.press('Escape');
  await followPopup.waitFor({ state: 'detached' });
  assert.deepEqual(await branches(), prior);
  await setEntries(true, false);
  await checkOrdinarySelection();
  await ask.click();
  await checkPicking(true);
  await select(followAnswer, sample);
  assert.equal(await followPopup.getAttribute('data-branch'), followBranch);
  assert.equal(await followPopup.locator('textarea').inputValue(), followDraft);
  await checkPicking(false);
  await page.keyboard.press('Escape');
  await followPopup.waitFor({ state: 'detached' });
  await setInitialCamera(page, camera);
  await ask.click();
  await checkPicking(true);
  await select(answer, quote);
  assert.equal(await popup.getAttribute('data-branch'), branch, 'A new activation follows the selected answer on a different node');
  await checkPicking(false);
  await popup.locator('[data-chat-hide]').click();
  await popup.waitFor({ state: 'detached' });
  assert.deepEqual(await branches(), prior, 'Switching sources reuses the correct branch on each node');
  await setEntries(true, true);
  await page.reload();
  await ready();
  await resume.waitFor();
  await checkEntries(true, true);
  assert.equal(calls.length, 1, 'Toggling entries and restoring drafts must never submit a question');
  assert.deepEqual(errors, []);
  console.log('PASS independent entry switches, reload, one-shot selection across nodes and no implicit sends');

  async function installSource(stepKind, content) {
    await page.evaluate(({ stepKind, content }) => {
      const nodes = [{ id: stepKind, type: 'thought', dragHandle: '.drag-handle', position: { x: 0, y: 0 },
        width: 710, height: 540, data: { stepKind, detailLevel: 'full', question: '', response: '', responses: [],
          responseIndex: -1, tokenCount: 0, highlights: [], highlightMode: 'off', attachments: [], ...content } }];
      window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    }, { stepKind, content });
    const card = page.locator('.react-flow__node[data-id="' + stepKind + '"]');
    await card.locator('[data-node-detail-level="full"]').waitFor();
    await setInitialCamera(page, camera);
    return card;
  }

  const beforeMaterials = calls.length;
  const passage = '地表温差 = 6 °C';
  const documentNode = await installSource('file', { attachments: ['first', 'second'].map(id => {
    const content = passage + '\n' + '路面温度记录\n'.repeat(40);
    return { id, name: id + '.txt', type: 'text/plain', size: content.length, content };
  }) });
  const docResume = documentNode.locator('[data-flow-resume]');
  const docDock = documentNode.locator('[data-side-placement="left"]');
  const docPopup = documentNode.locator('[data-side-placement="passage"]');
  const preview = id => documentNode.locator('[data-file-text-preview="' + id + '"]');
  await select(preview('second'), passage);
  await tip.waitFor();
  assert.deepEqual(await branches(), [], 'Selecting a passage must leave both files untouched');
  await tip.click();
  assert.ok((await docPopup.innerText()).includes(passage));
  const documentBranch = await docPopup.getAttribute('data-branch');
  const scroller = preview('second').locator('..');
  assert.equal(await docPopup.locator('[data-chat-locate]').count(), 0);
  assert.ok(await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
  await docPopup.locator('[data-side-options]').click();
  await docPopup.locator('[data-discussion-locate]').click();
  assert.equal(await scroller.evaluate(el => el.scrollTop), 0, 'The popup menu must return to the selected file passage');
  assert.equal(await docPopup.locator('[data-discussion-locate]').count(), 0);
  await docPopup.locator('[data-chat-dock]').click();
  const docQuestion = '这里测量的是哪种温度？';
  await docDock.locator('textarea').fill(docQuestion);
  await docDock.locator('textarea').press('Enter');
  await docDock.locator('[data-side-answer]').getByText(reply).waitFor();
  assert.equal(calls.length, beforeMaterials + 1);
  const sent = calls.at(-1).messages;
  assert.ok(sent.some(m => m.content.includes('[Branch focus]') && m.content.includes(passage) && m.content.includes('second.txt')),
    'The request must explicitly identify the selected passage and file');
  assert.equal(sent.at(-1).content, docQuestion);
  assert.ok(await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
  await docDock.locator('[data-chat-locate]').click();
  assert.equal(await scroller.evaluate(el => el.scrollTop), 0, 'Locate must scroll the selected file');
  await snapshot('document-dock');
  await setInitialCamera(page, { ...camera, y: viewport.height - 90 });
  await checkBounds(docDock, 'Document dock pinned to top of owner', documentNode);
  await setInitialCamera(page, camera);
  await docResume.click();
  await docDock.waitFor({ state: 'detached' });
  assert.ok(await documentNode.locator('[data-flow-fold]').isVisible());
  await docResume.click();
  await documentNode.locator('[data-flow-fold]').waitFor({ state: 'detached' });
  await select(preview('first'), passage);
  await tip.click();
  assert.notEqual(await docPopup.getAttribute('data-branch'), documentBranch, 'Identical text in another file is a new conversation');
  await docPopup.locator('[data-chat-hide]').click();
  await ask.click();
  await select(preview('second'), passage);
  assert.equal(await docPopup.getAttribute('data-branch'), documentBranch);
  await docPopup.locator('[data-chat-hide]').click();
  await docResume.click();
  assert.equal(await docDock.getAttribute('data-branch'), documentBranch);
  await documentNode.locator('.material-header').click({ button: 'right' });
  await page.locator('[data-node-context-menu] [data-new-chat]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-open-side]').length === 3);
  assert.equal(await docDock.locator('[data-chat-locate]').count(), 0);
  await documentNode.locator('[data-open-side="' + documentBranch + '"]').click();
  await docDock.locator('[data-side-answer]').getByText(reply).waitFor();
  await documentNode.locator('[data-flow-fold]').click();
  console.log('PASS document selection, sending, locating, file-specific reuse and plain side chat');

  const editingNote = await installSource('markdown', { question: '' });
  const noteEditor = editingNote.locator('[data-markdown-editor] textarea');
  await noteEditor.fill('待补测的路面温度');
  for (const level of ['summary', 'compact', 'full']) {
    await page.evaluate(detailLevel => {
      const s = window.__store.getState();
      s.setNodes(s.nodes.map(n => ({ ...n, data: { ...n.data, detailLevel } })));
    }, level);
    await editingNote.locator('[data-side-chat-available]').waitFor({ state: level === 'full' ? 'attached' : 'detached' });
    assert.equal(await noteEditor.inputValue(), '待补测的路面温度');
    assert.equal(await editingNote.locator('[data-flow-resume]').count(), level === 'full' ? 1 : 0);
  }
  await noteEditor.press('Escape');
  console.log('PASS protected conversation and note editors retain unsaved text without exposing side chat');

  for (const kind of ['markdown', 'link']) {
    const card = await installSource(kind, { question: kind === 'markdown' ? '**' + passage + '**' : passage });
    await card.locator('[data-flow-resume]').click();
    await card.locator('[data-side-placement="left"] textarea').waitFor();
    await card.locator('[data-flow-fold]').click();
    await select(card.locator(kind === 'markdown' ? '[data-reading-text]' : '[data-link-text]'), passage);
    await tip.click();
    assert.ok((await card.locator('[data-side-placement="passage"]').innerText()).includes(passage));
    await card.locator('[data-chat-hide]').click();
    assert.equal((await branches()).length, 2, kind + ' handles both whole-node and quoted questions');
  }
  for (const kind of ['python', 'todo']) {
    const card = await installSource(kind, { question: kind === 'python' ? 'print(6)' : '核对测量记录' });
    await clickNodeAction(card, '[data-new-chat]');
    await card.locator('[data-side-placement="left"] textarea').waitFor();
    await clickNodeAction(card, '[data-show-side]');
    await card.locator('[data-side-placement]').waitFor({ state: 'detached' });
    assert.ok(await card.locator('[data-flow-fold]').isVisible());
    await clickNodeAction(card, '[data-show-side]');
    await card.locator('[data-flow-fold]').waitFor({ state: 'detached' });
    if (kind === 'python') {
      await select(card.locator('.runnable-code-preview-source code'), 'print(6)');
      await tip.click();
      assert.ok((await card.locator('[data-highlight-branch-for]').innerText()).includes('print(6)'));
      await card.locator('[data-chat-hide]').click();
    }
  }
  assert.equal(calls.length, beforeMaterials + 1, 'Opening and switching conversations never sends a question');
  assert.deepEqual(errors, []);
  console.log('PASS material, code and to-do side chat entry points');
  await checkLiveTimeline(await installSource('markdown', { question: (passage + '\n\n').repeat(60) }));
  assert.equal(calls.length, beforeMaterials + 1);
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    await snapshot('failure');
    console.error((await page.locator('body').innerText()).slice(-440));
  }
  throw error;
} finally {
  await browser?.close();
  await vite.close();
}
