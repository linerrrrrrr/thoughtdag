import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dragSurfacePoint } from './fixtures/drag-surface.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

const output = 'local-tests/canvas-alignment';
await mkdir(output, { recursive: true });
const checks = [];
function pass(label) { checks.push(label); console.log('PASS', label); }
const near = (a, b, tolerance = .16) => assert.ok(Math.abs(a - b) <= tolerance, `${a} expected ${b} within ${tolerance}`);
const card = (id, x, y, width, height, extra = {}) => ({ id, x, y, width, height, ...extra });
const ordinary = [card('source', 160, 200, 240, 160), card('target', 449, 490, 306, 190)];

function canvas(page, settle) {
  const object = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const node = id => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id), id);
  const guides = page.locator('[data-alignment-axis]');
  const guide = (axis, target, kind = 'position') => page.locator(`[data-alignment-axis="${axis}"][data-alignment-target="${target}"][data-alignment-kind="${kind}"]`);
  const state = () => page.evaluate(() => {
    const { selectedNodeIds, historyIndex, history } = window.__store.getState();
    return { selectedNodeIds, historyIndex, history: history.length };
  });
  const seed = async (specs = ordinary, { selected = [], zoom = 1, paper = 'plain', edges = [], x = 40, y = 25 } = {}) => {
    await page.evaluate(async ({ specs, selected, paper, edges }) => {
      const { useAppearance } = await import('/src/lib/appearance.ts');
      useAppearance.getState().setPaper(paper);
      window.__canvasEditing.getState().reset();
      window.__ui.getState().setCanvasDetail('full');
      window.__ui.getState().setPanelOpen(false);
      const nodes = specs.map(({ id, x, y, width, height, kind = 'markdown', data = {}, ...props }) => ({
        id, position: { x, y }, width, height, selected: selected.includes(id), dragHandle: '.drag-handle', type: 'thought',
        data: { displayName: id, stepKind: kind, question: `Content ${id}`, response: '', responses: [''], responseIndex: 0,
          isCollapsed: false, isLoading: false, isEditing: false, isEditingResponse: false, tokenCount: 0, attachments: [], highlights: [], ...data }, ...props,
      }));
      window.__store.setState({ nodes, edges, queueEntries: {}, queueResources: {}, selectedNodeIds: selected,
        selectedNodeId: selected.length === 1 ? selected[0] : null, history: [{ nodes, edges }], historyIndex: 0 });
    }, { specs, selected, paper, edges });
    // New cards can animate into view. Pin the test camera after that motion.
    await page.waitForTimeout(550);
    await page.evaluate(viewport => window.__rf.setViewport(viewport, { duration: 0 }), { x, y, zoom });
    await page.waitForFunction(zoom => Math.abs(window.__rf.getZoom() - zoom) < .00001, zoom);
    await settle();
  };
  const press = async (target, fx = .4, fy = .3) => {
    const box = await target.boundingBox();
    assert.ok(box, await target.evaluate(el => el.outerHTML.slice(0, 120)));
    const edge = await target.getAttribute('data-resize-edge');
    const fractions = edge === 'left' || edge === 'right' ? [[fx, fy], [fx, .73], [fx, .57]]
      : edge === 'top' || edge === 'bottom' ? [[fx, fy], [.73, fy], [.26, fy]] : [[fx, fy]];
    let at, hit;
    for (const [x, y] of fractions) {
      at = { x: box.x + box.width * x, y: box.y + box.height * y };
      await page.mouse.move(at.x, at.y);
      await settle();
      hit = await target.evaluate((el, { x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return el.contains(hit) ? true : hit?.outerHTML.slice(0, 180);
      }, at);
      if (hit === true) break;
    }
    assert.equal(hit, true, `Wrong pointer target at ${JSON.stringify(at)}`);
    return beginDrag(at);
  };
  const beginDrag = async at => {
    await page.mouse.down();
    let dx = 0, dy = 0;
    return {
      get at() { return { x: at.x + dx, y: at.y + dy }; },
      async move(x, y = 0, steps = 1) { dx = x; dy = y; await page.mouse.move(at.x + dx, at.y + dy, { steps }); await settle(); },
      async by(x, y = 0, steps = 1) { await this.move(dx + x, dy + y, steps); },
      async up() { await page.mouse.up(); await settle(); },
    };
  };
  const title = id => object(id).locator('.drag-handle').first();
  const startMove = async (id = 'source') => {
    const drag = await beginDrag(await dragSurfacePoint(title(id)));
    await drag.move(18, 15, 3);
    return drag;
  };
  const edge = (id, side) => object(id).locator(`[data-node-resize][data-resize-edge="${side}"]`);
  const toRightGap = async (drag, gap = 4, id = 'source', targetId = 'target') => {
    const source = await object(id).boundingBox(), target = await object(targetId).boundingBox();
    await drag.by(target.x - (source.x + source.width) - gap);
  };
  return { object, node, guides, guide, state, seed, press, startMove, edge, toRightGap };
}

