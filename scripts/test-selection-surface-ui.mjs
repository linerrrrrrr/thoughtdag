// Exercise movement and corner resizing of selected objects at real canvas zoom.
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
const output = 'local-tests/selection-surface';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
// Concurrent edits must not swap the store between pointerdown and pointerup.
await context.routeWebSocket(/.*/, socket => socket.close());
const page = await newIsolatedCanvasPage(context);
page.setDefaultTimeout(12000);
const errors = [], writes = [], checks = [], failures = [];
page.on('pageerror', error => errors.push(error.message));
await context.route('**/api/**', route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
  writes.push(`${route.request().method()} ${route.request().url()}`);
  return route.abort();
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1, `${label}: ${actual} != ${expected}`);
const check = name => { checks.push(name); console.log(`PASS ${name}`); };
// Run independent compatibility checks even when an earlier probe finds a regression.
async function probe(name, run) {
  try { await run(); check(name); }
  catch (error) {
    failures.push({ name, error: String(error) });
    console.error(`FAIL ${name}: ${error}`);
    await page.screenshot({ path: `${output}/probe-failure-${failures.length}.png` }).catch(() => {});
  } finally {
    await page.keyboard.up('Control'); await page.keyboard.up('Shift');
    await page.mouse.up({ button: 'middle' }); await page.mouse.up({ button: 'right' });
  }
}
const geometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height, data }) => ({ id, position, width, height, keepOverviewHeight: data.keepOverviewHeight })));
const wiring = () => page.evaluate(() => window.__store.getState().edges.map(({ selected: _selected, ...edge }) => edge));
const selection = () => page.evaluate(() => [...window.__store.getState().selectedNodeIds].sort());
const selected = async expected => {
  await page.waitForFunction(expected => JSON.stringify([...window.__store.getState().selectedNodeIds].sort()) === JSON.stringify(expected), [...expected].sort());
  assert.deepEqual(await selection(), [...expected].sort());
};
const undo = () => page.evaluate(() => window.__store.getState().undo());
const redo = () => page.evaluate(() => window.__store.getState().redo());
const selectPair = () => page.evaluate(() => window.__store.getState().setSelectedNodeIds(['a', 'b']));
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const cursorAt = point => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)).cursor, point);
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const waitForPaintedZoom = zoom => page.waitForFunction(zoom => {
  const viewport = document.querySelector('.react-flow__viewport');
  return viewport && Math.abs(new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a - zoom) < .0001;
}, zoom);
const marquee = page.locator('[data-selection-region]');
const lineStart = id => page.locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`).evaluate(path => {
  const { x, y } = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
  return { x, y };
});

async function cardPoint(id) {
  const card = await node(id).boundingBox(); assert.ok(card);
  return { x: card.x + card.width * 0.7, y: card.y + card.height * 0.5 };
}

async function assertSelectionPadding(ids) {
  // Read both bounds in one frame, including while React Flow updates the camera.
  const { outline, cards, stroke } = await page.evaluate(ids => {
    const range = document.querySelector('[data-selection-resizer][data-selection-region-surface]');
    const zoom = new DOMMatrixReadOnly(getComputedStyle(range.closest('.react-flow__viewport')).transform).a;
    const spread = getComputedStyle(range).boxShadow.match(/[\d.]+px/g)?.at(-1);
    return {
      outline: range.getBoundingClientRect().toJSON(),
      cards: ids.map(id => document.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect().toJSON()),
      stroke: parseFloat(spread) * zoom,
    };
  }, ids);
  assert.ok(outline && cards.every(Boolean));
  assert.ok(Math.abs(stroke - .75) < .001, `Selection range stroke: ${stroke}px`);
  near(Math.min(...cards.map(card => card.x)) - outline.x, 8, 'left selection padding');
  near(Math.min(...cards.map(card => card.y)) - outline.y, 8, 'top selection padding');
  near(outline.x + outline.width - Math.max(...cards.map(card => card.x + card.width)), 8, 'right selection padding');
  near(outline.y + outline.height - Math.max(...cards.map(card => card.y + card.height)), 8, 'bottom selection padding');
}

async function colorRegionAt(point) {
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-selection-move]'), point), true,
    'The tested pointer position is covered by the selection surface');
}

async function panPoint(point, button) {
  const before = await viewport();
  await page.mouse.move(point.x, point.y); await page.mouse.down({ button });
  await page.mouse.move(point.x + 48, point.y + 32, { steps: 12 }); await page.mouse.up({ button });
  await page.waitForTimeout(120);
  const after = await viewport();
  near(after.x, before.x + 48, `${button} pan x`); near(after.y, before.y + 32, `${button} pan y`);
  assert.equal(after.zoom, before.zoom);
}

async function fixture({ zoom = 1, preselect = false, locked = false, frames = false, longAnswer = false } = {}) {
  await page.keyboard.press('Escape');
  await page.evaluate(({ preselect, locked, frames, longAnswer }) => {
    const answer = 'A stable answer for pointer gesture tests. '.repeat(longAnswer ? 40 : 1).trim();
    const data = (id, extra = {}) => ({ question: `研究节点 ${id}`, displayName: `研究节点 ${id}`, detailLevel: 'full',
      response: answer, responses: [answer], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 10, roleMode: 'inherit', ...extra });
    let nodes = [
      { id: 'a', position: { x: 140, y: 140 }, width: 400, height: 240, data: data('a', { canvasGroupId: 'group-ab', lockAspectRatio: locked }) },
      { id: 'b', position: { x: 140, y: 480 }, width: 440, height: 260, data: data('b', { canvasGroupId: 'group-ab' }) },
      { id: 'c', position: { x: 800, y: 180 }, width: 400, height: 240, data: data('c') },
      { id: 'd', position: { x: 800, y: 540 }, width: 400, height: 240, data: data('d') },
    ];
    let ids = preselect ? ['a', 'b'] : [];
    if (frames) {
      nodes = [
        { id: 'frame', position: { x: 100, y: 100 }, width: 1000, height: 900, data: data('frame', { stepKind: 'frame', frameCarry: true, frameColor: 'sky' }) },
        { id: 'inside', position: { x: 160, y: 230 }, width: 400, height: 240, data: data('inside') },
        { id: 'inside-two', position: { x: 160, y: 570 }, width: 400, height: 240, data: data('inside-two') },
        { id: 'partial-in', position: { x: 640, y: 260 }, width: 400, height: 240, data: data('partial-in', { canvasGroupId: 'partial' }) },
        { id: 'partial-out', position: { x: 1260, y: 260 }, width: 400, height: 240, data: data('partial-out', { canvasGroupId: 'partial' }) },
        { id: 'empty-a', position: { x: 1210, y: 640 }, width: 360, height: 240, data: data('empty-a', { stepKind: 'frame', frameCarry: false, frameColor: 'amber' }) },
        { id: 'empty-b', position: { x: 1640, y: 640 }, width: 360, height: 240, data: data('empty-b', { stepKind: 'frame', frameCarry: false, frameColor: 'green' }) },
      ];
      ids = ['frame', 'inside'];
    }
    nodes = nodes.map(item => ({ ...item, type: 'thought', selected: ids.includes(item.id) }));
    const edges = frames ? [] : [
      { id: 'ab', source: 'a', target: 'b' }, { id: 'cd', source: 'c', target: 'd' },
    ].map(edge => ({ ...edge, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top', data: { route: 'curve' } }));
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges, selectedNodeIds: ids, selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    window.__ui.setState({ panelOpen: false, panelNodeId: null, tutorialOpen: false, releaseNotesOpen: false, drafts: {} });
  }, { preselect, locked, frames, longAnswer });
  await page.waitForTimeout(650);
  await page.evaluate(zoom => window.__rf.setViewport({ x: 80, y: zoom === 1 ? 20 : 110, zoom }, { duration: 0 }), zoom);
  await page.waitForFunction(() => window.__store.getState().nodes.every(item => item.measured?.width && item.measured?.height));
  await page.waitForTimeout(120);
  if (preselect || frames) await page.locator('[data-selection-move]').waitFor();
}

async function marqueeNodes(ids, rightPadding = 12, initiallySelected = ids, beforeRelease) {
  const boxes = await Promise.all(ids.map(id => node(id).boundingBox()));
  assert.ok(boxes.every(Boolean));
  // Start on the pane, beyond a fitted selection's padding and outer corner grip.
  const left = Math.min(...boxes.map(box => box.x)) - 20, top = Math.min(...boxes.map(box => box.y)) - 20;
  const right = Math.max(...boxes.map(box => box.x + box.width)) + rightPadding;
  const bottom = Math.max(...boxes.map(box => box.y + box.height)) + 12;
  await page.mouse.move(left, top); await page.mouse.down();
  try {
    await page.mouse.move(right, bottom, { steps: 12 });
    await beforeRelease?.({ left, top, right, bottom });
  } finally { await page.mouse.up(); }
  await selected(initiallySelected);
  await marquee.waitFor();
  await page.locator('[data-selection-properties]').waitFor({ state: initiallySelected.length ? 'visible' : 'hidden' });
}

async function assertMarqueeMoved(before, dx, dy, target = 'nodes', propertiesVisible = true) {
  assert.equal(await marquee.getAttribute('data-selection-region-mode'), 'editing');
  // Undo/redo updates the graph first; the region follows from a layout effect.
  await page.waitForFunction(({ x, y }) => {
    const box = document.querySelector('[data-selection-region]')?.getBoundingClientRect();
    return box && Math.abs(box.x - x) < 1.5 && Math.abs(box.y - y) < 1.5;
  }, { x: before.x + dx, y: before.y + dy }, { timeout: 1000 });
  const box = await marquee.boundingBox();
  near(box.x, before.x + dx, 'visible marquee x'); near(box.y, before.y + dy, 'visible marquee y');
  near(box.width, before.width, 'visible marquee width'); near(box.height, before.height, 'visible marquee height');
  assert.equal(await page.locator(`[data-selection-target="${target}"]`).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-selection-properties]').isVisible(), propertiesVisible);
}

async function assertInspectedPosition(position) {
  for (const axis of ['x', 'y']) {
    near(Number(await page.locator(`[data-node-format-field="${axis}"]`).inputValue()), position[axis], `inspected position ${axis}`);
  }
}

async function dragPoint(point, dx, dy, cancel) {
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 12 });
  if (cancel === 'escape') await page.keyboard.press('Escape');
  if (cancel === 'pointer') await page.locator('[data-selection-move]').dispatchEvent('pointercancel', { pointerId: 1, bubbles: true });
  await page.mouse.up();
  await page.waitForTimeout(120);
}

async function gapPoint() {
  const a = await node('a').boundingBox(), b = await node('b').boundingBox();
  assert.ok(a && b && b.y > a.y + a.height, 'Fixture has a visible gap between selected cards');
  const point = { x: Math.min(a.x + a.width, b.x + b.width) - 25, y: (a.y + a.height + b.y) / 2 };
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-selection-move]'), point), true, 'The entire color region owns its gap');
  return point;
}

function assertMoved(before, after, ids, dx, dy) {
  for (const original of before) {
    const current = after.find(item => item.id === original.id);
    assert.ok(current);
    if (!ids.includes(original.id)) { assert.deepEqual(current, original); continue; }
    near(current.position.x, original.position.x + dx, `${original.id} x`);
    near(current.position.y, original.position.y + dy, `${original.id} y`);
    assert.equal(current.width, original.width, `${original.id} width`);
    assert.equal(current.height, original.height, `${original.id} height`);
  }
}

const frameSurface = id => node(id).locator('[data-frame-node]');
async function assertObjectOutlines(ids, inactiveCards = []) {
  const strokes = new Set();
  for (const id of new Set(['frame', 'empty-a', 'empty-b', ...ids, ...inactiveCards])) {
    const active = ids.includes(id);
    const style = await node(id).evaluate(wrapper => {
      const shell = wrapper.querySelector(':scope > [data-type-surface="canvas-geometry"]');
      const style = getComputedStyle(shell);
      const outer = getComputedStyle(wrapper);
      const transform = getComputedStyle(wrapper.closest('.react-flow__viewport')).transform;
      const zoom = new DOMMatrixReadOnly(transform).a;
      const accent = new Option().style;
      accent.color = style.getPropertyValue('--color-accent');
      return { outline: style.outlineStyle, width: parseFloat(style.outlineWidth) * zoom, zoom, border: style.borderStyle,
        offset: style.outlineOffset, frame: shell.hasAttribute('data-frame-node'), opacity: outer.opacity, outer: outer.outlineStyle,
        color: style.outlineColor, accent: accent.color };
    });
    assert.equal(style.outer, 'none', `${id} has no competing square outline on its wrapper`);
    assert.equal(style.outline, active ? 'solid' : 'none', `${id} ${active ? 'shows' : 'clears'} its selection outline`);
    if (active) {
      // Chromium snaps the outline to whole canvas pixels at the fixture's
      // default device scale before the viewport projects it onto the screen.
      const expected = Math.max(1, Math.floor(.75 / style.zoom)) * style.zoom;
      assert.equal(style.width, expected, `${id} selection outline in screen pixels at ${style.zoom}x`);
      assert.equal(style.offset, '0px', `${id} keeps the stroke outside its contents`);
      assert.equal(style.color, style.accent);
      assert.equal(style.opacity, '1', `${id} is not dimmed by a previous selection`);
      strokes.add(`${style.width}/${style.offset}`);
    } else if (style.frame) assert.equal(style.border, 'dashed');
  }
  assert.ok(strokes.size <= 1, `All selection outlines have matching widths and offsets: ${[...strokes]}`);
}

async function checkFramePicks() {
  for (const [modifier, zoom, theme] of [['Control', .4, 'dark'], ['Shift', .6, 'light']]) {
    await page.evaluate(async theme => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme), theme);
    await fixture({ zoom, frames: true });
    const pair = ['partial-in', 'partial-out'];
    await page.mouse.click(1100, 840);
    await selected([]);
    if (modifier === 'Control') await marqueeNodes(pair);
    else {
      await node(pair[0]).locator('.drag-handle').first().click();
      await node(pair[1]).locator('.drag-handle').first().click({ modifiers: [modifier] });
      await selected(pair);
    }
    const before = await geometry();
    const box = await node('frame').boundingBox();
    const top = { x: box.x + box.width * .65, y: box.y };
    const corner = { x: box.x, y: box.y + box.height };
    await page.mouse.move(top.x, top.y);
    assert.equal(await cursorAt(top), 'ns-resize');
    // The inspector handles its own keyboard events. Hover must still update
    // under a stationary pointer, before the first canvas press.
    await page.locator('[data-node-format-field="width"]').first().focus();
    await page.keyboard.down(modifier);
    try {
      assert.equal(await cursorAt(top), 'pointer', 'Inspector focus must not swallow the selection modifier');
      for (const point of [top, corner]) {
        await page.mouse.move(point.x, point.y);
        assert.equal(await cursorAt(point), 'pointer', 'A modifier turns the frame contour into a selection target');
        await page.mouse.click(point.x, point.y);
        await selected([...pair, 'frame']);
        assert.equal(await marquee.count(), 0, 'An explicit pick replaces the drawn range');
        await assertSelectionPadding([...pair, 'frame']);
        assert.equal(await cursorAt(point), 'pointer', 'The selected frame can be removed at the same point');
        await page.mouse.click(point.x, point.y);
        await selected(pair);
        await assertSelectionPadding(pair);
      }
      await page.mouse.click(top.x, top.y);
      await selected([...pair, 'frame']);
      await assertObjectOutlines([...pair, 'frame'], ['inside', 'inside-two']);
      await page.screenshot({ path: `${output}/frame-mixed-${zoom}.png` });
      const header = await node('frame').locator('[data-frame-header]').boundingBox();
      await page.mouse.click(header.x + header.width / 2, header.y + header.height / 2);
      await selected(pair);
      // The uncovered header goes through the native node click path.
      await page.keyboard.press(modifier === 'Control' ? 'Shift' : 'Control');
      assert.equal(await cursorAt(top), 'pointer', 'Releasing a second modifier preserves the held one');
      await page.mouse.click(header.x + header.width / 2, header.y + header.height / 2);
      await selected([...pair, 'frame']);
      await assertSelectionPadding([...pair, 'frame']);
      await page.mouse.click(top.x, top.y);
      await selected(pair);
    } finally { await page.keyboard.up(modifier); }
    await page.mouse.move(top.x, top.y);
    assert.equal(await cursorAt(top), 'ns-resize');
    assert.deepEqual(await geometry(), before);
    check(`${modifier} toggles a frame by its edges, corner and covered header at ${zoom} zoom without resizing`);
  }
  await page.mouse.click(1100, 840);
  await selected([]);
  await node('empty-a').locator('[data-frame-header]').click();
  await node('empty-b').locator('[data-frame-header]').click({ modifiers: ['Meta'] });
  await selected(['empty-a', 'empty-b']);
  await assertSelectionPadding(['empty-a', 'empty-b']);
  check('A selection of only frames has the same padding as a mixed selection');

  const box = await node('frame').boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y);
  await page.keyboard.down('Control'); await page.mouse.down();
  await page.keyboard.up('Control'); await page.mouse.up();
  await selected(['frame', 'empty-a', 'empty-b']);
  await page.mouse.click(1100, 840); await selected([]);
  await page.mouse.move(x, box.y); await page.mouse.down();
  await page.mouse.move(x, box.y + 12);
  await page.keyboard.down('Shift');
  try {
    // React Flow paints the moved border on its next frame. Inspect the
    // cursor only when the active grip is actually under the pointer.
    await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.matches('[data-node-resize="top"][data-resize-active]'),
      { x, y: box.y + 12 });
    assert.equal(await cursorAt({ x, y: box.y + 12 }), 'ns-resize');
    await page.mouse.up();
  } finally { await page.keyboard.up('Shift'); }
  await selected(['frame']);
  near((await node('frame').boundingBox()).height, box.height - 12, 'Frame keeps its resize gesture');
  check('Changing modifiers between press and release does not swap a frame pick and a resize');
}

async function checkFrameMarquees() {
  await fixture({ zoom: 0.5, frames: true });
  const contents = ['inside', 'inside-two', 'partial-in'];
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(item =>
    item.id === 'inside-two' || item.id === 'partial-in'
      ? { ...item, data: { ...item.data, stepKind: 'file', detailLevel: item.id === 'inside-two' ? 'compact' : 'summary',
        attachments: [{ id: item.id, name: `${item.id}.pdf`, type: 'application/pdf', size: 0, content: '' }] } }
      : item) })));
  await node('inside-two').locator('[data-node-overview-surface="compact"]').waitFor();
  await node('partial-in').locator('[data-node-overview-surface="summary"]').waitFor();
  await page.mouse.click(940, 740); await selected([]);
  await assertObjectOutlines([]);
  const fillColor = () => frameSurface('frame').evaluate(frame => getComputedStyle(frame).backgroundColor);
  const originalFill = await fillColor();
  await node('frame').locator('[data-frame-header]').click({ position: { x: 30, y: 10 } });
  await selected(['frame']);
  await assertObjectOutlines(['frame'], contents);
  await node('partial-out').locator('.drag-handle').first().click();
  await selected(['partial-out']);
  await marqueeNodes(['frame'], 80, contents, async () => {
    await node('inside').and(page.locator('[data-selection-preview]')).waitFor();
    await selected(['partial-out']);
    await assertObjectOutlines(['frame', ...contents], ['partial-out']);
  });
  await assertObjectOutlines(['frame', ...contents], ['partial-out']);
  assert.equal(await fillColor(), originalFill, 'The configured fill also identifies a selected frame');
  await page.screenshot({ path: `${output}/frame-selection-light.png` });
  const rightGrip = await page.locator('[data-selection-region-edge="right"]').boundingBox();
  const grip = { x: rightGrip.x + rightGrip.width / 2, y: rightGrip.y + rightGrip.height / 2 };
  await page.mouse.move(grip.x, grip.y); await page.mouse.down();
  try {
    await page.mouse.move(grip.x - 140, grip.y, { steps: 12 });
    await node('inside').and(page.locator('[data-selection-preview]')).waitFor();
    await node('partial-in').and(page.locator('[data-selection-preview]')).waitFor({ state: 'detached' });
    await assertObjectOutlines(['inside', 'inside-two'], ['partial-in']);
    await page.keyboard.press('Escape');
  } finally { await page.mouse.up(); }
  await assertObjectOutlines(['frame', ...contents]);
  check('frame, full card and file overview outlines match during selection, range changes and Escape');

  const mixedBox = await marquee.boundingBox(), mixedStart = await geometry();
  const frameHits = await page.evaluate(() => window.__canvasEditing.getState().selectionRegion.frameIds);
  assert.deepEqual(frameHits, ['frame']);
  const mixedFill = { x: mixedBox.x + mixedBox.width - 40, y: mixedBox.y + mixedBox.height / 2 };
  await colorRegionAt(mixedFill);
  const frameBox = await node('frame').boundingBox();
  await page.mouse.move(mixedFill.x, mixedFill.y); await page.mouse.down();
  await page.mouse.move(mixedFill.x + 30, mixedFill.y + 25, { steps: 12 });
  const preview = await node('frame').boundingBox();
  near(preview.x, frameBox.x + 30, 'frame preview x'); near(preview.y, frameBox.y + 25, 'frame preview y');
  await assertObjectOutlines(['frame', ...contents]);
  assert.deepEqual(await geometry(), mixedStart, 'preview leaves stored positions at their origins');
  await page.mouse.up();
  assertMoved(mixedStart, await geometry(), ['frame', ...contents], 60, 50);
  await assertMarqueeMoved(mixedBox, 30, 25);
  await assertObjectOutlines(['frame', ...contents]);
  await selected(contents);
  await undo(); assert.deepEqual(await geometry(), mixedStart);
  await assertMarqueeMoved(mixedBox, 0, 0);
  await redo(); assertMoved(mixedStart, await geometry(), ['frame', ...contents], 60, 50);
  await dragPoint({ x: mixedFill.x + 30, y: mixedFill.y + 25 }, -24, 18, 'escape');
  await assertMarqueeMoved(mixedBox, 30, 25);
  assertMoved(mixedStart, await geometry(), ['frame', ...contents], 60, 50);
  check('dragging the default node marquee moves its fully enclosed frame and cards once, with cancel, undo and redo');

  await page.keyboard.down('Shift');
  try { await marqueeNodes(['empty-b'], 12, contents); } finally { await page.keyboard.up('Shift'); }
  const additiveStart = await geometry(), additiveBox = await marquee.boundingBox();
  const memberHeader = await node('inside').locator('[data-node-details-header]').first().boundingBox();
  const memberPoint = { x: memberHeader.x + memberHeader.width * .6, y: memberHeader.y + memberHeader.height / 2 };
  assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.drag-handle'), memberPoint));
  await dragPoint(memberPoint, 28, 17);
  const additiveEnd = await geometry();
  const frameDx = additiveEnd[0].position.x - additiveStart[0].position.x;
  const frameDy = additiveEnd[0].position.y - additiveStart[0].position.y;
  assert.ok(frameDx > 40 && frameDy > 20);
  assertMoved(additiveStart, additiveEnd, ['frame', ...contents, 'empty-b'], frameDx, frameDy);
  await assertMarqueeMoved(additiveBox, frameDx * .5, frameDy * .5);
  await undo(); assert.deepEqual(await geometry(), additiveStart);
  check('dragging an earlier member by its native header carries the spatial hits from both additive marquee ranges');

  await fixture({ zoom: 0.5, frames: true });
  const emptyFrames = ['empty-a', 'empty-b'];
  await marqueeNodes(emptyFrames, 12, []);
  await assertObjectOutlines(emptyFrames);
  const emptyBox = await marquee.boundingBox(), emptyStart = await geometry();
  const emptyGap = { x: emptyBox.x + emptyBox.width / 2, y: emptyBox.y + emptyBox.height / 2 };
  await colorRegionAt(emptyGap);
  assert.equal(await page.locator('[data-selection-size-pad]').count(), 0);
  await dragPoint(emptyGap, -27, 14);
  assertMoved(emptyStart, await geometry(), emptyFrames, -54, 28);
  await selected([]);
  await assertMarqueeMoved(emptyBox, -27, 14, 'nodes', false);
  await undo(); assert.deepEqual(await geometry(), emptyStart);
  await assertMarqueeMoved(emptyBox, 0, 0, 'nodes', false);
  check('a marquee containing only unlinked empty frames moves and undoes without switching object type');

  await marqueeNodes(['partial-out', ...emptyFrames], 12, ['partial-out']);
  const separateStart = await geometry(), separateBox = await marquee.boundingBox();
  const card = await cardPoint('partial-out');
  await colorRegionAt(card);
  await dragPoint(card, 15, -10);
  assertMoved(separateStart, await geometry(), ['partial-out', ...emptyFrames], 30, -20);
  await page.locator('[data-selection-move]').focus();
  await page.keyboard.press('Shift+ArrowRight');
  assertMoved(separateStart, await geometry(), ['partial-out', ...emptyFrames], 40, -20);
  await assertMarqueeMoved(separateBox, 20, -10);
  await page.locator('[data-selection-target="edges"]').click();
  await selected([]);
  await assertObjectOutlines([], ['partial-out']);
  await page.locator('[data-selection-target="frames"]').click();
  await selected(emptyFrames);
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
  await page.locator('html[data-theme="dark"]').waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 110, zoom: .6 }, { duration: 0 }));
  await waitForPaintedZoom(.6);
  await assertObjectOutlines(emptyFrames);
  await page.screenshot({ path: `${output}/frame-selection-dark.png` });
  await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light'));
  const filteredStart = await geometry();
  await page.locator('[data-selection-move]').focus();
  await page.keyboard.press('ArrowDown');
  assertMoved(filteredStart, await geometry(), emptyFrames, 0, 1);
  check('one card and two unlinked frames share pointer and keyboard movement, and the frame filter moves only the frames');
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5206', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui && window.__canvasEditing);
  await checkFramePicks();
  await checkFrameMarquees();
  await fixture({ zoom: 0.6 });
  await marqueeNodes(['a'], 80);
  const singleBox = await marquee.boundingBox(), singleGeometry = await geometry(), singleWiring = await wiring();
  const singleRegion = await page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
  assert.deepEqual(singleRegion.edgeIds, ['ab'], 'One node and its incident line were captured');
  const fill = { x: singleBox.x + singleBox.width - 40, y: singleBox.y + singleBox.height / 2 };
  await page.mouse.move(fill.x, fill.y);
  assert.equal(await cursorAt(fill), 'grab');
  await page.mouse.down();
  const end = { x: fill.x + 30, y: fill.y + 24 };
  await page.mouse.move(end.x, end.y, { steps: 8 });
  assert.equal(await cursorAt(end), 'grabbing');
  await assertMarqueeMoved(singleBox, 30, 24);
  await page.mouse.up();
  const movedSingle = await geometry();
  assertMoved(singleGeometry, movedSingle, ['a'], 50, 40);
  assert.deepEqual(await wiring(), singleWiring);
  await assertMarqueeMoved(singleBox, 30, 24);
  assert.deepEqual(await page.evaluate(() => window.__canvasEditing.getState().selectionRegion.edgeIds), singleRegion.edgeIds);
  await assertInspectedPosition(movedSingle[0].position);
  await dragPoint(end, 36, -18, 'escape');
  assert.deepEqual(await geometry(), movedSingle);
  await assertMarqueeMoved(singleBox, 30, 24);
  await selected(['a']);
  await undo(); assert.deepEqual(await geometry(), singleGeometry);
  await assertMarqueeMoved(singleBox, 0, 0); await assertInspectedPosition(singleGeometry[0].position);
  await redo(); assert.deepEqual(await geometry(), movedSingle);
  await assertMarqueeMoved(singleBox, 30, 24); await assertInspectedPosition(movedSingle[0].position);
  check('dragging a one-node marquee by its fill moves the box and node together, updates the inspector, cancels and undoes once');

  await fixture(); await marqueeNodes(['a']);
  const headerBox = await marquee.boundingBox(), headerGeometry = await geometry(), edgeStart = await lineStart('ab');
  const header = await node('a').locator('[data-node-details-header]').first().boundingBox();
  const heading = { x: header.x + header.width * 0.6, y: header.y + header.height / 2 };
  assert.equal(await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit?.closest('.drag-handle') && !hit.closest('button, input, textarea, a[href]');
  }, heading), true, 'The node header owns this drag');
  await dragPoint(heading, 60, 24);
  const headerAfter = await geometry();
  const dx = headerAfter[0].position.x - headerGeometry[0].position.x;
  const dy = headerAfter[0].position.y - headerGeometry[0].position.y;
  assert.ok(dx > 50 && dy > 15, 'The header moved the selected node');
  assertMoved(headerGeometry, headerAfter, ['a'], dx, dy);
  await assertMarqueeMoved(headerBox, dx, dy);
  const movedStart = await lineStart('ab');
  near(movedStart.x - edgeStart.x, dx, 'connector follows its source x');
  near(movedStart.y - edgeStart.y, dy, 'connector follows its source y');
  check('dragging the selected node header keeps the marquee and its connection endpoint with the node');

  for (const zoom of [0.25, 1]) {
    await fixture({ zoom });
    await marqueeNodes(['a', 'b']);
    const groupBox = await marquee.boundingBox();
    const before = await geometry(), beforeWiring = await wiring();
    await dragPoint(await gapPoint(), 32, 24);
    const after = await geometry();
    assertMoved(before, after, ['a', 'b'], 32 / zoom, 24 / zoom);
    await assertMarqueeMoved(groupBox, 32, 24);
    assert.deepEqual(await wiring(), beforeWiring);
    await selected(['a', 'b']);
    await undo(); assert.deepEqual(await geometry(), before);
    await redo(); assert.deepEqual(await geometry(), after);
    check(`a real marquee at ${zoom} zoom moves its full color region rigidly and undoes/redoes once`);
    await dragPoint(await gapPoint(), 24, -16, 'escape');
    assert.deepEqual(await geometry(), after); await selected(['a', 'b']);
    await dragPoint(await gapPoint(), -16, 20, 'pointer');
    assert.deepEqual(await geometry(), after); await selected(['a', 'b']);
    check(`Escape and pointer cancellation restore the entire moving selection at ${zoom} zoom`);
    await page.screenshot({ path: `${output}/group-move-${zoom}.png` });

    await fixture({ zoom, preselect: true });
    const programmedBefore = await geometry();
    const a = await node('a').boundingBox(); assert.ok(a);
    await dragPoint({ x: a.x + a.width * 0.7, y: a.y + a.height * 0.6 }, 20, 15);
    assertMoved(programmedBefore, await geometry(), ['a', 'b'], 20 / zoom, 15 / zoom);
    check(`a programmatic selection can move from over a card, not only the gaps, at ${zoom} zoom`);

    // These drags test two unconstrained axes. A short answer can hit its live
    // height limit at an intermediate width before the pointer reaches its target.
    await fixture({ zoom, preselect: true, longAnswer: true });
    const cornerBefore = await geometry();
    const corner = await page.locator('[data-shape-node-id="a"] [data-selection-resize="both"]').boundingBox(); assert.ok(corner);
    await dragPoint({ x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, 40 * zoom, 60 * zoom);
    const cornerAfter = await geometry();
    for (const id of ['a', 'b']) {
      const original = cornerBefore.find(item => item.id === id), current = cornerAfter.find(item => item.id === id);
      near(current.width, original.width + 40, `${id} corner width`); near(current.height, original.height + 60, `${id} corner height`);
      assert.deepEqual(current.position, original.position);
    }
    for (const id of ['c', 'd']) assert.deepEqual(cornerAfter.find(item => item.id === id), cornerBefore.find(item => item.id === id));
    await undo(); assert.deepEqual(await geometry(), cornerBefore);
    await redo(); assert.deepEqual(await geometry(), cornerAfter);
    check(`releasing the corner commits both dimensions with one undo step at ${zoom} zoom`);

    await fixture({ zoom, preselect: true, locked: true, longAnswer: true });
    const mixedBefore = await geometry();
    const mixedCorner = await page.locator('[data-shape-node-id="a"] [data-selection-resize="both"]').boundingBox(); assert.ok(mixedCorner);
    await dragPoint({ x: mixedCorner.x + mixedCorner.width / 2, y: mixedCorner.y + mixedCorner.height / 2 }, 2 * zoom, 60 * zoom);
    const mixedAfter = await geometry();
    const locked = mixedAfter.find(item => item.id === 'a'), free = mixedAfter.find(item => item.id === 'b');
    near(locked.width, 500, 'locked width follows the dominant height change'); near(locked.height, 300, 'locked height');
    near(free.width, 442, 'unlocked width'); near(free.height, 320, 'unlocked height');
    for (const original of mixedBefore) assert.deepEqual(mixedAfter.find(item => item.id === original.id).position, original.position);
    await undo(); assert.deepEqual(await geometry(), mixedBefore);
    check(`mixed aspect locks honor a height-dominant corner drag at ${zoom} zoom`);
  }

  await fixture({ zoom: 0.6, preselect: true });
  const memberBefore = await geometry();
  const memberPoint = await cardPoint('a'); await colorRegionAt(memberPoint);
  await page.mouse.click(memberPoint.x, memberPoint.y); await selected(['a']);
  assert.deepEqual(await geometry(), memberBefore, 'Drilling into a member must not move any object');
  assert.equal(await page.locator('[data-selection-move]').count(), 0);
  assert.equal(await page.locator('[data-select-whole-group], [data-selection-group]').count(), 0);
  await selectPair(); await selected(['a', 'b']);
  await page.locator('[data-selection-move]').waitFor();
  const gap = await gapPoint(); await page.mouse.click(gap.x, gap.y); await selected(['a', 'b']);
  assert.deepEqual(await geometry(), memberBefore, 'A click in the selection gap retains the selection without moving it');
  check('a plain click on a covered node selects it alone, and ordinary multi-selection restores the movable region');

  await fixture({ zoom: 0.6, preselect: true });
  await page.mouse.click(1080, 850); await selected([]);
  await selectPair(); await page.locator('[data-selection-move]').waitFor();
  await node('c').locator('.drag-handle').first().click({ position: { x: 80, y: 20 } });
  await selected([]);
  assert.equal(await page.locator('[data-selection-resizer]').count(), 0);
  await node('c').locator('.drag-handle').first().click({ position: { x: 80, y: 20 } });
  await selected(['c']);
  check('the first outside click clears the multi-selection and the next click selects the new node');

  await selectPair(); await page.locator('[data-selection-move]').waitFor();
  const line = await page.locator('.react-flow__edge[data-id="cd"] .react-flow__edge-path').evaluate(path => {
    const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()); return { x: p.x, y: p.y };
  });
  await page.mouse.click(line.x, line.y); await selected([]);
  assert.equal(await page.locator('[data-edge-inspector]').count(), 0);
  assert.equal(await page.evaluate(() => window.__store.getState().edges.some(edge => edge.selected)), false);
  await page.mouse.click(line.x, line.y);
  await page.locator('[data-edge-inspector]').waitFor();
  check('the outside line editor opens only on the second click');

  await probe('the toolbar overflow menu preserves selection for its contained selection actions', async () => {
    await page.evaluate(() => window.__store.setState(state => ({ edges: state.edges.map(edge => ({ ...edge, selected: false })) })));
    await selectPair(); await page.locator('[data-selection-move]').waitFor();
    await page.locator('[data-toolbar-more]').click();
    await selected(['a', 'b']); await page.locator('[data-toolbar-more-panel]').waitFor();
    await page.keyboard.press('Escape');
  });

  await fixture({ zoom: 0.6, preselect: true });
  await page.locator('[data-node-format-field="width"]').fill('520');
  await page.keyboard.press('Enter'); await selected(['a', 'b']);
  for (const current of (await geometry()).filter(item => ['a', 'b'].includes(item.id))) assert.equal(current.width, 520);
  await page.locator('[data-selection-align]').click();
  await page.getByRole('menu', { name: '对齐', exact: true }).waitFor();
  await page.locator('[data-arrange-reference="selection"]').click(); await selected(['a', 'b']);
  await page.keyboard.press('Escape'); await selected(['a', 'b']);
  check('the selection format editor and its portal menu stay inside the editing boundary');
  assert.equal(await page.locator('[data-selection-target-control]').count(), 0, 'ordinary multi-selection has no marquee controls');
  await page.evaluate(() => window.__canvasEditing.getState().setSelectionRegion({
    rect: { x: 120, y: 120, width: 560, height: 650 }, nodeIds: ['a', 'b'], edgeIds: ['ab'], frameIds: [],
  }));
  await page.locator('[data-selection-target="edges"]').click();
  assert.deepEqual(await page.evaluate(() => window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id)), ['ab']);
  await page.locator('[data-selection-target="nodes"]').click(); await selected(['a', 'b']);
  check('switching the selection object type preserves the intended counterpart scope');
  await page.keyboard.down('Control');
  await node('c').locator('.drag-handle').first().click({ position: { x: 80, y: 20 } });
  await page.keyboard.up('Control'); await selected(['a', 'b', 'c']);
  await assertSelectionPadding(['a', 'b', 'c']);
  await selectPair(); await selected(['a', 'b']);
  await page.keyboard.down('Shift');
  await node('d').locator('.drag-handle').first().click({ position: { x: 80, y: 20 } });
  await page.keyboard.up('Shift'); await selected(['a', 'b', 'd']);
  check('Ctrl and Shift still append outside nodes instead of dismissing the selection');
  for (const zoom of [0.25, 1, 1.5]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 0, y: 0, zoom }, { duration: 0 }), zoom);
    // The store publishes the new zoom before the viewport paints its transform.
    await waitForPaintedZoom(zoom);
    await assertSelectionPadding(['a', 'b', 'd']);
  }
  check('the fitted selection leaves eight screen CSS pixels on every side across camera zooms');

  for (const [modifier, zoom] of [['Control', .25], ['Shift', .6]]) {
    await fixture({ zoom });
    await node('a').locator('.drag-handle').first().click();
    await node('d').locator('.drag-handle').first().click({ modifiers: [modifier] });
    await selected(['a', 'd']); await assertSelectionPadding(['a', 'd']);
    const original = await geometry(), history = await page.evaluate(() => window.__store.getState().historyIndex);
    const grip = page.locator('[data-selection-region-edge="right"]');
    const handle = await grip.boundingBox(), start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    const outline = await page.locator('[data-selection-resizer]').boundingBox();
    await page.mouse.click(start.x, start.y); await selected(['a', 'd']);
    await dragPoint(start, -32, 0, 'escape');
    await selected(['a', 'd']); await assertSelectionPadding(['a', 'd']);
    assert.equal(await marquee.count(), 0, 'Cancel restores the picked membership, including holes within its bounds');
    await dragPoint(start, -32, 0);
    await selected(['a', 'b']);
    const narrowed = await marquee.boundingBox();
    near(narrowed.x, outline.x, 'fixed opposite edge'); near(narrowed.width, outline.width - 32, 'fitted range shrinks with the pointer');
    await dragPoint({ x: start.x - 32, y: start.y }, 32, 0);
    await selected(['a', 'b', 'c', 'd']);
    assert.deepEqual(await geometry(), original);
    assert.equal(await page.evaluate(() => window.__store.getState().historyIndex), history, 'Range edits leave graph history intact');
    check(`${modifier} selection at ${zoom} zoom cancels or commits a range edit and reselects enclosed nodes`);
  }

  for (const edge of ['top', 'right', 'bottom', 'left', 'top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    await fixture({ zoom: .6, preselect: true });
    const original = await geometry();
    const outline = await page.locator('[data-selection-resizer]').boundingBox();
    const handle = await page.locator(`[data-selection-region-edge="${edge}"]`).boundingBox();
    const dx = edge.includes('left') ? -16 : edge.includes('right') ? 16 : 0;
    const dy = edge.includes('top') ? -16 : edge.includes('bottom') ? 16 : 0;
    await dragPoint({ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, dx, dy);
    const after = await marquee.boundingBox();
    near(after.x, outline.x + Math.min(dx, 0), `${edge} moves the left boundary`);
    near(after.y, outline.y + Math.min(dy, 0), `${edge} moves the top boundary`);
    near(after.width, outline.width + Math.abs(dx), `${edge} updates the range width`);
    near(after.height, outline.height + Math.abs(dy), `${edge} updates the range height`);
    await selected(['a', 'b']);
    assert.deepEqual(await geometry(), original);
  }
  check('the first drag from every fitted side and corner edits the range without resizing a member');

  await fixture({ zoom: .6 });
  await node('a').locator('.drag-handle').first().click();
  await node('b').locator('.drag-handle').first().click({ modifiers: ['Control'] });
  await selected(['a', 'b']);
  const padBefore = await geometry();
  const initialWidth = (await node('a').boundingBox()).width;
  const padBox = await page.locator('[data-selection-size-pad]').boundingBox();
  const padX = padBox.x + padBox.width / 2, padY = padBox.y + padBox.height / 2;
  await page.mouse.move(padX, padY); await page.mouse.down();
  await page.mouse.move(padX + 24, padY);
  // The pad previews the new size on the canvas and commits it on release.
  await page.waitForFunction(width => document.querySelector('.react-flow__node[data-id="a"]').getBoundingClientRect().width > width, initialWidth);
  assert.deepEqual(await geometry(), padBefore);
  await page.mouse.up();
  const padAfter = await geometry();
  const widthDelta = padAfter[0].width - padBefore[0].width;
  assert.ok(widthDelta > 0);
  for (const [index, item] of padAfter.entries()) {
    const change = ['a', 'b'].includes(item.id) ? widthDelta : 0;
    assert.equal(item.width, padBefore[index].width + change);
    assert.equal(item.height, padBefore[index].height);
    assert.deepEqual(item.position, padBefore[index].position);
  }
  await assertSelectionPadding(['a', 'b']);
  await undo(); assert.deepEqual(await geometry(), padBefore);
  await page.locator('[data-selection-region-edge="right"]').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await marquee.waitFor();
  await page.waitForFunction(() => document.activeElement?.dataset.selectionRegionEdge === 'right');
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await geometry(), padBefore);
  check('the fitted pad resizes members in one undo step and range arrow keys retain focus after conversion');

  for (const modifier of ['Control', 'Shift']) {
    await probe(`${modifier} toggles a node beneath the selected color region in both directions`, async () => {
      await fixture({ zoom: 0.6 });
      await page.evaluate(() => window.__store.getState().setSelectedNodeIds(['a', 'b', 'd']));
      await page.locator('[data-selection-move]').waitFor();
      const point = await cardPoint('c'); await colorRegionAt(point);
      const before = await geometry();
      await page.keyboard.down(modifier); await page.mouse.click(point.x, point.y); await page.keyboard.up(modifier);
      await selected(['a', 'b', 'c', 'd']);
      await colorRegionAt(point);
      await page.keyboard.down(modifier); await page.mouse.click(point.x, point.y); await page.keyboard.up(modifier);
      await selected(['a', 'b', 'd']);
      assert.deepEqual(await geometry(), before);
      // Obsolete metadata cannot expand a modifier toggle to another node.
      const grouped = await cardPoint('a'); await colorRegionAt(grouped);
      await page.keyboard.down(modifier); await page.mouse.click(grouped.x, grouped.y); await page.keyboard.up(modifier);
      await selected(['b', 'd']);
      assert.deepEqual(await geometry(), before);
    });
  }

  let baselineContextMenu = false;
  await probe('without a multi-selection, a node right click opens its existing menu', async () => {
    await fixture({ zoom: 0.6 });
    const point = await cardPoint('a');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.locator('[data-rename-node]').waitFor({ timeout: 2000 });
    baselineContextMenu = true;
    await page.keyboard.press('Escape');
  });
  await probe('a node right click beneath the selection surface keeps the existing node menu available', async () => {
    assert.equal(baselineContextMenu, true, 'The no-selection baseline must support this action');
    await fixture({ zoom: 0.6, preselect: true });
    const point = await cardPoint('a'); await colorRegionAt(point);
    const before = await geometry();
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.locator('[data-rename-node]').waitFor({ timeout: 2000 });
    assert.deepEqual(await geometry(), before);
    await page.keyboard.press('Escape');
  });

  for (const button of ['middle', 'right']) {
    let baselinePan = false;
    await probe(`without a multi-selection, ${button} dragging a card gap pans the viewport`, async () => {
      await fixture({ zoom: 0.6 });
      const a = await node('a').boundingBox(), b = await node('b').boundingBox(); assert.ok(a && b);
      const point = { x: a.x + a.width - 25, y: (a.y + a.height + b.y) / 2 };
      const before = await geometry();
      await panPoint(point, button);
      assert.deepEqual(await geometry(), before); baselinePan = true;
    });
    await probe(`${button} dragging the selected color region preserves viewport panning`, async () => {
      assert.equal(baselinePan, true, 'The no-selection baseline must support this action');
      await fixture({ zoom: 0.6, preselect: true });
      const before = await geometry();
      await panPoint(await gapPoint(), button);
      assert.deepEqual(await geometry(), before); await selected(['a', 'b']);
    });
  }
  await probe('a right-button pan starting over a selected card does not open its context menu', async () => {
    await fixture({ zoom: 0.6, preselect: true });
    const point = await cardPoint('a'); await colorRegionAt(point);
    const before = await geometry();
    await panPoint(point, 'right');
    assert.equal(await page.locator('[data-rename-node]').count(), 0);
    assert.deepEqual(await geometry(), before); await selected(['a', 'b']);
  });

  let baselineWheelDelta = null;
  for (const preselect of [false, true]) {
    await probe(`ordinary wheel panning ${preselect ? 'over the selected color region matches its baseline' : 'over a card gap establishes the existing baseline'}`, async () => {
      await fixture({ zoom: 0.6, preselect });
      await page.evaluate(() => window.__ui.getState().setWheelPans(true));
      const a = await node('a').boundingBox(), b = await node('b').boundingBox(); assert.ok(a && b);
      const point = { x: a.x + a.width - 25, y: (a.y + a.height + b.y) / 2 };
      if (preselect) await colorRegionAt(point);
      const before = await viewport(), beforeNodes = await geometry();
      await page.mouse.move(point.x, point.y); await page.mouse.wheel(30, 80); await page.waitForTimeout(250);
      const after = await viewport(), delta = { x: after.x - before.x, y: after.y - before.y };
      assert.equal(after.zoom, before.zoom); assert.deepEqual(await geometry(), beforeNodes);
      if (!preselect) {
        assert.ok(Math.abs(delta.y) > 1, 'The ordinary wheel pans in the baseline'); baselineWheelDelta = delta;
      } else {
        assert.ok(baselineWheelDelta, 'The no-selection baseline must support this action');
        near(delta.x, baselineWheelDelta.x, 'wheel pan x'); near(delta.y, baselineWheelDelta.y, 'wheel pan y');
        await selected(['a', 'b']);
      }
    });
  }

  for (const target of ['blank', 'node', 'toolbar', 'reading panel']) {
    await probe(target === 'toolbar' ? 'the toolbar overflow preserves selection while the reading panel remains open'
      : `with a reading panel open, an outside ${target} click cancels the old multi-selection`, async () => {
      await fixture({ zoom: 0.4, preselect: true });
      await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'c'));
      await page.locator('[data-focus-panel]').waitFor();
      await selected(['a', 'b']);
      if (target === 'blank') {
        await page.mouse.click(700, 850); await selected([]);
      } else if (target === 'node') {
        await node('c').locator('.drag-handle').first().click({ position: { x: 60, y: 12 } });
        await selected([]);
      } else if (target === 'toolbar') {
        await page.locator('[data-toolbar-more]').click();
        await selected(['a', 'b']); await page.locator('[data-toolbar-more-panel]').waitFor();
      } else {
        await page.locator('[data-reading-node-name]').click(); await selected([]);
      }
      assert.equal(await page.locator('[data-focus-panel]').count(), 1, 'The persistent reading panel stays available');
    });
  }

  await probe('modal confirmation, cancellation, backdrop dismissal and Escape protect the background selection', async () => {
    await fixture({ zoom: 0.4, preselect: true });
    const before = await geometry();
    for (const action of ['confirm', 'cancel', 'backdrop', 'escape']) {
      await page.evaluate(() => {
        window.__probeConfirmation = null;
        window.__ui.setState({ confirmRequest: { title: 'Selection boundary check', message: 'This isolated fixture has no side effects.',
          confirmLabel: 'Confirm probe', resolve: value => { window.__probeConfirmation = value; } } });
      });
      const dialog = page.getByRole('alertdialog'); await dialog.waitFor();
      await selected(['a', 'b']);
      await dialog.getByRole('heading').click(); await selected(['a', 'b']);
      if (action === 'confirm') await dialog.getByRole('button', { name: 'Confirm probe', exact: true }).click();
      if (action === 'cancel') await dialog.getByRole('button', { name: '取消', exact: true }).click();
      if (action === 'backdrop') await page.mouse.click(700, 850);
      if (action === 'escape') await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.__probeConfirmation), action === 'confirm');
      await selected(['a', 'b']); assert.deepEqual(await geometry(), before);
    }
  });

  await fixture({ zoom: 0.5, frames: true });
  const frameBefore = await geometry();
  const surface = await page.locator('[data-selection-move]').boundingBox(); assert.ok(surface);
  await dragPoint({ x: surface.x + 30, y: surface.y + surface.height * 0.5 }, 30, 25);
  assertMoved(frameBefore, await geometry(), ['frame', 'inside', 'inside-two', 'partial-in'], 60, 50);
  await undo(); assert.deepEqual(await geometry(), frameBefore);
  await assertSelectionPadding(['frame', 'inside']);
  check('a linked frame carries each contained node once and ignores obsolete group metadata across its boundary');
  await page.screenshot({ path: `${output}/frame-move.png` });

  await marqueeNodes(['frame'], 80, ['inside', 'inside-two', 'partial-in']);
  await page.locator('[data-selection-target="frames"]').click(); await selected(['frame']);
  for (const target of ['fill', 'header']) {
    const before = await geometry(), box = await marquee.boundingBox();
    const handle = target === 'fill' ? box : await node('frame').locator(`[data-frame-${target}]`).first().boundingBox();
    const origin = { x: target === 'fill' ? box.x + box.width - 40 : handle.x + handle.width * .45,
      y: handle.y + handle.height / 2 };
    const selector = target === 'fill' ? '[data-selection-move]' : `[data-frame-${target}]`;
    assert.ok(await page.evaluate(({ x, y, selector }) => !!document.elementFromPoint(x, y)?.closest(selector), { ...origin, selector }),
      `The linked frame drag starts on its ${target}`);
    await dragPoint(origin, 32, 16);
    const after = await geometry();
    const dx = after[0].position.x - before[0].position.x, dy = after[0].position.y - before[0].position.y;
    assert.ok(dx > 48 && dy > 24, `The ${target} moves the frame at 0.5 zoom`);
    assertMoved(before, after, ['frame', 'inside', 'inside-two', 'partial-in'], dx, dy);
    await assertMarqueeMoved(box, dx * 0.5, dy * 0.5, 'frames');
  }
  check('a frame marquee moves with its linked members from the fill and frame header');
  const beforeFrameResize = await geometry(), capturedFrame = await marquee.boundingBox();
  const frameBox = await node('frame').boundingBox();
  const edge = { x: frameBox.x + frameBox.width * .45, y: frameBox.y + frameBox.height };
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-resize-edge]')?.dataset.resizeEdge,
    edge), 'bottom', 'The geometric frame border receives the resize gesture');
  await dragPoint(edge, 12, 20);
  const resizedFrame = await geometry();
  near(resizedFrame[0].height, beforeFrameResize[0].height + 40, 'Frame height follows its bottom edge at 0.5 zoom');
  assert.deepEqual(resizedFrame.slice(1), beforeFrameResize.slice(1));
  assert.deepEqual(resizedFrame[0].position, beforeFrameResize[0].position);
  assert.deepEqual(await marquee.boundingBox(), capturedFrame);
  check('resizing the border of a linked frame leaves its captured range and enclosed nodes in place');

  assert.deepEqual(errors, [], 'No runtime errors'); assert.deepEqual(writes, [], 'No model or external write requests');
  assert.deepEqual(failures, [], 'All compatibility probes pass');
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes }, null, 2));
  console.log(`All ${checks.length} selection surface checks passed.`);
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes, error: String(error) }, null, 2));
  throw error;
} finally { await browser.close(); }
