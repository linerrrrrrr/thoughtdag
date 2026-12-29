// Replay the stopped-turn interaction sequence on the real canvas, with the
// details of a different turn kept open throughout. No model or user data.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const url = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5175');
const output = 'local-tests/node-height-interactions';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1918, height: 1030 },
  locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const errors = [], requests = [], log = [];
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => {
  const request = route.request(), target = new URL(request.url());
  if (request.method() === 'POST' && target.pathname.startsWith('/api/')) requests.push(target.pathname);
  return target.origin !== url.origin || target.pathname.startsWith('/api/') ? route.abort() : route.continue();
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const page = await newIsolatedCanvasPage(context);
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);
const golden = 517 / ((1 + Math.sqrt(5)) / 2);
const zoom = 20 / (345.64 - golden);
const card = page.locator('.react-flow__node[data-id="target"]');
const other = page.locator('.react-flow__node[data-id="reader"]');
const highlight = card.locator('[data-highlight-disclosure]');
const metadata = card.locator('[data-node-metadata-toggle]');
const fit = page.locator('[data-node-format-fit-content]');
const heightField = page.locator('[data-node-format-field="height"]');
const settle = async () => {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(120);
};
const seed = async (height, response = '（已停止生成）', displaySummary) => {
  await page.evaluate(({ height, response, displaySummary }) => {
    const turn = { detailLevel: 'full', isCollapsed: false, isEditing: false, isLoading: false,
      isEditingResponse: false, highlights: [], highlightMode: 'tag', attachments: [], model: 'example',
      roleMode: 'inherit', includedAttachmentIds: [], excludedAttachmentIds: [], tokenCount: 0 };
    const nodes = [
      { id: 'reader', type: 'thought', dragHandle: '.drag-handle', width: 632, height: 390,
        position: { x: 2633.88, y: 398.38 }, data: { ...turn, question: '', response: '', responses: [], responseIndex: -1 } },
      { id: 'target', type: 'thought', dragHandle: '.drag-handle', width: 517, height,
        position: { x: 2633.88, y: 896.38 }, data: { ...turn, question: '阅读本画布，我需要答题对PCA的理解',
          displaySummary, response, responses: [response], responseIndex: 0, responseDurationsMs: [1040], reasonings: ['核对问题和上下文。'],
          generatedAts: ['2026-12-21T16:33:00+08:00'], interruptedResponses: [true] } },
    ];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    ui.setPanelOpen(true, 'reader');
    document.documentElement.dataset.theme = 'dark';
  }, { height, response, displaySummary });
  await card.waitFor();
  await page.locator('[data-focus-panel]').waitFor();
  await settle();
  await page.evaluate(zoom => window.__rf.setViewport({ x: 480 - 2633.88 * zoom, y: 515 - 896.38 * zoom, zoom }, { duration: 0 }), zoom);
  await settle();
};
const near = (actual, expected, label, epsilon = 0.08) => {
  assert.ok(Math.abs(actual - expected) < epsilon, label + ': expected ' + expected + ', got ' + actual);
};
const grip = async (edge = 'height') => {
  const b = await card.locator('[data-node-resize="' + edge + '"]').boundingBox();
  const x = Math.round(b.x + b.width * (edge === 'height' ? .62 : .5)), y = Math.round(b.y + b.height * .5);
  await page.mouse.move(x, y);
  const cursor = await page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)).cursor, { x, y });
  assert.equal(cursor, edge === 'height' ? 'ns-resize' : 'ew-resize');
  return { x, y };
};
const doubleClick = async () => {
  const { x, y } = await grip();
  await page.mouse.dblclick(x, y, { delay: 35 });
};
const toggle = async control => {
  const wasOpen = await control.getAttribute('aria-expanded');
  await control.click({ position: { x: 52, y: 13 } });
  assert.equal(await control.getAttribute('aria-expanded'), String(wasOpen !== 'true'));
};
const read = () => card.evaluate(wrapper => {
  const root = wrapper.querySelector('.conversation-node');
  const state = window.__store.getState(), ui = window.__ui.getState();
  const n = state.nodes.find(item => item.id === 'target');
  const camera = window.__rf.getViewport(), rect = root.getBoundingClientRect();
  const find = selector => root.querySelector(selector);
  const reachable = el => {
    if (!el || !el.checkVisibility({ visibilityProperty: true }) || el.closest('[inert]')) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false;
    for (let p = el.parentElement; p && p !== wrapper; p = p.parentElement) {
      const b = p.getBoundingClientRect();
      if (getComputedStyle(p).overflowY !== 'visible' && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return false;
    }
    return true;
  };
  const footer = find('[data-node-response-footer]');
  const buttons = [...footer.querySelectorAll('button')].filter(el => el.offsetWidth);
  const field = document.querySelector('[data-node-format-field="height"]');
  return { height: +(rect.height / camera.zoom).toFixed(2), width: +(rect.width / camera.zoom).toFixed(2),
    left: Math.round(rect.left), top: Math.round(rect.top), position: n.position, camera, stored: n.height,
    mode: n.data.fitContentHeight ? 'fit' : n.height == null ? 'auto' : 'fixed',
    restore: n.data.heightBeforeFit?.height, lock: !!n.data.lockAspectRatio, history: state.historyIndex,
    readout: field && (field.value || field.placeholder), reader: ui.panelOpen && ui.panelNodeId,
    selected: [...state.selectedNodeIds], titleFocus: document.activeElement === find('[data-node-title-input]'),
    stop: reachable(find('[data-node-generation-stopped]')), send: reachable(find('[data-ask-submit]')),
    duration: reachable(find('[data-reasoning-toggle]')), save: reachable(find('[data-node-metadata-save]')),
    cancel: reachable(find('[data-node-metadata-cancel]')), modes: reachable(find('.node-highlight-modes button')),
    actions: buttons.length, footer: buttons.length > 0 && buttons.every(reachable),
    hidden: find('[data-thought-body]').inert, selection: window.getSelection().toString(),
    highlightMode: n.data.highlightMode, other: state.nodes.find(item => item.id === 'reader').position };
});
const step = async (name, height, history, mode = 'fixed', { selected = true, hidden = false, shot = true } = {}) => {
  await settle();
  const s = await read();
  console.log(name, s.mode, s.height, s.readout, s.hidden ? 'editor only' : [s.send, s.footer]);
  log.push({ name, ...s });
  if (shot) await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
  near(s.height, height, name);
  near(s.width, 517, name);
  assert.deepEqual([s.left, s.top], [480, 515], name);
  assert.deepEqual(s.position, { x: 2633.88, y: 896.38 });
  assert.deepEqual(s.other, { x: 2633.88, y: 398.38 });
  assert.deepEqual(s.camera, log[0].camera);
  assert.equal(s.reader, 'reader');
  assert.equal(s.history, history, name);
  assert.equal(s.mode, mode);
  assert.equal(s.lock, false);
  assert.equal(s.selection, '');
  assert.equal(s.highlightMode, 'tag');
  assert.equal(s.stop, true, 'The stopped state is readable');
  assert.deepEqual(s.selected, selected ? ['target'] : []);
  assert.equal(s.hidden, hidden);
  if (s.titleFocus) assert.ok(s.save && s.cancel, 'The form actions remain reachable');
  assert.equal(s.send, !hidden, 'The send button is fully inside the active viewport');
  assert.equal(s.footer, !hidden, 'The response controls stay whole');
  if (selected && mode !== 'fixed') assert.equal(s.readout, mode === 'fit' ? '适应' : '自动');
  if (selected && mode === 'fixed') near(Number(s.readout), height, 'Property readout');
  return s;
};

try {
  await page.goto(url.href, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await seed(351.86);
  await page.mouse.move(405, 690);
  const start = await step('01-start', 351.86, 0, 'fixed', { selected: false });
  assert.equal(start.actions, 1, 'An empty stop has no copy or edit command');
  for (const [name, target] of [['02-model', card.locator('[data-model-picker-trigger]')],
    ['03-question', card.locator('[data-canvas-question-editor]')], ['04-highlight-hover', highlight]]) {
    await target.hover();
    assert.equal(await target.evaluate(el => getComputedStyle(el).cursor), name === '03-question' ? 'text' : 'pointer');
    assert.equal(await target.evaluate(el => el.contains(document.activeElement)), false);
    await step(name, 351.86, 0, 'fixed', { selected: false });
  }
  await toggle(highlight);
  await heightField.waitFor();
  assert.ok((await step('05-highlight', 351.86, 0)).modes);
  assert.ok(await other.evaluate(el => el.classList.contains('focus-dim')));
  await toggle(highlight);
  await step('06-closed', 351.86, 0);
  await toggle(metadata);
  assert.ok((await step('07-metadata', 351.86, 0, 'fixed', { hidden: true })).titleFocus);
  await toggle(metadata);
  await step('08-closed', 351.86, 0);
  await grip('width');
  await step('09-right', 351.86, 0);
  await page.mouse.move(930, 720);
  await grip();
  await step('10-bottom', 351.86, 0);
  await doubleClick();
  await settle();
  const natural = (await read()).height;
  assert.equal((await step('11-fit', natural, 1, 'fit')).restore, 351.86);
  assert.match(await fit.getAttribute('data-tooltip'), /351\.86/);
  for (const [open, close, control] of [['12-fit-highlight', '13-fit-closed', highlight], ['14-fit-metadata', '15-fit-closed', metadata]]) {
    await toggle(control);
    await settle();
    const taller = (await read()).height;
    assert.ok(taller > natural + 20);
    const expanded = await step(open, taller, 1, 'fit');
    assert.ok(expanded.duration, 'An open section leaves the full answer pane in view');
    if (control === metadata) assert.ok(expanded.titleFocus);
    else assert.ok(expanded.modes);
    await toggle(control);
    await step(close, natural, 1, 'fit');
  }
  await other.locator('[data-model-picker-trigger]').hover();
  await step('16-other-model', natural, 1, 'fit');
  await page.locator('[data-node-format-golden-ratio="1.618"]').click();
  await step('17-golden', golden, 2);
  const { x, y } = await grip();
  await step('18-before-drag', golden, 2);
  await page.mouse.down();
  for (const dy of [7, 19, 20]) {
    await page.mouse.move(x, y + dy, { steps: 3 });
    const preview = await step('19-drag-' + dy, golden + dy / zoom, 2);
    near(preview.stored, golden, 'Resize is a preview until release');
  }
  await page.mouse.up();
  const fixed = await step('20-release', 345.64, 3);
  await doubleClick();
  assert.equal((await step('21-fit-again', natural, 4, 'fit')).restore, fixed.stored);
  await page.mouse.move(920, 910);
  await step('22-leave', natural, 4, 'fit');
  assert.match(await fit.getAttribute('data-tooltip'), /345\.64/);
  await fit.click();
  await step('23-restore', 345.64, 5);

  // Check the same gestures beyond the recorded end, including equal pixel
  // heights that have different disclosure behavior.
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  assert.equal((await read()).restore, fixed.stored);
  await page.evaluate(() => window.__store.getState().redo());
  await settle();
  assert.equal((await read()).stored, fixed.stored);
  await page.mouse.click(405, 690);
  await seed(undefined, undefined, '已有摘要');
  await toggle(highlight);
  await heightField.waitFor();
  await step('24-auto-highlight', natural, 0, 'auto');
  await toggle(highlight);
  await toggle(metadata);
  await step('25-auto-metadata', natural, 0, 'auto', { hidden: true });
  await toggle(metadata);
  await fit.click();
  await step('26-auto-fit', natural, 1, 'fit');
  assert.equal(await fit.getAttribute('data-tooltip'), '恢复自动预览');
  await toggle(metadata);
  await settle();
  const editing = await read();
  assert.ok(editing.height > natural);
  const summary = card.locator('[data-node-summary-input]');
  assert.equal(await summary.inputValue(), '已有摘要');
  await summary.fill('草稿换行不改变节点高度。\n'.repeat(12));
  await settle();
  assert.equal((await read()).height, editing.height);
  await summary.fill('');
  await toggle(metadata);
  await doubleClick();
  await step('27-auto-restored', natural, 2, 'auto');
  await toggle(metadata);
  assert.equal(await summary.inputValue(), '');
  await page.keyboard.press('Escape');
  await settle();
  assert.equal(await metadata.getAttribute('aria-expanded'), 'false');
  await heightField.fill('240');
  await heightField.press('Enter');
  await settle();
  const small = await read();
  assert.equal(small.stored, 240);
  assert.ok(small.stop && small.send, 'The minimum card has a complete send action');
  await toggle(highlight);
  await step('28-minimum-highlight', 240, 3, 'fixed', { hidden: true });
  await toggle(highlight);
  await settle();
  assert.ok((await read()).send);
  await page.mouse.click(405, 690);
  await seed(golden, '已经生成的一部分正文。');
  await toggle(highlight);
  await heightField.waitFor();
  await toggle(highlight);
  const partial = await step('29-partial', golden, 0);
  assert.ok(partial.actions >= 3, 'A real partial answer keeps copy and edit');
  await doubleClick();
  await settle();
  const answer = card.locator('[data-conversation-answer]');
  assert.match(await answer.innerText(), /已经生成/);
  assert.ok((await read()).height > natural);
  const handle = await grip();
  await page.mouse.down();
  await page.mouse.move(handle.x, handle.y - 28, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle();
  const cancelled = await read();
  assert.equal(cancelled.mode, 'fit');
  assert.equal(cancelled.history, 1);
  near(cancelled.restore, golden, 'Cancel preserves the original height');
  await fit.click();
  const split = card.locator('[data-conversation-split="node"]');
  await split.hover();
  await page.mouse.wheel(0, 200);
  await settle();
  assert.ok(await split.evaluate(el => el.scrollTop > 0), 'The short question scrolls to the answer');
  assert.deepEqual((await read()).camera, start.camera);
  assert.ok((await read()).footer);
  await page.mouse.click(405, 690);
  await seed(undefined);
  await toggle(highlight);
  await heightField.waitFor();
  await toggle(highlight);
  await fit.click();
  await toggle(highlight);
  await settle();
  assert.ok((await read()).height > natural);
  await fit.click();
  assert.equal(await highlight.getAttribute('aria-expanded'), 'true');
  await step('30-restore-open', natural, 2, 'auto');
  await toggle(highlight);
  await step('31-restore-closed', natural, 2, 'auto');
  // Even a browser-generated double click must be ignored if its second
  // press was a drag. Keep the events in the same native click sequence.
  const edge = await grip();
  await page.mouse.click(edge.x, edge.y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.move(edge.x, edge.y - 5);
  await page.mouse.up({ clickCount: 2 });
  await step('32-short-drag', natural - 5 / zoom, 3);
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log('PASS stopped turn height replay');
} catch (error) {
  await page.screenshot({ path: output + '/failure.png' });
  throw error;
} finally {
  await writeFile(output + '/measurements.json', JSON.stringify({ log, requests, errors }, null, 2));
  await browser.close();
}
