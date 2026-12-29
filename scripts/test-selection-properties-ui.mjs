// One typed inspector: outside-save geometry, live connections, and explicit deletion.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/selection-properties';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
await context.routeWebSocket(/.*/, socket => socket.close());
const page = await newIsolatedCanvasPage(context);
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
const arrangeHeading = () => panel().getByRole('heading', { name: '排列', exact: true });
const close = () => page.locator('[data-selection-properties-close]').click();
const choose = type => page.locator(`[data-selection-target="${type}"]`).click();
const edgeLabel = () => page.locator('[data-edge-label], [data-batch-edge-label]');
const edgeDelete = () => page.locator('[data-connection-delete]');
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const springPad = page.locator('[data-selection-size-pad]');
const readSelection = () => page.evaluate(() => ({
  nodes: [...window.__store.getState().selectedNodeIds].sort(),
  edges: window.__store.getState().edges.filter(edge => edge.selected).map(edge => edge.id).sort(),
}));
const readEdges = () => page.evaluate(() => window.__store.getState().edges.map(({ selected: _selected, ...edge }) => edge));
const readGeometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height }) => ({ id, position, width, height })));
// During a drag React Flow renders provisional sizes. The store commits on release.
const readResizePreview = () => page.evaluate(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return window.__store.getState().nodes.map(({ id }) => {
    const { position, width, height } = window.__rf.getNode(id);
    return { id, position, width, height };
  });
});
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
async function fixture({ secondOutside = false } = {}) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await page.mouse.click(1150, 900);
  await page.evaluate(secondOutside => {
    const data = id => ({ question: `研究对象 ${id}`, displayName: `研究对象 ${id}`,
      response: 'Stable content for selection property tests.', responses: ['Stable content for selection property tests.'], responseIndex: 0,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, highlights: [], attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], tokenCount: 10, roleMode: 'inherit' });
    const nodes = [
      { id: 'f', type: 'thought', position: { x: 200, y: 180 }, width: 1400, height: 1000, zIndex: -1,
        dragHandle: '.drag-handle', data: { ...data('f'), stepKind: 'frame', frameCarry: false, frameColor: 'violet' } },
      ...[{ id: 'a', x: 300, y: 300 }, { id: 'b', x: 300, y: 800 }, { id: 'c', x: 2000, y: 300 },
        ...(secondOutside ? [{ id: 'd', x: 2000, y: 820 }] : [])]
        .map(({ id, x, y }) => ({ id, type: 'thought', dragHandle: '.drag-handle', position: { x, y }, width: 400, height: 240, data: data(id) })),
    ];
    const edges = [
      { id: 'ab', source: 'a', target: 'b', data: { label: 'first', route: 'curve' } },
      { id: 'bc', source: 'b', target: 'c', data: { label: 'second', route: 'orthogonal', isCrossLink: true } },
    ].map(edge => ({ ...edge, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' }));
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    window.__ui.setState({ panelOpen: false, panelNodeId: null, tutorialOpen: false, releaseNotesOpen: false, drafts: {} });
  }, secondOutside);
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 30, zoom: 0.55 }, { duration: 0 }));
  await page.waitForFunction(() => window.__store.getState().nodes.every(node => node.measured?.width && node.measured?.height));
  await page.waitForTimeout(180);
}
async function topicTodoFixture() {
  await fixture();
  await page.evaluate(async () => {
    const { buildContentNode } = await import('/src/lib/content.ts');
    const { emptyTodo, todoText } = await import('/src/lib/todo.ts');
    const topic = buildContentNode('markdown', { x: 80, y: 105 }, { question: '观察笔记' });
    topic.id = 'topic';
    topic.width = 360;
    topic.data.mindMap = { layout: 'right', color: '#1E96EB', fixedWidth: true, canvasHeight: 225,
      body: '正式正文\n\n'.repeat(14) };
    const items = Array.from({ length: 28 }, (_, i) => ({ id: 'task' + i, title: '步骤 ' + i,
      done: i < 5, detail: i === 0 ? '核对图表' : undefined }));
    const todo = buildContentNode('todo', { x: 520, y: 105 }, { displayName: '复习计划' });
    todo.id = 'todo';
    todo.width = 880;
    todo.height = 390;
    todo.data.todo = { ...emptyTodo(), groups: [{ id: 'group', title: '复习', items }],
      turns: Array.from({ length: 6 }, (_, i) => ({ id: 'turn' + i, index: 0,
        versions: [{ id: 'answer' + i, question: '观察 ' + i, answer: '记录结果', files: [], parents: [] }] })),
      draft: { id: 'draft', base: 0, hidden: true, files: [], parents: [],
        groups: [{ id: 'other', title: '未采用的草稿', items: [{ id: 'new', title: '草稿项', done: false }] }] } };
    todo.data.question = todoText(todo.data.todo.groups);
    const other = buildContentNode('todo', { x: 80, y: 650 });
    other.id = 'other';
    other.data.todo = { ...emptyTodo(), stacked: true };
    const nodes = [topic, todo, other];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__ui.getState().setCanvasDetail('full');
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 80, zoom: .72 }, { duration: 0 }));
  await node('todo').locator('.todo-groups').waitFor();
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
  assert.equal(await page.locator('[data-selection-target-control]:visible').count(), 0);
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
async function shapeFixture({ touchCorner = false, summaryId } = {}) {
  await fixture();
  await page.evaluate(summaryId => {
    // Keep the member edges distinct from the range unless the test draws a coincident corner.
    window.__store.setState(state => {
      const nodes = state.nodes.map(node => ['a', 'b'].includes(node.id)
        ? { ...node, position: node.id === 'b' ? { ...node.position, x: 1095 } : node.position,
            width: node.id === 'a' ? 400 : 460, height: node.id === 'a' ? 270 : 290,
            data: { ...node.data, stepKind: 'markdown', detailLevel: node.id === summaryId ? 'summary' : 'full',
              // Leave room to grow the full card without hitting its content height limit.
              question: node.id === summaryId ? node.data.question : (node.data.question + '\n\n').repeat(18) } } : node);
      return { nodes, history: [{ nodes, edges: state.edges }], historyIndex: 0 };
    });
  }, summaryId);
  if (touchCorner) {
    await page.waitForFunction(() => Math.abs(document.querySelector('.react-flow__node[data-id="b"]').getBoundingClientRect().width - 460 * .55) < 1);
    const frame = await node('f').boundingBox(), b = await node('b').boundingBox();
    const x = Math.floor(frame.x - 12), y = Math.floor(frame.y - 12);
    await draw({ x, y, width: Math.ceil(b.x + b.width) - x, height: Math.ceil(b.y + b.height) - y });
  } else {
    await frameMarquee();
  }
  await selected(['a', 'b'], []);
}
const readScope = () => page.evaluate(() => window.__canvasEditing.getState().selectionRegion);
async function mixedWidthFixture(narrowFile = false) {
  await fixture();
  await page.evaluate(narrowFile => window.__store.setState(state => {
    const nodes = state.nodes.map(item => {
      if (!['a', 'b'].includes(item.id)) return item;
      const [width, stepKind] = item.id === 'a' ? [900, 'markdown'] : narrowFile ? [240, 'file'] : [500, undefined];
      // A one-line note would be clamped to its content height during a width change.
      return { ...item, width, height: 290, data: { ...item.data, stepKind, detailLevel: 'full',
        question: (item.data.question + '\n\n').repeat(20) } };
    });
    return { nodes, history: [{ nodes, edges: state.edges }], historyIndex: 0 };
  }), narrowFile);
  await frameMarquee();
  await selected(['a', 'b'], []);
}
async function padMiddle() {
  const box = await springPad.boundingBox(); assert.ok(box);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function assertPadThumbDirection(horizontal, vertical) {
  await page.waitForFunction(({ horizontal, vertical }) => {
    const pad = document.querySelector('[data-selection-size-pad]')?.getBoundingClientRect();
    const thumb = document.querySelector('[data-selection-size-pad] .selection-size-pad-thumb')?.getBoundingClientRect();
    if (!pad || !thumb) return false;
    const direction = distance => Math.abs(distance) < 1 ? 0 : Math.sign(distance);
    return direction(thumb.x + thumb.width / 2 - pad.x - pad.width / 2) === horizontal
      && direction(thumb.y + thumb.height / 2 - pad.y - pad.height / 2) === vertical;
  }, { horizontal, vertical });
  const thumb = await springPad.locator('.selection-size-pad-thumb').boundingBox();
  assert.ok(thumb);
  const middle = await padMiddle();
  const direction = distance => Math.abs(distance) < 1 ? 0 : Math.sign(distance);
  assert.deepEqual([direction(thumb.x + thumb.width / 2 - middle.x), direction(thumb.y + thumb.height / 2 - middle.y)],
    [horizontal, vertical], 'The visible thumb follows the screen direction of the input');
}
const directions = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
const cursors = { left: 'ew-resize', right: 'ew-resize', top: 'ns-resize', bottom: 'ns-resize',
  'top-left': 'nwse-resize', 'bottom-right': 'nwse-resize', 'top-right': 'nesw-resize', 'bottom-left': 'nesw-resize' };
async function dragShapeEdge(box, edge, fraction, dx, dy, whileHeld) {
  const x = box.x + (edge.includes('left') ? 0 : edge.includes('right') ? box.width : box.width * fraction);
  const y = box.y + (edge.includes('top') ? 0 : edge.includes('bottom') ? box.height : box.height * fraction);
  await page.mouse.move(x, y);
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    const resize = element?.closest('[data-resize-edge]');
    return { edge: resize?.getAttribute('data-resize-edge'), cursor: element && getComputedStyle(element).cursor,
      owner: element?.outerHTML.slice(0, 250) };
  }, { x, y });
  assert.equal(hit.edge, edge, 'The object border owns this point: ' + JSON.stringify({ edge, fraction, x, y, hit }));
  assert.equal(hit.cursor, cursors[edge]);
  await page.mouse.down();
  try {
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    if (whileHeld) await whileHeld();
  } finally { await page.mouse.up(); }
}
function assertResized(before, after, ids, edge, dx, dy) {
  const left = edge.includes('left'), top = edge.includes('top');
  for (const original of before) {
    const current = after.find(node => node.id === original.id);
    if (!ids.includes(original.id)) { assert.deepEqual(current, original); continue; }
    const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1, original.id + ' ' + label + ': ' + a + ' != ' + b);
    near(current.width, original.width + (left ? -dx : edge.includes('right') ? dx : 0), 'width');
    near(current.height, original.height + (top ? -dy : edge.includes('bottom') ? dy : 0), 'height');
    near(current.position.x, original.position.x + (left ? dx : 0), 'x');
    near(current.position.y, original.position.y + (top ? dy : 0), 'y');
  }
}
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
  await probe('object borders resize the captured group at arbitrary edge positions and preserve the drawn range', async () => {
    await shapeFixture();
    const range = page.locator('[data-selection-region]'), captured = await readScope(), wiring = await readEdges();
    const region = await range.boundingBox(), a = await node('a').boundingBox(), b = await node('b').boundingBox();
    assert.ok(region.x < a.x && region.y < a.y && region.y + region.height > b.y + b.height,
      'The selection has visible whitespace around the actual cards');
    assert.equal(await page.locator('[data-selection-size-strip], [data-resize-edge] .resize-grip, [data-selection-region-grips] .resize-grip').count(), 0);
    assert.equal(await springPad.getAttribute('data-pad-style'), 'cross');
    const padBounds = await springPad.boundingBox();
    assert.ok(Math.abs(padBounds.x + padBounds.width - region.x - region.width) < 1 &&
      Math.abs(padBounds.y - region.y - region.height - 20) < 1, 'The pad sits below the separate lower-right range corner');
    await springPad.hover(); await page.waitForTimeout(500);
    assert.equal(await page.getByRole('tooltip').count(), 0);
    assert.equal(await springPad.getAttribute('title'), null);
    assert.ok(await springPad.getAttribute('aria-label'));
    for (const id of ['a', 'b']) {
      const edges = page.locator('[data-shape-node-id="' + id + '"] [data-resize-edge]');
      assert.deepEqual((await edges.evaluateAll(items => items.map(item => item.dataset.resizeEdge))).sort(), [...directions].sort());
      assert.ok(await edges.evaluateAll(items => items.every(el => {
        const css = getComputedStyle(el);
        return el.getAttribute('aria-label') && !el.textContent.trim() && parseFloat(css.borderWidth || '0') === 0
          && css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.boxShadow === 'none';
      })), 'All eight edge regions have accessible names and no painted control');
    }
    await page.mouse.move(100, 80); await page.screenshot({ path: output + '/direct-edges-spring-pad.png' });
    for (const [index, edge] of directions.entries()) {
      const id = index % 2 ? 'a' : 'b', before = await readGeometry();
      const dx = edge.includes('left') ? -11 : 11, dy = edge.includes('top') ? -11 : 11;
      for (const fraction of edge.includes('-') ? [0.5] : [.24, .76]) {
        await dragShapeEdge(await node(id).boundingBox(), edge, fraction, dx, dy);
        const after = await readGeometry(); assertResized(before, after, ['a', 'b'], edge, dx / .55, dy / .55);
        assert.deepEqual(await readScope(), captured); await selected(['a', 'b'], []);
        assert.deepEqual(await range.boundingBox(), region); assert.deepEqual(await readEdges(), wiring);
        await undo(); assert.deepEqual(await readGeometry(), before);
        await page.evaluate(() => window.__store.getState().redo()); assert.deepEqual(await readGeometry(), after);
        await undo();
      }
    }
  });
  await probe('the spring pad widens and reverses a note and conversation together in one hold', async () => {
    await mixedWidthFixture();
    const before = await readGeometry(), scope = await readScope(), range = page.locator('[data-selection-region]');
    const rect = await range.boundingBox(), start = await padMiddle(), originalPad = await springPad.boundingBox();
    const padCursor = () => springPad.evaluate(el => getComputedStyle(el).cursor);
    await page.mouse.move(start.x, start.y);
    assert.equal(await padCursor(), 'crosshair');
    await page.mouse.down();
    await page.mouse.move(start.x + 30, start.y - 22);
    assert.equal(await padCursor(), 'grabbing');
    await page.waitForFunction(() => window.__rf.getNode('b').width >= 720);
    await assertPadThumbDirection(1, -1);
    await page.mouse.move(start.x, start.y);
    const neutral = await readResizePreview(), note = neutral.find(n => n.id === 'a'), conversation = neutral.find(n => n.id === 'b');
    assert.deepEqual(await readGeometry(), before, 'The pad has not committed a preview');
    assert.equal(note.width - 900, conversation.width - 500);
    assert.ok(note.height < 290 && conversation.height < 290, 'An upward-right drag shrinks height while increasing width');
    await page.waitForTimeout(140); assert.deepEqual(await readResizePreview(), neutral);
    await page.mouse.move(start.x - 13, start.y);
    await page.waitForFunction(width => window.__rf.getNode('b').width < width - 3, conversation.width);
    await page.mouse.move(start.x, start.y);
    const partial = await readResizePreview(), a = partial.find(n => n.id === 'a'), b = partial.find(n => n.id === 'b');
    assert.ok(a.width < note.width);
    assert.equal(note.width - a.width, conversation.width - b.width, 'Both widths reverse immediately');
    assert.equal(a.height, note.height); assert.equal(b.height, conversation.height);
    assert.deepEqual(await springPad.boundingBox(), originalPad);
    assert.deepEqual(await range.boundingBox(), rect); assert.deepEqual(await readScope(), scope);
    await page.mouse.up(); await page.waitForTimeout(140);
    assert.equal(await padCursor(), 'crosshair');
    assert.deepEqual(await readGeometry(), partial); assert.equal(await springPad.getAttribute('data-pad-axis'), null);
    await undo(); assert.deepEqual(await readGeometry(), before);
    await page.evaluate(() => window.__store.getState().redo()); assert.deepEqual(await readGeometry(), partial);
    const next = await padMiddle(), releasedWidth = b.width;
    await page.mouse.move(next.x, next.y); await page.mouse.down(); await page.mouse.move(next.x - 13, next.y);
    await page.waitForFunction(width => window.__rf.getNode('b').width < width, releasedWidth);
    await page.mouse.move(next.x, next.y);
    const fresh = await readResizePreview(), freshShrink = releasedWidth - fresh.find(n => n.id === 'b').width;
    assert.equal(fresh.find(n => n.id === 'a').width, a.width - freshShrink, 'A new hold starts from the visible width');
    await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(120);
    assert.deepEqual(await readGeometry(), partial); assert.deepEqual(await readScope(), scope);
  });
  await probe('the spring pad vertical rail grows down and shrinks up in the same hold', async () => {
    await shapeFixture();
    const baseline = await readGeometry(), center = await padMiddle();
    const a = baseline.find(n => n.id === 'a'), b = baseline.find(n => n.id === 'b');
    const minimumNoteHeight = 120;
    await page.mouse.move(center.x, center.y + 20); await page.mouse.down();
    for (const dy of [1, -1]) {
      await page.mouse.move(center.x + 12, center.y + dy * 24);
      assert.equal(await springPad.getAttribute('data-pad-axis'), 'y');
      await assertPadThumbDirection(0, dy);
      if (dy > 0) {
        await page.waitForFunction(height => window.__rf.getNode('a').height > height + 5, a.height);
      } else {
        await page.waitForFunction(minimum => ['a', 'b'].every(id =>
          window.__rf.getNode(id).height === minimum), minimumNoteHeight);
      }
      await page.mouse.move(center.x, center.y);
      const nodes = await readResizePreview(), afterA = nodes.find(n => n.id === 'a'), afterB = nodes.find(n => n.id === 'b');
      assert.deepEqual(await readGeometry(), baseline);
      assert.equal(afterA.width, a.width); assert.equal(afterB.width, b.width);
      if (dy > 0) assert.equal(afterA.height - a.height, afterB.height - b.height);
      else assert.deepEqual([afterA.height, afterB.height], [minimumNoteHeight, minimumNoteHeight]);
    }
    const preview = await readResizePreview();
    await page.mouse.up(); await assertPadThumbDirection(0, 0);
    assert.deepEqual(await readGeometry(), preview);
    await undo(); assert.deepEqual(await readGeometry(), baseline);
  });
  await probe('direct group and single corners follow wide and narrow drags without disturbing height', async () => {
    for (const single of [false, true]) {
      await mixedWidthFixture();
      if (single) await select(['a']);
      const before = await readGeometry(), box = await node('a').boundingBox(), scope = await readScope();
      await dragShapeEdge(box, 'bottom-right', .5, 110, 11, async () => {
        const grown = await readResizePreview(), note = grown.find(n => n.id === 'a');
        assert.deepEqual(await readGeometry(), before);
        assert.ok(Math.abs(note.width - 1100) < 1); assert.ok(Math.abs(note.height - 310) < 1);
        if (!single) assert.ok(Math.abs(grown.find(n => n.id === 'b').width - 700) < 1);
        await page.mouse.move(box.x + box.width + 99, box.y + box.height + 11);
        const reversed = await readResizePreview();
        assert.ok(Math.abs(reversed.find(n => n.id === 'a').width - 1080) < 1, 'The first reversal moves the note edge');
        assert.equal(reversed.find(n => n.id === 'a').height, note.height);
        const neighbor = reversed.find(n => n.id === 'b');
        if (single) assert.deepEqual(neighbor, before.find(n => n.id === 'b'));
        else {
          assert.ok(Math.abs(neighbor.width - 680) < 1);
          assert.equal(neighbor.height, grown.find(n => n.id === 'b').height);
        }
        await page.mouse.move(box.x + box.width - 363, box.y + box.height + 11);
        const narrow = await readResizePreview();
        assert.ok(Math.abs(narrow.find(n => n.id === 'a').width - 240) < 1);
        assert.equal(narrow.find(n => n.id === 'b').width, single ? 500 : 360);
        assert.equal(narrow.find(n => n.id === 'a').height, note.height);
        if (single) await page.keyboard.press('Escape');
      });
      if (!single) await undo();
      assert.deepEqual(await readGeometry(), before); assert.deepEqual(await readScope(), scope);
    }
  });
  await probe('keyboard nudges resize wide notes and narrow files together in one undo step', async () => {
    await mixedWidthFixture(true);
    const before = await readGeometry(), scope = await readScope();
    await springPad.focus(); await page.keyboard.press('Shift+ArrowRight');
    assertResized(before, await readGeometry(), ['a', 'b'], 'right', 10, 0);
    await undo(); assert.deepEqual(await readGeometry(), before);
    assert.deepEqual(await readScope(), scope);
    await select(['b']);
    await node('b').locator('[data-resize-edge="right"]').press('ArrowLeft');
    assertResized(before, await readGeometry(), ['b'], 'right', -1, 0);
    await undo(); assert.deepEqual(await readGeometry(), before);
  });
  await probe('a spring hold stops when a captured member disappears or the selection switches to connections', async () => {
    for (const remove of [true, false]) {
      await mixedWidthFixture();
      const start = await padMiddle();
      await page.mouse.move(start.x + 23, start.y); await page.mouse.down();
      await page.waitForFunction(() => window.__rf.getNode('b').width > 520);
      if (remove) {
        await page.evaluate(() => window.__store.getState().setNodes(window.__store.getState().nodes.filter(n => n.id !== 'a')));
        await node('a').waitFor({ state: 'detached' });
      } else {
        await page.evaluate(() => document.querySelector('[data-selection-target="edges"]').click());
        await springPad.waitFor({ state: 'detached' });
      }
      await page.waitForFunction(() => !document.querySelector('[data-pad-active]'));
      const stopped = await readGeometry();
      await page.mouse.move(start.x + 28, start.y); await page.waitForTimeout(160); await page.mouse.up();
      assert.deepEqual(await readGeometry(), stopped);
      if (remove) assert.ok(stopped.every(n => n.id !== 'a'));
    }
  });
  await probe('the spring pad follows wheel panning, preserves summary heights separately, and yields to a layout preview', async () => {
    await shapeFixture({ summaryId: 'b' });
    const baseline = await readGeometry(), scope = await readScope(), start = await padMiddle();
    const range = page.locator('[data-selection-region]'), savedRange = await range.boundingBox();
    const summary = node('b').locator('[data-node-overview-surface]'), savedCard = await summary.boundingBox();
    const wheelPans = await page.evaluate(() => {
      const ui = window.__ui.getState(); ui.setWheelPans(true); return ui.wheelPans;
    });
    try {
      await page.mouse.move(start.x, start.y); await page.mouse.wheel(24, 60);
      await page.waitForFunction(y => Math.abs(document.querySelector('[data-selection-region]').getBoundingClientRect().y - y) > 8, savedRange.y);
      const panned = await range.boundingBox(), pad = await padMiddle();
      assert.ok(Math.abs(pad.x - start.x - (panned.x - savedRange.x)) < 1 && Math.abs(pad.y - start.y - (panned.y - savedRange.y)) < 1);
      await springPad.focus(); await page.keyboard.down('Shift'); await page.keyboard.down('ArrowDown');
      assert.equal(await springPad.getAttribute('data-pad-axis'), 'y');
      await assertPadThumbDirection(0, 1);
      await page.keyboard.up('ArrowDown'); await page.keyboard.up('Shift');
      const resized = await readGeometry(); assert.equal(resized.find(n => n.id === 'a').height, baseline.find(n => n.id === 'a').height + 10);
      assert.deepEqual(resized.find(n => n.id === 'b'), baseline.find(n => n.id === 'b'));
      await page.waitForFunction(height => {
        const box = document.querySelector('.react-flow__node[data-id="b"] [data-node-overview-surface]').getBoundingClientRect();
        return Math.abs(box.height - height - 5.5) < 1;
      }, savedCard.height);
      assert.deepEqual(await readScope(), scope); assert.deepEqual(await range.boundingBox(), panned);
      await undo(); assert.deepEqual(await readGeometry(), baseline);
      await page.keyboard.down('ArrowUp');
      await assertPadThumbDirection(0, -1);
      await page.keyboard.up('ArrowUp'); await assertPadThumbDirection(0, 0);
      assert.equal((await readGeometry()).find(n => n.id === 'a').height, baseline.find(n => n.id === 'a').height - 1);
      await undo(); assert.deepEqual(await readGeometry(), baseline);
      await page.evaluate(() => window.__canvasEditing.getState().setLayoutPreview(window.__store.getState().nodes));
      await springPad.waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-selection-resize]').count(), 0);
      assert.deepEqual(await readGeometry(), baseline);
    } finally {
      await page.evaluate(previous => {
        window.__canvasEditing.getState().setLayoutPreview(null); window.__ui.getState().setWheelPans(previous);
      }, wheelPans);
    }
  });
  await probe('a spring pad near the viewport bottom leaves the selection boundary reachable', async () => {
    await shapeFixture({ touchCorner: true });
    const range = page.locator('[data-selection-region]'), starting = await range.boundingBox(), scope = await readScope();
    const dy = 950 - starting.y - starting.height;
    await page.evaluate(dy => {
      const vp = window.__rf.getViewport(); return window.__rf.setViewport({ ...vp, y: vp.y + dy }, { duration: 0 });
    }, dy);
    await page.waitForFunction(() => Math.abs(document.querySelector('[data-selection-region]').getBoundingClientRect().bottom - 950) < 1);
    const box = await node('b').boundingBox(), rect = await range.boundingBox(), pad = await springPad.boundingBox();
    const touch = { x: box.x + box.width - 1, y: rect.y + rect.height - 52 };
    assert.ok(touch.y > box.y && touch.y < box.y + box.height && Math.abs(touch.x - rect.x - rect.width) < 2);
    assert.ok(touch.x < pad.x || touch.x >= pad.x + pad.width || touch.y < pad.y || touch.y >= pad.y + pad.height);
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-resize-edge]')?.dataset.resizeEdge, touch), 'right');
    const center = await padMiddle();
    assert.equal(await springPad.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), center), true);
    const before = await readGeometry();
    await dragShapeEdge(box, 'right', (touch.y - box.y) / box.height, 11, 0);
    assert.deepEqual(await readGeometry(), before);
    assert.ok(Math.abs((await readScope()).rect.width - scope.rect.width - 20) <= 1);
  });
  await probe('a hand-drawn corner coinciding with a node changes only the selection range', async () => {
    await shapeFixture({ touchCorner: true });
    const range = page.locator('[data-selection-region]'), rect = await range.boundingBox();
    const card = await node('b').boundingBox(), before = await readGeometry(), scope = await readScope();
    assert.ok(Math.abs(rect.x + rect.width - card.x - card.width) <= 1 && Math.abs(rect.y + rect.height - card.y - card.height) <= 1);
    await dragShapeEdge(card, 'bottom-right', .5, 11, 22);
    assert.deepEqual(await readGeometry(), before);
    const expanded = (await readScope()).rect;
    assert.ok(Math.abs(expanded.width - scope.rect.width - 20) <= 1);
    assert.ok(Math.abs(expanded.height - scope.rect.height - 40) <= 1);
    const rangeRight = page.locator('[data-selection-region-axis="width"]');
    const hit = await rangeRight.boundingBox(); assert.ok(hit);
    const x = hit.x + hit.width / 2, y = hit.y + hit.height / 2;
    assert.equal(await rangeRight.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y }), true);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 22, y, { steps: 5 }); await page.mouse.up();
    assert.deepEqual(await readGeometry(), before);
    assert.ok(Math.abs((await readScope()).rect.width - expanded.width - 40) <= 1);
  });
  await probe('an offscreen summary member resizes its visible height when its full-detail neighbor is dragged', async () => {
    await shapeFixture({ summaryId: 'b' });
    const summary = node('b').locator('[data-node-overview-surface]');
    const original = await summary.boundingBox(), before = await readGeometry(), scope = await readScope();
    const viewport = await page.evaluate(() => window.__rf.getViewport());
    const range = page.locator('[data-selection-region]'), initialRange = await range.boundingBox();
    assert.ok(original && initialRange);
    const panDistance = 630;
    await page.mouse.move(130, 120); await page.mouse.down({ button: 'middle' });
    await page.mouse.move(130, 120 + panDistance, { steps: 10 }); await page.mouse.up({ button: 'middle' });
    await page.waitForFunction(expectedY => {
      const area = document.querySelector('[data-selection-region]')?.getBoundingClientRect();
      const card = document.querySelector('.react-flow__node[data-id="a"]')?.getBoundingClientRect();
      const border = document.querySelector('[data-shape-node-id="a"]')?.getBoundingClientRect();
      return area && card && border && Math.abs(area.y - expectedY) < 1
        && Math.abs(card.bottom - border.bottom) < 1 && Math.abs(card.left - border.left) < 1;
    }, initialRange.y + panDistance);
    assert.ok(await summary.evaluate(el => el.getBoundingClientRect().top >= innerHeight),
      'The selected summary stays mounted below the viewport');
    const pannedRange = await range.boundingBox(), visible = await node('a').boundingBox();
    assert.ok(visible && visible.y + visible.height < 1000);
    await dragShapeEdge(visible, 'bottom', .27, 0, 22);
    const after = await readGeometry(), delta = 22 / viewport.zoom;
    const originalFull = before.find(item => item.id === 'a'), resizedFull = after.find(item => item.id === 'a');
    assert.ok(Math.abs(resizedFull.height - originalFull.height - delta) < 1);
    assert.deepEqual(after.filter(item => item.id !== 'a'), before.filter(item => item.id !== 'a'),
      'The offscreen summary keeps its independent full-detail geometry');
    const savedHeight = await page.evaluate(() => window.__store.getState().nodes.find(item => item.id === 'b').data.overviewResizeHeight);
    assert.ok(Math.abs(savedHeight - (original.height + 22) / viewport.zoom) < 1);
    assert.ok(await summary.evaluate((el, height) => {
      const box = el.getBoundingClientRect();
      return box.top >= innerHeight && Math.abs(box.height - height) < 1;
    }, original.height + 22), 'The offscreen summary already has its new height before panning back');
    assert.deepEqual(await readScope(), scope); assert.deepEqual(await range.boundingBox(), pannedRange);
    await selected(['a', 'b'], []);
    await page.evaluate(vp => window.__rf.setViewport(vp, { duration: 0 }), viewport);
    await page.waitForFunction(original => {
      const rect = document.querySelector('.react-flow__node[data-id="b"] [data-node-overview-surface]')?.getBoundingClientRect();
      return rect && Math.abs(rect.height - original.height - 22) < 1 && Math.abs(rect.y - original.y) < 1;
    }, original).catch(async error => {
      throw new Error('Restored summary geometry differs from its expected bottom-edge resize: ' +
        JSON.stringify({ original, current: await summary.boundingBox(), savedHeight, viewport }), { cause: error });
    });
    assert.deepEqual(await range.boundingBox(), initialRange);
    await undo();
    await page.waitForFunction(height => Math.abs(document.querySelector('.react-flow__node[data-id="b"] [data-node-overview-surface]').getBoundingClientRect().height - height) < 1,
      original.height);
    assert.deepEqual(await readGeometry(), before); assert.deepEqual(await readScope(), scope);
  });
  await probe('object edges work at a second zoom and cancel without replacing the range or changing members', async () => {
    await shapeFixture();
    const captured = await readScope(), before = await readGeometry();
    await page.evaluate(() => window.__rf.setViewport({ x: 240, y: 90, zoom: .8 }, { duration: 0 }));
    await page.waitForFunction(width => Math.abs(document.querySelector('[data-selection-region]').getBoundingClientRect().width - width) < 1,
      captured.rect.width * .8);
    const box = await node('a').boundingBox();
    await dragShapeEdge(box, 'left', .68, -24, 16, async () => {
      assertResized(before, await readResizePreview(), ['a', 'b'], 'left', -30, 20);
      assert.deepEqual(await readGeometry(), before, 'The edge preview has not been committed');
      await page.keyboard.press('Escape');
    });
    assert.deepEqual(await readGeometry(), before); assert.deepEqual(await readScope(), captured); await selected(['a', 'b'], []);
    await dragShapeEdge(await node('a').boundingBox(), 'bottom-left', .5, -16, 24);
    assertResized(before, await readGeometry(), ['a', 'b'], 'bottom-left', -20, 30);
    assert.deepEqual(await readScope(), captured);
  });
  await probe('a selected frame resizes on its own border without moving its contents', async () => {
    await shapeFixture();
    const before = await readGeometry();
    await choose('frames'); await selected(['f'], []);
    const captured = await readScope(), frame = await node('f').boundingBox();
    await dragShapeEdge(frame, 'left', .71, -11, 0);
    assertResized(before, await readGeometry(), ['f'], 'left', -20, 0);
    assert.deepEqual(await readScope(), captured);
    const resized = await readGeometry(), top = page.locator('[data-shape-node-id="f"] [data-resize-edge="top"]');
    await top.focus(); await page.keyboard.press('Shift+ArrowUp');
    assertResized(resized, await readGeometry(), ['f'], 'top', 0, -10);
    await choose('edges'); assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0);
  });
  await probe('arrangement follows geometry before object actions and is shared only across nodes and frames', async () => {
    await fixture();
    for (const [ids, type, headings] of [
      [['a'], 'nodes', ['尺寸', '位置', '排列', '节点操作']],
      [['a', 'b'], 'nodes', ['尺寸', '排列', '节点操作']],
      [['f'], 'frames', ['分区内容', '尺寸', '位置', '排列', '移动方式']],
    ]) {
      await select(ids);
      assert.deepEqual(await panel().getByRole('heading').allInnerTexts(), headings);
      const arrange = section(type).getByRole('region', { name: '排列', exact: true });
      const box = await arrange.boundingBox();
      const geometry = await section(type).locator('[data-node-format-geometry]').boundingBox();
      const actions = await section(type).locator(type === 'nodes' ? '[data-node-format-content]' : '[data-frame-carry]').boundingBox();
      assert.ok(geometry.y + geometry.height <= box.y + 1 && box.y + box.height <= actions.y + 1);
      assert.deepEqual(await arrange.getByRole('button').allInnerTexts(), ['对齐', '层级', '创建分区']);
      assert.equal(await arrange.locator('[data-create-selection-frame]').isDisabled(), type === 'frames');
    }
    await select(['a', 'b'], ['ab']);
    assert.equal(await section('nodes').locator('[data-selection-align]').count(), 1);
    await select([], ['ab']);
    assert.equal(await arrangeHeading().count(), 0);
    await select(['a', 'f'], ['ab']);
    assert.equal(await arrangeHeading().count(), 1);
    assert.equal(await panel().getByRole('heading').first().innerText(), '排列');
    assert.equal(await panel().locator('[data-selection-section] [data-selection-align]').count(), 0);
    assert.equal(await panel().locator('[data-create-selection-frame]').isDisabled(), true);
  });
  await probe('map and todo properties share geometry, preserve manual body height and export only accepted content', async () => {
    await topicTodoFixture();
    const field = key => panel().locator(`[data-node-format-field="${key}"]`);
    const width = field('width'), height = field('height');
    const topic = () => page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'topic'));
    await node('topic').locator('.mind-map-topic-label').click();
    await panel().waitFor();
    assert.deepEqual((await panel().getByRole('heading').allInnerTexts()).slice(0, 4), ['尺寸', '位置', '排列', '中心主题']);
    assert.equal(await height.inputValue(), '225');
    await height.fill('275'); await height.press('Escape');
    assert.equal(await height.inputValue(), '225');
    await height.fill('275'); await arrangeHeading().click();
    assert.equal((await topic()).data.mindMap.canvasHeight, 275);
    await panel().locator('[data-topic-auto-height]').click();
    assert.equal(await height.getAttribute('placeholder'), '自动');
    assert.equal((await topic()).data.mindMap.canvasHeight, undefined);
    await undo();
    assert.equal(await height.inputValue(), '275');
    await width.fill('10'); await panel().locator('[data-topic-fit]').click();
    assert.equal(await width.getAttribute('aria-invalid'), 'true');
    assert.equal((await topic()).width, 360);
    await width.fill('400'); await field('x').fill('125'); await panel().locator('[data-topic-fit]').click();
    const fitted = await topic();
    assert.equal(fitted.position.x, 125);
    assert.equal(fitted.data.mindMap.fixedWidth, undefined);
    await undo();
    assert.equal((await topic()).position.x, 80);
    assert.equal(await width.inputValue(), '360');
    await select(['topic', 'todo']);
    assert.match(await panel().locator('[data-selection-summary]').innerText(), /导图节点 1 个.*待办节点 1 个/);
    assert.equal(await panel().locator('[data-mindmap-properties],[data-todo-properties],[data-node-format-lock],[data-node-format-fit-content]').count(), 0);
    assert.equal(await width.getAttribute('placeholder'), '360~880');
    assert.equal(await height.getAttribute('placeholder'), '275~390');
    await width.fill('620'); await height.fill('310'); await height.press('Enter');
    assert.equal((await topic()).data.mindMap.canvasHeight, 310);
    assert.deepEqual((await readGeometry()).slice(0, 2).map(n => [n.width, n.height]), [[620, undefined], [620, 310]]);
    await undo();
    assert.equal(await width.getAttribute('placeholder'), '360~880');
    const download = page.waitForEvent('download');
    await panel().getByRole('button', { name: '导出所选节点 (.md)' }).click();
    const text = await readFile(await (await download).path(), 'utf8');
    assert.match(text, /## 观察笔记[\s\S]*正式正文[\s\S]*## 复习计划[\s\S]*### 复习\n- \[x\] 步骤 0\n  核对图表/);
    assert.match(text, /- \[ \] 步骤 27/);
    assert.doesNotMatch(text, /草稿|no response|## Q:/);
    await select(['topic']);
    const fold = node('topic').locator('[data-topic-toggle-body]');
    await height.fill('1'); await height.press('Enter');
    assert.equal(await height.getAttribute('aria-invalid'), 'true');
    await fold.click();
    assert.equal(await height.count(), 0);
    assert.equal(await panel().getByRole('alert').count(), 0);
    await fold.click();
    assert.equal(await height.inputValue(), '1');
    await height.press('Escape');
    assert.equal(await height.inputValue(), '275');
    await fold.click();
    await select(['topic', 'todo']);
    assert.equal(await height.count(), 0);
    await width.fill('560'); await width.press('Enter');
    assert.deepEqual((await readGeometry()).slice(0, 2).map(n => n.width), [560, 560]);
    assert.equal((await topic()).data.mindMap.canvasHeight, 275);
    await selected(['topic', 'todo'], []);
  });
  await probe('map and todo properties fit long lists, preserve drafts and apply a layout in one undo step', async () => {
    await topicTodoFixture();
    const card = node('todo').locator('[data-todo-node]');
    await card.locator('[data-plan-title]').click();
    const properties = panel().locator('[data-todo-properties]');
    assert.equal(await panel().locator('[data-format-node-name]').innerText(), '复习计划');
    assert.match(await properties.innerText(), /已完成 5 \/ 28/);
    assert.equal(await panel().locator('[data-batch-reselect]').count(), 0);
    const fit = panel().locator('[data-node-format-fit-content]');
    const layout = value => properties.locator(`[data-todo-layout="${value}"]`);
    const checkFit = () => page.waitForFunction(() => {
      const card = document.querySelector('[data-todo-node="todo"][data-fit-content-height]');
      const panes = card?.querySelectorAll('.todo-body, .todo-history, .todo-groups');
      return panes?.length === 3 && [...panes].every(el => el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 1);
    });
    await fit.click(); await checkFit();
    await properties.getByText('上下排列').click();
    assert.equal(await card.locator('.todo-body').getAttribute('data-layout'), 'stack');
    await checkFit();
    await fit.click();
    assert.equal(await panel().locator('[data-node-format-field="height"]').inputValue(), '390');
    await card.locator('[data-reflow]').click();
    assert.ok(await layout('split').isChecked());
    await select(['other']);
    assert.equal(await panel().locator('[data-format-node-name]').innerText(), '未命名');
    await select(['todo', 'other']);
    assert.match(await properties.innerText(), /多个值/);
    assert.equal(await properties.locator('input:checked').count(), 0);
    const lists = () => page.evaluate(() => window.__store.getState().nodes.filter(n => n.data.todo).map(n => n.data.todo));
    const originals = await lists();
    await properties.getByText('上下排列').click();
    assert.deepEqual(await lists(), originals.map(doc => ({ ...doc, stacked: true })));
    await page.keyboard.press('Control+z');
    assert.deepEqual(await lists(), originals);
    await selected(['todo', 'other'], []);
    await page.evaluate(() => window.__ui.getState().setCanvasDetail('auto'));
  });
  await probe('a new selection starts at the top while edits keep the current scroll position', async () => {
    await fixture();
    await page.setViewportSize({ width: 800, height: 500 });
    await select(['f']);
    const scroll = panel().locator('[data-selection-properties-scroll]');
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const bottom = await scroll.evaluate(el => el.scrollTop);
    assert.ok(bottom > 0);
    await page.locator('[data-frame-carry]').check();
    assert.equal(await scroll.evaluate(el => el.scrollTop), bottom);
    await select(['f', 'a']);
    assert.equal(await scroll.evaluate(el => el.scrollTop), 0);
    await arrangeHeading().waitFor();
  });
  await probe('mixed picks keep outside nodes, skipped contents and typed filters independent', async () => {
    await fixture({ secondOutside: true });
    await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 80, zoom: 0.45 }, { duration: 0 }));
    await node('d').waitFor();
    const clickObject = async (id, modifier) => {
      const box = await node(id).boundingBox();
      if (modifier) await page.keyboard.down(modifier);
      await page.mouse.click(box.x + box.width / 2, box.y + (id === 'f' ? 9 : box.height / 2));
      if (modifier) await page.keyboard.up(modifier);
    };
    await clickObject('c');
    await clickObject('d', 'Shift');
    await selected(['c', 'd'], []);
    await clickObject('f', 'Control');
    await selected(['c', 'd', 'f'], []);
    const bar = page.locator('[data-picked-selection]');
    await bar.waitFor();
    assert.equal(await bar.locator('[data-selection-target="all"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await bar.locator('[data-selection-target="edges"]').count(), 0);
    assert.equal(await readScope(), null);
    assert.equal(await page.locator('.react-flow__node.focus-dim').count(), 0);
    assert.match(await page.locator('[data-frame-content-count]').innerText(), /0\s*\/\s*2/);
    const before = await readGeometry();
    for (const selector of ['[data-selection-align]', '[data-selection-layers]', '[data-frame-select-all]']) {
      assert.ok(await page.locator(selector).evaluate(element => {
        const r = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), selector + ' is visible without scrolling');
    }
    await page.screenshot({ path: output + '/mixed-picked.png' });
    await choose('nodes'); await selected(['c', 'd'], []);
    await choose('frames'); await selected(['f'], []);
    await bar.locator('[data-selection-target="all"]').press('Space');
    await selected(['c', 'd', 'f'], []);
    await clickObject('a', 'Shift'); await selected(['a', 'c', 'd', 'f'], []);
    await clickObject('a', 'Shift'); await selected(['c', 'd', 'f'], []);
    await page.locator('[data-frame-select-all]').click();
    await selected(['a', 'b', 'c', 'd', 'f'], []);
    assert.ok(await page.locator('[data-frame-select-all]').isDisabled());
    assert.match(await page.locator('[data-frame-content-count]').innerText(), /2\s*\/\s*2/);
    await page.screenshot({ path: output + '/mixed-expanded.png' });
    await choose('nodes'); await selected(['a', 'b', 'c', 'd'], []);
    await choose('all'); await selected(['a', 'b', 'c', 'd', 'f'], []);
    await page.locator('[data-frame-select-contents]').click();
    await selected(['a', 'b', 'c', 'd'], []);
    assert.equal(await bar.count(), 0);
    assert.deepEqual(await readGeometry(), before);
    assert.equal(await page.evaluate(() => window.__store.getState().historyIndex), 0);
  });
  await probe('mixed picks keep their frame through an additive marquee and joint select all excludes links', async () => {
    await fixture({ secondOutside: true });
    await select(['f', 'a']);
    const box = await node('c').boundingBox();
    await page.keyboard.down('Shift');
    try {
      await draw({ x: box.x - 15, y: box.y - 15, width: box.width + 30, height: box.height + 30 });
    } finally { await page.keyboard.up('Shift'); }
    await selected(['a', 'c', 'f'], []);
    await page.locator('[data-selection-target="spatial"][aria-pressed="true"]').waitFor();
    await page.keyboard.press('Control+a');
    await selected(['a', 'b', 'c', 'd', 'f'], []);
    assert.equal(await readScope(), null);
    await page.locator('[data-picked-selection]').waitFor();
  });
  await probe('mixed marquee selects nodes and frames together without crossing links or losing the range', async () => {
    await fixture(); await frameMarquee();
    const captured = await readScope();
    await choose('spatial'); await selected(['a', 'b', 'f'], []);
    await section('frames').waitFor(); await section('nodes').waitFor();
    assert.equal(await page.locator('[data-selection-target-control]').count(), 1);
    assert.equal(await page.locator('[data-selection-resize]:visible').count(), 24);
    await choose('edges'); await selected([], ['ab', 'bc']);
    await choose('spatial'); await selected(['a', 'b', 'f'], []);
    assert.deepEqual(await readScope(), captured);
    await close(); await selected(['a', 'b', 'f'], []);
    const box = await page.locator('[data-selection-region]').boundingBox();
    await page.mouse.click(box.x + 16, box.y + 7);
    await page.locator('[data-selection-target="spatial"][aria-pressed="true"]').waitFor();
    await selected(['a', 'b', 'f'], []);
    await choose('frames'); await selected(['f'], []);
    await page.locator('[data-frame-select-all]').click();
    await selected(['a', 'b', 'f'], []);
    assert.equal(await readScope(), null, 'explicit content selection releases the former range');
    await page.locator('[data-picked-selection]').waitFor();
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
      assert.equal(await page.locator('[data-selection-region-edge]:visible').count(), 8);
      if (type === 'edges') {
        assert.equal(await page.locator('[data-selection-resize]:visible').count(), 0);
        assert.equal(await springPad.count(), 0);
      } else {
        assert.equal(await page.locator('[data-selection-resize]:visible').count(), nodes.length * 8);
        await springPad.waitFor();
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
      // A straight vertical SVG path can have a zero-width client rect.
      assert.ok(await line.locator('.react-flow__edge-path').evaluate(path =>
        path.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        path.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none' &&
        path.computedStyleMap().get('stroke-width').to('px').value > 0
      ), 'Association stroke is painted for ' + id);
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
      const target = arrangeHeading();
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
  await probe('geometry errors stay with their fields and files accept narrow, wide and proportional edits', async () => {
    await fixture();
    await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'a'
      ? { ...node, data: { ...node.data, stepKind: 'file', detailLevel: 'full' } } : node) })));
    await select(['a']);
    const size = section('nodes').getByRole('region', { name: '尺寸' });
    const position = section('nodes').getByRole('region', { name: '位置' });
    const width = section('nodes').locator('[data-node-format-field="width"]');
    const height = section('nodes').locator('[data-node-format-field="height"]');
    const x = section('nodes').locator('[data-node-format-field="x"]');
    const before = await readGeometry();
    await width.fill('0'); await height.fill('230'); await x.fill('310');
    assert.doesNotMatch(await panel().innerText(), /Enter 或点击外部保存|Esc 取消/);
    await x.press('Enter');
    assert.deepEqual(await readGeometry(), before, 'An invalid size prevents the whole geometry draft from saving');
    const widthError = size.getByRole('alert');
    assert.ok(await widthError.innerText());
    assert.equal(await position.getByRole('alert').count(), 0);
    assert.equal(await width.getAttribute('aria-invalid'), 'true');
    assert.equal(await width.getAttribute('aria-describedby'), await widthError.getAttribute('id'));
    assert.equal(await height.getAttribute('aria-invalid'), null);
    assert.equal(await x.getAttribute('aria-invalid'), null);

    await width.fill('240'); await width.press('Enter');
    assert.equal((await readGeometry()).find(node => node.id === 'a').width, 240);
    assert.equal((await readGeometry()).find(node => node.id === 'a').position.x, 310);
    await page.waitForFunction(() => {
      const card = document.querySelector('.react-flow__node[data-id="a"] .content-card.material-file');
      return card && Math.abs(card.getBoundingClientRect().width - 240 * window.__rf.getZoom()) < 1;
    });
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

    const lock = section('nodes').locator('[data-node-format-lock]');
    await width.fill('1150'); await width.press('Shift+ArrowUp'); await width.press('Enter');
    assert.equal((await readGeometry()).find(node => node.id === 'a').width, 1160);
    await lock.check();
    await height.fill('460'); await height.press('Enter');
    const locked = (await readGeometry()).find(node => node.id === 'a');
    assert.deepEqual([locked.width, locked.height], [2320, 460]);
    await lock.uncheck();

    await select(['a', 'b']);
    await width.fill('1200'); await width.press('Enter');
    assert.deepEqual((await readGeometry()).filter(node => ['a', 'b'].includes(node.id)).map(node => node.width), [1200, 1200]);
    assert.equal(await size.getByRole('alert').count(), 0);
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
      await height.fill('118'); await height.fill('119'); await height.press('Enter');
      const currentSize = section('nodes').locator('[data-node-format-geometry] > section').first();
      assert.match(await currentSize.getByRole('alert').innerText(), lang === 'zh' ? /高度不能小于 120 px/ : /Height must be at least 120 px/);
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
      await arrangeHeading().click();
      assert.deepEqual((await readGeometry()).find(item => item.id === id).position, { x: 450, y: 610 });
      await undo(); assert.deepEqual(await readGeometry(), before);
    }
    const name = page.locator('[data-frame-name]');
    const original = await name.inputValue();
    await name.fill('新的分区名称'); await arrangeHeading().click();
    assert.equal(await name.inputValue(), '新的分区名称');
    await undo(); assert.equal(await name.inputValue(), original);
    await name.fill('取消的名称'); await page.keyboard.press('Escape');
    await arrangeHeading().click(); assert.equal(await name.inputValue(), original);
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
  await probe('deletion shortcuts follow the active selection after using its handles', async () => {
    await shapeFixture();
    const dialog = page.getByRole('alertdialog');
    const before = await readGeometry();
    await dragShapeEdge(await node('a').boundingBox(), 'right', .35, 20, 0, async () => {
      await page.keyboard.press('Backspace');
      assert.equal(await dialog.count(), 0, 'A resize in progress owns the gesture');
      await page.keyboard.press('Escape');
    });
    for (const handle of [page.locator('[data-selection-region-edge="top-right"]'),
      page.locator('[data-shape-node-id="a"] [data-selection-resize="width"]'),
      page.locator('[data-selection-move]'), springPad]) {
      await handle.click();
      assert.ok(await handle.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Backspace');
      assert.match(await dialog.innerText(), /选中的 2 个节点/);
      await page.keyboard.press('Escape');
      await selected(['a', 'b'], []);
    }
    await choose('frames');
    await page.keyboard.press('Delete');
    assert.equal(await dialog.count(), 0, 'The type filter keeps its local keys');
    await page.locator('[data-selection-region-edge="left"]').click();
    await page.keyboard.press('Delete');
    assert.match(await dialog.innerText(), /1 个分区框/);
    await page.keyboard.press('Escape');
    await selected(['f'], []);
    assert.deepEqual(await readGeometry(), before);
  });
  await probe('deletion shortcuts on wire labels require that wire to be selected', async () => {
    await fixture();
    const dialog = page.getByRole('alertdialog');
    const label = page.locator('[data-edge-label-for="ab"] [data-edge-annotation]');
    await select(['a']);
    await label.focus();
    await page.keyboard.press('Backspace');
    assert.equal(await dialog.count(), 0);
    await selected(['a'], []);
    await select([], ['bc']);
    await label.click();
    await selected([], ['ab']);
    await page.keyboard.press('Backspace');
    assert.match(await dialog.innerText(), /1 条连线/);
    await page.keyboard.press('Escape');
    await selected([], ['ab']);
  });
  await probe('editing or deleting a frame preserves its content and connections and has one undo step', async () => {
    await fixture(); await select(['f']);
    const before = await readGeometry(), originalEdges = await readEdges();
    await section('frames').locator('[data-node-format-field="width"]').fill('1550');
    await arrangeHeading().click();
    const resized = await readGeometry();
    assert.equal(resized.find(node => node.id === 'f').width, 1550);
    assert.deepEqual(resized.filter(node => node.id !== 'f'), before.filter(node => node.id !== 'f'));
    assert.deepEqual(await readEdges(), originalEdges);
    await undo(); assert.deepEqual(await readGeometry(), before);
    await page.locator('[data-frame-delete]').click();
    await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Escape');
    assert.deepEqual(await readGeometry(), before, 'Escape cancels frame deletion');
    await page.locator('[data-frame-delete]').click();
    await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Enter');
    assert.deepEqual(await readGeometry(), before.filter(node => node.id !== 'f'));
    assert.deepEqual(await readEdges(), originalEdges);
    await undo(); assert.deepEqual(await readGeometry(), before);
  });
  await probe('single and multiple connection deletion share explicit confirmation and retain nodes', async () => {
    for (const ids of [['ab'], ['ab', 'bc']]) {
      await fixture(); await select([], ids);
      const geometry = await readGeometry(), before = await readEdges();
      const remove = page.locator('[data-connection-properties]').getByRole('button', { name: '删除', exact: true });
      await remove.click(); await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Escape');
      assert.deepEqual(await readEdges(), before);
      await remove.click(); await page.getByRole('alertdialog').waitFor(); await page.keyboard.press('Enter');
      assert.deepEqual(await readEdges(), before.filter(edge => !ids.includes(edge.id)));
      assert.deepEqual(await readGeometry(), geometry);
      await undo(); assert.deepEqual(await readEdges(), before);
    }
  });
  await probe('mixed pointer boundary preserves additive selection and deletes its typed scope atomically', async () => {
    await fixture();
    const geometry = await readGeometry(), edges = await readEdges();
    await node('a').locator('.node-header-main').click({ position: { x: 75, y: 20 } });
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
    await choose('edges'); await selected([], ['bc']);
    await choose('frames'); await selected(['f'], []);
    await choose('all'); await selected(['a', 'f'], ['bc']);
    await page.keyboard.press('Delete');
    assert.equal(await page.getByRole('alertdialog').count(), 0, 'the filter button still owns focus');
    await node('a').focus();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('alertdialog'); await dialog.waitFor();
    const message = await dialog.innerText();
    assert.match(message, /1 个节点/); assert.match(message, /1 条连线/); assert.match(message, /1 个分区/);
    await page.keyboard.press('Escape');
    assert.deepEqual(await readGeometry(), geometry); assert.deepEqual(await readEdges(), edges);
    await selected(['a', 'f'], ['bc']);
    await page.keyboard.press('Delete'); await dialog.waitFor();
    await page.keyboard.press('Enter');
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
  await probe('type choices and the shared card stay reachable at narrow widths in both languages and themes', async () => {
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
        for (const type of ['nodes', 'edges', 'frames', 'spatial']) {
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
