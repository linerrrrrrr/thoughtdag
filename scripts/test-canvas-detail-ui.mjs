// Wheel routing and manual detail regression. Isolated browser storage; no model calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/canvas-detail';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [], writes = [], checks = [];
page.on('pageerror', (error) => errors.push(error.message));
await context.route('**/api/**', (route) => {
  // The file node in this browser-only graph uses its fixture text, independent of any local document host.
  if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/agents/document') {
    return route.fulfill({ status: 404, body: '' });
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
  writes.push(`${route.request().method()} ${route.request().url()}`);
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const check = (name) => { checks.push(name); console.log(`PASS ${name}`); };
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 0.001, `${message}: ${a} != ${b}`);
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const node = (id = 'detail-thought') => page.locator(`.react-flow__node[data-id="${id}"]`);
const detail = (id = 'detail-thought') => node(id).locator('[data-node-detail-level]').first().getAttribute('data-node-detail-level');
const setViewport = async (zoom = 1) => {
  await page.evaluate((zoom) => window.__rf.setViewport({ x: 100, y: 160, zoom }, { duration: 0 }), zoom);
  await page.waitForTimeout(100);
};
const panel = () => page.locator('[data-canvas-detail-panel]');
const detailTrigger = page.locator('[data-canvas-detail-trigger]');
const confirmedRegion = () => page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
const marqueePaint = () => page.locator('[data-selection-region-surface]').evaluate(surface => {
  const style = getComputedStyle(surface);
  const { x, y, width, height } = surface.getBoundingClientRect();
  return { x, y, width, height, stroke: style.borderTopStyle, color: style.borderTopColor, weight: style.borderTopWidth, fill: style.backgroundColor };
});
const assertDetailOwnsDock = async () => {
  assert.equal(await page.locator('[data-selection-target-control], [data-selection-properties]').count(), 0);
  await page.waitForFunction(() => {
    const toolbar = document.querySelector('[data-top-toolbar]').getBoundingClientRect();
    const card = document.querySelector('[data-canvas-detail-panel]').getBoundingClientRect();
    const style = getComputedStyle(document.documentElement);
    const inset = parseFloat(style.getPropertyValue('--spacing-canvas-inset')) * parseFloat(style.getPropertyValue('--ui-scale'));
    return Math.abs(card.right - toolbar.right) < 1.5 && Math.abs(card.top - toolbar.bottom - inset) < 1.5;
  });
};
const resumeMarquee = async target => {
  assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
  const box = await page.locator('[data-selection-region]').boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + box.width / 2, box.y + 5);
  const button = page.locator(`[data-selection-target="${target}"]`);
  await button.waitFor();
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
};
const openPanel = async () => {
  if (await panel().isVisible()) return;
  if (await detailTrigger.isVisible()) await detailTrigger.click();
  else {
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-menu-detail]').click();
  }
};
const globalDetail = async (value) => {
  await page.evaluate(() => {
    const store = window.__store.getState();
    window.__canvasEditing.getState().setSelectionRegion(null);
    if (store.selectedNodeIds.length) store.setSelectedNodeId(null);
    if (store.edges.some(edge => edge.selected)) store.setEdges(store.edges.map(edge => ({ ...edge, selected: false })));
  });
  await openPanel();
  await panel().getByRole('radiogroup', { name: '全局详细程度', exact: true }).locator(`[data-canvas-detail="${value}"]`).click();
  await page.waitForTimeout(100);
};
const setSingleDetail = async (value) => {
  if (await panel().isVisible()) await page.keyboard.press('Escape');
  await node().click({ button: 'right', position: { x: 12, y: 5 } });
  await page.locator(`[data-node-detail-controls="detail-thought"] [data-node-detail="${value}"]`).click();
  await page.keyboard.press('Escape');
};
const assertDetailPanel = async (label) => {
  const options = [label === '全局详细程度' ? '随缩放' : '跟随全局', '简略', '摘要', '完整'];
  const group = panel().getByRole('radiogroup', { name: label, exact: true });
  await group.waitFor();
  assert.equal(await group.getByRole('radio').count(), options.length);
  assert.equal((await panel().innerText()).replace(/\s+/g, ' '), [label, ...options].join(' '));
};
const assertCentered = async (before, message) => {
  const after = await viewport();
  const { width, height } = await page.locator('.react-flow').boundingBox();
  near((width / 2 - before.x) / before.zoom, (width / 2 - after.x) / after.zoom, `${message} center x`);
  near((height / 2 - before.y) / before.zoom, (height / 2 - after.y) / after.zoom, `${message} center y`);
  return after;
};
const wheel = async (locator, { modifier = 'Control', dy = 100, dx = 0, point } = {}) => {
  const box = await locator.boundingBox();
  assert.ok(box, 'Wheel target is visible');
  await page.mouse.move(box.x + (point?.x ?? Math.min(50, box.width / 2)), box.y + (point?.y ?? Math.min(40, box.height / 2)));
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.wheel(dx, dy);
  if (modifier) await page.keyboard.up(modifier);
  await page.waitForTimeout(200);
};

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5184', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.equal(await page.evaluate(() => window.__ui.getState().wheelPans), true);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    const response = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 条分析：完整内容需要保留，缩放和显示设置不能修改模型上下文。`).join('\n\n');
    const data = (question, extra = {}) => ({ question, response, responses: [response], responseIndex: 0,
      summaries: ['保留内容与位置，分别控制缩放和信息详细程度。'],
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 400,
      highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      roleMode: 'inherit', ...extra });
    const nodes = [
      { id: 'detail-thought', type: 'thought', position: { x: 0, y: 0 }, data: data('如何独立调整缩放和信息详细程度？', { displayName: '研究问题' }) },
      { id: 'detail-note', type: 'thought', position: { x: 650, y: 0 }, width: 440, data: data('# 材料笔记\n\n' + response, { stepKind: 'markdown', displayName: '分析材料' }) },
      { id: 'detail-file', type: 'thought', position: { x: 1250, y: 0 }, width: 440, data: data('', { stepKind: 'file', displayName: '数据文件', attachments: [{ id: 'text', name: 'sample.csv', size: 30, type: 'text/csv', content: 'month,value\n1,2', extractedText: 'month,value\n1,2' }] }) },
      { id: 'detail-link', type: 'thought', position: { x: 1800, y: 0 }, width: 440, data: data(response, { stepKind: 'link', displayName: '来源网页', linkUrl: 'https://example.com/source', linkTitle: '来源网页' }) },
    ];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__ui.getState().setPanelOpen(false);
  });
  // Inserting the fixture focuses its newest node before wheel checks can position the camera.
  await page.waitForTimeout(650);
  await setViewport();
  await node().waitFor();
  const contentBefore = await page.evaluate(() => window.__store.getState().nodes.map(({ id, position, data }) => ({ id, position, question: data.question, response: data.response, responses: data.responses })));
  await page.mouse.move(1250, 700);
  const beforePan = await viewport();
  await page.mouse.wheel(60, 120);
  await page.waitForTimeout(200);
  const afterPan = await viewport();
  near(afterPan.zoom, beforePan.zoom, 'Ordinary wheel does not zoom');
  assert.ok(afterPan.x !== beforePan.x && afterPan.y !== beforePan.y);
  check('Fresh default pans with both wheel axes');

  await globalDetail('full');
  await page.keyboard.press('Escape');
  await setViewport();
  const body = node().locator('[data-conversation-split-answer]');
  await wheel(body, { modifier: null });
  assert.ok(await body.evaluate((el) => el.scrollTop > 0), 'Plain wheel reads node text');
  near((await viewport()).zoom, 1, 'Plain text scroll preserves zoom');
  const textScroll = await body.evaluate((el) => el.scrollTop);
  const beforeText = await viewport();
  await wheel(body);
  assert.ok((await assertCentered(beforeText, 'Node text')).zoom < beforeText.zoom);
  assert.equal(await body.evaluate((el) => el.scrollTop), textScroll);
  near(await page.evaluate(() => window.visualViewport.scale), 1, 'Browser viewport does not zoom');
  check('Ctrl wheel over nowheel text zooms around canvas center without scrolling text');

  await setViewport();
  await node().locator('[data-edit-question]').click();
  const input = node().locator('textarea').first();
  await input.fill('尚未提交的输入草稿');
  const beforeInput = await viewport();
  await wheel(input);
  await assertCentered(beforeInput, 'Editor');
  assert.equal(await input.inputValue(), '尚未提交的输入草稿');
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('compact'));
  await page.waitForTimeout(100);
  assert.equal(await detail(), 'full', 'Active editor is never replaced by compact display');
  await globalDetail('full');
  await page.keyboard.press('Escape');
  await node().locator('[data-edit-question]').click();
  assert.equal(await input.inputValue(), '尚未提交的输入草稿', 'Outside dismissal retains the draft');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check('Editor keeps focus and draft through zoom and detail changes');

  await globalDetail('full');
  await page.keyboard.press('Escape');
  for (const [target, point] of [[page.locator('.react-flow__pane'), { x: 900, y: 800 }], [page.locator('.react-flow__minimap'), undefined]]) {
    await setViewport();
    const before = await viewport();
    await wheel(target, { dy: -100, point });
    assert.ok((await assertCentered(before, 'Pane/minimap')).zoom > before.zoom);
  }
  await page.evaluate(() => window.__ui.getState().setWheelPans(false));
  await setViewport();
  const beforeOff = await viewport();
  await wheel(body);
  await assertCentered(beforeOff, 'Pan opt-out');
  check('Modified wheel stays centered on pane/minimap and with ordinary pan disabled');

  for (const deltaMode of [0, 1, 2]) {
    await setViewport();
    const before = await viewport();
    await body.dispatchEvent('wheel', { deltaY: deltaMode === 0 ? 30 : 1, deltaMode, ctrlKey: true, bubbles: true, cancelable: true });
    await page.waitForTimeout(80);
    assert.ok((await assertCentered(before, `deltaMode ${deltaMode}`)).zoom < before.zoom);
  }
  await setViewport(2);
  await page.locator('.react-flow').dispatchEvent('wheel', { deltaY: -1000, ctrlKey: true, bubbles: true, cancelable: true });
  near((await viewport()).zoom, 2, 'Maximum zoom');
  await setViewport(0.04);
  await page.locator('.react-flow').dispatchEvent('wheel', { deltaY: 1000, ctrlKey: true, bubbles: true, cancelable: true });
  near((await viewport()).zoom, 0.04, 'Minimum zoom');
  check('Pixel/line/page deltas work and zoom limits are respected');

  await setViewport(0.25);
  await globalDetail('auto');
  assert.equal(await detail(), 'compact');
  const levels = panel().getByRole('radiogroup');
  const radio = value => levels.locator(`[data-canvas-detail="${value}"]`);
  await panel().focus();
  await page.keyboard.press('Tab');
  assert.equal(await radio('auto').evaluate(el => document.activeElement === el && el.checked), true);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await radio('full').isChecked(), true);
  assert.equal(await detail(), 'full', 'Arrow selection immediately updates the canvas');
  await page.keyboard.press('ArrowRight');
  assert.equal(await radio('auto').isChecked(), true, 'Arrows wrap around the four levels');
  await page.keyboard.press('Tab');
  assert.equal(await levels.evaluate(el => el.contains(document.activeElement)), false);
  check('Canvas detail is one keyboard stop with immediate arrow selection');
  await globalDetail('summary');
  for (const id of ['detail-thought', 'detail-note', 'detail-file', 'detail-link']) assert.equal(await detail(id), 'summary');
  assert.equal(await node().locator('[data-node-preview]').count(), 1, 'Fixed summary includes preview at distant zoom');
  await globalDetail('full');
  const rowCount = () => levels.getByRole('radio').evaluateAll(items => new Set(items.map(el => Math.round(el.getBoundingClientRect().y))).size);
  assert.equal(await rowCount(), 1, 'Short labels fit on one row');
  const geometry = await levels.evaluate(group => {
    const style = getComputedStyle(group);
    const options = Array.from(group.querySelectorAll('label'), label => {
      const box = label.getBoundingClientRect();
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent.trim()) text = walker.nextNode();
      const range = document.createRange();
      range.selectNodeContents(text);
      const words = range.getBoundingClientRect();
      return { width: box.width, offset: (words.left + words.right - box.left - box.right) / 2 };
    });
    return { options, padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft] };
  });
  assert.deepEqual(geometry.padding, Array(4).fill('3px'), 'The track has 3 logical pixels of padding on every side');
  assert.equal(geometry.options.length, 4);
  for (const option of geometry.options) {
    assert.ok(Math.abs(option.width - geometry.options[0].width) < 1, 'All four detail options have equal widths');
    assert.ok(Math.abs(option.offset) < 1, 'Each text label is centered within its own option');
  }
  check('Global detail uses four equal, centered options with an even track inset');
  for (const id of ['detail-thought', 'detail-note', 'detail-file', 'detail-link']) assert.equal(await detail(id), 'full');
  assert.ok((await node().textContent()).includes('第 20 条分析'), 'Full mode renders full answer, not its summary');
  check('Global detail overrides zoom for thought, Markdown, file and link nodes');

  await assertDetailPanel('全局详细程度');
  await setSingleDetail('summary');
  assert.equal(await detail(), 'summary');
  await globalDetail('compact');
  assert.equal(await detail(), 'summary');
  assert.equal(await detail('detail-note'), 'compact');
  await setViewport(1.2);
  assert.equal(await detail(), 'summary');
  await page.evaluate(() => window.__store.getState().undo());
  await page.waitForTimeout(100);
  assert.equal(await detail(), 'compact');
  await page.evaluate(() => window.__store.getState().redo());
  await page.waitForTimeout(100);
  assert.equal(await detail(), 'summary');
  check('Node lock wins over zoom/global changes and supports undo/redo');

  await setSingleDetail('auto');
  assert.equal(await detail(), 'compact');
  await globalDetail('auto');
  assert.equal(await detail(), 'full');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-canvas-detail-trigger]').evaluate((el) => document.activeElement === el), true);
  check('Unlock restores global/automatic detail; Escape returns focus');

  await setViewport(0.6);
  await setSingleDetail('summary');
  assert.equal(await detail(), 'summary');
  await node().locator('[data-node-details="detail-thought"]').click();
  await page.locator('[data-focus-panel]').waitFor();
  assert.equal(await detail(), 'summary', 'Reading preserves lock');
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  check('Right-click sets detail; the details action reads without changing the lock');

  await setViewport(0.35);
  await globalDetail('full');
  await page.keyboard.press('Escape');
  await node().click({ position: { x: 15, y: 8 } });
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await radio('compact').click();
  assert.equal(await detail(), 'compact');
  assert.equal(await detail('detail-note'), 'full');
  assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
  await radio('summary').click();
  await page.keyboard.press('Escape');
  await page.mouse.click(1000, 800);
  check('A directly selected single node gets the same four local choices as a group');

  await page.evaluate(() => window.__store.getState().setEdges([
    { id: 'detail-edge', type: 'smoothstep', source: 'detail-note', sourceHandle: 'continue', target: 'detail-thought', targetHandle: 'top' },
  ]));
  await page.locator('.react-flow__edge[data-id="detail-edge"] .react-flow__edge-path').waitFor({ state: 'attached' });
  const thought = await node().boundingBox(), note = await node('detail-note').boundingBox();
  await page.mouse.move(thought.x - 10, thought.y - 10);
  await page.mouse.down();
  await page.mouse.move(thought.x + thought.width + 10, thought.y + thought.height + 10, { steps: 10 });
  await page.mouse.up();
  await page.locator('[data-selection-target="nodes"]').waitFor();
  await page.locator('[data-selection-properties]').waitFor();
  const singleRegion = await confirmedRegion();
  assert.deepEqual(singleRegion.nodeIds, ['detail-thought']);
  assert.deepEqual(singleRegion.edgeIds, ['detail-edge']);
  const singlePaint = await marqueePaint();
  assert.equal(singlePaint.stroke, 'solid');
  assert.ok(!['transparent', 'rgba(0, 0, 0, 0)'].includes(singlePaint.fill));
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await assertDetailOwnsDock();
  assert.deepEqual(await marqueePaint(), singlePaint, 'Opening Detail preserves the filled rectangle, its outline and its position');
  await page.screenshot({ path: `${output}/detail-marquee-single.png` });
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['detail-thought']);
  assert.equal(await radio('summary').isChecked(), true, 'A single marquee hit edits the same node lock as a direct click');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-canvas-detail-panel], [data-selection-properties], [data-selection-target-control]').count(), 0);
  assert.deepEqual(await marqueePaint(), singlePaint);
  await resumeMarquee('nodes');
  await page.locator('[data-selection-properties]').waitFor();
  assert.deepEqual(await confirmedRegion(), singleRegion);
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await resumeMarquee('nodes');
  await page.locator('[data-selection-properties]').waitFor();
  assert.equal(await panel().count(), 0, 'Clicking the retained rectangle directly replaces Detail with its selection editor');
  check('Detail replaces the entire selection dock while the filled single-node marquee remains available for re-entry');
  await page.mouse.click(1000, 800);
  // Start on bare canvas outside the previous marquee's re-entry border.
  await page.mouse.move(thought.x - 24, Math.min(thought.y, note.y) - 24);
  await page.mouse.down();
  await page.mouse.move(Math.max(thought.x + thought.width, note.x + note.width) + 12,
    Math.max(thought.y + thought.height, note.y + note.height) + 12, { steps: 12 });
  await page.mouse.up();
  await page.locator('[data-selection-properties]').waitFor();
  const groupPaint = await marqueePaint();
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await assertDetailOwnsDock();
  assert.deepEqual(await marqueePaint(), groupPaint, 'The multi-node resize surface transfers its paint and geometry to the retained region');
  await page.screenshot({ path: `${output}/detail-marquee.png` });
  const selectedIds = () => page.evaluate(() => window.__store.getState().selectedNodeIds);
  assert.deepEqual(await selectedIds(), ['detail-thought', 'detail-note']);
  assert.equal(await levels.locator('input:checked').count(), 0, 'Different node locks have no shared radio value');
  assert.equal(await detailTrigger.getAttribute('data-tooltip'), '所选节点的详细程度 · 多个值');
  const originalRegion = await confirmedRegion();
  const originalMarkdownHeight = await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'detail-note').measured.height);
  await radio('compact').click();
  assert.equal(await detail(), 'compact');
  assert.equal(await detail('detail-note'), 'compact');
  await page.waitForFunction(height => window.__store.getState().nodes.find(node => node.id === 'detail-note').measured.height < height, originalMarkdownHeight);
  assert.deepEqual(await confirmedRegion(), originalRegion, 'Remeasuring a compact node preserves the captured area and all candidate types');
  await assertDetailOwnsDock();
  assert.equal(await detail('detail-file'), 'full');
  assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await detail(), 'summary');
  assert.equal(await detail('detail-note'), 'full', 'One undo restores each original node lock');
  await page.evaluate(() => window.__store.getState().redo());
  assert.equal(await radio('compact').isChecked(), true);
  await radio('auto').click();
  assert.equal(await detail(), 'full');
  assert.equal(await detail('detail-note'), 'full');
  assert.deepEqual(await selectedIds(), ['detail-thought', 'detail-note']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-selection-properties]').isVisible(), false);
  await resumeMarquee('nodes');
  await page.locator('[data-selection-target="edges"]').click();
  assert.deepEqual(await confirmedRegion(), originalRegion, 'Switching from the resized presentation to edges reuses the original area');
  assert.deepEqual(await selectedIds(), []);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id)), ['detail-edge']);
  assert.equal(await detailTrigger.isDisabled(), true, 'Selecting the enclosed edge disables the node command');
  assert.equal(await detailTrigger.getAttribute('aria-expanded'), 'false');
  await page.locator('[data-selection-target="frames"]').click();
  assert.equal(await detailTrigger.isDisabled(), true, 'A retained scope with zero matching frames is still a selection');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.locator('[data-toolbar-more]').click();
  assert.equal(await page.locator('[data-selection-target-control], [data-selection-properties]').count(), 0);
  assert.equal(await page.locator('[data-menu-detail]').isVisible(), true);
  assert.equal(await page.locator('[data-menu-detail]').isDisabled(), true, 'More respects the same command scope');
  await page.keyboard.press('Escape');
  await resumeMarquee('frames');
  await page.locator('[data-selection-target="nodes"]').click();
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await assertDetailOwnsDock();
  assert.equal(await radio('auto').isChecked(), true);
  assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.mouse.click(1000, 800);
  assert.deepEqual(await selectedIds(), []);
  assert.equal(await panel().isVisible(), false, 'Ending the selection closes its detail command');
  await openPanel();
  await assertDetailPanel('全局详细程度');
  assert.equal(await radio('full').isChecked(), true);
  check('Marquee detail uses the same four controls, edits only selected nodes and unlocks or undoes them together');

  await setSingleDetail('summary');
  await openPanel();
  await page.screenshot({ path: `${output}/detail-light.png` });
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.screenshot({ path: `${output}/detail-dark.png` });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.waitForTimeout(150);
  const bounds = await panel().boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 640 && bounds.y + bounds.height <= 900);
  await page.screenshot({ path: `${output}/detail-narrow.png` });
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: 'English', exact: true }).click();
  await page.keyboard.press('Escape');
  await openPanel();
  await levels.getByRole('radio', { name: 'Follow zoom' }).waitFor();
  assert.equal(await rowCount(), 2, 'Longer labels wrap into two pairs');
  await levels.screenshot({ path: `${output}/detail-english-narrow.png` });
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: '中文', exact: true }).click();
  await page.keyboard.press('Escape');
  check('Detail controls fit desktop and narrow viewports in both themes');

  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find((n) => n.id === 'detail-thought').data.detailLevel), 'summary', 'Lock remains in live graph');
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  const storedLock = await page.evaluate(async () => {
    const storage = window.__store.persist.getOptions();
    const saved = await storage.storage.getItem(storage.name);
    return saved.state.nodes.find((n) => n.id === 'detail-thought').data.detailLevel;
  });
  assert.equal(storedLock, 'summary', 'Lock is written with project data');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
  assert.equal(await page.evaluate(() => window.__ui.getState().wheelPans), false, 'Explicit opt-out survives reload');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find((n) => n.id === 'detail-thought').data.detailLevel), 'summary');
  check('Global detail, node locks, and explicit wheel preference persist across reload');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(({ id, position, data }) => ({ id, position, question: data.question, response: data.response, responses: data.responses }))), contentBefore);
  check('Display and wheel actions preserve content, versions and canvas positions');

  await page.setViewportSize({ width: 1600, height: 1000 });
  await setViewport(0.6);
  await page.evaluate(() => {
    window.__ui.getState().setCanvasDetail('full');
    window.__store.setState((state) => ({ nodes: state.nodes.map((item) => item.id === 'detail-thought' ? { ...item, data: { ...item.data, detailLevel: undefined, isCollapsed: true } } : item) }));
  });
  assert.equal(await detail(), 'full');
  assert.ok((await node().textContent()).includes('第 20 条分析'), 'Explicit full detail overrides saved collapsed presentation');
  check('Full detail exposes the answer even for a previously collapsed card');

  await page.evaluate(() => {
    const store = window.__store.getState();
    const frame = { ...store.nodes[0], id: 'detail-frame', width: 860, height: 660,
      position: { x: -60, y: -60 }, data: { ...store.nodes[0].data, stepKind: 'frame' } };
    store.setNodes([...store.nodes, frame]);
    store.setEdges([{ id: 'detail-edge', source: 'detail-thought', target: 'detail-note', selected: true }]);
    store.setSelectedNodeIds(['detail-thought', 'detail-frame']);
  });
  await openPanel();
  await assertDetailPanel('所选节点的详细程度');
  await radio('compact').click();
  assert.equal(await detail(), 'compact');
  assert.equal(await detail('detail-note'), 'full', 'A selected frame and edge do not bring in their nodes');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(item => item.id === 'detail-frame').data.detailLevel), undefined);
  await page.evaluate(() => window.__store.getState().setSelectedNodeIds(['detail-frame']));
  assert.equal(await detailTrigger.isDisabled(), true, 'Frame and edge alone cannot open node detail');
  assert.equal(await panel().isVisible(), false, 'The previously open node command closes when its scope becomes unavailable');
  await page.evaluate(() => window.__store.getState().setEdges([]));
  assert.equal(await detailTrigger.isDisabled(), true, 'One frame still cannot open node detail');
  assert.equal(await page.evaluate(() => window.__ui.getState().canvasDetail), 'full');
  check('Mixed selection only edits graph nodes and cannot fall through to global detail');

  await page.evaluate(() => {
    window.__projects.setState((state) => ({ projects: state.projects.map((project) => project.id === state.activeId ? { ...project, kind: 'paradigm' } : project) }));
    window.__store.setState((state) => ({ edges: [], nodes: state.nodes.filter((item) => item.id === 'detail-thought').map((item) => ({ ...item, data: { ...item.data, detailLevel: undefined, stepKind: 'prompt', instruction: '保留范式指令，不因为显示设置而改写。' } })) }));
    window.__store.getState().setSelectedNodeId('detail-thought');
  });
  await node().locator('textarea').waitFor();
  await globalDetail('summary');
  assert.equal(await detail(), 'summary');
  await setSingleDetail('summary');
  await globalDetail('compact');
  assert.equal(await detail(), 'summary');
  await page.keyboard.press('Escape');
  await node().locator('[data-node-overview]').dblclick();
  const instruction = node().locator('textarea');
  await instruction.fill('调整后的范式指令');
  await wheel(instruction);
  assert.equal(await detail(), 'full', 'Focused paradigm editor stays open');
  assert.equal(await instruction.inputValue(), '调整后的范式指令');
  await page.mouse.click(900, 800);
  assert.equal(await detail(), 'summary', 'Ending the edit restores the locked presentation');
  check('Paradigm nodes share detail locks and keep focused editors usable');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  check('No browser errors or API mutations');
  await writeFile(`${output}/report.json`, JSON.stringify({ checks, errors, writes }, null, 2));
} catch (error) {
  console.error('Browser errors:', errors);
  console.error('Page state:', await page.evaluate(() => ({ store: !!window.__store, flow: !!window.__rf, ui: !!window.__ui, text: document.body.innerText.slice(0, 1000) })).catch(() => null));
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
