// The camera can defer paragraph layout, but must not resize the surrounding controls a second time.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { sampleCanvasWheel } from './fixtures/canvas-wheel.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const url = process.env.APP_URL ?? 'http://127.0.0.1:5187';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1050 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const errors = [], failures = [];
await context.route('**/*', route => {
  const request = route.request(), target = new URL(request.url());
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) errors.push(request.method() + ' ' + target.pathname);
  if (target.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  if (target.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404, body: '' });
  return target.origin === new URL(url).origin && request.method() === 'GET' ? route.continue() : route.abort();
});
const page = await newIsolatedCanvasPage(context);
await page.routeWebSocket('**', socket => socket.close());
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(10000);

async function seed() {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__ui, undefined, { timeout: 60000 });
  await page.evaluate(() => {
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false);
    const make = (id, x, y, question, response) => ({
      id, type: 'thought', position: { x, y }, width: 560, height: 500, dragHandle: '.drag-handle',
      data: { question, response, responses: [response], responseIndex: 0, displayName: question,
        generatedBy: ['codex/codex/model-agent'], generatedEfforts: ['high'], detailLevel: 'full',
        highlights: [], attachments: [], isCollapsed: false, isEditing: false, isLoading: false },
    });
    const nodes = [
      make('east', 0, -700, '东岸的晨间记录', '早上跑步的人会在树下停下来喝水。'),
      make('west', -800, 0, '西岸的傍晚记录', '傍晚，家长和孩子更多地选择有遮阴的长椅。'),
      make('target', 0, 0, '如果将观察时间提前到七点，有哪些判断可能改变？',
        '早晨的树影会落在另一侧。先看座位上有没有晨露，再留意跑步者在哪些路口停下喝水，和傍晚等候家长的路线对比。'
        + Array.from({ length: 18 }, (_, i) => '\n\n第' + (i + 1) + '次记录，沿着地面的阴影边缘拍下同一组照片，比较椅面、脚下和过道。').join('')),
    ];
    const edges = ['east', 'west'].map((source, contextOrder) => ({
      id: 'from-' + source, source, target: 'target', type: 'smoothstep', data: { contextOrder },
    }));
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    window.__store.getState().setSelectedNodeId('target');
  });
  await page.locator('[data-context-sources-trigger="target"]').waitFor();
  await waitForInitialCamera(page);
  await page.evaluate(() => document.fonts.ready);
}

async function configure(layout, width, variant) {
  await page.evaluate(async ({ layout, width, variant }) => {
    const path = '/src/lib/connection-layout-preferences.ts';
    const module = performance.getEntriesByType('resource').find(item => new URL(item.name).pathname === path);
    const { useConnectionLayoutPreferences } = await import(module?.name ?? path);
    useConnectionLayoutPreferences.getState().setSettings(layout === 'auto' ? { enabled: false } : { enabled: true, layout });
    const data = variant === 'todo' ? {
      stepKind: 'todo', displayName: '早间现场记录', response: '', responses: [], highlights: [],
      todo: { groups: [{ id: 'route', title: '东岸', items: [
        { id: 'photo', title: '拍摄长椅和过道', done: false }, { id: 'map', title: '标注阴影位置', done: true },
      ] }], turns: [], revision: 0 },
    } : variant === 'expanded' ? { highlights: [{ id: 'shadow', text: '地面的阴影边缘' }], highlightMode: 'tag' } : {};
    window.__store.setState(state => ({ nodes: state.nodes.map(n => n.id === 'target'
      ? { ...n, width, data: { ...n.data, ...data } } : n) }));
    await window.__rf.setViewport({ x: 800 - width / 2, y: 275, zoom: 1 }, { duration: 0 });
  }, { layout, width, variant });
  await page.waitForFunction(({ layout, width }) => {
    const card = document.querySelector('.react-flow__node[data-id="target"] > [data-node-detail-level="full"]');
    return card && (card.dataset.connectionLayout ?? 'auto') === layout && !card.closest('[data-reading-zoom-pending]')
      && Math.abs(card.getBoundingClientRect().width - width) < .5;
  }, { layout, width });
  if (variant === 'expanded') {
    const card = page.locator('.react-flow__node[data-id="target"]');
    await card.locator('[data-highlight-disclosure]').click();
    await card.locator('[data-highlight-prompt-settings]').waitFor();
    await page.mouse.move(130, 350);
  }
  if (variant === 'todo') await page.locator('[data-todo-node="target"] [data-tick="photo"]').waitFor();
  await waitForInitialCamera(page);
}

