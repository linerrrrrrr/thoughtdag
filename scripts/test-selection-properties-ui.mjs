// One typed inspector: outside-save geometry, live connections, and explicit deletion.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/selection-properties';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
await context.routeWebSocket(/.*/, socket => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(12000);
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
const panel = () => page.locator('[data-selection-properties]');
const section = type => page.locator(`[data-selection-section="${type}"]`);
const close = () => page.locator('[data-selection-properties-close]').click();
const choose = type => page.locator(`[data-selection-target="${type}"]`).click();
const edgeLabel = () => page.locator('[data-edge-label], [data-batch-edge-label]');
const edgeDelete = () => page.locator('[data-connection-delete]');
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const readSelection = () => page.evaluate(() => ({
  nodes: [...window.__store.getState().selectedNodeIds].sort(),
  edges: window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id).sort(),
}));
const readEdges = () => page.evaluate(() => window.__store.getState().edges.map(({ selected: _selected, ...edge }) => edge));
const readGeometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height }) => ({ id, position, width, height })));
const reopen = () => page.evaluate(() => window.__canvasEditing.getState().requestProperties());
const undo = () => page.evaluate(() => window.__store.getState().undo());
async function selected(nodes, edges) {
  const expected = { nodes: [...nodes].sort(), edges: [...edges].sort() };
  await page.waitForFunction(expected => JSON.stringify({
    nodes: [...window.__store.getState().selectedNodeIds].sort(),
    edges: window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id).sort(),
  }) === JSON.stringify(expected), expected);
  assert.deepEqual(await readSelection(), expected);
}
async function select(nodes, edges = []) {
  await page.evaluate(({ nodes, edges }) => {
    window.__canvasEditing.getState().setSelectionRegion(null);
    window.__store.setState(state => ({ selectedNodeIds: nodes, selectedNodeId: nodes.length === 1 ? nodes[0] : null,
      nodes: state.nodes.map(node => ({ ...node, selected: nodes.includes(node.id) })),
      edges: state.edges.map(edge => ({ ...edge, selected: edges.includes(edge.id) })) }));
    window.__canvasEditing.getState().requestProperties();
  }, { nodes, edges });
  await selected(nodes, edges);
  await panel().waitFor();
}
async function fixture() {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await page.mouse.click(1150, 900);
  await page.evaluate(() => {
    const data = id => ({ question: `研究对象 ${id}`, displayName: `研究对象 ${id}`,
      response: 'Stable content for selection property tests.', responses: ['Stable content for selection property tests.'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, highlights: [], attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 10, roleMode: 'inherit' });
    const nodes = [
      { id: 'f', type: 'thought', position: { x: 200, y: 180 }, width: 1400, height: 1000, zIndex: -1,
        dragHandle: '.drag-handle', data: { ...data('f'), stepKind: 'frame', frameCarry: false, frameColor: 'violet' } },
      ...[{ id: 'a', x: 300, y: 300 }, { id: 'b', x: 300, y: 800 }, { id: 'c', x: 2000, y: 300 }]
        .map(({ id, x, y }) => ({ id, type: 'thought', dragHandle: '.drag-handle', position: { x, y }, width: 400, height: 240, data: data(id) })),
    ];
    const edges = [
      { id: 'ab', source: 'a', target: 'b', data: { label: 'first', route: 'curve' } },
      { id: 'bc', source: 'b', target: 'c', data: { label: 'second', route: 'orthogonal', isCrossLink: true } },
    ].map(edge => ({ ...edge, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' }));
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    window.__ui.setState({ panelOpen: false, panelNodeId: null, tutorialOpen: false, releaseNotesOpen: false, drafts: {} });
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 30, zoom: 0.55 }, { duration: 0 }));
  await page.waitForFunction(() => window.__store.getState().nodes.every(node => node.measured?.width && node.measured?.height));
  await page.waitForTimeout(180);
}
async function linePoint(id, fraction = 0.5) {
  return page.locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`).evaluate((path, fraction) => {
    const p = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
    return { x: p.x, y: p.y };
  }, fraction);
}
async function draw(rect) {
  const toolbarBefore = await page.locator('[data-top-toolbar]').boundingBox();
  await page.mouse.move(rect.x, rect.y); await page.mouse.down();
  await page.mouse.move(rect.x + rect.width, rect.y + rect.height, { steps: 12 });
  assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
  await page.mouse.up();
  await page.locator('[data-selection-region]').waitFor();
  await page.locator('[data-selection-target-control]').waitFor();
  const toolbarAfter = await page.locator('[data-top-toolbar]').boundingBox();
  assert.deepEqual(toolbarAfter, toolbarBefore, 'selection choices do not move the top toolbar');
}
async function frameMarquee() {
  const box = await node('f').boundingBox(); assert.ok(box);
  await draw({ x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 });
}
async function sizePadFixture() {
  await fixture();
  await page.evaluate(() => {
    // Leave just a few pixels of clearance between the second material card and the drawn range.
    window.__store.setState(state => {
      const nodes = state.nodes.map(node => ['a', 'b'].includes(node.id)
        ? { ...node, position: node.id === 'b' ? { ...node.position, x: 1155 } : node.position,
            width: node.id === 'a' ? 400 : 460, height: node.id === 'a' ? 270 : 290,
            data: { ...node.data, stepKind: 'note', detailLevel: 'summary' } } : node);
      return { nodes, history: [{ nodes, edges: state.edges }], historyIndex: 0 };
    });
  });
  await frameMarquee(); await selected(['a', 'b'], []);
}
const readScope = () => page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
const dimensionChanges = (id, axis, value, direction = 1) => page.waitForFunction(({ id, axis, value, direction }) =>
  (window.__store.getState().nodes.find(node => node.id === id)[axis] - value) * direction > 0, { id, axis, value, direction });
async function probe(name, run) {
  if (process.env.CHECK_MATCH && !name.includes(process.env.CHECK_MATCH)) return;
  try { await run(); checks.push(name); console.log(`PASS ${name}`); }
  catch (error) {
    failures.push({ name, error: String(error) }); console.error(`FAIL ${name}: ${error}`);
    await page.screenshot({ path: `${output}/failure-${failures.length}.png` }).catch(() => {});
  } finally { await page.keyboard.up('Control'); await page.keyboard.up('Shift'); await page.mouse.up(); }
}

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5198', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__canvasEditing && window.__ui);
  await probe('the XY pad variants have distinct appearances and share silent hover and drag behavior', async () => {
    const url = new URL(page.url());
    const openVariant = async style => {
      if (style) url.searchParams.set('sizePad', style);
      else url.searchParams.delete('sizePad');
      await page.goto(url.href, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__canvasEditing && window.__ui);
    };
    const images = new Set(), pad = page.locator('[data-selection-size-pad]');
    try {
      for (const style of ['cross', 'ticks', 'dot']) {
        await openVariant(style); await sizePadFixture();
        assert.equal(await pad.getAttribute('data-pad-style'), style);
        assert.ok((await pad.getAttribute('aria-label'))?.trim(), 'The pad retains an accessible name');
        await pad.hover(); await page.waitForTimeout(500);
        assert.equal(await page.getByRole('tooltip').count(), 0, `Hovering the ${style} pad shows no floating explanation`);
        assert.equal(await pad.getAttribute('title'), null);
        images.add((await pad.screenshot({ path: `${output}/xy-pad-${style}.png` })).toString('base64'));
        const captured = await readScope(), before = (await readGeometry()).find(node => node.id === 'a');
        const box = await pad.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 16, y - 16);
        await dimensionChanges('a', 'width', before.width); await dimensionChanges('a', 'height', before.height);
        await page.mouse.up(); await selected(['a', 'b'], []); assert.deepEqual(await readScope(), captured);
        assert.equal(await pad.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'Pointer sizing leaves the keyboard focus ring hidden');
      }
      assert.equal(images.size, 3, 'The three URLs render visibly different controls');
    } finally { await openVariant(null); }
    await sizePadFixture(); assert.equal(await pad.getAttribute('data-pad-style'), 'ticks');
  });
  await probe('the XY pad continuously sizes its captured nodes without moving the marquee', async () => {
    await sizePadFixture();
    const pad = page.locator('[data-selection-size-pad]');
    await pad.waitFor();
    const range = await page.locator('[data-selection-region]').boundingBox();
    const box = await pad.boundingBox();
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    assert.ok(Math.abs(box.x + box.width - range.x - range.width) < 1 && Math.abs(box.y - range.y - range.height - 20) < 1,
      'The pad aligns with the right edge and leaves room below the bottom-right range grip');
    assert.ok(await pad.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), center));
    const corner = page.locator('[data-selection-region-axis="both"]');
    const grip = await corner.boundingBox();
    assert.ok(grip.y + grip.height <= box.y, 'The range grip and pad have distinct hit areas');
    await corner.click();
    assert.equal(await page.evaluate(() => window.__canvasEditing.getState().selectionHandleTarget), 'range');
    const before = await readGeometry(), wiring = await readEdges(), captured = await readScope();
    const assertRetained = async () => {
      assert.deepEqual(await readScope(), captured, 'The hand-drawn rectangle and its frozen candidates are retained');
      assert.deepEqual(await page.locator('[data-selection-region]').boundingBox(), range, 'The original marquee is still painted');
      assert.deepEqual(await pad.boundingBox(), box);
      await selected(['a', 'b'], []);
    };
    await page.screenshot({ path: `${output}/xy-pad-bottom-right.png` });
    await page.mouse.move(center.x, center.y); await page.mouse.down();
    await page.mouse.move(center.x + 14, center.y - 14, { steps: 4 });
    await dimensionChanges('a', 'width', before.find(node => node.id === 'a').width);
    const first = (await readGeometry()).find(node => node.id === 'a');
    await dimensionChanges('a', 'width', first.width + 12);
    await dimensionChanges('a', 'height', first.height);
    assert.equal(await pad.getAttribute('data-pad-axis'), 'xy');
    await page.waitForFunction(right => document.querySelector('.react-flow__node[data-id="b"]').getBoundingClientRect().right > right,
      range.x + range.width);
    await page.mouse.move(center.x, center.y);
    const live = await readGeometry();
    await page.waitForTimeout(180);
    assert.deepEqual(await readGeometry(), live, 'Returning to center stops the rate before release');
    const delta = axis => live.find(node => node.id === 'a')[axis] - before.find(node => node.id === 'a')[axis];
    assert.ok(delta('width') > 0 && delta('height') > 0, 'Up and right increases both dimensions during the drag');
    for (const original of before) {
      const current = live.find(node => node.id === original.id);
      if (!['a', 'b'].includes(original.id)) { assert.deepEqual(current, original); continue; }
      assert.equal(current.width, original.width + delta('width')); assert.equal(current.height, original.height + delta('height'));
      assert.deepEqual(current.position, original.position);
    }
    await assertRetained();
    await page.mouse.move(center.x + 18, center.y - 15);
    await dimensionChanges('a', 'width', live.find(node => node.id === 'a').width);
    await page.mouse.up();
    const committed = await readGeometry();
    await page.waitForTimeout(180);
    assert.deepEqual(await readGeometry(), committed, 'Release stops a deflected pad');
    assert.deepEqual(await pad.evaluate(el => ['--pad-x', '--pad-y'].map(key => el.style.getPropertyValue(key))), ['50%', '50%'],
      'The thumb returns to its visual midpoint after release');
    assert.deepEqual(await readEdges(), wiring);
    await assertRetained();
    await page.mouse.move(center.x, center.y); await page.mouse.down();
    await page.mouse.move(center.x - 14, center.y + 14);
    const prior = committed.find(node => node.id === 'a');
    await dimensionChanges('a', 'width', prior.width, -1); await dimensionChanges('a', 'height', prior.height, -1);
    const decreasing = (await readGeometry()).find(node => node.id === 'a');
    await dimensionChanges('a', 'width', decreasing.width - 4, -1);
    await page.keyboard.press('Escape'); await page.mouse.up();
    assert.deepEqual(await readGeometry(), committed, 'Escape rolls back every tick of the active gesture');
    await assertRetained();
    await undo(); assert.deepEqual(await readGeometry(), before, 'One undo rolls back the entire two-axis edit');
    await assertRetained();
    await page.evaluate(() => window.__store.getState().redo()); assert.deepEqual(await readGeometry(), committed);
    await assertRetained();
  });
  await probe('the XY pad snaps near the axes and holds the axis chosen by pressing an arm', async () => {
    await sizePadFixture();
    const pad = page.locator('[data-selection-size-pad]'), box = await pad.boundingBox();
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const captured = await readScope();
    for (const { axis, dx, dy, locked } of [
      { axis: 'x', dx: 21, dy: 2, locked: false }, { axis: 'y', dx: -2, dy: -19, locked: false },
      { axis: 'x', dx: 19, dy: 0, locked: true }, { axis: 'y', dx: 0, dy: -23, locked: true },
    ]) {
      const selectedAxis = axis === 'x' ? 'width' : 'height', untouched = axis === 'x' ? 'height' : 'width';
      const original = (await readGeometry()).find(node => node.id === 'a');
      await page.mouse.move(center.x + (locked ? dx : 0), center.y + (locked ? dy : 0)); await page.mouse.down();
      await page.mouse.move(center.x + dx, center.y + dy);
      await dimensionChanges('a', selectedAxis, original[selectedAxis]);
      if (locked) {
        const atArm = (await readGeometry()).find(node => node.id === 'a');
        await page.mouse.move(center.x + 19, center.y - 19);
        await dimensionChanges('a', selectedAxis, atArm[selectedAxis]);
      }
      assert.equal(await pad.getAttribute('data-pad-axis'), axis);
      await page.mouse.up();
      const sized = (await readGeometry()).find(node => node.id === 'a');
      assert.equal(sized[untouched], original[untouched], `The ${axis} gesture preserves its other dimension`);
      assert.deepEqual(await readScope(), captured);
    }
    const original = (await readGeometry()).find(node => node.id === 'a');
    await page.mouse.move(center.x, center.y); await page.mouse.down();
    await page.mouse.move(box.x + box.width + 12, center.y);
    await dimensionChanges('a', 'width', original.width);
    // Drive the browser event directly so headless focus emulation cannot mask an actual window blur.
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    const paused = await readGeometry();
    await page.waitForTimeout(180); await page.mouse.up();
    assert.deepEqual(await readGeometry(), paused, 'Losing window focus stops captured motion even with the pointer outside the pad');
    assert.deepEqual(await readScope(), captured);
    await page.mouse.move(center.x, center.y); await page.mouse.down(); await page.mouse.move(center.x + 20, center.y);
    await dimensionChanges('a', 'width', paused.find(node => node.id === 'a').width);
    await page.mouse.move(center.x, center.y); await page.mouse.up();
    const released = await readGeometry(); await page.waitForTimeout(180);
    assert.deepEqual(await readGeometry(), released, 'Releasing at center leaves no scheduled size changes');
  });
  await probe('the XY pad stops at the true midpoint and a history shortcut ends the active hold', async () => {
    await sizePadFixture();
    const pad = page.locator('[data-selection-size-pad]'), box = await pad.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const before = await readGeometry(), captured = await readScope();
    await page.mouse.move(x + 5, y); await page.mouse.down(); await page.mouse.move(x + 23, y);
    await dimensionChanges('a', 'width', before.find(node => node.id === 'a').width + 5);
    await page.mouse.move(x, y);
    const neutral = await readGeometry();
    assert.equal(await pad.getAttribute('data-pad-axis'), null);
    await page.waitForTimeout(240);
    assert.deepEqual(await readGeometry(), neutral, 'Returning an offset thumb grab to the physical crosshair stops all motion');
    await page.mouse.move(x + 22, y - 17);
    await dimensionChanges('a', 'height', neutral.find(node => node.id === 'a').height + 4);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await readGeometry(), before, 'Ctrl+Z during a hold undoes the entire stroke');
    await page.mouse.move(x + 26, y - 24); await page.waitForTimeout(200); await page.mouse.up();
    assert.deepEqual(await readGeometry(), before, 'The captured pointer cannot restart the undone gesture');
    await page.keyboard.press('Control+Shift+z');
    const restored = (await readGeometry()).find(node => node.id === 'a');
    assert.ok(restored.width > neutral.find(node => node.id === 'a').width && restored.height > neutral.find(node => node.id === 'a').height);
    assert.deepEqual(await readScope(), captured); await selected(['a', 'b'], []);
  });
  await probe('the XY pad follows the active object type and retains the range through keyboard sizing', async () => {
    await fixture(); await frameMarquee(); await choose('edges');
    const pad = page.locator('[data-selection-size-pad]');
    assert.equal(await pad.isVisible(), false, 'Connections have no width or height');
    await choose('frames'); await selected(['f'], []);
    const before = await readGeometry(), frame = before.find(node => node.id === 'f'), captured = await readScope();
    const box = await pad.boundingBox();
    assert.ok(box);
    await pad.click({ position: { x: box.width * 0.75, y: box.height * 0.25 }, delay: 200 });
    const afterTap = await readGeometry(), resized = afterTap.find(node => node.id === 'f');
    assert.ok(resized.width > frame.width && resized.height > frame.height);
    assert.deepEqual(resized.position, frame.position);
    assert.deepEqual(afterTap.filter(node => node.id !== 'f'), before.filter(node => node.id !== 'f'),
      'Sizing a frame leaves its enclosed nodes untouched');
    await pad.focus(); await page.keyboard.down('Shift');
    for (const [key, axis] of [['ArrowLeft', 'x'], ['ArrowUp', 'y']]) {
      await page.keyboard.down(key);
      assert.equal(await pad.getAttribute('data-pad-axis'), axis);
      assert.ok(await pad.evaluate((el, axis) => parseFloat(el.style.getPropertyValue('--pad-' + axis)) < 50, axis),
        'The highlighted axis shows the actual direction of the keypress');
      await page.keyboard.up(key);
      if (axis === 'x') await page.keyboard.up('Shift');
      assert.equal(await pad.getAttribute('data-pad-axis'), null);
      assert.deepEqual(await pad.evaluate(el => ['--pad-x', '--pad-y'].map(key => el.style.getPropertyValue(key))), ['50%', '50%']);
    }
    const stepped = (await readGeometry()).find(node => node.id === 'f');
    assert.equal(stepped.width, resized.width - 10); assert.equal(stepped.height, resized.height + 1);
    assert.deepEqual(await readScope(), captured); await selected(['f'], []);
    const announced = await pad.evaluate(el => (el.getAttribute('aria-describedby') ?? '').split(/\s+/)
      .map(id => document.getElementById(id)).find(item => item?.tagName === 'OUTPUT')?.textContent);
    assert.equal(announced, `宽度 ${stepped.width} px，高度 ${stepped.height} px`, 'The pad announces the actual keyboard-adjusted dimensions');
    await fixture(); await page.mouse.move(430, 750); await page.mouse.down();
    await page.mouse.move(490, 795, { steps: 8 }); await page.mouse.up();
    await page.locator('[data-selection-region]').waitFor(); await selected([], []);
    assert.equal(await pad.isVisible(), false, 'An empty selection has no size control');
  });
  await probe('the XY pad remains reachable when its anchor pans under canvas tools', async () => {
    for (const obstacle of ['.react-flow__controls', '[data-selection-properties]']) {
      await fixture(); await frameMarquee(); await selected(['a', 'b'], []);
      const range = page.locator('[data-selection-region]'), pad = page.locator('[data-selection-size-pad]');
      const original = await range.boundingBox(), start = await pad.boundingBox(), overlay = await page.locator(obstacle).boundingBox();
      const destination = {
        x: Math.max(40, overlay.x + overlay.width / 2),
        y: overlay.y + overlay.height / 2,
      };
      const dx = destination.x - start.x - start.width / 2, dy = destination.y - start.y - start.height / 2;
      await page.evaluate(({ dx, dy }) => {
        const viewport = window.__rf.getViewport();
        return window.__rf.setViewport({ ...viewport, x: viewport.x + dx, y: viewport.y + dy }, { duration: 0 });
      }, { dx, dy });
      await page.waitForFunction(({ x, y }) => {
        const range = document.querySelector('[data-selection-region]')?.getBoundingClientRect();
        return range && Math.abs(range.left - x) < 1 && Math.abs(range.top - y) < 1;
      }, { x: original.x + dx, y: original.y + dy });
      assert.ok(await page.locator(obstacle).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), destination),
        `The original anchor is covered by ${obstacle}`);
      assert.ok(await pad.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), `The adjusted pad receives pointer input next to ${obstacle}`);
      const before = await readGeometry(), box = await pad.boundingBox();
      const captured = await readScope();
      await pad.click({ position: { x: box.width * 0.75, y: box.height / 2 }, delay: 160 });
      const after = await readGeometry();
      for (const id of ['a', 'b']) assert.ok(after.find(node => node.id === id).width > before.find(node => node.id === id).width);
      await selected(['a', 'b'], []); await range.waitFor(); assert.deepEqual(await readScope(), captured);
    }
  });
  await probe('marquee classifies frames separately and retains the same three candidate sets', async () => {
    await fixture(); await frameMarquee();
    await selected(['a', 'b'], []);
    const scope = await page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
    assert.deepEqual([...scope.nodeIds].sort(), ['a', 'b']); assert.deepEqual(scope.frameIds, ['f']);
    assert.deepEqual([...scope.edgeIds].sort(), ['ab', 'bc']);
    await page.waitForFunction(() => ['nodes', 'edges', 'frames'].every(type => {
      const button = document.querySelector(`[data-selection-target="${type}"]`);
      return button && getComputedStyle(button).visibility === 'visible' && button.innerText.trim();
    }));
    assert.match(await page.locator('[data-selection-target="nodes"]').innerText(), /2/);
    assert.match(await page.locator('[data-selection-target="edges"]').innerText(), /2/);
    assert.match(await page.locator('[data-selection-target="frames"]').innerText(), /1/);
    for (const [type, nodes, edges] of [['frames', ['f'], []], ['edges', [], ['ab', 'bc']], ['nodes', ['a', 'b'], []]]) {
      await choose(type); await selected(nodes, edges);
      await panel().waitFor();
      assert.equal(await panel().count(), 1);
      assert.match(await panel().innerText(), /选区属性/);
      assert.equal(await page.locator('[data-selection-region-resize]').isVisible(), true);
      const sizing = panel().locator('[data-selection-handle-toggle]');
      assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0);
      if (type === 'edges') {
        assert.equal(await sizing.count(), 0, 'Connections have no object sizing controls');
      } else {
        await sizing.click();
        assert.equal(await page.locator('[data-selection-region-resize]:visible').count(), 0);
        assert.equal(await page.locator('[data-selection-resize]:visible').count(), 3,
          'Explicit sizing uses the visible object bounds for one frame or several nodes');
        await sizing.click();
        await page.locator('[data-selection-region-resize]').waitFor();
      }
      assert.deepEqual(await page.evaluate(() => window.__canvasEditing.getState().selectionRegion), scope);
    }
    await page.locator('[data-layout-entry]').click();
    await page.locator('[data-canvas-layout-panel]').waitFor();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    await page.locator('[data-layout-entry]').click();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 0);
    const parked = await page.locator('[data-selection-region]').boundingBox();
    assert.ok(parked);
    await page.mouse.click(parked.x + parked.width / 2, parked.y + 5);
    await choose('frames'); await selected(['f'], []); await panel().waitFor();
    assert.equal(await page.locator('[data-canvas-layout-panel]').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__canvasEditing.getState().selectionRegion), scope);
    await page.screenshot({ path: `${output}/three-types.png` });
  });
  await probe('one connection keeps live values after closure and click or marquee selection', async () => {
    await fixture();
    const p = await linePoint('ab', 0.4); await page.mouse.click(p.x, p.y);
    await selected([], ['ab']); await page.locator('[data-connection-properties]').waitFor();
    assert.match(await panel().innerText(), /选区属性/);
    await edgeLabel().fill('one shared value');
    await close(); await selected([], ['ab']);
    assert.equal(await panel().count(), 0);
    assert.equal((await readEdges())[0].data.label, 'one shared value');
    await page.mouse.click(1150, 900);
    const middle = await linePoint('ab', 0.25);
    await draw({ x: middle.x - 38, y: middle.y - 10, width: 76, height: 20 });
    await choose('edges'); await selected([], ['ab']);
    assert.equal(await edgeLabel().inputValue(), 'one shared value');
    await edgeLabel().focus();
    await page.keyboard.press('Escape');
    assert.equal(await edgeLabel().inputValue(), 'one shared value');
    await selected([], ['ab']);
    await page.keyboard.press('Escape');
    assert.equal(await panel().count(), 0); await selected([], ['ab']);
  });
  await probe('replacement preserves selection and already-saved empty labels without restoring the old card', async () => {
    await fixture(); await select([], ['ab']);
    await edgeLabel().fill('');
    await page.locator('[data-toolbar-more]').click();
    await page.locator('[data-toolbar-more-panel]').waitFor();
    await selected([], ['ab']); assert.equal(await panel().count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await panel().count(), 0);
    await reopen(); await panel().waitFor(); assert.equal(await edgeLabel().inputValue(), '');
    assert.equal((await readEdges())[0].data.label, undefined);
    await undo(); assert.equal((await readEdges())[0].data.label, 'first');
  });
  await probe('single and multiple connections save each keystroke and undo a complete label edit once', async () => {
    for (const ids of [['ab'], ['ab', 'bc']]) {
      await fixture(); await select([], ids);
      const before = await readEdges(), geometry = await readGeometry();
      const label = edgeLabel();
      if (ids.length === 2) {
        assert.equal(await label.inputValue(), '');
        assert.match(await page.locator('[data-connection-properties]').innerText(), /多个值/);
      }
      await label.fill('');
      await label.pressSequentially('shared label');
      assert.equal(await label.inputValue(), 'shared label', 'normalization must not swallow word spaces');
      const after = await readEdges();
      for (let i = 0; i < after.length; i++) {
        assert.equal(after[i].data.label, ids.includes(after[i].id) ? 'shared label' : before[i].data.label);
        assert.equal(after[i].data.route, before[i].data.route);
        assert.equal(after[i].data.isCrossLink, before[i].data.isCrossLink);
      }
      assert.deepEqual(await readGeometry(), geometry);
      assert.equal(await page.locator('[data-connection-apply], [data-connection-cancel], [data-connection-reset]').count(), 0);
      await close();
      await undo(); assert.deepEqual(await readEdges(), before);
      await page.evaluate(() => window.__store.getState().redo()); assert.deepEqual(await readEdges(), after);
    }
  });
  await probe('a batch can become association-only and undo restores each original purpose', async () => {
    await fixture();
    await select([], ['ab', 'bc']);
    const before = await readEdges();
    await panel().locator('[data-batch-edge-relation="association"]').check();
    for (const id of ['ab', 'bc']) {
      const line = page.locator(`[data-graph-edge="${id}"][data-edge-purpose="association"]`);
      assert.equal(await line.locator('.react-flow__edge-path').isVisible(), true);
      assert.equal(await line.locator('[data-edge-direction]').count(), 0);
    }
    await close();
    await reopen();
    assert.equal(await panel().locator('[data-batch-edge-relation="association"]').isChecked(), true);
    await undo();
    assert.deepEqual(await readEdges(), before);
  });
  await probe('geometry saves on closure and mixed-type edits target only their labeled group', async () => {
    await fixture(); await select(['a', 'f'], ['ab']);
    for (const type of ['nodes', 'frames', 'edges']) await section(type).waitFor();
    const before = await readGeometry(), originalEdges = await readEdges();
    const width = section('nodes').locator('[data-node-format-field="width"]');
    await width.fill('520'); await close();
    await selected(['a', 'f'], ['ab']);
    await reopen(); await panel().waitFor();
    assert.equal(await width.inputValue(), '520');
    const after = await readGeometry();
    assert.equal(after.find(node => node.id === 'a').width, 520);
    assert.deepEqual(after.filter(node => node.id !== 'a'), before.filter(node => node.id !== 'a'));
    assert.deepEqual(await readEdges(), originalEdges);
    await selected(['a', 'f'], ['ab']);
    await undo(); assert.deepEqual(await readGeometry(), before);
  });
  await probe('geometry commits once outside its boundary while Tab, Escape, IME and invalid values stay safe', async () => {
    for (const [type, ids] of [['nodes', ['a']], ['nodes', ['a', 'b']], ['frames', ['f']]]) {
      await fixture(); await select(ids);
      const before = await readGeometry();
      const width = section(type).locator('[data-node-format-field="width"]');
      const height = section(type).locator('[data-node-format-field="height"]');
      const target = section(type).locator('h3').first();
      const requested = type === 'frames' ? 1550 : 520;
      await width.fill(String(requested));
      const steppers = width.locator('..').locator('button:enabled');
      for (const stepper of await steppers.all()) {
        await page.keyboard.press('Tab');
        assert.equal(await stepper.evaluate(el => document.activeElement === el), true);
        assert.deepEqual(await readGeometry(), before, 'Tab to a stepper preserves the geometry draft');
      }
      await page.keyboard.press('Tab');
      assert.equal(await height.evaluate(el => document.activeElement === el), true);
      assert.deepEqual(await readGeometry(), before, 'Tab inside the geometry editor never saves early');
      await target.click();
      const after = await readGeometry();
      for (const item of after) {
        if (ids.includes(item.id)) assert.equal(item.width, requested);
        else assert.deepEqual(item, before.find(old => old.id === item.id));
      }
      await undo(); assert.deepEqual(await readGeometry(), before, 'one outside event creates only one undo step');
      await width.fill(String(requested)); await page.keyboard.press('Escape'); await target.click();
      assert.deepEqual(await readGeometry(), before, 'Escape never commits');
      await width.fill(String(requested));
      for (const key of ['Enter', 'Escape']) await width.evaluate((input, key) => input.dispatchEvent(
        new KeyboardEvent('keydown', { key, code: key, isComposing: true, bubbles: true })), key);
      assert.deepEqual(await readGeometry(), before, 'IME confirmation keys never settle the editor');
      await page.keyboard.press('Escape');
      await width.fill('invalid'); await target.click();
      assert.deepEqual(await readGeometry(), before);
      assert.equal(await width.getAttribute('aria-invalid'), 'true');
      await width.fill(String(requested)); await target.click();
      assert.equal((await readGeometry()).find(item => item.id === ids[0]).width, requested);
      assert.equal(await page.locator('[data-node-format-apply], [data-node-format-cancel]').count(), 0);
    }
  });
  await probe('geometry errors appear with their field group and material width is limited to 860 px', async () => {
    await fixture();
    await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'a'
      ? { ...node, data: { ...node.data, stepKind: 'file' } } : node) })));
    await select(['a']);
    const size = section('nodes').getByRole('region', { name: '尺寸' });
    const position = section('nodes').getByRole('region', { name: '位置' });
    const width = section('nodes').locator('[data-node-format-field="width"]');
    const height = section('nodes').locator('[data-node-format-field="height"]');
    const x = section('nodes').locator('[data-node-format-field="x"]');
    const before = await readGeometry();
    await width.fill('900'); await height.fill('230'); await x.fill('310');
    assert.doesNotMatch(await panel().innerText(), /Enter 或点击外部保存|Esc 取消/);
    await x.press('Enter');
    assert.deepEqual(await readGeometry(), before, 'An invalid size prevents the whole geometry draft from saving');
    const widthError = size.getByRole('alert');
    assert.equal(await widthError.innerText(), '宽度不能大于 860 px。');
    assert.equal(await position.getByRole('alert').count(), 0);
    assert.equal(await width.getAttribute('aria-invalid'), 'true');
    assert.equal(await width.getAttribute('aria-describedby'), await widthError.getAttribute('id'));
    assert.equal(await height.getAttribute('aria-invalid'), null);
    assert.equal(await x.getAttribute('aria-invalid'), null);

    await width.fill('860'); await width.press('Enter');
    assert.equal((await readGeometry()).find(node => node.id === 'a').width, 860, 'The maximum width itself is valid');
    assert.equal((await readGeometry()).find(node => node.id === 'a').position.x, 310);
    assert.equal(await size.getByRole('alert').count(), 0);

    await height.fill('119'); await height.press('Enter');
    assert.equal(await size.getByRole('alert').innerText(), '高度不能小于 120 px。');
    assert.equal(await height.getAttribute('aria-invalid'), 'true');
    assert.equal(await width.getAttribute('aria-invalid'), null);
    assert.equal(await position.getByRole('alert').count(), 0);
    await height.fill('230'); await height.press('Enter');

    await x.fill('invalid'); await x.press('Enter');
    assert.equal(await size.getByRole('alert').count(), 0);
    assert.match(await position.getByRole('alert').innerText(), /请输入有效数值/);
    assert.equal(await x.getAttribute('aria-invalid'), 'true');
    await x.fill('310'); await x.press('Enter');

    await select(['a', 'b']);
    await width.fill('900'); await width.press('Enter');
    assert.equal(await size.getByRole('alert').innerText(), '宽度不能大于 860 px。');
    assert.equal(await position.count(), 0, 'Multi-selection does not create an empty position section');
    assert.doesNotMatch(await panel().innerText(), /Enter 或点击外部保存|Esc 取消/);

    await select(['a']);
    for (const [lang, theme, viewportWidth] of [['zh', 'dark', 1600], ['zh', 'light', 320], ['en', 'light', 1600], ['en', 'dark', 320]]) {
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      await page.evaluate(async ({ lang, theme }) => {
        const live = path => import([...performance.getEntriesByType('resource')].reverse()
          .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
        (await live('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
        (await live('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      }, { lang, theme });
      await width.fill('901'); await width.fill('900'); await width.press('Enter');
      const currentSize = section('nodes').locator('[data-node-format-geometry] > section').first();
      assert.match(await currentSize.getByRole('alert').innerText(), lang === 'zh' ? /宽度不能大于 860 px/ : /Width must be at most 860 px/);
      const card = await panel().boundingBox(); assert.ok(card && card.x >= 0 && card.x + card.width <= viewportWidth);
      await panel().screenshot({ path: `${output}/geometry-error-${lang}-${theme}-${viewportWidth}.png` });
    }
    await page.evaluate(async () => {
      const live = path => import([...performance.getEntriesByType('resource')].reverse()
        .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
      (await live('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
      (await live('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
    });
  });
  await probe('single-object coordinates and frame names save outside, including an empty frame name', async () => {
    for (const [type, id] of [['nodes', 'a'], ['frames', 'f']]) {
      await fixture(); await select([id]);
      const before = await readGeometry();
      await section(type).locator('[data-node-format-field="x"]').fill('450');
      await section(type).locator('[data-node-format-field="y"]').fill('610');
      assert.deepEqual(await readGeometry(), before);
      await section(type).locator('h3').first().click();
      assert.deepEqual((await readGeometry()).find(item => item.id === id).position, { x: 450, y: 610 });
      await undo(); assert.deepEqual(await readGeometry(), before);
    }
    const name = page.locator('[data-frame-name]');
    const original = await name.inputValue();
    await name.fill('新的分区名称'); await section('frames').locator('h3').first().click();
    assert.equal(await name.inputValue(), '新的分区名称');
    await undo(); assert.equal(await name.inputValue(), original);
    await name.fill('取消的名称'); await page.keyboard.press('Escape');
    await section('frames').locator('h3').first().click(); assert.equal(await name.inputValue(), original);
    await name.fill(''); await close(); await reopen();
    assert.equal(await name.inputValue(), '');
    assert.equal(await section('frames').getByRole('button', { name: '应用', exact: true }).count(), 0);
  });
  await probe('an immediately chosen elbow survives close, reopen, replacement and persisted reload', async () => {
    await fixture();
    await page.evaluate(() => window.__store.setState(state => ({
      nodes: state.nodes.map(node => node.id === 'b' ? { ...node, position: { x: 800, y: 800 } } : node),
    })));
    await select([], ['ab']);
    const path = () => page.locator('.react-flow__edge[data-id="ab"] .react-flow__edge-path').getAttribute('d');
    const curve = await path();
    await page.locator('[data-connection-route="orthogonal"]').click();
    assert.equal((await readEdges())[0].data.route, 'orthogonal');
    await page.waitForFunction(() => document.querySelector('.react-flow__edge[data-id="ab"] .react-flow__edge-path')?.getAttribute('d')?.includes('L'));
    const elbow = await path(); assert.notEqual(elbow, curve);
    await close(); assert.equal(await path(), elbow);
    await reopen(); assert.equal(await path(), elbow);
    await page.locator('[data-toolbar-more]').click(); await page.keyboard.press('Escape');
    assert.equal(await path(), elbow);
    await page.evaluate(async () => {
      const path = '/src/lib/persistence.ts';
      const live = [...performance.getEntriesByType('resource')].reverse()
        .find(entry => new URL(entry.name).pathname === path)?.name ?? path;
      await (await import(live)).flushPendingWrites();
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__canvasEditing);
    assert.equal((await readEdges()).find(edge => edge.id === 'ab').data.route, 'orthogonal');
    await select([], ['ab']);
    assert.equal(await page.locator('[data-connection-route="orthogonal"]').getAttribute('aria-pressed'), 'true');
    await close();
    await page.waitForFunction(() => document.querySelector('.react-flow__edge[data-id="ab"] .react-flow__edge-path')?.getAttribute('d')?.includes('L'));
  });
  await probe('editing or deleting a frame preserves its content and connections and has one undo step', async () => {
    await fixture(); await select(['f']);
    const before = await readGeometry(), originalEdges = await readEdges();
    await section('frames').locator('[data-node-format-field="width"]').fill('1550');
    await section('frames').locator('h3').first().click();
    const resized = await readGeometry();
    assert.equal(resized.find(node => node.id === 'f').width, 1550);
    assert.deepEqual(resized.filter(node => node.id !== 'f'), before.filter(node => node.id !== 'f'));
    assert.deepEqual(await readEdges(), originalEdges);
    await undo(); assert.deepEqual(await readGeometry(), before);
    await page.locator('[data-frame-delete]').click();
    await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Enter');
    assert.deepEqual(await readGeometry(), before, 'confirmation defaults to cancel');
    await page.locator('[data-frame-delete]').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
    assert.deepEqual(await readGeometry(), before.filter(node => node.id !== 'f'));
    assert.deepEqual(await readEdges(), originalEdges);
    await undo(); assert.deepEqual(await readGeometry(), before);
  });
  await probe('single and multiple connection deletion share explicit confirmation and retain nodes', async () => {
    for (const ids of [['ab'], ['ab', 'bc']]) {
      await fixture(); await select([], ids);
      const geometry = await readGeometry(), before = await readEdges();
      const remove = page.locator('[data-connection-properties]').getByRole('button', { name: '删除', exact: true });
      await remove.click(); await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Enter');
      assert.deepEqual(await readEdges(), before);
      await remove.click(); await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
      assert.deepEqual(await readEdges(), before.filter(edge => !ids.includes(edge.id)));
      assert.deepEqual(await readGeometry(), geometry);
      await undo(); assert.deepEqual(await readEdges(), before);
    }
  });
  await probe('mixed pointer boundary preserves additive selection and deletes its typed scope atomically', async () => {
    await fixture();
    const geometry = await readGeometry(), edges = await readEdges();
    await node('a').locator('[data-node-execution-kind]').click();
    await selected(['a'], []);
    await page.keyboard.down('Control');
    await node('f').locator('[data-frame-header]').click({ position: { x: 10, y: 10 } });
    await selected(['a', 'f'], []);
    const p = await page.locator('.react-flow__edge[data-id="bc"] .react-flow__edge-path').evaluate(path => {
      for (const fraction of [0.85, 0.75, 0.65, 0.55, 0.4, 0.2]) {
        const point = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
        if (document.elementFromPoint(point.x, point.y)?.closest('.react-flow__edge')?.getAttribute('data-id') === 'bc') {
          return { x: point.x, y: point.y };
        }
      }
      return null;
    });
    assert.ok(p, 'a visible connection segment remains available for an additive click');
    await page.mouse.click(p.x, p.y); await page.keyboard.up('Control');
    await selected(['a', 'f'], ['bc']);
    for (const type of ['nodes', 'frames', 'edges']) await section(type).waitFor();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('alertdialog'); await dialog.waitFor();
    const message = await dialog.innerText();
    assert.match(message, /1 个节点/); assert.match(message, /1 条连线/); assert.match(message, /1 个分区/);
    await page.keyboard.press('Enter');
    assert.deepEqual(await readGeometry(), geometry); assert.deepEqual(await readEdges(), edges);
    await selected(['a', 'f'], ['bc']);
    await page.keyboard.press('Delete'); await dialog.waitFor();
    await dialog.getByRole('button', { name: '删除', exact: true }).click();
    assert.deepEqual(await readGeometry(), geometry.filter(node => node.id !== 'a' && node.id !== 'f'),
      'unselected frame content remains in place');
    assert.deepEqual(await readEdges(), [], 'the explicit connection and deleted node incident connection are removed');
    await undo(); assert.deepEqual(await readGeometry(), geometry); assert.deepEqual(await readEdges(), edges);
  });
  await probe('focused node Escape closes properties before clearing selection and keeps saved geometry', async () => {
    await fixture(); await select(['a']);
    const geometry = await readGeometry();
    const width = section('nodes').locator('[data-node-format-field="width"]');
    await width.fill('520'); await close();
    await reopen(); await panel().waitFor(); assert.equal(await width.inputValue(), '520');
    const saved = await readGeometry(); assert.equal(saved.find(item => item.id === 'a').width, 520);
    await node('a').focus();
    await page.keyboard.press('Escape');
    assert.equal(await panel().count(), 0); await selected(['a'], []);
    await page.keyboard.press('Escape'); await selected([], []);
    assert.deepEqual(await readGeometry(), saved);
    await undo(); assert.deepEqual(await readGeometry(), geometry);
  });
  await probe('frame keyboard boundary keeps select-all in the frame type and ignores node generation and collapse shortcuts', async () => {
    await fixture();
    await node('f').locator('[data-frame-header]').click({ position: { x: 10, y: 10 } });
    await selected(['f'], []);
    assert.equal(await page.evaluate(() => window.__canvasEditing.getState().selectionRegion), null);
    await node('f').focus();
    assert.equal(await node('f').evaluate(element => document.activeElement === element), true);
    await page.keyboard.press('Control+a'); await selected(['f'], []);
    const before = await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'f').data);
    await node('f').focus(); await page.keyboard.press('r'); await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'f').data);
    assert.equal(after.isLoading, false); assert.equal(after.isCollapsed, before.isCollapsed);
    assert.deepEqual(after, before, 'frame shortcuts never mutate node conversation state');
    await selected(['f'], []); assert.deepEqual(writes, []);
  });
  await probe('three type choices and the shared card stay reachable at narrow widths in both languages and themes', async () => {
    await fixture(); await frameMarquee(); await choose('edges');
    const inset = await page.evaluate(() => 16 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1));
    for (const lang of ['zh', 'en']) for (const theme of ['light', 'dark']) {
      await page.evaluate(async ({ lang, theme }) => {
        const live = path => import([...performance.getEntriesByType('resource')].reverse()
          .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
        (await live('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
        (await live('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      }, { lang, theme });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 }); await page.waitForTimeout(220);
        const control = await page.locator('[data-selection-target-control]').boundingBox();
        const card = await panel().boundingBox(); assert.ok(control && card);
        assert.ok(control.x >= inset - 1 && control.x + control.width <= width - inset + 1);
        assert.ok(card.x >= inset - 1 && card.x + card.width <= width - inset + 1);
        assert.ok(Math.abs(card.y - control.y - control.height - inset) < 1.5);
        for (const type of ['nodes', 'edges', 'frames']) {
          assert.equal(await page.locator(`[data-selection-target="${type}"]`).evaluate(el => {
            const rect = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          }), true);
        }
        await edgeDelete().scrollIntoViewIfNeeded();
        assert.equal(await edgeDelete().evaluate(el => {
          const rect = el.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= window.innerHeight
            && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), true, 'property actions remain reachable by scrolling inside the card');
        await page.locator('[data-selection-properties-scroll]').evaluate(el => { el.scrollTop = 0; });
        await page.screenshot({ path: `${output}/${lang}-${theme}-${width}.png` });
      }
    }
  });
  assert.deepEqual(errors, [], 'No browser errors'); assert.deepEqual(writes, [], 'No API writes');
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes }, null, 2));
  console.log(`${checks.length} selection property checks passed, ${failures.length} failed.`);
  if (failures.length) process.exitCode = 1;
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, failures, errors, writes, error: String(error) }, null, 2));
  throw error;
} finally { await browser.close(); }