await withInteractionApp(async (page, settle) => {
  const { object, node, guides, guide, state, seed, press, startMove, edge, toRightGap } = canvas(page, settle);
  await seed();
  await page.keyboard.press('Control');
  assert.equal(await guides.count(), 0);
  let drag = await startMove();
  await toRightGap(drag);
  const before = await object('source').boundingBox();
  const target = await object('target').boundingBox();
  const selection = (await state()).selectedNodeIds;
  near(target.x - before.x - before.width, 4, .55);
  assert.equal((await node('source')).position.x, 160);
  await page.keyboard.down('Control'); await settle();
  await guide('x', 'target').waitFor();
  const snapped = await object('source').boundingBox();
  near(snapped.x + snapped.width, target.x);
  assert.deepEqual((await state()).selectedNodeIds, selection);
  assert.equal(await guides.evaluateAll(lines => lines.every(el => getComputedStyle(el).pointerEvents === 'none')), true);
  await page.screenshot({ path: `${output}/native-move-light.png` });
  await page.keyboard.up('Control'); await settle();
  assert.equal(await guides.count(), 0);
  near((await object('source').boundingBox()).x, snapped.x);
  await page.keyboard.down('Control'); await settle();
  near((await object('source').boundingBox()).x, snapped.x);
  await page.keyboard.up('Control');
  await drag.by(13);
  near((await object('source').boundingBox()).x, snapped.x + 13);
  await drag.up();
  assert.equal((await state()).history, 2);
  near((await node('source')).position.x, 222);
  await page.keyboard.press('Control+z'); await settle();
  assert.equal((await node('source')).position.x, 160);
  assert.deepEqual((await state()).selectedNodeIds, selection);
  pass('G01/G08: stationary key toggles, stable geometry, and one undo for the whole native move');

  await seed(ordinary, { paper: 'grid' });
  drag = await startMove();
  await page.keyboard.down('Control');
  await drag.move(52, 15);
  let source = await object('source').boundingBox();
  const gridTarget = (await object('target').boundingBox()).x;
  // The native threshold consumes its first movement. The final raw point is
  // close enough to the non-grid object edge even while the grid is enabled.
  near(source.x + source.width, gridTarget);
  await page.keyboard.up('Control'); await settle();
  const snappedGrid = (await object('source').boundingBox()).x;
  await drag.by(12);
  near((await object('source').boundingBox()).x, snappedGrid + 22);
  await drag.up(); near((await node('source')).position.x, 231);
  drag = await startMove(); await drag.move(45, 15); await drag.up();
  near((await node('source')).position.x % 22, 0);
  pass('G09: snapping wins over the global grid and release creates a local 22-unit segment');

  const picks = [card('a', 130, 170, 216, 155), card('b', 160, 365, 256, 155), card('width', 770, 480, 281, 174)];
  await seed(picks, { selected: ['a', 'b'], paper: 'grid' });
  const member = page.locator('[data-shape-node-id="b"] [data-resize-edge="right"]');
  drag = await press(member, .5, .32); await drag.move(21);
  assert.equal((await node('b')).width, 256);
  await page.keyboard.down('Control'); await settle();
  await guide('x', 'width', 'size').waitFor();
  near((await object('a').boundingBox()).width, 241);
  near((await object('b').boundingBox()).width, 281);
  assert.equal(await page.locator('[data-alignment-size-label]').textContent(), '等宽');
  await page.screenshot({ path: `${output}/equal-width-light.png` });
  await page.keyboard.up('Control'); await settle();
  near((await object('b').boundingBox()).width, 281);
  await drag.up();
  assert.equal((await node('b')).width, 281);
  assert.equal((await node('a')).width, 241);
  assert.equal((await state()).history, 2);
  pass('R03/R06/S01: the grabbed member drives shared input and equal width has its own feedback');

  await page.setViewportSize({ width: 1220, height: 920 });
  await page.evaluate(async () => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    const { useI18n } = await import('/src/i18n/index.ts');
    useAppearance.getState().setLighting('dark', { persist: false });
    useI18n.getState().setLang('en');
  });
  await seed([...picks.map(item => item.id === 'width' ? { ...item, x: 510 } : item), card('reading', -900, 120, 540, 410,
    { kind: null, data: { response: 'Parallel reading panel', responses: ['Parallel reading panel'] } })], { selected: ['a', 'b'] });
  await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'reading'));
  await page.locator('[data-focus-panel]').waitFor();
  await settle();
  drag = await press(member, .5, .32); await drag.move(21);
  await page.keyboard.down('Control'); await settle(); await guide('x', 'width', 'size').waitFor();
  assert.equal(await page.locator('[data-alignment-size-label]').textContent(), 'Equal width');
  assert.equal(await page.locator('[data-canvas-alignment-guides]').getAttribute('data-export-omit'), 'true');
  await page.screenshot({ path: `${output}/equal-width-dark-with-inspector.png` });
  await page.keyboard.press('Escape'); await drag.up(); await page.keyboard.up('Control');
  await page.setViewportSize({ width: 1650, height: 1020 });
  pass('V01/P08: dark English canvas beside the reading panel preserves the label, hit targets and export exclusion');

  await seed(picks, { selected: ['a', 'b'] });
  await page.keyboard.down('Control');
  assert.equal(await member.evaluate(el => getComputedStyle(el).cursor), 'pointer');
  drag = await press(member, .5, .30);
  await drag.up(); await page.keyboard.up('Control');
  assert.deepEqual((await state()).selectedNodeIds, ['a']);
  assert.equal((await node('b')).width, 256);
  assert.equal(await guides.count(), 0);
  pass('G02: pre-held selection modifier preserves the pointer cursor and add/remove selection');

  await seed([card('outer', 130, 160, 520, 425, { kind: 'frame', data: { frameCarry: true } }),
    card('inner', 240, 270, 240, 205, { kind: 'frame', data: { frameCarry: true } }),
    card('child', 110, 110, 165, 150, { parentId: 'outer' }),
    card('hidden', 1700, 160, 300, 190, { parentId: 'outer', hidden: true }),
    card('target', 719, 620, 260, 135)], { selected: ['outer', 'child'] });
  drag = await press(page.locator('[data-selection-move]'), .58, .32);
  await drag.move(65, 17);
  await page.keyboard.down('Control'); await settle();
  await guide('x', 'target').waitFor();
  const frame = await object('outer').boundingBox(), child = await object('child').boundingBox();
  near(frame.x + frame.width, (await object('target').boundingBox()).x);
  near(child.x - frame.x, 110);
  assert.equal((await node('outer')).position.x, 130);
  await drag.up(); await page.keyboard.up('Control');
  near((await object('outer').boundingBox()).x, frame.x);
  near((await object('child').boundingBox()).x, child.x);
  near((await node('outer')).position.x, 199);
  near((await node('inner')).position.x, 309);
  near((await node('child')).position.x, 110);
  near((await node('hidden')).position.x, 1700);
  pass('G05/G06/G07: a linked frame, nested frame and selected child move once; hidden descendants do not extend the source bounds');

  await seed([card('a', 130, 170, 216, 155), card('b', 160, 365, 256, 155), card('width', 770, 480, 300, 174)], { selected: ['a'] });
  await page.keyboard.down('Control');
  const pick = await dragSurfacePoint(object('b').locator('.drag-handle').first());
  await page.mouse.click(pick.x, pick.y);
  await page.keyboard.up('Control'); await settle();
  const pad = page.locator('[data-selection-size-pad]');
  drag = await press(pad, .5, .5);
  // The pad controls velocity. Approach slowly enough for the browser to
  // report the guide and receive the return to center before leaving it.
  await drag.move(6);
  await page.waitForFunction(() => window.__rf.getNode('b').width >= 275);
  await page.keyboard.down('Control');
  await guide('x', 'width', 'size').waitFor();
  await drag.move(0);
  near((await object('b').boundingBox()).width, 300);
  near((await object('a').boundingBox()).width, 260);
  const heldWidth = (await object('b').boundingBox()).width;
  await page.waitForTimeout(100);
  near((await object('b').boundingBox()).width, heldWidth);
  await drag.up(); await page.keyboard.up('Control');
  near((await node('b')).width, 300);
  assert.deepEqual((await node('b')).position, { x: 160, y: 365 });
  pass('R07: the pad uses the last explicitly selected member, stops at center and fixes the top left');

  await seed([card('source', 200, 200, 280, 180), card('target', 170, 490, 300, 155)], { selected: ['source'] });
  drag = await press(edge('source', 'left'), .5, .24);
  await drag.move(-26);
  await page.keyboard.down('Control'); await settle();
  assert.equal(await guide('x', 'target').count(), 1, JSON.stringify(await page.evaluate(() => {
    const bounds = id => document.querySelector(`.react-flow__node[data-id="${id}"]`).getBoundingClientRect().toJSON();
    return { source: bounds('source'), target: bounds('target'), viewport: window.__rf.getViewport(),
      guides: [...document.querySelectorAll('[data-alignment-axis]')].map(el => ({ ...el.dataset })) };
  })));
  const adjusted = await object('source').boundingBox();
  near(adjusted.x, (await object('target').boundingBox()).x);
  near(adjusted.x + adjusted.width, 520);
  await page.keyboard.press('Escape'); await settle();
  assert.equal(await guides.count(), 0);
  assert.equal((await node('source')).width, 280);
  await drag.by(-20); await drag.up(); await page.keyboard.up('Control');
  assert.equal((await state()).history, 1);
  pass('R01/I01/I02: left resize fixes the opposite edge; Escape and late pointerup cannot commit a cancelled preview');

  await seed();
  drag = await startMove(); await toRightGap(drag);
  await page.keyboard.down('Control'); await settle(); await guide('x', 'target').waitFor();
  const heldX = (await object('source').boundingBox()).x;
  await drag.by(-5); near((await object('source').boundingBox()).x, heldX);
  await drag.by(-4); await guide('x', 'target').waitFor({ state: 'detached' });
  assert.ok((await object('source').boundingBox()).x < heldX - 11);
  await drag.up(); await page.keyboard.up('Control');
  pass('G11: dragging past the release range uses the continued raw trajectory');

  await seed();
  drag = await startMove(); await toRightGap(drag);
  await page.keyboard.down('Control'); await settle(); await guide('x', 'target').waitFor();
  const beforeChange = (await object('source').boundingBox()).x;
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === 'target'
    ? { ...node, position: { ...node.position, x: node.position.x + 3 }, height: 252 } : node) })));
  await guide('x', 'target').waitFor({ state: 'detached' });
  near((await object('source').boundingBox()).x, beforeChange);
  await drag.by(5); await guide('x', 'target').waitFor();
  near((await object('source').boundingBox()).x, beforeChange + 3);
  await page.keyboard.press('Escape'); await drag.up(); await page.keyboard.up('Control');
  pass('I04: target geometry changes withdraw a stale guide without moving the source between samples');

  await seed([card('source', 160, 200, 240, 160), card('target', 850, 445, 320, 230)], { selected: ['source'] });
  const coalesced = edge('source', 'right');
  drag = await press(coalesced, .5, .30);
  const at = drag.at;
  await coalesced.evaluate((element, at) => {
    const pointerId = Array.from({ length: 16 }, (_, index) => index + 1).find(id => element.hasPointerCapture(id));
    if (!pointerId) throw Error('Expected a captured resize pointer');
    const event = shift => new PointerEvent('pointermove', { bubbles: true, clientX: at.x + shift, clientY: at.y, pointerId, buttons: 1 });
    const last = event(-290);
    Object.defineProperty(last, 'getCoalescedEvents', { value: () => [event(-300), last] });
    element.dispatchEvent(last);
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: at.x - 290, clientY: at.y, pointerId }));
  }, at);
  await drag.up();
  near((await node('source')).width, 11);
  assert.equal((await state()).history, 2);
  pass('I06/R09: one coalesced pointer delivery preserves clamp/reversal and commits the final sample once');

  await seed([card('source', 1080, 200, 240, 160), card('target', 680, 470, 250, 143)]);
  drag = await startMove();
  await page.keyboard.down('Control');
  const edgeDelta = 1644 - drag.at.x;
  await drag.by(edgeDelta, 25, 12);
  const beforePan = await page.evaluate(() => window.__rf.getViewport());
  const heldBox = await object('source').boundingBox();
  await page.waitForFunction(x => window.__rf.getViewport().x < x - 24, beforePan.x);
  near((await object('source').boundingBox()).x, heldBox.x, 3);
  await page.keyboard.press('Escape'); await drag.up(); await page.keyboard.up('Control');
  assert.equal((await node('source')).position.x, 1080);
  pass('I05: native auto-pan keeps the moving object beneath the same screen-space pointer');

  const settled = async text => page.evaluate(text => {
    const store = window.__store.getState();
    store.setNodes(store.nodes.map(node => node.id === 'source' ? { ...node,
      data: { ...node.data, isLoading: false, response: text, responses: [text] } } : node));
    store.settleNode('source');
  }, text);
  for (const cancel of [false, true]) {
    await seed([ { ...ordinary[0], data: { isLoading: true } }, ordinary[1] ]);
    drag = await startMove();
    await toRightGap(drag);
    await page.keyboard.down('Control'); await settle();
    await guide('x', 'target').waitFor();
    await settled('Finished while moving');
    const captured = await page.evaluate(async () => {
        const persistence = performance.getEntriesByType('resource').find(resource => new URL(resource.name).pathname === '/src/lib/persistence.ts');
        const { flushPendingWrites, readCanvasSnapshot } = await import(persistence?.name ?? '/src/lib/persistence.ts');
      await flushPendingWrites();
      const name = window.__store.persist.getOptions().name;
      const { state } = await readCanvasSnapshot(name);
      return state.nodes.find(node => node.id === 'source');
    });
    assert.equal(captured.position.x, 160); assert.equal(captured.data.response, 'Finished while moving');
    if (cancel) await page.keyboard.press('Escape');
    else await drag.by(19);
    await drag.up(); await page.keyboard.up('Control');
    if (!cancel) await page.keyboard.press('Control+z');
    assert.equal((await node('source')).position.x, 160);
    assert.equal((await node('source')).data.response, 'Finished while moving');
    assert.ok(await page.evaluate(() => window.__store.getState().history.every(snapshot =>
      snapshot.nodes.find(node => node.id === 'source').position.x !== 209)));
  }
  pass('I07/I08: settleNode and explicit persistence see committed positions and the latest completed answer');

  await seed([card('source', 280, 200, 400, 280, { kind: null }), card('target', 225, 620, 310, 175)], { selected: ['source'] });
  await page.evaluate(async () => {
    const { createQueue } = await import('/src/lib/prompt-queue/model.ts');
    const projectId = window.__projects.getState().activeId;
    const item = { id: 'pending', text: 'A request already in flight', revision: 1, mode: 'guide', attachments: [] };
    const state = createQueue({ id: 'geometry-queue', ownerNodeId: 'source', projectId, epoch: 'epoch', items: [item] });
    const dock = { schema: 1, queueId: 'geometry-queue', anchor: { nodeId: 'source', side: 'right', offsetY: 36 },
      rowOrigin: { x: 720, y: 236 }, collapsed: false };
    const attempt = { attemptId: 'in-flight', epoch: 'epoch', phase: 'dispatching', payload: item,
      target: { projectId, nodeId: 'source', runId: 'run', versionKey: 'version' } };
    window.__store.setState({ queueEntries: { 'geometry-queue': { state: {
      ...state, document: { ...state.document, attempts: { 'in-flight': attempt } },
    }, dock } } });
    window.__store.getState().pushHistory();
  });
  const queue = page.locator('[data-prompt-queue]');
  const queueLeft = (await queue.boundingBox()).x;
  const queueRecord = () => page.evaluate(() => window.__store.getState().queueEntries['geometry-queue']);
  drag = await press(edge('source', 'left'), .5, .24); await drag.move(-51);
  await page.keyboard.down('Control'); await settle(); await guide('x', 'target').waitFor();
  const previewDockLeft = (await queue.boundingBox()).x;
  assert.ok(previewDockLeft < queueLeft);
  assert.equal((await queueRecord()).dock.rowOrigin.x, 720);
  const savedDock = await page.evaluate(async () => {
    const persistence = performance.getEntriesByType('resource').find(resource => new URL(resource.name).pathname === '/src/lib/persistence.ts');
    const { flushPendingWrites, readCanvasSnapshot } = await import(persistence?.name ?? '/src/lib/persistence.ts');
    await flushPendingWrites();
    const value = await readCanvasSnapshot(window.__store.persist.getOptions().name);
    return value.state.promptQueues.queues[0].dock.rowOrigin;
  });
  assert.deepEqual(savedDock, { x: 720, y: 236 });
  await page.evaluate(async () => {
    const { addItem } = await import('/src/lib/prompt-queue/model.ts');
    const store = window.__store.getState();
    const entry = store.queueEntries['geometry-queue'];
    let state = addItem(entry.state, { id: 'fresh', revision: 1, text: 'Added during resize', mode: 'queue', attachments: [] });
    state = { ...state, document: { ...state.document, attempts: { 'in-flight': { ...state.document.attempts['in-flight'], phase: 'uncertain' } } } };
    window.__store.setState({ queueEntries: { 'geometry-queue': { ...entry, state } } });
  });
  await drag.up(); await page.keyboard.up('Control');
  near((await queueRecord()).dock.rowOrigin.x, 665);
  near((await queue.boundingBox()).x, previewDockLeft);
  await page.keyboard.press('Control+z'); await settle();
  assert.equal((await node('source')).position.x, 280);
  const undone = await queueRecord();
  near(undone.dock.rowOrigin.x, 720);
  assert.equal(undone.state.document.items.fresh.text, 'Added during resize');
  assert.equal(undone.state.document.attempts['in-flight'].phase, 'uncertain');
  await page.keyboard.press('Control+y'); await settle();
  near((await node('source')).position.x, 225);
  near((await queueRecord()).dock.rowOrigin.x, 665);
  drag = await press(edge('source', 'left'), .5, .24); await drag.move(-27);
  near((await queue.boundingBox()).x, previewDockLeft);
  await page.keyboard.press('Escape'); await drag.up();
  near((await queue.boundingBox()).x, previewDockLeft);
  near((await queueRecord()).dock.rowOrigin.x, 665);
  pass('P11: saving, cancelling and undo/redo retain committed side docks, a new row and its in-flight request');

  await seed();
  drag = await startMove(); await toRightGap(drag); await drag.up();
  const prior = (await node('source')).position;
  drag = await startMove(); await drag.by(22, 13);
  await page.keyboard.press('Control+z'); await settle();
  assert.deepEqual((await node('source')).position, prior);
  await drag.up();
  assert.deepEqual((await node('source')).position, prior);
  pass('I09: in-flight Ctrl+Z settles the gesture and executes one undo');

  for (const event of ['blur', 'pagehide', 'visibilitychange', 'zoom', 'detail', 'switch']) {
    await seed();
    drag = await startMove();
    await toRightGap(drag);
    await page.keyboard.down('Control'); await settle();
    await guide('x', 'target').waitFor();
    const initial = await page.evaluate(() => window.__projects.getState().activeId);
    await page.evaluate(async event => {
      if (event === 'zoom') return window.__rf.setViewport({ ...window.__rf.getViewport(), zoom: .8 });
      if (event === 'detail') return window.__ui.getState().setCanvasDetail('summary');
      if (event === 'switch') {
        const { createProject, switchProject } = await import('/src/store/projects.ts');
        return switchProject(await createProject('Geometry cancellation fixture'));
      }
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event(event));
        delete document.visibilityState;
      } else window.dispatchEvent(new Event(event));
    }, event);
    await settle(); assert.equal(await guides.count(), 0, event);
    await drag.by(18); await drag.up(); await page.keyboard.up('Control');
    if (event === 'switch') {
      assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 0);
      await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), initial);
    }
    assert.deepEqual((await node('source')).position, { x: 160, y: 200 }, event);
  }
  pass('I01/I03/I05/I08: blur, hidden, pagehide, view changes and canvas switches cancel owned geometry');
});

