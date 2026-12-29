// Unsent questions keep the same input state on the canvas and in node details.
// Fresh browser storage, intercepted network access, and stubbed explicit sends.
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { readNodeDraft } from './fixtures/node-drafts.mjs';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';

const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/question-draft-surfaces';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const checks = [], errors = [], writes = [];
const catalog = { default: 'api-test', models: [
  { id: 'api-test', name: 'Test model', provider: 'Test API', vision: false },
  { id: 'codex/codex/test-model', name: 'Test agent model', provider: '__agent__', vision: false },
] };
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
  if (url.pathname === '/api/models') return route.fulfill({ json: catalog });
  if (url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${url.pathname}`);
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [], hits: [] } });
  }
  return route.continue();
});
await context.addInitScript(initNodePickerFixture);
await context.addInitScript(installNodeAgentCatalog, catalog.models);
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
const nodeId = 'draft-api';
const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const canvasInput = (id = nodeId) => card(id).locator('[data-canvas-question-editor]');
const panel = page.locator('[data-focus-panel]');
const panelInput = () => panel.locator('[data-conversation-question] textarea');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const pass = name => { checks.push(name); console.log('PASS', name); };
const focused = locator => locator.evaluate(element => element === document.activeElement);
const checkPanelComposer = async label => {
  const { gap, inset, top, start } = await panel.evaluate(root => {
    const page = root.querySelector('[data-conversation-scroll-page]');
    const frame = page.querySelector('.question-composer').getBoundingClientRect();
    return {
      gap: root.getBoundingClientRect().bottom - frame.bottom,
      inset: parseFloat(getComputedStyle(page).paddingBottom) * page.currentCSSZoom,
      top: frame.top, start: page.querySelector('.focus-panel-prelude').getBoundingClientRect().bottom,
    };
  });
  assert.ok(Math.abs(gap - inset) <= 1, `${label}: first question bottom gap ${gap}, expected ${inset}`);
  assert.ok(top >= start - 1, `${label}: the editor must stay below the metadata`);
};
const data = (id = nodeId) => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id).data, id);
const draft = (id = nodeId) => readNodeDraft(page, 'question-edit', id);
const openPanel = async (id = nodeId) => {
  await page.evaluate(id => window.__ui.getState().setPanelOpen(true, id), id);
  await panelInput().waitFor();
  await settle();
};
const blank = async () => { await page.mouse.click(850, 850); await settle(); };
const setViewport = async (zoom = 1) => {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 70, y: 130, zoom }, { duration: 0 }), zoom);
  await settle();
};

try {
  await page.goto(appUrl.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui && window.__rf, null, { timeout: 60000 });
  await page.evaluate(async catalog => {
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    ui.setCanvasDetail('full');
    ui.setSelectedModel('api-test');
    const base = { question: '', response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      detailLevel: 'full', tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [] };
    const nodes = [
      { id: 'draft-api', type: 'thought', dragHandle: '.drag-handle', width: 520, height: 360, position: { x: 0, y: 0 },
        data: { ...base, executionKind: 'api' } },
      { id: 'draft-agent', type: 'thought', dragHandle: '.drag-handle', width: 520, position: { x: 0, y: 390 },
        data: { ...base, executionKind: 'codex' } },
    ];
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__draftSurfaceSends = [];
    window.__store.setState({ editQuestion: (id, question) => {
      window.__draftSurfaceSends.push({ id, question });
      window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === id ? { ...node, data: {
        ...node.data, question, response: 'Fixture answer', responses: ['Fixture answer'], responseIndex: 0,
        isEditing: false, questionEditor: undefined,
      } } : node) }));
    } });
  }, catalog);
  await canvasInput().waitFor();
  await page.waitForTimeout(400);
  await setViewport();

  for (const id of [nodeId, 'draft-agent']) {
    for (const owner of ['canvas', 'panel', null]) {
      await page.evaluate(({ id, owner }) => {
        window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === id
          ? { ...node, data: { ...node.data, isEditing: owner !== null, questionEditor: owner ?? undefined } } : node) }));
        window.__ui.getState().setPanelOpen(true, id);
      }, { id, owner });
      await settle();
      assert.equal(await canvasInput(id).count(), 1, `${id}/${owner}: canvas must remain an input`);
      assert.equal(await panelInput().count(), 1, `${id}/${owner}: details must remain an input`);
      await checkPanelComposer(`${id}/${owner}`);
      await expectCursor(card(id).locator('.node-question-composer'), 'text');
      await expectCursor(panel.locator('.focus-message-editor'), 'text');
      assert.equal(await card(id).locator('.conversation-user-message').count(), 0);
      assert.equal(await panel.locator('[data-conversation-user-message]').count(), 0);
      assert.equal(await card(id).locator('[data-node-execution-picker]').count(), 1);
      assert.equal(await panel.locator('[data-node-execution-picker]').count(), 1);
    }
  }
  pass('API and agent drafts render inputs in both surfaces for canvas, panel, and idle editor ownership');

  await openPanel();
  await panel.screenshot({ path: `${output}/first-question.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 1680, height: 420 });
  const longDraft = '多行首问草稿\n'.repeat(60);
  await panelInput().fill(longDraft);
  await settle();
  await checkPanelComposer('Long draft in a short window');
  const scrollport = panel.locator('.question-composer-viewport');
  assert.ok(await scrollport.evaluate(el => el.scrollHeight > el.clientHeight));
  await panelInput().press('Control+Home');
  await settle();
  const lineHeight = await panelInput().evaluate(input => parseFloat(getComputedStyle(input).lineHeight));
  assert.ok(await scrollport.evaluate(el => el.scrollTop) < lineHeight / 2, 'Home reveals the first line');
  await panelInput().press('Control+End');
  await settle();
  assert.ok(await scrollport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop) < lineHeight / 2,
    'End reveals the last line');
  await checkPanelComposer('End of a long draft');
  await panel.locator('[data-focus-tab="materials"]').click();
  await panel.locator('[data-focus-tab="conversation"]').click();
  await settle();
  await checkPanelComposer('Returning to a long draft');
  assert.equal(await panelInput().inputValue(), longDraft);
  await panelInput().fill('');
  await page.setViewportSize({ width: 1680, height: 1000 });
  await settle();
  await checkPanelComposer('Cleared draft');
  pass('The first question grows upward and keeps its toolbar at the bottom across tab and size changes');

  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  await setViewport();
  // Click the visible writing area, not the textarea locator (which would miss dead space).
  const writingArea = card(nodeId).locator('.question-composer-content');
  const frame = card(nodeId).locator('.node-question-composer');
  for (const [area, x, y, text] of [[writingArea, .5, .5, '画布中的'], [writingArea, .95, .95, '未发送'], [frame, .01, .4, '草稿']]) {
    await blank();
    const box = await area.boundingBox();
    assert.ok(box.height > 100, 'The fixture has space below the first line');
    const point = { x: box.x + box.width * x, y: box.y + box.height * y };
    const hit = await canvasInput().evaluate((input, { x, y }) => {
      const target = document.elementFromPoint(x, y);
      return { native: target === input, cursor: getComputedStyle(target).cursor };
    }, point);
    assert.equal(hit.cursor, 'text');
    if (area === writingArea) assert.ok(hit.native, 'The native input fills the writing area');
    await page.mouse.click(point.x, point.y);
    assert.equal(await focused(canvasInput()), true, `Canvas writing area at ${x}, ${y} focuses the question`);
    assert.equal((await data()).questionEditor, 'canvas');
    await page.keyboard.insertText(text);
  }
  assert.equal(await draft(), '画布中的未发送草稿');
  assert.equal((await data()).question, '');
  pass('Clicking below the placeholder or inside the frame starts a draft without sending');
  await openPanel();
  assert.equal(await focused(canvasInput()), true, 'Opening details must not steal canvas editing focus');
  assert.equal(await panelInput().inputValue(), '画布中的未发送草稿');
  assert.equal((await data()).questionEditor, 'canvas');
  const canvasElement = await canvasInput().elementHandle();
  await panel.locator('.question-composer').click({ position: { x: 4, y: 4 } });
  assert.equal(await focused(panelInput()), true, 'Panel padding transfers editing to this surface');
  await panelInput().fill('面板修改，同步回画布');
  assert.equal(await canvasInput().inputValue(), '面板修改，同步回画布');
  assert.equal(await focused(panelInput()), true);
  assert.equal((await data()).questionEditor, 'panel');
  assert.equal(await canvasElement.evaluate(element => element.isConnected), true, 'Surface transfer must not replace the canvas input');
  await canvasInput().fill('画布再次修改');
  assert.equal(await panelInput().inputValue(), '画布再次修改');
  assert.equal((await data()).questionEditor, 'canvas');
  assert.equal(await focused(canvasInput()), true);
  await canvasInput().press('End');
  await canvasInput().press('Shift+Enter');
  assert.equal(await panelInput().inputValue(), '画布再次修改\n');
  await panelInput().press('End');
  await panelInput().press('Shift+Enter');
  assert.equal(await canvasInput().inputValue(), '画布再次修改\n\n');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 0);
  pass('Drafts synchronize in both directions while focus ownership follows the input being edited');

  await panelInput().fill('');
  await panelInput().press('Enter');
  assert.equal(await canvasInput().inputValue(), '');
  assert.equal(await draft(), '');
  await panel.locator('[data-node-details-close]').click();
  await openPanel();
  assert.equal(await panelInput().inputValue(), '');
  assert.equal(await canvasInput().inputValue(), '');
  await openPanel('draft-agent');
  await panelInput().fill('独立的第二节点草稿');
  await openPanel();
  assert.equal(await panelInput().inputValue(), '');
  assert.equal(await canvasInput('draft-agent').inputValue(), '独立的第二节点草稿');
  pass('Empty drafts survive close/reopen and switching nodes never mixes their contents');

  await panelInput().fill('退出仍保留');
  await panelInput().evaluate(element => {
    for (const key of ['Enter', 'Escape']) element.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, isComposing: true, keyCode: 229,
    }));
  });
  assert.equal(await focused(panelInput()), true);
  assert.equal(await panel.count(), 1);
  assert.equal((await data()).question, '');
  await panelInput().press('Escape');
  await settle();
  assert.equal(await panel.count(), 1, 'First Escape only exits the focused input');
  assert.equal(await focused(panelInput()), false);
  assert.equal((await data()).isEditing, false);
  assert.equal(await draft(), '退出仍保留');
  assert.equal(await canvasInput().inputValue(), '退出仍保留');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  await openPanel();
  assert.equal(await panelInput().inputValue(), '退出仍保留');
  await canvasInput().fill('点击外部保留');
  await blank();
  assert.equal((await data()).isEditing, false);
  assert.equal(await panelInput().inputValue(), '点击外部保留');
  assert.equal(await canvasInput().count(), 1);
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 0);
  pass('IME, outside clicks, and layered Escape preserve unsent drafts and never submit');

  const bubble = surface => surface.locator('[data-conversation-user-message]');
  const draftText = '保留在气泡里的首问草稿';
  await canvasInput().fill(draftText);
  await settle();
  const questionSurfaces = [card(nodeId), panel];
  await card(nodeId).getByRole('button', { name: '显示为聊天气泡' }).press('Space');
  await settle();
  assert.equal(await focused(card(nodeId).locator('[data-edit-question]')), true);
  for (const surface of questionSurfaces) {
    assert.equal(await bubble(surface).locator('p').innerText(), draftText);
    assert.equal(await bubble(surface).locator('[data-question-draft-label]').innerText(), '未发送草稿');
    assert.ok(await surface.locator('[data-edit-question]').isVisible());
    assert.equal(await surface.locator('[data-show-question-bubble]').count(), 0);
  }
  assert.equal((await data()).question, '');
  assert.equal(await canvasInput('draft-agent').count(), 1);
  await panel.locator('[data-edit-question]').click();
  assert.equal(await panelInput().inputValue(), draftText);
  await panelInput().fill('');
  await panel.getByRole('button', { name: '显示为聊天气泡' }).press('Enter');
  await settle();
  assert.equal(await focused(panel.locator('[data-edit-question]')), true);
  assert.equal(await bubble(card(nodeId)).innerText(), '未发送草稿');
  assert.equal(await draft(), '');
  await card(nodeId).locator('[data-edit-question]').click();
  assert.equal(await canvasInput().inputValue(), '');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 0);
  pass('Canvas and panel return keyboard focus to the reading pencil and preserve written and empty drafts without sending');

  await panelInput().fill('凝练期间保留这个草稿');
  await page.evaluate(() => window.__ui.getState().setCondenseRun({
    status: 'building', current: 0, total: 1, streaming: '', originalIds: ['draft-api', 'draft-agent'], resultIds: [],
  }));
  await panel.locator('[data-question-send]').click();
  await panelInput().press('Control+Enter');
  assert.equal(await panelInput().inputValue(), '凝练期间保留这个草稿');
  assert.equal(await canvasInput().inputValue(), '凝练期间保留这个草稿');
  assert.equal(await draft(), '凝练期间保留这个草稿');
  await card(nodeId).locator('[data-ask-submit]').click();
  await canvasInput().press('Control+Enter');
  await settle();
  const checkFeedback = async () => {
    const feedback = await page.locator('[data-feedback-stack]').boundingBox();
    const panelFrame = await panel.locator('.question-composer').boundingBox();
    assert.ok(feedback && feedback.y + feedback.height <= panelFrame.y, 'Feedback leaves the first question and send action clear');
  };
  await checkFeedback();
  await panel.locator('[data-node-details-close]').click();
  await openPanel();
  await checkFeedback();
  assert.equal(await panelInput().inputValue(), '凝练期间保留这个草稿');
  assert.equal(await canvasInput().inputValue(), '凝练期间保留这个草稿');
  assert.equal(await draft(), '凝练期间保留这个草稿');
  assert.equal((await data()).question, '');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 0);
  await page.evaluate(() => window.__ui.getState().setCondenseRun({
    status: 'idle', current: 0, total: 0, streaming: '', originalIds: [], resultIds: [],
  }));
  pass('Blocked sends during condense preserve the shared draft from both buttons and keyboard shortcuts');

  await page.evaluate(async () => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
  });
  await setViewport();
  await page.screenshot({ path: `${output}/light-zh-wide.png`, animations: 'disabled' });
  await page.evaluate(async () => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await page.setViewportSize({ width: 1000, height: 800 });
  await setViewport(.72);
  const composer = card(nodeId).locator('.node-question-composer');
  const modelRight = await composer.locator('[data-model-picker-trigger]').evaluate(button =>
    Math.max(button.getBoundingClientRect().right, ...Array.from(button.children, child => child.getBoundingClientRect().right)));
  const sendButton = await composer.locator('[data-ask-submit]').boundingBox();
  assert.ok(sendButton && modelRight <= sendButton.x,
    'The model trigger leaves the send button accessible at narrow canvas zoom');
  await page.screenshot({ path: `${output}/dark-en-narrow.png`, animations: 'disabled' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await canvasInput().count(), 1);
  assert.equal(await panelInput().count(), 1);
  const panelSend = panel.locator('[data-question-send]');
  assert.equal(await panelSend.isVisible(), true);
  pass('Both composer surfaces remain available in light/Chinese and dark/English narrow layouts');

  await page.setViewportSize({ width: 1680, height: 1000 });
  await setViewport();
  const editorSize = async () => {
    await settle();
    return canvasInput().evaluate(input => {
      const shell = input.closest('.react-flow__node');
      const content = input.parentElement;
      const buttons = shell.querySelector('.node-ask-actions').getBoundingClientRect();
      const box = shell.getBoundingClientRect();
      return { x: box.left, y: box.top, width: shell.offsetWidth, height: shell.offsetHeight,
        inputHeight: input.clientHeight, textHeight: input.scrollHeight,
        contentOverflow: content.scrollHeight - content.clientHeight,
        buttonsVisible: buttons.top >= input.getBoundingClientRect().bottom - 1 && buttons.bottom <= box.bottom + 1 };
    });
  };
  for (const savedHeight of [undefined, 240]) {
    await page.evaluate(({ id, height }) => window.__store.setState(state => ({
      nodes: state.nodes.map(node => node.id === id ? { ...node, height } : node),
    })), { id: nodeId, height: savedHeight });
    await canvasInput().fill('');
    const empty = await editorSize();
    await canvasInput().fill('第一行');
    await canvasInput().click();
    const start = await editorSize();
    await canvasInput().press('End');
    await canvasInput().press('Shift+Enter');
    const hard = await editorSize();
    assert.ok(hard.height > start.height && hard.inputHeight > start.inputHeight, 'The first newline reveals another row');
    await canvasInput().fill('继续输入'.repeat(36));
    const soft = await editorSize();
    assert.ok(soft.height > start.height && soft.inputHeight < 400);
    for (const size of [hard, soft]) {
      assert.ok(size.textHeight <= size.inputHeight + 1 && size.contentOverflow <= 1, 'All draft lines fit before the limit');
    }
    await canvasInput().fill('继续输入'.repeat(600));
    const capped = await editorSize();
    assert.equal(capped.inputHeight, 400);
    assert.ok(capped.textHeight > capped.inputHeight && capped.contentOverflow <= 1 && capped.buttonsVisible);
    await page.keyboard.insertText('继续输入'.repeat(60));
    assert.equal((await editorSize()).height, capped.height);
    assert.ok(await canvasInput().evaluate(input => { input.scrollTop = input.scrollHeight; return input.scrollTop > 0; }));
    for (const size of [hard, soft, capped]) {
      assert.deepEqual([size.x, size.y, size.width], [start.x, start.y, start.width], 'Only the bottom edge moves');
    }
    assert.equal(await focused(canvasInput()), true);
    const stored = await page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id).height, nodeId);
    assert.equal(stored, savedHeight, 'The draft keeps the saved height policy');
    await canvasInput().fill('');
    assert.equal((await editorSize()).height, empty.height, 'Clearing the draft releases its extra height');
  }
  pass('Hard and soft wraps grow the canvas editor downward, then the textarea scrolls at 400px');

  await panelInput().fill('只明确发送一次');
  await panelInput().press('Enter');
  await settle();
  assert.deepEqual(await page.evaluate(() => window.__draftSurfaceSends), [{ id: nodeId, question: '只明确发送一次' }]);
  assert.equal(await canvasInput().count(), 0);
  assert.equal(await panelInput().count(), 0);
  assert.equal(await panel.locator('[data-conversation-user-message]').innerText(), '只明确发送一次');
  assert.equal(await card(nodeId).locator('.conversation-user-message').innerText(), '只明确发送一次');
  assert.equal(await panel.locator('[data-node-execution-picker]').count(), 0);
  await openPanel('draft-agent');
  const multiline = '第一行\n第二行\n\n第三行\n\n\n**第四行**  \n第五行';
  await canvasInput('draft-agent').fill(multiline);
  await canvasInput('draft-agent').press('Enter');
  await settle();
  assert.deepEqual(await page.evaluate(() => window.__draftSurfaceSends), [
    { id: nodeId, question: '只明确发送一次' }, { id: 'draft-agent', question: multiline },
  ]);
  assert.equal(await canvasInput('draft-agent').count(), 0);
  assert.equal(await panelInput().count(), 0);
  assert.equal(await draft('draft-agent'), undefined);
  pass('Enter in either question input submits once and both surfaces show the saved question');

  for (const surface of [card('draft-agent'), panel]) {
    // innerText already contains paragraph separators even when the visual gap is too small.
    const lines = await bubble(surface).evaluate(element => {
      const [first, middle, last] = [...element.querySelectorAll('p')].map(p => p.getBoundingClientRect());
      return [first.height, middle.top - first.bottom, last.top - middle.bottom, last.height]
        .map(size => Math.round(size / middle.height * 100) / 100);
    });
    assert.deepEqual(lines, [2, 1, 2, 2], 'Soft breaks, one and two empty lines, and a Markdown hard break keep their heights');
  }
  await panel.locator('[data-edit-question]').click();
  assert.equal(await panelInput().inputValue(), multiline);
  pass('Sent questions preserve line breaks and blank lines at both reading scales and reopen unchanged');

  const numberedQuestion = [
    '1. Disclosure', 'Reference in English.',
    '1. 信息披露', '中文参考文献。', '',
    '2. Ownership', 'Reference in English.',
    '2. 所有权', '中文参考文献。', '',
    '7. Appendix', '', '   4. Example', '   4. 示例',
  ].join('\n');
  await panelInput().fill(numberedQuestion);
  await panelInput().press('Enter');
  await panelInput().waitFor({ state: 'detached' });
  assert.equal((await data('draft-agent')).question, numberedQuestion);
  for (const surface of [card('draft-agent').locator('.conversation-user-message'), panel.locator('[data-conversation-user-message]')]) {
    const ordinals = await surface.locator('ol').evaluateAll(lists => lists.map(list => {
      let next = list.start;
      return [...list.children].map(item => {
        if (item.hasAttribute('value')) next = item.value;
        return next++;
      });
    }));
    assert.deepEqual(ordinals, [[1, 1, 2, 2, 7], [4, 4]], 'The preview preserves paired, skipped and nested source numbers');
  }
  await page.screenshot({ path: `${output}/numbered-question.png`, animations: 'disabled' });
  // Opening another node's details did not change the canvas selection.
  await blank();
  await card('draft-agent').locator('[data-edit-question]').click();
  assert.equal(await canvasInput('draft-agent').inputValue(), numberedQuestion);
  await card('draft-agent').locator('[data-edit-cancel]').click();
  pass('The canvas and details show authored list numbers and reopening the editor restores the exact source');

  await blank();
  await card(nodeId).locator('[data-edit-question]').click();
  await canvasInput().fill('在画布修订问题');
  await settle();
  await card(nodeId).locator('[data-edit-toggles] [data-show-question-bubble]').click();
  await settle();
  assert.equal(await bubble(card(nodeId)).locator('p').innerText(), '在画布修订问题');
  assert.equal((await data()).question, '只明确发送一次');
  assert.equal((await data()).response, 'Fixture answer');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 3);
  const exportedBubble = await bubble(card(nodeId)).evaluate(async element => {
    const { clonePassiveElement } = await window.__importLive('/src/lib/canvas-html-surface.ts');
    return (await clonePassiveElement(element)).textContent;
  });
  assert.equal(exportedBubble, '只明确发送一次');
  await bubble(card(nodeId)).dblclick();
  assert.equal(await canvasInput().inputValue(), '在画布修订问题');
  await canvasInput().press('Enter');
  await canvasInput().waitFor({ state: 'detached' });
  assert.equal((await data()).question, '在画布修订问题');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 4);
  pass('Enter submits a revised question once from either surface');

  await page.evaluate(id => {
    window.__ui.getState().setPanelOpen(false);
    const preview = document.createElement('canvas').toDataURL('image/png').split(',')[1];
    const attachments = ['image_01.png', 'image_02.png'].map(name => ({
      id: name, name, type: 'image/png', size: preview.length, content: preview,
    }));
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === id ? { ...node,
      data: { ...node.data, attachments, detailLevel: 'compact', isCollapsed: true, interruptedResponses: [true] },
    } : node) }));
    window.getSelection().removeAllRanges();
  }, nodeId);
  await setViewport(.6);
  await card(nodeId).locator('[data-node-overview-surface]').click({ button: 'right' });
  await page.locator('[data-node-context-menu]').getByRole('button', { name: /聊天气泡|chat bubble/i }).click();
  assert.equal(await bubble(card(nodeId)).innerText(), '在画布修订问题');
  assert.equal(await card(nodeId).locator('[data-question-attachment] img').count(), 2);
  assert.deepEqual((await data()).interruptedResponses, [true]);
  assert.equal((await data()).response, 'Fixture answer');
  assert.equal(await page.evaluate(() => window.__draftSurfaceSends.length), 4);
  pass('The node menu reveals a bubble even from compact detail with a stopped answer and two image attachments');

  assert.deepEqual(errors, [], 'No page errors');
  assert.deepEqual(writes, [], 'No real API writes');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes }, null, 2));
  await context.close();
  await browser.close();
}
