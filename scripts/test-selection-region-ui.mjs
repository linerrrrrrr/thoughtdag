// A confirmed marquee retains its spatial scope when changing the selected object type.
// Run against Vite in --mode test so the fixture stays in this browser context.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/selection-region';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
// Other workspace work must not hot-replace the store during pointer gestures.
await context.routeWebSocket(/.*/, socket => socket.close());
const page = await newIsolatedCanvasPage(context);
page.setDefaultTimeout(10000);
const errors = [], writes = [], checks = [], failures = [];
page.on('pageerror', error => errors.push(error.message));
await context.route('**/api/**', route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  writes.push(`${route.request().method()} ${route.request().url()}`);
  return route.abort();
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1.5, `${label}: ${actual} != ${expected}`);
const canvasInset = () => page.evaluate(() => 16 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1));
const region = () => page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
const selection = () => page.evaluate(() => ({
  nodes: [...window.__store.getState().selectedNodeIds].sort(),
  edges: window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id).sort(),
}));
const wiring = () => page.evaluate(() => window.__store.getState().edges.map(({ selected: _selected, ...edge }) => edge));
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const choose = target => page.locator(`[data-selection-target="${target}"]`).click();
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const contextBox = () => page.locator('[data-selection-target-control]').boundingBox();
async function assertDock(selector = '[data-selection-properties]') {
  const inset = await canvasInset();
  await page.waitForFunction(({ selector, inset }) => {
    const control = document.querySelector('[data-selection-target-control]')?.getBoundingClientRect();
    const panel = document.querySelector(selector)?.getBoundingClientRect();
    return control && panel && Math.abs(control.right - panel.right) < 1.5
      && Math.abs(panel.top - control.bottom - inset) < 1.5;
  }, { selector, inset });
  const control = await contextBox(), panel = await page.locator(selector).boundingBox();
  assert.ok(control && panel);
  near(control.x + control.width, panel.x + panel.width, 'context controls align with the right card edge');
  near(panel.y - control.y - control.height, inset, 'context controls share the toolbar-to-card gap');
  return control;
}
async function assertContextPosition(expected) {
  const actual = await contextBox(); assert.ok(actual);
  for (const key of ['x', 'y', 'width', 'height']) near(actual[key], expected[key], `stable context controls ${key}`);
}
async function resumeRegion(target, part = 'fill') {
  const box = await page.locator('[data-selection-region]').boundingBox();
  assert.ok(box, 'The previous marquee remains on the canvas');
  const point = { x: box.x + box.width / 2, y: box.y + (part === 'border' ? 0.5 : 8) };
  await page.mouse.click(point.x, point.y);
  const button = page.locator(`[data-selection-target="${target}"]`);
  await button.waitFor();
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
}
async function selected(nodes, edges) {
  const expected = { nodes: [...nodes].sort(), edges: [...edges].sort() };
  await page.waitForFunction(expected => JSON.stringify({
    nodes: [...window.__store.getState().selectedNodeIds].sort(),
    edges: window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id).sort(),
  }) === JSON.stringify(expected), expected).catch(async error => {
    throw new Error(`Expected selection ${JSON.stringify(expected)}, got ${JSON.stringify(await selection())}: ${error.message}`);
  });
  assert.deepEqual(await selection(), expected);
}
async function probe(name, run) {
  if (process.env.CHECK_MATCH && !name.includes(process.env.CHECK_MATCH)) return;
  try { await run(); checks.push(name); console.log(`PASS ${name}`); }
  catch (error) {
    failures.push({ name, error: String(error) });
    console.error(`FAIL ${name}: ${error}`);
    await page.screenshot({ path: `${output}/failure-${failures.length}.png` }).catch(() => {});
  } finally {
    await page.keyboard.up('Control'); await page.keyboard.up('Shift');
    await page.mouse.up({ button: 'middle' }); await page.mouse.up({ button: 'right' });
  }
}
async function fixture(mixed = false) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('Escape');
  await page.evaluate(mixed => {
    const data = id => ({ question: `区域节点 ${id}`, displayName: `区域节点 ${id}`,
      response: 'A stable answer for marquee region tests.', responses: ['A stable answer for marquee region tests.'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 10, roleMode: 'inherit' });
    const nodes = (mixed ? [
      { id: 'a', x: 800, y: 250 }, { id: 'b', x: 800, y: 650 },
      { id: 'c', x: 1450, y: -100 }, { id: 'd', x: 1450, y: 1000 },
    ] : [
      { id: 'a', x: 850, y: 100 }, { id: 'b', x: 850, y: 650 },
      { id: 'c', x: 1700, y: 150 }, { id: 'd', x: 1700, y: 700 },
    ]).map(({ id, x, y }) => ({ id, type: 'thought', selected: false, position: { x, y }, width: 400, height: 240, data: data(id) }));
    const edges = [{ id: 'ab', source: 'a', target: 'b' }, { id: 'cd', source: 'c', target: 'd' }].map(edge => ({
      ...edge, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top', data: { route: 'curve', label: mixed ? edge.id : '' },
    }));
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    window.__ui.setState({ panelOpen: false, panelNodeId: null, tutorialOpen: false, releaseNotesOpen: false, drafts: {} });
  }, mixed);
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 70, zoom: 0.55 }, { duration: 0 }));
  await page.waitForFunction(() => window.__store.getState().nodes.every(item => item.measured?.width && item.measured?.height));
  await page.waitForTimeout(180);
}
async function linePoint(id, fraction = 0.5) {
  return page.locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`).evaluate((path, fraction) => {
    const point = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
    return { x: point.x, y: point.y };
  }, fraction);
}
async function marquee(rect, beforeRelease) {
  const toolbarBefore = await page.locator('[data-top-toolbar]').boundingBox();
  await page.mouse.move(rect.x, rect.y); await page.mouse.down();
  await page.mouse.move(rect.x + rect.width, rect.y + rect.height, { steps: 12 });
  assert.equal(await page.locator('[data-selection-target-control]:visible').count(), 0, 'type choices appear only after release');
  if (beforeRelease) await beforeRelease();
  await page.mouse.up();
  await page.locator('[data-selection-region]').waitFor();
  await page.locator('[data-selection-target-control]').waitFor();
  await page.waitForTimeout(120);
  const toolbarAfter = await page.locator('[data-top-toolbar]').boundingBox();
  for (const key of ['x', 'y', 'width', 'height']) near(toolbarAfter[key], toolbarBefore[key], `stable top toolbar ${key}`);
  const box = await page.locator('[data-selection-region]').boundingBox(); assert.ok(box);
  for (const key of ['x', 'y', 'width', 'height']) near(box[key], rect[key], `confirmed region ${key}`);
}
async function lineMarquee() {
  const p = await linePoint('ab');
  await marquee({ x: p.x - 24, y: p.y - 24, width: 48, height: 48 });
  await selected([], []);
  assert.equal(await page.locator('[data-selection-target="nodes"]').getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('[data-selection-target="nodes"]').innerText(), /0/);
  assert.match(await page.locator('[data-selection-target="edges"]').innerText(), /1/);
  await choose('edges');
  await selected([], ['ab']);
}
async function mixedMarquee(beforeRelease) {
  const a = await node('a').boundingBox(), b = await node('b').boundingBox(), p = await linePoint('cd');
  assert.ok(a && b);
  const x = Math.min(a.x, b.x) - 12, y = Math.min(a.y, b.y) - 12;
  await marquee({ x, y, width: Math.max(a.x + a.width, b.x + b.width, p.x) + 24 - x,
    height: Math.max(a.y + a.height, b.y + b.height) + 12 - y }, beforeRelease);
  await selected(['a', 'b'], []);
}
async function singleNodeMarquee() {
  const a = await node('a').boundingBox();
  assert.ok(a);
  await marquee({ x: a.x - 30, y: a.y - 22, width: a.width + 110, height: a.height + 90 });
  await selected(['a'], []);
  assert.deepEqual((await region()).edgeIds, ['ab'], 'The rectangle includes one node and part of its connection');
  return a;
}
async function hitAt(point) {
  await page.mouse.move(point.x, point.y);
  return page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return {
      cursor: hit && getComputedStyle(hit).cursor,
      region: !!hit?.closest('[data-selection-region-surface], [data-selection-region-grips], [data-selection-resizer]'),
      pane: !!hit?.classList.contains('react-flow__pane'),
    };
  }, point);
}
async function clearFromBlank() {
  const outside = { x: 270, y: 740 };
  assert.equal((await hitAt(outside)).pane, true, 'A bare canvas point receives this click');
  await page.mouse.click(outside.x, outside.y);
  await selected([], []);
  assert.equal(await region(), null, 'The same canvas click releases the captured region');
  assert.equal(await page.locator('[data-selection-region], [data-selection-resizer], [data-selection-target-control], [data-selection-properties], [data-canvas-detail-panel]').count(), 0);
}
const nodeGeometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height }) => ({ id, position, width, height })));
const rangeCursors = {
  left: 'ew-resize', right: 'ew-resize', top: 'ns-resize', bottom: 'ns-resize',
  'top-left': 'nwse-resize', 'top-right': 'nesw-resize', 'bottom-left': 'nesw-resize', 'bottom-right': 'nwse-resize',
};
async function rangePoint(edge, fraction = .29) {
  const rect = await projectedRangeBox();
  const point = {
    x: edge.includes('left') ? rect.left : edge.includes('right') ? rect.right : rect.left + rect.width * fraction,
    y: edge.includes('top') ? rect.top : edge.includes('bottom') ? rect.bottom : rect.top + rect.height * fraction,
  };
  await page.mouse.move(point.x, point.y);
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return { edge: el?.closest('[data-selection-region-edge]')?.dataset.selectionRegionEdge, cursor: el && getComputedStyle(el).cursor };
  }, point);
  assert.deepEqual(hit, { edge, cursor: rangeCursors[edge] }, `The painted ${edge} boundary owns its resize gesture`);
  return point;
}
async function handlePoint(selector, cursor) {
  const handle = page.locator(selector);
  await handle.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await handle.boundingBox();
  const edge = await handle.getAttribute('data-resize-edge');
  assert.ok(box && (edge ? box.width > 0 && box.height > 0 : box.width >= 24 && box.height >= 24),
    `The resize target is visible and usable: ${selector}`);
  const point = { x: box.x + box.width * (edge === 'top' || edge === 'bottom' ? .29 : .5),
    y: box.y + box.height * (edge === 'left' || edge === 'right' ? .29 : .5) };
  await page.mouse.move(point.x, point.y);
  const hit = await handle.evaluate((el, point) => {
    const target = document.elementFromPoint(point.x, point.y);
    const sameGroupEdge = el.hasAttribute('data-resize-edge') && target?.closest('[data-resize-edge]')?.getAttribute('data-resize-edge') === el.getAttribute('data-resize-edge')
      && target.closest('[data-selection-resizer]') === el.closest('[data-selection-resizer]');
    return { owns: el.contains(target) || sameGroupEdge, cursor: target && getComputedStyle(target).cursor };
  }, point);
  assert.deepEqual(hit, { owns: true, cursor }, `The resize handle owns its pointer target: ${selector}`);
  return point;
}
async function dragFrom(point, dx, dy, cancel = false) {
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  try {
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 8 });
    if (cancel) await page.keyboard.press('Escape');
  } finally { await page.mouse.up(); }
}
async function projectedRangeBox() {
  // A released grip can commit the new range one frame before it is painted.
  // Sample the same rectangle that passed the projection check.
  const result = await page.waitForFunction(() => {
    const { selectionRegion } = window.__canvasEditing.getState();
    const box = document.querySelector('[data-selection-region]')?.getBoundingClientRect();
    const canvas = document.querySelector('.react-flow')?.getBoundingClientRect();
    const vp = window.__rf.getViewport();
    if (box && canvas && selectionRegion
      && Math.abs(box.x - (canvas.x + vp.x + selectionRegion.rect.x * vp.zoom)) < 1.5
      && Math.abs(box.y - (canvas.y + vp.y + selectionRegion.rect.y * vp.zoom)) < 1.5
      && Math.abs(box.width - selectionRegion.rect.width * vp.zoom) < 1.5
      && Math.abs(box.height - selectionRegion.rect.height * vp.zoom) < 1.5) return box.toJSON();
    return null;
  });
  const box = await result.jsonValue();
  await result.dispose();
  return box;
}
async function assertProjection(saved) {
  const box = await projectedRangeBox();
  assert.deepEqual(await region(), saved, 'Viewport changes must keep the canvas-space region intact');
  const vp = await viewport();
  const canvas = await page.locator('.react-flow').boundingBox(); assert.ok(box && canvas);
  near(box.x, canvas.x + vp.x + saved.rect.x * vp.zoom, 'projected x');
  near(box.y, canvas.y + vp.y + saved.rect.y * vp.zoom, 'projected y');
  near(box.width, saved.rect.width * vp.zoom, 'projected width');
  near(box.height, saved.rect.height * vp.zoom, 'projected height');
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5198', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui && window.__canvasEditing);
  for (const target of ['port', 'delete', 'menu']) {
    await probe(`multi-selection protects the covered node ${target}`, async () => {
      await fixture(true);
      if (target === 'menu') {
        await page.evaluate(() => {
          window.__ui.getState().setCanvasDetail('full');
          window.__store.setState(state => ({ nodes: state.nodes.map(item => item.id === 'a'
            ? { ...item, width: 220, data: { ...item.data, detailLevel: 'full' } } : item) }));
        });
        await node('a').locator('[data-node-header-menu]').waitFor({ state: 'visible' });
      }
      await mixedMarquee();
      const control = target === 'port'
        ? node('a').locator('[data-connection-role="source"][data-connection-side="bottom"]')
        : node('a').locator(target === 'delete' ? '[data-node-header-delete]' : '[data-node-header-menu]');
      const box = await control.boundingBox();
      assert.ok(box, `The ${target} has a visible position`);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const beforeNodes = await page.evaluate(() => window.__store.getState().nodes.map(item => item.id).sort());
      const beforeEdges = await wiring();
      if (target === 'port') {
        assert.equal((await hitAt(point)).region, true, 'The selection controls own the covered port');
        await dragFrom(point, 40, 35);
      } else await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(120);
      assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(item => item.id).sort()), beforeNodes,
        `The covered ${target} does not create or delete nodes`);
      assert.deepEqual(await wiring(), beforeEdges, `The covered ${target} does not create or delete connections`);
      assert.equal(await page.locator('[data-node-header-overflow]').count(), 0, 'The covered header menu stays closed');
    });
  }
  await probe('a single-node marquee retains the node delete action', async () => {
    await fixture();
    await singleNodeMarquee();
    const before = await page.evaluate(() => window.__store.getState().nodes.map(item => item.id).sort());
    const trash = node('a').locator('[data-node-header-delete]');
    const box = await trash.boundingBox();
    assert.ok(box, 'The selected node has a delete button');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
    await node('a').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(item => item.id).sort()), before.filter(id => id !== 'a'));
    await page.keyboard.press('Control+z');
    await node('a').waitFor();
    assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(item => item.id).sort()), before,
      'A single-node deletion remains undoable');
  });
  await probe('a single-node marquee retains its header menu', async () => {
    await fixture();
    await page.evaluate(() => {
      window.__ui.getState().setCanvasDetail('full');
      window.__store.setState(state => ({ nodes: state.nodes.map(item => item.id === 'a'
        ? { ...item, width: 220, data: { ...item.data, detailLevel: 'full' } } : item) }));
    });
    const menu = node('a').locator('[data-node-header-menu]');
    await menu.waitFor({ state: 'visible' });
    await singleNodeMarquee();
    const box = await menu.boundingBox();
    assert.ok(box, 'The selected narrow node has a header menu');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('[data-node-header-overflow]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-node-header-overflow]').waitFor({ state: 'detached' });
    await selected(['a'], []);
  });
  await probe('a completed marquee replaces layout, keeps its draft and can reopen the same selection', async () => {
    await fixture(true);
    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    await page.locator('[data-layout-direction] label:has(input[value="horizontal"])').click();
    const geometry = await page.evaluate(() => window.__store.getState().nodes.map(({ id, position }) => ({ id, position })));
    await mixedMarquee(async () => {
      await page.waitForFunction(() => document.querySelectorAll('.react-flow__node[data-selection-preview]').length === 2);
      await selected([], []);
      assert.equal(await page.locator('[data-canvas-layout-panel]').isVisible(), true, 'layout remains open until the marquee is released');
    });
    await page.locator('[data-selection-properties]').waitFor();
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
    assert.equal(await page.evaluate(() => window.__canvasEditing.getState().layoutOpen), false);
    assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(({ id, position }) => ({ id, position }))), geometry);
    assert.equal(await page.locator('.canvas-tool-panel:visible').count(), 1);

    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    assert.equal(await page.locator('[data-layout-direction] input:checked').inputValue(), 'horizontal');
    await selected(['a', 'b'], []);
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0, 'layout owns its own scope selector');
    await page.locator('[data-layout-entry]').click();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0, 'closing layout does not resume marquee editing');
    await resumeRegion('nodes', 'border');
    await page.locator('[data-selection-properties]').waitFor();
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
    await page.locator('[data-selection-properties-close]').click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0, 'the replaced layout must not reopen');
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await selected(['a', 'b'], []);
    const resume = page.locator('[data-selection-region-resume]');
    await resume.focus();
    await resume.press('Enter');
    assert.equal(await page.locator('[data-selection-target="nodes"]').getAttribute('aria-pressed'), 'true');
    await page.locator('[data-selection-properties]').waitFor();
  });
  await probe('a marquee replaces another tool card, while an empty marquee leaves it open', async () => {
    await fixture(true);
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-toolbar-more-panel]').waitFor();
    await mixedMarquee();
    await page.locator('[data-selection-properties]').waitFor();
    assert.equal(await page.locator('[data-toolbar-more-panel]').count(), 0);
    await selected(['a', 'b'], []);

    await fixture(true);
    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    await page.mouse.move(300, 650); await page.mouse.down();
    await page.mouse.move(360, 690, { steps: 10 }); await page.mouse.up();
    await page.waitForFunction(() => window.__canvasEditing.getState().selectionRegion !== null);
    await selected([], []);
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    assert.equal(await page.locator('[data-canvas-layout-panel]').isVisible(), true, 'an empty marquee does not replace the active card');
  });
  await probe('canceling a replacement marquee preserves the previous range and graph selection', async () => {
    await fixture(true);
    await mixedMarquee();
    const saved = await region();
    for (const cancel of ['escape', 'pointercancel']) {
      const a = await node('a').boundingBox();
      const box = await page.locator('[data-selection-region]').boundingBox();
      const start = { x: box.x - 60, y: box.y - 40 };
      assert.equal((await hitAt(start)).pane, true);
      await page.mouse.down();
      try {
        await page.mouse.move(a.x + a.width + 5, a.y + a.height + 5, { steps: 12 });
        await page.locator('.react-flow__node[data-id="a"][data-selection-preview]').waitFor();
        assert.equal(await page.locator('.react-flow__node[data-id="b"][data-selection-preview]').count(), 0);
        await selected(['a', 'b'], []);
        if (cancel === 'escape') await page.keyboard.press('Escape');
        else await page.locator('.react-flow__pane').dispatchEvent('pointercancel', { pointerId: 1 });
      } finally { await page.mouse.up(); }
      assert.deepEqual(await region(), saved);
      await selected(['a', 'b'], []);
      assert.equal(await page.locator('[data-selection-preview], [data-drawing-marquee]').count(), 0);
    }
  });
  await probe('Settings intercept drag gestures above the canvas', async () => {
    await fixture(true);
    await page.locator('[data-settings-entry]').click();
    const dialog = page.locator('[data-settings-panel]');
    await dialog.waitFor();
    const { x, y, width, height } = await dialog.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.8, y + height * 0.85, { steps: 12 });
    await page.mouse.up();
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await region(), null);
    await selected([], []);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await mixedMarquee();
  });
  await probe('a marquee with only line candidates makes type choices available before opening properties', async () => {
    await fixture();
    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    const p = await linePoint('ab');
    await marquee({ x: p.x - 24, y: p.y - 24, width: 48, height: 48 });
    await selected([], []);
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
    assert.equal(await page.locator('[data-selection-properties]').count(), 0);
    assert.match(await page.locator('[data-selection-target="edges"]').innerText(), /1/);
    await choose('edges'); await selected([], ['ab']);
    await page.locator('[data-selection-properties]').waitFor();
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
  });
  await probe('a node click replaces a layout preview without applying it', async () => {
    await fixture(true);
    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    await page.locator('[data-layout-method] label:has(input[value="chains"])').click();
    const geometry = await page.evaluate(() => window.__store.getState().nodes.map(({ id, position }) => ({ id, position })));
    await page.locator('[data-layout-preview]').click();
    await page.waitForFunction(() => window.__canvasEditing.getState().layoutPreview !== null);
    await page.waitForTimeout(400);
    await node('a').locator('[data-node-details-header]').click();
    await page.locator('[data-selection-properties]').waitFor();
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
    assert.equal(await page.evaluate(() => window.__canvasEditing.getState().layoutPreview), null);
    assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.map(({ id, position }) => ({ id, position }))), geometry);
    await selected(['a'], []);
  });
  await probe('type choices are absent before a marquee, including ordinary selection and select all', async () => {
    await fixture(true);
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.evaluate(() => window.__store.getState().setSelectedNodeIds(['a', 'b']));
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.keyboard.press('Control+a');
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    assert.equal(await page.locator('[data-top-toolbar] [data-selection-target-control]').count(), 0);
  });
  await probe('line-only marquee remains after release and survives switching through an empty node selection', async () => {
    await fixture(); await lineMarquee();
    const saved = await region(); assert.deepEqual(saved.nodeIds, []); assert.deepEqual(saved.edgeIds, ['ab']);
    await choose('nodes'); await selected([], []);
    assert.deepEqual(await region(), saved); await page.locator('[data-selection-region]').waitFor();
    await choose('edges'); await selected([], ['ab']); assert.deepEqual(await region(), saved);
    await page.screenshot({ path: `${output}/line-only.png` });
  });
  await probe('switching a confirmed scope selects crossing lines and enclosed nodes rather than line endpoints', async () => {
    await fixture(true); await mixedMarquee();
    await rangePoint('top-left');
    const saved = await region(); assert.deepEqual([...saved.nodeIds].sort(), ['a', 'b']); assert.deepEqual([...saved.edgeIds].sort(), ['ab', 'cd']);
    await choose('edges'); await selected([], ['ab', 'cd']); assert.deepEqual(await region(), saved);
    await choose('nodes'); await selected(['a', 'b'], []); assert.deepEqual(await region(), saved);
    await choose('edges'); await selected([], ['ab', 'cd']);
    await page.screenshot({ path: `${output}/mixed-scope.png` });
  });
  await probe('the retained rectangle follows zoom and pan without changing its selection candidates', async () => {
    await fixture(); await lineMarquee(); const saved = await region();
    const dock = await assertDock();
    await page.evaluate(() => window.__rf.setViewport({ x: 170, y: 35, zoom: 0.7 }, { duration: 0 }));
    await assertProjection(saved); await selected([], ['ab']);
    await assertContextPosition(dock); await assertDock();
    await choose('nodes'); await selected([], []); await assertProjection(saved);
    await assertContextPosition(dock);
    await choose('edges'); await selected([], ['ab']); await assertProjection(saved);
    await assertContextPosition(dock); await assertDock();
  });
  await probe('group drag keeps the pointer, selection and incident edges registered through reversal', async () => {
    await fixture(true);
    await page.evaluate(() => {
      const { edges } = window.__store.getState();
      window.__store.setState({ edges: [...edges, { ...edges[0], id: 'ac', target: 'c' }] });
    });
    await mixedMarquee();
    const box = await page.locator('[data-selection-resizer]').boundingBox();
    const start = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('[data-selection-move]'), start), true);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.evaluate(start => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const tip = (id, end) => {
        const path = document.querySelector(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`);
        return path.getPointAtLength(end ? path.getTotalLength() : 0).matrixTransform(path.getScreenCTM());
      };
      const points = () => [box('.react-flow__node[data-id="a"]'), box('[data-selection-region]'),
        box('[data-selection-region-grips]'), box('[data-selection-resizer]'), tip('ab', false), tip('ab', true),
        tip('ac', false), tip('ac', true)];
      const initial = points(), intervals = [], errors = initial.map(() => 0);
      let pointer = start, frames = 0, writes = 0, previous = performance.now(), maxError = 0, request;
      const track = e => { pointer = { x: e.clientX, y: e.clientY }; };
      window.addEventListener('pointermove', track, true);
      const unsubscribe = window.__store.subscribe((s, prev) => { if (s.nodes !== prev.nodes) writes++; });
      const sample = now => {
        intervals.push(now - previous); previous = now;
        points().forEach((p, i) => {
          const fixed = i === initial.length - 1;
          errors[i] = Math.max(errors[i], ...['x', 'y'].map(k =>
            Math.abs(p[k] - initial[i][k] - (fixed ? 0 : pointer[k] - start[k]))));
        });
        maxError = Math.max(...errors);
        frames++;
        request = requestAnimationFrame(sample);
      };
      request = requestAnimationFrame(sample);
      window.finishGroupSample = () => {
        unsubscribe(); cancelAnimationFrame(request); window.removeEventListener('pointermove', track, true);
        intervals.sort((a, b) => a - b);
        return { frames, writes, maxError, errors, p95: intervals[Math.floor(intervals.length * 0.95)] };
      };
      window.addEventListener('pointerup', () => {
        const released = performance.now();
        window.groupRelease = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - released))));
      }, { once: true, capture: true });
    }, start);
    await page.mouse.move(start.x + 96, start.y + 48, { steps: 18 });
    await page.mouse.move(start.x - 60, start.y + 12, { steps: 18 });
    const stats = await page.evaluate(() => window.finishGroupSample());
    await page.mouse.up();
    stats.releaseMs = await page.evaluate(() => window.groupRelease);
    console.log('Group drag sample', JSON.stringify(stats));
    assert.ok(stats.frames > 5 && stats.maxError < 1.5, JSON.stringify(stats));
    assert.equal(stats.writes, 0, 'transient movement does not persist intermediate geometry');
    const end = await page.locator('[data-selection-resizer]').boundingBox();
    near(end.x - box.x, -60, 'released horizontal position');
    near(end.y - box.y, 12, 'released vertical position');
    const first = await nodeGeometry();
    await dragFrom({ x: start.x - 60, y: start.y + 12 }, 32, -24);
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(await nodeGeometry(), first, 'the immediate second drag undoes in one step');
  });

  await probe('group drag brings a distant selected node into view and Escape restores its position', async () => {
    await fixture(true);
    await page.evaluate(() => {
      const graph = window.__store.getState();
      graph.setNodes(graph.nodes.map(node => node.id === 'c' ? { ...node, position: { x: -630, y: 290 } } : node));
      graph.setSelectedNodeIds(['a', 'c']);
    });
    const distant = await node('c').elementHandle();
    const outside = el => el.isConnected && el.getBoundingClientRect().right < 0;
    await page.waitForFunction(outside, distant);
    const origin = await nodeGeometry();
    const start = { x: 400, y: 245 };
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    try {
      await page.mouse.move(start.x + 140, start.y, { steps: 16 });
      await page.waitForFunction(el => {
        const box = el.getBoundingClientRect();
        return box.left < 0 && box.right > 0;
      }, distant);
      assert.deepEqual(await nodeGeometry(), origin, 'visible preview leaves stored positions alone');
      await page.keyboard.press('Escape');
      await page.waitForFunction(outside, distant);
    } finally { await page.mouse.up(); await distant.dispose(); }
    assert.deepEqual(await nodeGeometry(), origin);
  });

  await probe('group drag defers background saves, preserves explicit flushes and resumes after Escape', async () => {
    await fixture(true);
    await mixedMarquee();
    const box = await page.locator('[data-selection-resizer]').boundingBox();
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('[data-selection-move]'), start), true);
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    try {
      await page.mouse.move(start.x + 30, start.y + 12, { steps: 6 });
      assert.equal(await page.locator('[data-selection-gesture="move"]').count(), 1);
      const saved = await page.evaluate(async () => {
        const storage = window.__store.persist.getOptions().storage;
        // Hydration flushes pending writes. Observe durable state without triggering a save.
        const { get } = await import('/src/lib/disk-storage.ts');
        const persistence = performance.getEntriesByType('resource').find(resource => new URL(resource.name).pathname === '/src/lib/persistence.ts');
        const { flushPendingWrites } = await import(persistence?.name ?? '/src/lib/persistence.ts');
        const key = 'selection-save-test';
        storage.setItem(key, { state: 1, version: 1 });
        await flushPendingWrites();
        storage.setItem(key, { state: 2, version: 1 });
        await new Promise(resolve => setTimeout(resolve, 1200));
        return (await get(key)).state;
      });
      assert.equal(saved, 1, 'an explicit save completed and the background write is pending');
      await page.keyboard.press('Escape');
      await page.waitForFunction(async () => {
        const { get } = await import('/src/lib/disk-storage.ts');
        return (await get('selection-save-test'))?.state === 2;
      });
    } finally { await page.mouse.up(); }
  });

  await probe('panning a retained marquee keeps its outline, grips and move surface registered on every frame', async () => {
    await fixture();
    await singleNodeMarquee();
    const saved = await region();
    await page.evaluate(() => {
      const reference = document.querySelector('.react-flow__node[data-id="a"]');
      const surfaces = ['[data-selection-region]', '[data-selection-region-grips]', '[data-selection-resizer]']
        .map(selector => document.querySelector(selector));
      const offset = element => {
        const a = reference.getBoundingClientRect(), b = element.getBoundingClientRect();
        return [b.x - a.x, b.y - a.y];
      };
      const initial = surfaces.map(offset);
      let frame, sampled = 0, maxError = 0, writes = 0;
      const observer = new MutationObserver(records => { writes += records.length; });
      for (const surface of surfaces) observer.observe(surface, { attributes: true, attributeFilter: ['style'] });
      const sample = () => {
        for (const [i, el] of surfaces.entries()) {
          const [x, y] = offset(el);
          maxError = Math.max(maxError, Math.abs(x - initial[i][0]), Math.abs(y - initial[i][1]));
        }
        sampled++;
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      window.finishPanSample = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        return { sampled, maxError, writes };
      };
    });
    const before = await viewport();
    await page.mouse.move(260, 460); await page.mouse.down({ button: 'middle' });
    await page.mouse.move(380, 520, { steps: 20 }); await page.mouse.up({ button: 'middle' });
    const stats = await page.evaluate(() => window.finishPanSample());
    near((await viewport()).x - before.x, 120, 'the sampled gesture moved the canvas');
    console.log('Retained marquee pan:', stats);
    assert.ok(stats.sampled >= 2 && stats.maxError < 0.25, JSON.stringify(stats));
    assert.equal(stats.writes, 0, 'Pure panning should move all surfaces with their common viewport: ' + JSON.stringify(stats));
    await assertProjection(saved);
    await selected(['a'], []);
  });
  await probe('middle and right dragging within the retained region pan the canvas while preserving the selection', async () => {
    await fixture(); await lineMarquee(); const saved = await region();
    const dock = await assertDock();
    for (const button of ['middle', 'right']) {
      const box = await page.locator('[data-selection-region]').boundingBox(); assert.ok(box);
      const p = { x: box.x + box.width - 6, y: box.y + box.height / 2 }, before = await viewport();
      assert.equal((await hitAt(p)).region, true, `The ${button} drag starts on the selection fill`);
      await page.mouse.move(p.x, p.y); await page.mouse.down({ button });
      await page.mouse.move(p.x + 48, p.y + 32, { steps: 12 }); await page.mouse.up({ button });
      await page.waitForTimeout(120);
      const after = await viewport(); near(after.x, before.x + 48, `${button} pan x`); near(after.y, before.y + 32, `${button} pan y`);
      assert.equal(after.zoom, before.zoom); await selected([], ['ab']); await assertProjection(saved);
      await assertContextPosition(dock);
    }
  });
  await probe('left-drag pan toggle preserves the selection and switches back to marquee', async () => {
    await fixture();
    const buttons = page.locator('.react-flow__controls').getByRole('button');
    const pan = buttons.nth(4);
    assert.equal(await buttons.count(), 5);
    const lock = buttons.nth(3);
    assert.equal(await lock.getAttribute('aria-label'), '锁定节点操作');
    assert.equal(await lock.getAttribute('data-tooltip'), '停用节点拖动、连线和点选');
    await lock.click();
    assert.equal(await lock.getAttribute('aria-pressed'), 'true');
    assert.equal(await lock.getAttribute('data-tooltip'), '恢复节点拖动、连线和点选');
    await lock.click();
    assert.equal(await pan.getAttribute('aria-label'), '左键平移画布');
    assert.equal(await pan.getAttribute('aria-pressed'), 'false');
    await lineMarquee();
    const grips = page.locator('[data-selection-region-edge]');
    assert.equal(await grips.count(), 8);
    assert.ok(await grips.evaluateAll(elements => elements.every(el => el.getAttribute('aria-label') && el.getAttribute('data-tooltip') === '')));
    assert.equal(await page.locator('[data-selection-region-hit]').getAttribute('data-tooltip'), '');
    const saved = await region();
    const pane = page.locator('.react-flow__pane');
    await pan.click();
    try {
      assert.equal(await pan.getAttribute('aria-pressed'), 'true');
      assert.equal(await pane.evaluate(el => getComputedStyle(el).cursor), 'grab');
      assert.equal(await page.locator('[data-selection-region-hit]').evaluate(el => getComputedStyle(el).cursor), 'grab');
      await page.locator('.react-flow__controls').screenshot({ path: `${output}/pan-active.png` });
      for (const button of ['left', 'middle', 'right']) {
        const before = await viewport();
        await page.mouse.move(260, 460); await page.mouse.down({ button });
        await page.mouse.move(308, 492, { steps: 12 }); await page.mouse.up({ button });
        const after = await viewport();
        near(after.x, before.x + 48, `${button} pan x`); near(after.y, before.y + 32, `${button} pan y`);
        assert.equal(after.zoom, before.zoom);
        await selected([], ['ab']); await assertProjection(saved);
      }
    } finally {
      await pan.press('Enter');
    }
    assert.equal(await pan.getAttribute('aria-pressed'), 'false');
    assert.equal(await pane.evaluate(el => getComputedStyle(el).cursor), 'crosshair');
    await page.mouse.click(260, 460);
    await page.keyboard.press('Escape');
    const camera = await viewport();
    await lineMarquee();
    assert.deepEqual(await viewport(), camera);
  });
  await probe('canvas navigation buttons share feedback and distinguish enabled modes', async () => {
    await fixture();
    const buttons = await page.locator('.react-flow__controls').getByRole('button').all();
    assert.equal(buttons.length, 5);
    const paint = button => button.evaluate(async el => {
      // Wait for the pointer state and React's pressed attribute to reach the next paint.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
      // The replacement lock SVG inherits the final button color on the following paint.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const icon = getComputedStyle(el.querySelector('svg'));
      return { ink: icon.stroke === 'none' ? icon.fill : icon.stroke, background: getComputedStyle(el).backgroundColor };
    });
    const samples = [];
    for (const button of buttons) {
      await page.mouse.move(260, 460);
      const rest = await paint(button);
      await button.hover();
      const hover = await paint(button);
      await page.mouse.down();
      const down = await paint(button);
      // Release outside so sampling feedback does not execute the action.
      await page.mouse.move(260, 460); await page.mouse.up();
      samples.push({ rest, hover, down });
    }
    for (const sample of samples.slice(1)) assert.deepEqual(sample, samples[0]);
    assert.notDeepEqual(samples[0].rest, samples[0].hover);
    assert.notDeepEqual(samples[0].hover, samples[0].down);
    const lock = buttons[3], pan = buttons[4];
    await lock.click(); await pan.click(); await page.mouse.move(260, 460);
    try {
      const on = await paint(lock);
      assert.notDeepEqual(on, samples[0].hover);
      for (const toggle of [lock, pan]) {
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
        await toggle.hover();
        assert.deepEqual(await paint(toggle), on, 'both modes retain the enabled color on hover');
      }
      await lock.click(); await page.mouse.move(260, 460);
      assert.deepEqual(await paint(lock), samples[0].rest);
      assert.deepEqual(await paint(pan), on, 'unlocking preserves pan feedback');
    } finally {
      for (const toggle of [lock, pan]) if (await toggle.getAttribute('aria-pressed') === 'true') await toggle.click();
    }
  });
  await probe('live line values survive object type switches and layered Escape', async () => {
    await fixture(true); await mixedMarquee(); await choose('edges'); await selected([], ['ab', 'cd']);
    const saved = await region();
    await page.locator('[data-batch-edge-label]').fill('保留的连线标注');
    const savedEdges = await wiring();
    assert.deepEqual(savedEdges.map(edge => edge.data.label), ['保留的连线标注', '保留的连线标注']);
    await choose('nodes'); await selected(['a', 'b'], []); assert.deepEqual(await region(), saved);
    await choose('edges'); await selected([], ['ab', 'cd']);
    assert.equal(await page.locator('[data-batch-edge-label]').inputValue(), '保留的连线标注');
    assert.deepEqual(await wiring(), savedEdges); assert.deepEqual(await region(), saved);
    await page.locator('[data-batch-edge-label]').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-batch-edge-label]').inputValue(), '保留的连线标注');
    await selected([], ['ab', 'cd']); assert.deepEqual(await region(), saved); assert.deepEqual(await wiring(), savedEdges);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-selection-properties]').count(), 0);
    await selected([], ['ab', 'cd']); assert.deepEqual(await region(), saved);
    await page.keyboard.press('Escape');
    await selected([], []); assert.equal(await region(), null); assert.equal(await page.locator('[data-selection-region]').count(), 0);
  });
  await probe('one blank canvas click clears a line marquee and its active selection editor', async () => {
    await fixture(); await lineMarquee();
    await clearFromBlank();
  });
  await probe('one blank canvas click clears a single-node marquee while Detail occupies the dock', async () => {
    await fixture(); await singleNodeMarquee();
    await page.locator('[data-canvas-detail-trigger]').click();
    await page.locator('[data-canvas-detail-panel]').waitFor();
    await clearFromBlank();
  });
  await probe('one blank canvas click clears the retained rectangle after an outside object pick', async () => {
    await fixture(); await lineMarquee();
    const other = await linePoint('cd');
    await page.mouse.click(other.x, other.y);
    await selected([], ['cd']);
    assert.ok(await region(), 'Picking a different object retains the previous marquee until it is cleared');
    await clearFromBlank();
  });
  await probe('a separate edge label receives only the second click outside a selected node', async () => {
    await fixture(true);
    await node('a').locator('[data-node-details-header]').click({ position: { x: 20, y: 8 } });
    await selected(['a'], []);
    const label = page.locator('[data-edge-label-for="cd"] [data-edge-annotation]');
    await label.click();
    await selected([], []);
    assert.equal(await label.evaluate(el => document.activeElement === el), false);
    await label.click();
    await selected([], ['cd']);
  });
  await probe('another selected object owns its geometry while the previous marquee can be resumed', async () => {
    await fixture(); await singleNodeMarquee();
    const saved = await region();
    await node('b').locator('[data-node-details-header]').click({ position: { x: 20, y: 8 } });
    await selected([], []);
    assert.deepEqual(await region(), saved);
    await node('b').locator('[data-node-details-header]').click({ position: { x: 20, y: 8 } });
    await selected(['b'], []);
    await page.locator('[data-selection-section="nodes"]').waitFor();
    assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0);
    assert.equal(await page.locator('[data-selection-region-grips]:visible').count(), 0);
    const outside = await linePoint('cd');
    await page.mouse.click(outside.x, outside.y);
    await selected([], []);
    await page.mouse.click(outside.x, outside.y);
    await selected([], ['cd']);
    assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0, 'Picking a line does not expose obsolete node handles');
    assert.deepEqual(await region(), saved);
    await resumeRegion('nodes'); await selected(['a'], []);
    assert.equal(await page.locator('[data-selection-resize]:visible').count(), 8);
    await handlePoint('[data-selection-resize="both"]', 'nwse-resize');
  });
  await probe('replacing an empty marquee keeps range edits and member sizing independent', async () => {
    await fixture();
    await page.evaluate(() => {
      const graph = window.__store.getState(), [left, file, outside] = graph.nodes;
      const nodes = [
        { ...left, position: { x: 230, y: 390 }, width: 360, height: 280, data: { ...left.data, detailLevel: 'summary' } },
        { ...file, position: { x: 810, y: 270 }, width: 340, height: 260, data: { ...file.data,
          detailLevel: 'summary', stepKind: 'file', attachments: [{ id: 'pdf', name: 'sample.pdf', type: 'application/pdf', size: 0, content: '' }] } },
        { ...outside, position: { x: 1240, y: 490 }, data: { ...outside.data, detailLevel: 'summary' } },
      ];
      const edges = [{ ...graph.edges[0], id: 'bc', source: file.id, target: outside.id }];
      window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    });
    await node('b').locator('[data-node-overview-kind="file"]').waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    const large = { x: 125, y: 155, width: 1105, height: 540 };
    const objects = page.locator('[data-selection-resize]:visible');
    const rangeGrips = page.locator('[data-selection-region-grips]:visible');
    const verifyPreview = async () => {
      assert.equal(await objects.count(), 0, 'Live candidate highlights do not start sizing objects');
      assert.equal(await rangeGrips.count(), 0, 'The previous range has released its controls');
      assert.equal(await page.locator('[data-selection-region-surface]:visible, .react-flow__selection:visible').count(), 1,
        'The pointer draws only the new rectangle');
    };
    const verifyRange = async () => {
      await selected(['a', 'b'], []);
      assert.deepEqual((await region()).edgeIds, ['bc']);
      assert.equal(await page.locator('[data-selection-region-surface]:visible').count(), 1);
      assert.equal(await rangeGrips.count(), 1);
      assert.equal(await objects.count(), 16, 'Both selected cards expose their eight actual edges');
    };

    await dragFrom({ x: 790, y: 575 }, 102, 46);
    await page.locator('[data-selection-region]').waitFor();
    await selected([], []);
    await marquee(large, verifyPreview); await verifyRange();
    const replaced = await region();
    await clearFromBlank();
    await marquee(large, verifyPreview); await verifyRange();
    assert.deepEqual(await region(), replaced, 'Direct selection and replacing a covered empty marquee agree');

    const a = await node('a').boundingBox(), b = await node('b').boundingBox();
    const geometry = await nodeGeometry();
    await dragFrom(await handlePoint('[data-shape-node-id="a"] [data-selection-resize="both"]', 'nwse-resize'), 25, 35);
    const resized = await nodeGeometry();
    for (const original of geometry) {
      const current = resized.find(item => item.id === original.id);
      if (original.id === 'c') { assert.deepEqual(current, original); continue; }
      near(current.width, original.width + 25, 'selected node width');
      assert.equal(current.height, original.height, 'A reduced card keeps its full-detail height');
      near((await node(original.id).boundingBox()).height, (original.id === 'a' ? a : b).height + 35, 'selected overview height');
      assert.deepEqual(current.position, original.position);
    }
    await verifyRange();
    assert.deepEqual((await region()).rect, replaced.rect);
    await marquee({ x: 105, y: 135, width: 1150, height: 580 }, verifyPreview); await verifyRange();
    assert.deepEqual(await nodeGeometry(), resized);

    const searchRect = (await region()).rect;
    await page.evaluate(() => window.__rf.setViewport({ x: -220, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => Math.abs(document.querySelector('.react-flow__node[data-id="a"]').getBoundingClientRect().left - 10) < 1);
    const file = await node('b').boundingBox(), outside = await node('c').boundingBox();
    const extraWidth = outside.x + outside.width + 6 - (file.x + file.width);
    await dragFrom(await handlePoint('[data-shape-node-id="b"] [data-selection-resize="width"]', 'ew-resize'), extraWidth, 0);
    await page.waitForFunction(right => document.querySelector('.react-flow__node[data-id="b"]').getBoundingClientRect().right > right,
      outside.x + outside.width);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await selected(['a', 'b'], []);
    await page.locator('[data-selection-size-pad]').press('ArrowDown');
    assert.deepEqual((await nodeGeometry()).find(item => item.id === 'c'), resized.find(item => item.id === 'c'),
      'Growing the edited group past a third card cannot enlist it in the next edit');
    assert.deepEqual((await region()).rect, searchRect, 'The pad preserves the drawn rectangle');
    await page.locator('[data-selection-region-edge="right"]').press('ArrowRight');
    await selected(['a'], []);
    near((await region()).rect.width, searchRect.width + 1, 'The next range edit rechecks current geometry');
    assert.deepEqual((await region()).nodeIds, ['a'], 'Only the left card still fits inside that query');
  });
  await probe('the retained single-node marquee takes clicks across its fill and above the enclosed node', async () => {
    await fixture();
    const a = await singleNodeMarquee();
    const saved = await region();
    const box = await page.locator('[data-selection-region]').boundingBox();
    assert.ok(box);
    const points = [
      { x: box.x + box.width - 35, y: box.y + box.height / 2, cursor: 'pointer' },
      { x: a.x + a.width / 2, y: a.y + a.height / 2, cursor: 'pointer' },
      { x: box.x + box.width / 2, y: box.y + 0.5, cursor: 'ns-resize' },
    ];
    for (const point of points) {
      await page.locator('[data-canvas-detail-trigger]').click();
      await page.locator('[data-canvas-detail-panel]').waitFor();
      assert.deepEqual(await hitAt(point), { cursor: point.cursor, region: true, pane: false },
        'The fill can resume the parked rectangle and its top border remains resizable');
      await page.mouse.click(point.x, point.y);
      await page.locator('[data-selection-properties]').waitFor();
      assert.equal(await page.locator('[data-selection-target="nodes"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('[data-canvas-detail-panel]').count(), 0);
      assert.deepEqual(await region(), saved);
      await selected(['a'], []);
    }
  });
  await probe('a parked single-node marquee resumes from its range corner and keeps its size pad', async () => {
    await fixture();
    const targetViewport = { x: -500, y: 80, zoom: 1 };
    await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), targetViewport);
    await page.waitForFunction(({ x, y, zoom }) => {
      const viewport = document.querySelector('.react-flow__viewport');
      const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
      return matrix.a === zoom && matrix.e === x && matrix.f === y;
    }, targetViewport);
    await node('a').locator('[data-node-detail-level="full"]').waitFor();
    await singleNodeMarquee();
    await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
    const before = await nodeGeometry(), originalRect = (await region()).rect;
    await page.locator('[data-canvas-detail-trigger]').click();
    await page.locator('[data-canvas-detail-panel]').waitFor();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    const corner = await rangePoint('bottom-right'), vp = await viewport();
    await dragFrom(corner, 22, 33);
    const adjusted = (await region()).rect;
    near(adjusted.width, originalRect.width + 22 / vp.zoom, 'range width after resuming');
    near(adjusted.height, originalRect.height + 33 / vp.zoom, 'range height after resuming');
    assert.deepEqual(await nodeGeometry(), before);
    await page.locator('[data-selection-properties]').waitFor();
    await selected(['a'], []);
    await page.locator('[data-selection-size-pad]').press('ArrowRight');
    near((await nodeGeometry()).find(item => item.id === 'a').width, before.find(item => item.id === 'a').width + 1, 'pad width');
    assert.deepEqual((await region()).rect, adjusted);
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(await nodeGeometry(), before, 'The complete drag is undone in one step');
  });
  await probe('mind map topics keep their colors and selection outlines while drawing and resizing a marquee', async () => {
    await fixture();
    await page.evaluate(async () => {
      (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
      const graph = window.__store.getState();
      const nodes = graph.nodes.slice(0, 2).map((node, i) => ({
        ...node, width: 160, height: undefined, measured: undefined, position: { x: 240 + 360 * i, y: 240 + 120 * i },
        data: { ...node.data, stepKind: 'markdown', mindMap: i ? { color: '#db5685', side: 'right' }
          : { color: '#0ea5e9', layout: 'right', filled: true } },
      }));
      const edges = [{ ...graph.edges[0], data: { mindMap: true, isBidirectional: true } }];
      window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
      await window.__rf.setViewport({ x: 80, y: 70, zoom: 1 }, { duration: 0 });
    });
    const paint = () => Promise.all(['a', 'b'].map(id => node(id).locator('[data-mindmap-topic]').evaluate(topic => {
      const s = getComputedStyle(topic);
      return { border: s.borderTop, stroke: getComputedStyle(topic, '::before').boxShadow,
        fill: s.backgroundColor, outline: s.outline, offset: s.outlineOffset };
    })));
    const idle = await paint();
    let preview;
    await marquee({ x: 260, y: 240, width: 650, height: 300 }, async () => {
      await node('b').and(page.locator('[data-selection-preview]')).waitFor();
      preview = await paint();
    });
    await selected(['a', 'b'], []);
    const active = await paint();
    assert.deepEqual(preview, active, 'Releasing the marquee preserves the preview paint');
    for (const [i, topic] of active.entries()) {
      assert.equal(topic.border, idle[i].border);
      assert.equal(topic.stroke, idle[i].stroke);
      assert.equal(topic.fill, idle[i].fill);
      assert.match(topic.outline, /solid/);
      assert.equal(topic.offset, '4px', 'The selection ring leaves the colored topic stroke visible');
    }
    const corner = await rangePoint('bottom-right');
    await page.mouse.down();
    try {
      await page.mouse.move(corner.x - 25, corner.y - 20, { steps: 6 });
      await node('b').and(page.locator('[data-selection-preview]')).waitFor();
      await page.screenshot({ path: `${output}/topic-selection-preview.png` });
      assert.deepEqual(await paint(), active, 'Resizing keeps both topic strokes and outer rings');
      await page.mouse.move(corner.x - 180, corner.y - 20, { steps: 6 });
      await node('b').and(page.locator('[data-selection-preview]')).waitFor({ state: 'detached' });
      assert.deepEqual(await paint(), [active[0], idle[1]], 'Only a fully enclosed topic keeps the ring');
      await page.keyboard.press('Escape');
    } finally { await page.mouse.up(); }
    assert.deepEqual(await paint(), active, 'Escape restores both rings');
    // At 25% the 0.75px target is exact. At 50% Chromium snaps 1.5px down to 1px.
    for (const [zoom, expected] of [[.25, '3px'], [.5, '1px']]) {
      await page.evaluate(zoom => window.__rf.setViewport({ x: 80, y: 70, zoom }, { duration: 0 }), zoom);
      for (const id of ['a', 'b']) {
        const width = await node(id).locator('[data-mindmap-topic]').evaluate(el => getComputedStyle(el).outlineWidth);
        assert.equal(width, expected, `${id} topic selection outline at ${zoom}x`);
      }
    }
  });
  await probe('all four marquee sides and corners resize the drawn boundary at canvas zoom', async () => {
    await fixture(); await singleNodeMarquee();
    const geometry = await nodeGeometry(), { zoom } = await viewport();
    for (const edge of Object.keys(rangeCursors)) {
      const fractions = edge.includes('-') ? [.5] : [.17, .83];
      for (const fraction of fractions) {
        const before = (await region()).rect;
        const dx = fraction < .5 ? -8 : 8, dy = fraction < .5 ? -6 : 6;
        await dragFrom(await rangePoint(edge, fraction), dx, dy);
        const after = (await region()).rect;
        near(after.x, before.x + (edge.includes('left') ? dx / zoom : 0), `${edge} drag, left edge`);
        near(after.y, before.y + (edge.includes('top') ? dy / zoom : 0), `${edge} drag, top edge`);
        near(after.x + after.width, before.x + before.width + (edge.includes('right') ? dx / zoom : 0), `${edge} drag, right edge`);
        near(after.y + after.height, before.y + before.height + (edge.includes('bottom') ? dy / zoom : 0), `${edge} drag, bottom edge`);
        assert.deepEqual(await nodeGeometry(), geometry, 'Resizing any part of the marquee preserves every node');
      }
    }
    await selected(['a'], []);
  });
  await probe('the marquee range handle rechecks its candidates without resizing any object', async () => {
    await fixture(); await singleNodeMarquee();
    const saved = await region(), geometry = await nodeGeometry();
    await page.locator('[data-canvas-detail-trigger]').click();
    await page.locator('[data-canvas-detail-panel]').waitFor();
    const origin = await rangePoint('top-left');
    // Move the left boundary inside node a; its crossing line remains inside.
    const vp = await viewport();
    await dragFrom(origin, 50, 8);
    const after = await region();
    assert.ok(after, 'A range drag keeps the marquee');
    near(after.rect.x, saved.rect.x + 50 / vp.zoom, 'range x after resize');
    near(after.rect.y, saved.rect.y + 8 / vp.zoom, 'range y after resize');
    near(after.rect.x + after.rect.width, saved.rect.x + saved.rect.width, 'stationary right boundary');
    near(after.rect.y + after.rect.height, saved.rect.y + saved.rect.height, 'stationary bottom boundary');
    assert.deepEqual(after.nodeIds, []); assert.deepEqual(after.edgeIds, ['ab']); await selected([], []);
    assert.equal(await page.locator('[data-canvas-detail-panel]').count(), 0);
    await choose('edges'); await selected([], ['ab']);
    assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0, 'Connections expose only the range handle');
    await dragFrom(await rangePoint('left', .73), -50, -8, true);
    assert.deepEqual(await region(), after, 'Escape restores the captured bounds and candidates');
    await selected([], ['ab']);
    assert.deepEqual(await nodeGeometry(), geometry);
  });
  await probe('a captured marquee side can collapse against its opposite side and reverse before release', async () => {
    await fixture(); await singleNodeMarquee();
    const saved = await region(), geometry = await nodeGeometry(), { zoom } = await viewport();
    for (const edge of ['left', 'top']) {
      const start = await rangePoint(edge, .79);
      const { x, y, width, height } = saved.rect;
      await page.mouse.down();
      try {
        const horizontal = edge === 'left';
        await page.mouse.move(start.x + (horizontal ? width * zoom + 20 : 0), start.y + (horizontal ? 0 : height * zoom + 20), { steps: 10 });
        await page.waitForFunction(horizontal => {
          const box = document.querySelector('[data-selection-region]')?.getBoundingClientRect();
          return box && (horizontal ? box.width : box.height) < 1;
        }, horizontal);
        const collapsed = await page.locator('[data-selection-region]').boundingBox();
        const bounds = await page.evaluate(({ x, y, width, height }) => {
          const point = window.__rf.flowToScreenPosition({ x: x + width, y: y + height });
          return point;
        }, { x, y, width, height });
        near(collapsed.x + collapsed.width, bounds.x, 'right edge stays fixed');
        near(collapsed.y + collapsed.height, bounds.y, 'bottom edge stays fixed');
        assert.deepEqual((await region()).rect, saved.rect, 'preview keeps the committed range until release');
        await selected(['a'], []);
        await page.mouse.move(start.x, start.y, { steps: 10 });
        await selected(['a'], []);
      } finally { await page.mouse.up(); }
      const restored = await region();
      for (const key of ['x', 'y', 'width', 'height']) near(restored.rect[key], saved.rect[key], `restored range ${key}`);
      assert.deepEqual(restored.nodeIds, saved.nodeIds);
      assert.deepEqual(restored.edgeIds, saved.edgeIds);
      assert.deepEqual(await nodeGeometry(), geometry);
    }
  });
  for (const contents of ['a PDF and part of a connection', 'no objects']) {
    await probe(`marquee extremes with ${contents} keep a reachable corner and restore the range`, async () => {
      await fixture();
      if (contents === 'no objects') {
        await dragFrom({ x: 280, y: 440 }, 180, 125);
        await page.locator('[data-selection-region]').waitFor();
      } else {
        await page.evaluate(() => window.__store.setState(state => ({
          nodes: state.nodes.map(item => item.id === 'a' ? { ...item, height: 900, data: { ...item.data,
            stepKind: 'file', detailLevel: 'summary', attachments: [{ id: 'pdf', name: 'sample.pdf', type: 'application/pdf', size: 0, content: '' }] } } : item),
        })));
        await node('a').locator('[data-node-overview-kind="file"]').waitFor();
        await singleNodeMarquee();
      }
      const geometry = await nodeGeometry(), before = await region(), { zoom } = await viewport();
      const width = before.rect.width * zoom, height = before.rect.height * zoom;
      if (before.nodeIds.length) {
        // Keep this range gesture clear of the newly resizable PDF corner.
        const card = await node('a').boundingBox(), area = await page.locator('[data-selection-region]').boundingBox();
        await dragFrom(await rangePoint('bottom-right'), card.x + card.width + 12 - area.x - area.width,
          card.y + card.height + 12 - area.y - area.height);
        await selected(['a'], []);
        await page.locator('[data-canvas-detail-trigger]').click();
        await page.locator('[data-canvas-detail-panel]').waitFor();
      }
      const start = await rangePoint('bottom-right'), captured = (await region()).rect;
      await page.mouse.down();
      try {
        await page.mouse.move(start.x - captured.width * zoom - 25, start.y - captured.height * zoom - 25, { steps: 15 });
        await page.locator('[data-selection-region][data-zero-width][data-zero-height]').waitFor({ state: 'attached' });
        assert.deepEqual((await region()).rect, captured, 'range edits remain provisional until release');
        await selected(before.nodeIds, []);
        assert.equal(await page.locator('[data-selection-preview]').count(), 0);
        // Reverse the same pointer gesture across all handle-visibility thresholds.
        await page.mouse.move(start.x + width - captured.width * zoom, start.y + height - captured.height * zoom, { steps: 15 });
        await selected(before.nodeIds, []);
      } finally { await page.mouse.up(); }
      near((await region()).rect.width * zoom, width, 'uninterrupted corner drag restores width');
      near((await region()).rect.height * zoom, height, 'uninterrupted corner drag restores height');

      await dragFrom(await rangePoint('bottom-right'), 0, 20 - height);
      const strip = await region();
      near(strip.rect.height * zoom, 20, 'the corner can stop at a thin strip');
      for (const edge of ['left', 'right', 'top', 'bottom']) await rangePoint(edge, .5);
      await page.mouse.move(250, 600);
      await page.waitForFunction(() => {
        const corner = document.querySelector('[data-selection-region-edge="bottom-right"]');
        return !corner.hasAttribute('aria-describedby') && getComputedStyle(corner).outlineStyle === 'none';
      });
      await dragFrom(await rangePoint('bottom-right'), 0, -45);
      const flattened = await region();
      assert.ok(flattened.rect.height * zoom <= 2, 'The corner keeps resizing after all candidates leave');
      assert.deepEqual(flattened.nodeIds, []);
      assert.deepEqual(flattened.edgeIds, []);
      await dragFrom(await rangePoint('bottom-right'), 0, height - flattened.rect.height * zoom);
      await selected(before.nodeIds, []);
      await dragFrom(await rangePoint('right'), -width - 25, 0);
      const vertical = await region();
      assert.ok(vertical.rect.width * zoom <= 2, 'The range can contract to a vertical line');
      near(vertical.rect.height * zoom, height, 'unchanged vertical extent');
      await dragFrom(await rangePoint('bottom-right'), width - vertical.rect.width * zoom, 0);
      await dragFrom(await rangePoint('bottom'), 0, -height - 25);
      const horizontal = await region();
      assert.ok(horizontal.rect.height * zoom <= 2, 'The range can contract to a horizontal line');
      near(horizontal.rect.width * zoom, width, 'restored horizontal extent');
      await dragFrom(await rangePoint('bottom-right'), -width - 25, -25);
      const point = await region();
      assert.ok(point.rect.width * zoom <= 2 && point.rect.height * zoom <= 2, 'The rectangle contracts to a point');
      near(point.rect.x, before.rect.x, 'stationary left edge');
      near(point.rect.y, before.rect.y, 'stationary top edge');
      await selected([], []);
      assert.deepEqual(point.edgeIds, []);
      assert.equal(await page.locator('[data-selection-region-edge]:visible').count(), 1, 'A point has a single unambiguous recovery handle');
      await dragFrom(await rangePoint('bottom-right'), width - point.rect.width * zoom, height - point.rect.height * zoom);
      const restored = await region();
      near(restored.rect.width * zoom, width, 'restored width');
      near(restored.rect.height * zoom, height, 'restored height');
      await selected(before.nodeIds, []);
      assert.deepEqual(restored.edgeIds, before.edgeIds);
      assert.deepEqual(await nodeGeometry(), geometry, 'Resizing the search area preserves all objects');
      if (before.nodeIds.length) {
        const card = await node('a').boundingBox();
        const heightGrip = { x: card.x + card.width * .29, y: card.y + card.height };
        assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-resize-edge]')?.dataset.resizeEdge,
          heightGrip), 'bottom', 'The actual PDF summary border receives the resize gesture');
        await dragFrom(heightGrip, 0, -40);
        assert.ok((await node('a').boundingBox()).height < card.height, 'Dragging the summary border shrinks its visible height');
        assert.equal((await nodeGeometry()).find(item => item.id === 'a').height, geometry.find(item => item.id === 'a').height);
        assert.deepEqual((await region()).rect, restored.rect, 'Shrinking the PDF summary preserves the drawn range');
      }
    });
  }
  await probe('line-region gaps retain the scope and clicking an outside line selects the new target', async () => {
    await fixture(); await lineMarquee();
    const saved = await region(), box = await page.locator('[data-selection-region]').boundingBox(); assert.ok(box);
    const gap = { x: box.x + box.width - 6, y: box.y + box.height / 2 };
    const hit = await hitAt(gap);
    assert.equal(hit.region, true, 'The line selection owns the fill inside its rectangle');
    assert.notEqual(hit.cursor, 'crosshair');
    await page.mouse.click(gap.x, gap.y); await selected([], ['ab']); assert.deepEqual(await region(), saved);
    const other = await linePoint('cd');
    assert.equal(await page.evaluate(p => document.elementFromPoint(p.x, p.y)?.closest('.react-flow__edge')?.getAttribute('data-id'), other), 'cd',
      'The direct click targets the outside SVG line');
    await page.mouse.click(other.x, other.y);
    await selected([], ['cd']); assert.deepEqual(await region(), saved);
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.locator('[data-connection-properties]').waitFor();
    await resumeRegion('edges'); await selected([], ['ab']);
    assert.deepEqual(await region(), saved);
  });
  await probe('Ctrl-clicking a line within the retained region changes exact membership and releases the scope', async () => {
    await fixture(true); await mixedMarquee(); await choose('edges'); await selected([], ['ab', 'cd']);
    const p = await linePoint('cd', 0.35);
    assert.equal(await page.evaluate(p => document.elementsFromPoint(p.x, p.y)
      .some(el => el.closest('.react-flow__edge')?.getAttribute('data-id') === 'cd'), p), true, 'The Ctrl-click is above the selected SVG line');
    await page.keyboard.down('Control'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Control');
    await selected([], ['ab']); assert.equal(await region(), null, 'Changing the exact selected set releases the original scope');
    await page.keyboard.down('Control'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Control');
    await selected([], ['ab', 'cd']);
  });
  await probe('canvas Tab navigation releases the line region and selects one node without leftover lines', async () => {
    await fixture(); await lineMarquee();
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await page.keyboard.press('Tab'); await selected(['a'], []);
    assert.equal(await region(), null); assert.equal(await page.locator('[data-selection-region]').count(), 0);
  });
  await probe('context choices remain readable and clickable across themes, languages, widths and inspector replacement', async () => {
    await fixture(true); await mixedMarquee(); await choose('edges');
    const saved = await region();
    const inset = await canvasInset();
    for (const lang of ['zh', 'en']) for (const theme of ['light', 'dark']) {
      await page.evaluate(async ({ lang, theme }) => {
        const live = path => import([...performance.getEntriesByType('resource')].reverse()
          .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
        (await live('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
        (await live('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      }, { lang, theme });
      for (const width of [1600, 960, 600, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 }); await page.waitForTimeout(250);
        const control = page.locator('[data-selection-target-control]');
        const box = await control.boundingBox();
        assert.ok(box && box.x >= inset - 1 && box.x + box.width <= width - inset + 1
          && box.y >= inset - 1 && box.y + box.height <= 1000 - inset + 1);
        await assertDock();
        for (const target of ['nodes', 'edges', 'frames']) {
          const button = page.locator(`[data-selection-target="${target}"]`);
          assert.equal(await button.evaluate(el => { const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true);
        }
        assert.deepEqual(await region(), saved);
        if (width === 1600 || width === 390) await page.screenshot({ path: `${output}/context-${lang}-${theme}-${width}.png` });
      }
    }
    await page.locator('[data-selection-target="nodes"]').focus(); await page.keyboard.press('Space');
    await selected(['a', 'b'], []);
    await assertDock();
    await page.locator('[data-selection-target="edges"]').focus(); await page.keyboard.press('Enter');
    await selected([], ['ab', 'cd']);
    const dock = await assertDock();
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-toolbar-more-panel]').waitFor();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    const more = await page.locator('[data-toolbar-more-panel]').boundingBox();
    near(more.y, dock.y, 'the canvas-wide More menu docks directly below the header');
    assert.deepEqual(await region(), saved);
    await selected([], ['ab', 'cd']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-selection-properties]').count(), 0, 'the covered inspector stays closed');
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await resumeRegion('edges'); await page.locator('[data-selection-properties]').waitFor();
    await page.locator('.canvas-project-button').click();
    await page.locator('[data-project-menu]').waitFor();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0, 'a left tool also leaves marquee editing');
    await page.setViewportSize({ width: 320, height: 1000 });
    await page.locator('[data-selection-target-control]').waitFor({ state: 'hidden' });
    await selected([], ['ab', 'cd']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await resumeRegion('edges'); await page.locator('[data-selection-properties]').waitFor();
    const beforeReader = await assertDock();
    const restoredRight = beforeReader.x + beforeReader.width;
    await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'a'));
    await page.locator('[data-focus-panel]').waitFor();
    await page.waitForFunction(inset => {
      const control = document.querySelector('[data-selection-target-control]')?.getBoundingClientRect();
      const reader = document.querySelector('[data-focus-panel]')?.getBoundingClientRect();
      return control && reader && control.right <= reader.left - inset + 1;
    }, inset);
    const besideReader = await assertDock(), reader = await page.locator('[data-focus-panel]').boundingBox(); assert.ok(reader);
    assert.ok(besideReader.x + besideReader.width <= reader.x - inset + 1, 'context controls follow the card into the available canvas beside the reader');
    await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
    await page.locator('[data-focus-panel]').waitFor({ state: 'hidden' });
    await page.waitForFunction(right => {
      const control = document.querySelector('[data-selection-target-control]')?.getBoundingClientRect();
      const card = document.querySelector('[data-selection-properties]')?.getBoundingClientRect();
      return control && card && Math.abs(control.right - right) < 1 && Math.abs(card.right - right) < 1;
    }, restoredRight);
    await assertDock();
  });
  await probe('clearing a line selection releases its rectangle and a fresh marquee starts with nodes', async () => {
    await fixture(); await lineMarquee();
    await clearFromBlank();
    const p = await linePoint('ab');
    await marquee({ x: p.x - 40, y: p.y - 40, width: 80, height: 80 });
    await selected([], []);
    assert.equal(await page.locator('[data-selection-target="nodes"]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
  });
  await probe('additive marquee keeps the current type and empty marquee shows no choices', async () => {
    await fixture(); await lineMarquee();
    const p = await linePoint('cd');
    await page.keyboard.down('Control');
    await marquee({ x: p.x - 24, y: p.y - 24, width: 48, height: 48 });
    await page.keyboard.up('Control');
    await selected([], ['ab', 'cd']);
    assert.equal(await page.locator('[data-selection-target="edges"]').getAttribute('aria-pressed'), 'true');
    await choose('nodes'); await selected([], []);
    assert.deepEqual((await region()).edgeIds.sort(), ['ab', 'cd']);
    await page.mouse.click(1450, 870);
    const a = await node('a').boundingBox(); assert.ok(a);
    const empty = { x: a.x + a.width + 20, y: a.y + a.height + 12 };
    await page.mouse.move(empty.x, empty.y); await page.mouse.down();
    await page.mouse.move(empty.x + 60, empty.y + 40, { steps: 10 }); await page.mouse.up();
    await page.locator('[data-selection-region]').waitFor();
    await selected([], []);
    assert.deepEqual((await region()).nodeIds, []); assert.deepEqual((await region()).edgeIds, []);
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    const center = { x: empty.x + 30, y: empty.y + 20 }, saved = await region();
    assert.deepEqual(await hitAt(center), { cursor: 'pointer', region: true, pane: false });
    await page.mouse.click(center.x, center.y);
    assert.deepEqual(await region(), saved, 'Clicking the empty marquee keeps it available for adjustment');
    const handle = await rangePoint('top-left');
    await dragFrom(handle, a.x - empty.x - 12, a.y - empty.y - 12);
    await selected(['a'], []);
    assert.deepEqual((await region()).nodeIds, ['a']);
    await page.locator('[data-selection-target-control]').waitFor();
    await clearFromBlank();
  });
  assert.deepEqual(errors, [], 'No browser errors'); assert.deepEqual(writes, [], 'No API writes');
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes }, null, 2));
  console.log(`${checks.length} selection region checks passed, ${failures.length} failed.`);
  if (failures.length) process.exitCode = 1;
} catch (error) {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes, error: String(error) }, null, 2));
  throw error;
} finally { await browser.close(); }