for (const dpr of [1, 2]) await withInteractionApp(async (page, settle) => {
  const { object, guides, guide, seed, press, toRightGap } = canvas(page, settle);
  const key = dpr === 1 ? 'Control' : 'Meta';
  const otherKey = dpr === 1 ? 'Meta' : 'Control';
  assert.equal(await page.evaluate(() => devicePixelRatio), dpr);
  for (const appZoom of [.8, 1, 1.25]) {
    await page.evaluate(async factor => {
      const { browserZoom } = await import('/src/lib/ui-scale.ts');
      document.documentElement.style.setProperty('--app-zoom', String(factor));
      browserZoom.setState(factor);
    }, appZoom);
    for (const zoom of [.25, .5, 1, 2]) {
      // Both reference and source remain independently visible at 200%.
      const scale = zoom * appZoom;
      await seed([card('source', 180, 200, 260, 130), card('mate', 205, 365, 120, 122), card('target', 550, 405, 195, 145)],
        { selected: ['source', 'mate'], zoom: scale, x: 200 - 180 * scale, y: 180 - 200 * scale });
      const drag = await press(page.locator('[data-selection-move]'), .76, .72);
      await drag.move(18, 15, 3);
      await toRightGap(drag, 8);
      await page.keyboard.down(otherKey); await settle();
      assert.equal(await guides.count(), 0, 'The other platform key cannot activate guides');
      await page.keyboard.up(otherKey);
      await page.keyboard.down(key); await settle();
      assert.equal(await guide('x', 'target').count(), 0, `${zoom}/${appZoom}: 8 CSS px does not capture`);
      await drag.by(4);
      assert.equal(await guide('x', 'target').count(), 1, `${zoom}/${appZoom}, DPR ${dpr}: 4 CSS px captures`);
      const source = await object('source').boundingBox(), target = await object('target').boundingBox();
      near(source.x + source.width, target.x);
      const stroke = await guide('x', 'target').locator('line').first().evaluate(el =>
        Number(el.getAttribute('stroke-width')) * new DOMMatrix(getComputedStyle(el.closest('.react-flow__viewport')).transform).a);
      near(stroke, 1, .002);
      await page.keyboard.up(key); await drag.up();
    }
  }
  pass(`V02: 12 canvas/App zoom combinations at DPR ${dpr} with ${dpr === 1 ? 'Ctrl' : 'emulated Mac Cmd'} activation`);
}, undefined, { deviceScaleFactor: dpr, init: dpr === 2 ? () => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }) : undefined });

await writeFile(`${output}/interaction.json`, JSON.stringify({ checks }, null, 2) + '\n');