// A collected control must still have a usable entry. Inspect the actual
// portal without invoking any document command or leaving it open for zoom.
async function checkHeaderMenu() {
  const card = page.locator('.react-flow__node[data-id="target"]');
  const trigger = card.locator('[data-node-header-menu][data-node-panel="target"]');
  assert.ok(await trigger.isVisible(), 'The node menu must be directly accessible');
  await trigger.click();
  const menu = page.locator('[data-node-context-menu][data-node-header-overflow][data-context-menu="anchor"]');
  await menu.waitFor();
  assert.equal(await trigger.getAttribute('aria-controls'), await menu.getAttribute('id'));
  for (const [headerSelector, menuSelector] of [
    ['[data-node-token-total]', '[data-node-token-total]'],
    ['[data-comp-bar]', '[data-comp-bar]'],
    ['[data-node-header-delete]', '[data-delete-node]'],
  ]) {
    const inline = await card.locator(headerSelector).isVisible();
    await menu.locator(menuSelector).waitFor({ state: inline ? 'hidden' : 'visible' });
  }
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.mouse.move(130, 350);
}

// Measure the rendered boxes, including controls collected by container queries.
function createReader() {
  const flow = document.querySelector('.react-flow');
  const target = flow.querySelector('.react-flow__node[data-id="target"]');
  const todo = !!target.querySelector('[data-todo-node]');
  const selectors = {
    header: '.thought-node-header',
    fold: '[data-node-header-fold]', foldIcon: '[data-node-header-fold] svg',
    remove: '[data-node-header-delete]', removeIcon: '[data-node-header-delete] svg',
    menu: '[data-node-header-menu][data-node-panel="target"]', menuIcon: '[data-node-header-menu][data-node-panel="target"] svg',
    label: '.node-reference-label', number: '[data-node-number]', sources: '[data-context-sources-trigger]',
    intake: '.node-input-region', heading: '.node-input-heading', intakeIcon: '.node-input-heading svg',
    source: '.input-source-name', action: '.input-source-action',
  };
  Object.assign(selectors, todo ? {
    kind: '[data-plan-kind]', title: '[data-plan-title]', rename: '[data-rename-plan]', reflow: '[data-reflow]',
    addGroup: '[data-add-group]', addTask: '[data-add-task]', tick: '[data-tick]', groupMenu: '[data-group-actions]',
  } : {
    model: '[data-node-header-model] .truncate', effort: '[data-node-header-effort]',
    tokens: '[data-node-token-total]', bar: '[data-comp-bar]',
    metadata: '[data-node-metadata-toggle]', metadataText: '[data-node-metadata-toggle] [data-disclosure-label]',
    highlights: '[data-highlight-disclosure]', pen: '[data-highlighter-toggle]',
    highlightSettings: '[data-highlight-prompt-settings]', deleteHighlight: '.node-highlight-item > .object-action-danger',
    highlightMode: '.node-highlight-modes button[aria-pressed="true"]',
    actions: '[data-node-response-footer]', regenerate: '[data-node-response-footer] button',
  });
  const header = target.querySelector('.thought-node-header');
  const labels = target.querySelector('.node-border-labels');
  return () => {
    const card = target.querySelector('[data-node-detail-level="full"]');
    const shell = card.getBoundingClientRect(), zoom = shell.width / card.offsetWidth;
    const rect = element => {
      const r = element?.getBoundingClientRect();
      if (!r?.width || !r.height || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
      return [r.left - shell.left, r.top - shell.top, r.width, r.height];
    };
    const boxes = {};
    for (const [key, selector] of Object.entries(selectors)) boxes[key] = rect(card.querySelector(selector));
    if (card.dataset.connectionLayout === 'dock') {
      const body = card.querySelector('.conversation-node-content');
      boxes.dockBody = rect(body);
      const style = getComputedStyle(body);
      const scale = body.getBoundingClientRect().width / body.offsetWidth;
      boxes.dockBorder = ['borderLeftWidth', 'borderTopWidth', 'borderTopLeftRadius'].map(key => parseFloat(style[key]) * scale);
    }
    const prose = {};
    if (!todo) {
      const range = document.createRange();
      range.selectNodeContents(card.querySelector('[data-conversation-user-message] p'));
      prose.question = range.getClientRects()[0].height;
      range.selectNodeContents(card.querySelector('[data-conversation-answer] p'));
      const lines = range.getClientRects();
      prose.lines = lines.length;
      prose.answer = lines[0].height;
    }
    return { zoom, boxes, ...prose, headerWidth: parseFloat(getComputedStyle(header).width),
      labelWidth: labels ? parseFloat(getComputedStyle(labels).width) : 0 };
  };
}

function verify(layout, width, { frames, wheels }, expectedZoom, variant) {
  const movingIndex = frames.findLastIndex(f => f.pending);
  const first = frames[0], moving = frames[movingIndex], stopped = frames.at(-1);
  const resting = frames.slice(movingIndex + 1);
  const name = (variant ?? layout) + ' ' + width + 'px at ' + Math.round(stopped.zoom * 100) + '%';
  const expect = (ok, message) => { if (!ok) failures.push(name + ' ' + message); };
  assert.ok(Math.abs(stopped.zoom - expectedZoom) < .03, name);
  const start = wheels.findLast(wheel => wheel.start).start;
  const todo = variant === 'todo';
  const required = ['header', 'fold', 'foldIcon', 'menu', 'menuIcon', 'sources', 'label'];
  if (todo) required.push('kind', 'title', 'rename', 'reflow', 'addGroup', 'addTask', 'tick', 'groupMenu');
  else required.push('model', 'effort', 'metadata', 'metadataText', 'highlights', 'pen', 'actions', 'regenerate');
  if (variant === 'expanded') required.push('highlightSettings', 'deleteHighlight', 'highlightMode');
  if (layout !== 'auto') required.push('intake', 'heading', 'intakeIcon', 'source', 'action');
  if (layout === 'dock') {
    required.push('dockBody');
    expect(stopped.boxes.dockBorder?.every(value => value > 0), 'missing dock body border or radius');
  }
  for (const key of required) expect(stopped.boxes[key], key + ' missing');
  // The badge rail and the header have different widths in fixed input layouts.
  // Compare each control to its own query container in local CSS pixels.
  const visible = {
    number: f => f.labelWidth >= 250,
    remove: f => f.headerWidth > 256,
    tokens: f => !todo && f.headerWidth > 430,
  };
  for (const [key, show] of Object.entries({ ...visible, removeIcon: visible.remove, bar: visible.tokens })) {
    expect(frames.every(frame => Boolean(frame.boxes[key]) === show(frame)), key + ' did not follow its container during zoom');
  }
  const controls = ['fold', 'menu', 'menuIcon', ...(todo ? ['rename', 'reflow', 'addTask'] : ['pen', 'regenerate'])];
  if (frames.every(frame => frame.boxes.remove)) controls.push('remove', 'removeIcon');
  for (const key of controls) {
    const size = first.boxes[key]?.[3] / Math.min(first.zoom, 1);
    expect(frames.every(frame => Math.abs(frame.boxes[key]?.[3] - size * Math.min(frame.zoom, 1)) < 1),
      key + ' did not follow the control scale during zoom');
  }
  let maxDrift = 0;
  for (const [key, before] of Object.entries(moving.boxes)) {
    const samples = resting.map(frame => frame.boxes[key]);
    if (samples.some(box => Boolean(box) !== Boolean(before))) {
      failures.push(name + ' ' + key + ' changed visibility after the wheel stopped');
      continue;
    }
    if (!before) continue;
    const drift = before.map((value, i) => Math.max(...samples.map(box => Math.abs(box[i] - value))));
    maxDrift = Math.max(maxDrift, ...drift);
    expect(drift.every(d => d < .5), key + ' drifted [' + drift.map(d => d.toFixed(2)) + '] px');
  }
  // While moving, the existing paragraph simply follows the camera. Once settled,
  // it rewraps at the final reading size. Text metrics include font pixel snapping.
  if (!todo) for (const field of ['question', 'answer']) {
    const projected = start[field] * moving.zoom / start.zoom;
    expect(Math.abs(moving[field] - projected) < 2, field + ' reflowed too soon, ' + moving[field] + ' vs ' + projected);
    const expectedLine = first[field] * Math.min(stopped.zoom, 1) / Math.min(first.zoom, 1);
    expect(Math.abs(stopped[field] - expectedLine) < 2, field + ' did not recover its reading size');
  }
  if (width === 320) expect(stopped.lines !== first.lines, 'narrow answer must rewrap');
  console.log(name, 'sampled', frames.length, 'frames, maximum control drift', maxDrift.toFixed(3), 'px,',
    wheels.filter(wheel => wheel.start).length, 'gesture(s)');
}

try {
  await seed();
  await page.mouse.move(130, 350);
  for (const [layout, width, variant] of [
    ['auto', 560], ['auto', 320], ['auto', 240], ['top', 560], ['sidebar', 680], ['dock', 700],
    ['auto', 560, 'expanded'], ['auto', 700, 'todo'],
  ]) {
    await configure(layout, width, variant);
    if (layout === 'auto' && !variant) await checkHeaderMenu();
    const bursts = [[-80, 1.56], [80, 1]];
    if (layout === 'auto' && width === 560 && !variant) bursts.push([80, .64], [-80, 1]);
    for (const [delta, expected] of bursts) verify(layout, width, await sampleCanvasWheel(page, delta, createReader), expected, variant);
  }
  assert.deepEqual(errors, [], 'Unexpected browser errors or network writes');
  assert.equal(failures.length, 0, failures.join('\n'));
  console.log('PASS conversation controls and input layouts stay aligned while paragraphs reflow after zoom');
} finally {
  await browser.close();
}
