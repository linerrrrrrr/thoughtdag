// Content-bounded node resizing in the real canvas. Uses isolated fixtures and no LLM calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5175');
const output = 'local-tests/node-content-height';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1200 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
page.setDefaultNavigationTimeout(60000);
const checks = [], errors = [], writes = [], measurements = [];
const id = 'content-height-fixture';
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.pathname === '/__thoughtdag_storage') return route.abort();
  if (url.pathname.startsWith('/api/') || url.pathname === '/__thoughtdag_run' || url.origin !== appUrl.origin) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push({ method: request.method(), url: url.href });
    return route.abort('blockedbyclient');
  }
  return route.continue();
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

const check = label => { checks.push(label); console.log('PASS', label); };
const near = (a, b, label, tolerance = 2) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} versus ${b}`);
const node = () => page.locator(`.react-flow__node[data-id="${id}"]`);
const handle = direction => node().locator(`[data-node-resize="${direction}"]`);
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const read = () => page.evaluate(id => window.__store.getState().nodes.find(n => n.id === id), id);
const limit = () => page.evaluate(id => window.__contentHeight.getNodeContentHeightLimit(id), id);
const patch = data => page.evaluate(({ id, data }) => window.__store.setState(state => ({ nodes: state.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...data } } : n) })), { id, data });
const format = patch => page.evaluate(({ id, patch }) => window.__store.getState().setSelectionGeometry([id], patch), { id, patch });
const frame = async zoom => {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 70, y: 160, zoom }, { duration: 0 }), zoom);
  await page.evaluate(async ({ id, zoom }) => {
    let previous, stable = 0;
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const rect = document.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect();
      const next = rect && [rect.x, rect.y, rect.width, rect.height];
      if (next && previous && Math.abs(window.__rf.getZoom() - zoom) < .0001 && next.every((n, j) => Math.abs(n - previous[j]) < .05)) stable++;
      else stable = 0;
      if (stable >= 2) return;
      previous = next;
    }
    throw new Error('Canvas geometry did not stabilize');
  }, { id, zoom });
};
const inspect = () => node().evaluate(el => {
  const root = el.querySelector('.conversation-node');
  const split = root.querySelector('[data-conversation-split="node"]');
  const pane = attribute => {
    const item = split.querySelector(`[${attribute}]`), content = item.querySelector('.conversation-split-content');
    return { client: item.clientHeight, scroll: item.scrollHeight, content: content.offsetHeight };
  };
  return { outer: root.offsetHeight, reading: split.offsetHeight,
    question: pane('data-conversation-split-question'), answer: pane('data-conversation-split-answer') };
});
const fullyVisible = async label => {
  const measured = await inspect();
  for (const key of ['question', 'answer']) assert.ok(measured[key].scroll <= measured[key].client + 1, `${label}: ${key} still overflows ${JSON.stringify(measured)}`);
  return measured;
};
// The middle of the bottom edge belongs to the visible output port.
const edgePoint = async direction => {
  const rect = await handle(direction).boundingBox();
  assert.ok(rect, 'Resize control is visible');
  const point = { x: rect.x + rect.width * (direction === 'height' ? .35 : .5), y: rect.y + rect.height / 2 };
  await page.mouse.move(point.x, point.y);
  assert.ok(await handle(direction).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point),
    'The resize band beside the port owns the press');
  return point;
};
const fitHeight = async () => {
  const point = await edgePoint('height');
  await page.mouse.dblclick(point.x, point.y);
};
const startDrag = async (direction, dx, dy) => {
  const { x, y } = await edgePoint(direction);
  await handle(direction).evaluate(el => el.addEventListener('pointerdown', event => { el.__testPointerId = event.pointerId; }, { once: true }));
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await settle();
  return { x, y };
};
const drag = async (direction, dx, dy) => {
  await startDrag(direction, dx, dy);
  await page.mouse.up();
  await settle();
};
const seed = async (question, response, ratio = .35) => {
  await page.evaluate(({ id, question, response, ratio }) => {
    const nodes = [{ id, type: 'thought', dragHandle: '.drag-handle', selected: true, position: { x: 0, y: 0 }, width: 600, height: 280, data: {
      question, response, responses: [response], responseIndex: 0, questionHeightRatio: ratio,
      detailLevel: 'full', isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      tokenCount: 0, roleMode: 'inherit'} }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [id], selectedNodeId: id, history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
  }, { id, question, response, ratio });
  await node().waitFor();
  await page.waitForFunction(id => Number.isFinite(window.__contentHeight.getNodeContentHeightLimit(id)), id);
  await settle();
  await page.waitForTimeout(350);
  await frame(.7);
};
const growToLimit = async label => {
  const cap = Math.max(240, await limit());
  const current = await read();
  const zoom = Math.min(.8, 700 / cap);
  await frame(zoom);
  const original = await startDrag('height', 0, (cap - current.height + 90) * zoom);
  const preview = (await inspect()).outer;
  near(preview, cap, `${label}: visible preview reaches content cap`);
  assert.equal((await read()).height, current.height, 'Preview stays out of saved geometry');
  await page.mouse.move(original.x, original.y + (cap - current.height + 220) * zoom, { steps: 4 });
  await settle();
  near((await inspect()).outer, preview, `${label}: continuing to drag does not increase height`);
  await page.mouse.up();
  await settle();
  const capped = await read();
  near(capped.height, cap, `${label}: release commits the content cap`);
  assert.deepEqual((await read()).position, current.position, `${label}: resize does not move the node`);
  const visible = await fullyVisible(label);
  measurements.push({ label, cap, height: capped.height, visible });
  return cap;
};

try {
  await page.goto(appUrl.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf, undefined, { timeout: 30000 });
  await page.evaluate(async () => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse().find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    window.__ui = (await window.__importLive('/src/lib/ui-store.ts')).useUiStore;
    window.__contentHeight = await window.__importLive('/src/lib/node-content-height.ts');
  });
  await seed('一个简短问题。', '一段简短回答。');
  const shortCap = await growToLimit('short turn');
  assert.ok(shortCap < 600);
  check('A short turn stops growing once both panes show their full content');

  const q = Array.from({ length: 3 }, (_, i) => `问题 ${i + 1}：说明指标定义、来源与适用范围，并解释其中的条件。`).join('\n\n');
  const a = Array.from({ length: 6 }, (_, i) => `回答 ${i + 1}：这段内容用于验证节点在全部文字可见时停止增高，同时保持问题与回答之间设定的比例。`).join('\n\n');
  await seed(q, a);
  const longCap = await growToLimit('long turn');
  assert.ok(longCap > shortCap + 200);
  check('Long question/answer turns use their actual rendered content ceiling');

  await handle('height').focus();
  await page.keyboard.press('ArrowDown');
  near((await read()).height, longCap, 'Keyboard cannot grow past the cap');
  await page.keyboard.press('ArrowUp');
  near((await read()).height, longCap - 1, 'Keyboard can still shrink from the cap');
  await page.evaluate(() => window.__store.getState().undo());
  near((await read()).height, longCap, 'One undo restores the keyboard resize');
  await page.evaluate(() => window.__store.getState().redo());
  near((await read()).height, longCap - 1, 'One redo restores the keyboard resize');
  check('Keyboard height edits respect the cap and preserve undo/redo');

  await format({ height: longCap - 100 });
  const beforeCancel = (await read()).height;
  await frame(Math.min(.8, 700 / longCap));
  await startDrag('height', 0, 40);
  assert.ok((await inspect()).outer > beforeCancel);
  assert.equal((await read()).height, beforeCancel, 'The original stays committed until release');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  near((await read()).height, beforeCancel, 'Escape cancels the resize');
  await startDrag('height', 0, 40);
  await handle('height').evaluate(el => el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: el.__testPointerId, pointerType: 'mouse' })));
  await page.mouse.up();
  near((await read()).height, beforeCancel, 'Pointer cancellation restores the original height');
  check('Escape and pointer cancellation preserve content-bounded resize behavior');

  await format({ height: 280 });
  await page.evaluate(id => window.__store.getState().setQuestionHeightRatio(id, .7), id);
  await settle();
  const changedRatioCap = await growToLimit('changed ratio');
  near(changedRatioCap, longCap, 'The full-content sum is independent of the requested split ratio');
  check('Changing the ratio preserves the same full-content height without creating pane whitespace');

  await patch({ response: `${a}\n\n${a}`, responses: [`${a}\n\n${a}`] });
  await settle();
  const appendedCap = await limit();
  assert.ok(appendedCap > changedRatioCap + 200);
  await format({ height: 100000 });
  near((await read()).height, appendedCap, 'Property action uses the updated long-content ceiling');
  await fullyVisible('appended content');
  await patch({ question: '删减后的问题。', response: '删减后的回答。', responses: ['删减后的回答。'] });
  await settle();
  const deletedCap = await limit();
  assert.ok(deletedCap < appendedCap - 200);
  await page.waitForFunction(({ id, cap }) => window.__store.getState().nodes.find(n => n.id === id).height <= cap + 2, { id, cap: deletedCap });
  near((await read()).height, deletedCap, 'Deleting content tightens an existing oversized card');
  await format({ height: 240 });
  await format({ height: 100000 });
  near((await read()).height, deletedCap, 'Fresh growth uses the shortened content ceiling');
  await fullyVisible('deleted content');
  check('Appending and deleting prose refresh the cap without changing the conversation');

  // Simulate saved geometry, including cards predating the manual minimum.
  const restoreHeight = async height => {
    await page.evaluate(({ id, height }) => window.__store.setState(state => ({
      nodes: state.nodes.map(node => node.id === id ? { ...node, height } : node),
    })), { id, height });
    await settle();
    const result = await limit();
    near((await inspect()).outer, height, 'The measurement must preserve the stored height');
    return result;
  };
  for (const height of [120, 174, 230, 240, 300]) {
    near(await restoreHeight(height), deletedCap, 'Compact reading must not change the full height at ' + height);
  }
  // A single scrollbar gutter can change the line count near either wrap.
  for (const length of [34, 35, 36, 68, 69, 70]) {
    const text = '文'.repeat(length);
    await patch({ question: text, response: text, responses: [text] });
    const compact = await restoreHeight(240);
    await format({ height: 100000 });
    await settle();
    near((await read()).height, compact, 'Growing the short card uses the measured height');
    near(await limit(), compact, 'One and two scrolling panes agree at length ' + length);
    await fullyVisible('wrapped content ' + length);
  }
  check('Restored cards, continuous scrolling and separate panes use one natural content height');

  await seed(q, a, .35);
  const narrowBefore = await limit();
  await format({ width: 360, height: 280 });
  await settle();
  const narrower = await limit();
  assert.ok(narrower > narrowBefore, `${narrower} versus ${narrowBefore}`);
  await format({ height: 100000 });
  near((await read()).height, narrower, 'Narrower width updates the wrapped-content ceiling');
  await fullyVisible('narrower content');
  check('Width changes refresh the ceiling using the newly wrapped text');

  await format({ height: 300 });
  await frame(.55);
  const beforeZoom = await read();
  const beforeBox = await node().boundingBox();
  await drag('height', 0, 33);
  near((await read()).height, beforeZoom.height + 60, 'Screen delta is converted once at canvas zoom');
  const afterBox = await node().boundingBox();
  near(afterBox.height - beforeBox.height, 33, 'Visible height follows pointer movement', 1);
  await page.evaluate(() => window.__store.getState().undo());
  near((await read()).height, beforeZoom.height, 'Zoomed resize has one undo step');
  check('Zoomed resizing stays accurate below the cap and remains undoable');

  await format({ width: 600, height: 280 });
  await settle();
  const formatCap = await limit();
  await frame(.7);
  await page.locator('[data-node-format-panel]').waitFor();
  const reopen = page.locator('[data-node-format-reopen]');
  if (await reopen.isVisible()) await reopen.click();
  const heightField = page.locator('[data-node-format-field="height"]');
  const widthField = page.locator('[data-node-format-field="width"]');
  const lock = page.locator('[data-node-format-lock]');
  const golden = page.locator('[data-node-format-golden-ratio="1.618"]');
  const paired = page.locator('[data-node-format-golden-ratio="1.236"]');
  const toggle = page.locator('[data-node-format-fit-content]');
  await heightField.fill(String(Math.ceil(formatCap + 500)));
  await heightField.press('Enter');
  assert.ok((await read()).height <= formatCap + 1, 'Oversized typed height cannot exceed the content cap');
  await heightField.fill(String(Math.floor(formatCap)));
  await heightField.press('Enter');
  near((await read()).height, Math.floor(formatCap), 'Typing the legal maximum applies normally');
  await fullyVisible('typed height');
  await page.mouse.move(10, 110);
  await page.screenshot({ path: `${output}/content-cap.png` });
  check('Selection properties apply the same full-content height limit');

  await format({ height: 280 });
  const beforeCorner = await read();
  const cornerCap = await limit();
  const cornerZoom = Math.min(.7, 700 / cornerCap);
  await frame(cornerZoom);
  await drag('both', 0, (cornerCap - beforeCorner.height + 100) * cornerZoom);
  near((await read()).height, cornerCap, 'Corner resizing also stops at the content cap');
  near((await read()).width, beforeCorner.width, 'Vertical corner resizing preserves unlocked width');
  await fullyVisible('corner height');
  check('Corner resizing follows the same content limit as the height edge');

  await seed(q, a);
  await lock.check();
  for (const [button, label, short] of [[golden, '1.618', '0.618'], [paired, '1.236', '0.809']]) {
    assert.equal(await button.innerText(), label);
    assert.ok((await button.getAttribute('data-tooltip')).includes(`设为横版 1∶${short}`));
    assert.ok(await button.locator('svg.lucide-proportions').isVisible());
  }
  await widthField.fill('700');
  await paired.click();
  const wide = await read();
  assert.equal(wide.width, 700);
  assert.equal(await heightField.inputValue(), '566.31');
  near(wide.width / wide.height, Math.sqrt(5) - 1, 'Paired golden rectangles use the edited width', .0001);
  await page.mouse.move(10, 110);
  await page.locator('[data-node-format-geometry] section').first().screenshot({ path: `${output}/aspect-presets.png` });
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await read()).width, 600, 'Width draft and ratio preset are one edit');
  assert.ok((await paired.getAttribute('data-tooltip')).includes('设为横版 1∶0.809'));
  await page.evaluate(() => window.__store.getState().redo());
  assert.ok((await paired.getAttribute('data-tooltip')).includes('设为竖版 0.809∶1'));
  await paired.press('Enter');
  assert.equal(await heightField.inputValue(), '865.25');
  assert.equal((await read()).width, 700);
  await paired.click();
  assert.equal((await read()).height, wide.height);
  await golden.click();
  assert.equal(await heightField.inputValue(), '432.62');
  assert.ok((await golden.getAttribute('data-tooltip')).includes('设为竖版 0.618∶1'));
  await golden.click();
  const proportioned = await read();
  assert.equal(proportioned.width, 700);
  assert.equal(await heightField.inputValue(), '1132.62');
  near(proportioned.height / proportioned.width, (1 + Math.sqrt(5)) / 2, 'Golden ratio uses the edited width', .0001);
  assert.deepEqual(wide.position, proportioned.position);
  assert.equal(proportioned.data.lockAspectRatio, true);
  await golden.click();
  assert.equal(await heightField.inputValue(), '432.62');
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await read()).height, proportioned.height);
  check('Both presets toggle landscape and portrait, preserving width, position, lock and independent undo');
  await widthField.fill('0');
  await toggle.click();
  assert.ok(await widthField.getAttribute('aria-invalid'));
  assert.equal((await read()).height, proportioned.height, 'Invalid input prevents the sizing action');
  await widthField.press('Escape');
  assert.equal(await toggle.innerText(), '适应');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.ok(await toggle.locator('svg.lucide-unfold-vertical').isVisible());
  const toggleBox = await toggle.boundingBox();
  await toggle.click();
  await settle();
  await fullyVisible('selection properties');
  assert.equal(await toggle.innerText(), '适应');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await toggle.getAttribute('data-tooltip'), '恢复到 1132.62 px');
  assert.ok(await toggle.locator('svg.lucide-fold-vertical').isVisible());
  assert.deepEqual(await toggle.boundingBox(), toggleBox, 'Restoring height uses the same click target as expanding');
  assert.equal(await lock.isChecked(), false);
  await fitHeight();
  await settle();
  assert.equal((await read()).height, proportioned.height);
  assert.equal(await lock.isChecked(), true);
  await fitHeight();
  await settle();
  await toggle.click();
  await settle();
  assert.equal((await read()).height, proportioned.height);
  assert.equal((await read()).width, proportioned.width);
  assert.deepEqual((await read()).position, proportioned.position);
  check('The height button and bottom edge share the return height and restore the ratio lock');

  const beforeDoubleClick = await node().boundingBox();
  await fitHeight();
  await settle();
  await fullyVisible('first bottom-edge double-click');
  assert.equal(await toggle.innerText(), '适应');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await lock.isChecked(), false);
  assert.equal((await read()).data.heightBeforeFit.height, proportioned.height);
  await fitHeight();
  await settle();
  const afterDoubleClick = await read();
  assert.equal(afterDoubleClick.height, proportioned.height);
  assert.equal(afterDoubleClick.width, proportioned.width);
  assert.deepEqual(afterDoubleClick.position, proportioned.position);
  assert.equal(afterDoubleClick.data.questionHeightRatio, proportioned.data.questionHeightRatio);
  assert.equal(afterDoubleClick.data.heightBeforeFit, undefined);
  assert.ok(!afterDoubleClick.data.fitContentHeight);
  assert.equal(await lock.isChecked(), true);
  assert.equal(await toggle.innerText(), '适应');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  near((await node().boundingBox()).height, beforeDoubleClick.height, 'Second double-click restores the rendered height');
  check('Two bottom-edge double-clicks restore the fixed height, pane split and aspect lock');

  await format({ autoHeight: true });
  await settle();
  const natural = (await inspect()).outer;
  await fitHeight();
  await settle();
  assert.ok((await fullyVisible('fitted automatic card')).outer > natural);
  await fitHeight();
  await settle();
  assert.equal((await read()).height, undefined);
  assert.ok(!(await read()).data.fitContentHeight);
  near((await inspect()).outer, natural, 'Double-click returns to natural height');
  check('Two bottom-edge double-clicks restore automatic sizing');

  await format({ height: 420 });
  await patch({ stepKind: 'python', question: 'print(42)\n'.repeat(12), response: '42\n'.repeat(18), runnableSourceRatio: .4 });
  await frame(.6);
  assert.equal(await toggle.innerText(), '适应');
  assert.equal(await toggle.getAttribute('data-tooltip'), '展开代码和输出');
  await fitHeight();
  await settle();
  const codeBox = await node().boundingBox();
  assert.ok(codeBox.height > 420 * .6);
  for (const selector of ['[data-runnable-source-view]', '[data-runnable-output]']) {
    const pane = node().locator(selector);
    assert.ok(await pane.evaluate(el => el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 1), selector);
  }
  await fitHeight();
  await settle();
  near((await node().boundingBox()).height, 420 * .6, 'Code node height is restored');
  assert.equal(await node().locator('[data-runnable-divider]').getAttribute('aria-valuenow'), '40');
  check('Code and output fit together and restore their original divider without running code');

  await seed(q, a);
  await frame(1);
  const fixed = await read();
  const initialViewport = await page.evaluate(() => window.__rf.getViewport());
  await fitHeight();
  await settle();
  const fitted = await read();
  assert.equal(fitted.data.fitContentHeight, true);
  assert.equal(fitted.height, undefined);
  assert.equal(fitted.width, fixed.width);
  assert.deepEqual(fitted.position, fixed.position);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), initialViewport);
  const originalFit = await fullyVisible('height handle double-click');
  assert.ok(originalFit.outer > fixed.height + 50);
  await page.mouse.move(10, 100);
  await page.screenshot({ path: `${output}/fit-after-double-click.png` });
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  assert.equal((await read()).height, fixed.height, 'One undo restores the fixed height');
  await page.evaluate(() => window.__store.getState().redo());
  await settle();
  assert.equal((await read()).data.fitContentHeight, true);
  check('A real double-click fits both panes without moving the card or viewport and supports undo/redo');

  await drag('width', -160, 0);
  const narrowFit = await fullyVisible('narrower fitted card');
  assert.ok(narrowFit.outer > originalFit.outer + 40, 'Narrowing a fitted card adds wrapped lines');
  assert.equal((await read()).data.fitContentHeight, true);
  await drag('width', 160, 0);
  near((await read()).width, fixed.width, 'Width drag restores the original width');
  near((await fullyVisible('restored fitted width')).outer, originalFit.outer, 'Height follows the restored width');
  check('Width-only dragging reflows the question and answer while keeping the fitted height mode');

  const longer = [a, a, a].join('\n\n');
  await page.evaluate(({ id, longer }) => window.__store.getState().editResponse(id, longer), { id, longer });
  await settle();
  const grown = await fullyVisible('longer answer');
  assert.ok(grown.outer > originalFit.outer + 200);
  await page.evaluate(({ id, a }) => window.__store.getState().editResponse(id, a), { id, a });
  await settle();
  near((await fullyVisible('shortened answer')).outer, originalFit.outer, 'Fit shrinks after editing');
  await page.evaluate(async () => (await window.__importLive('/src/lib/persistence.ts')).flushPendingWrites());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(id => window.__store?.persist.hasHydrated() && window.__rf
    && window.__store.getState().nodes.some(item => item.id === id), id);
  await page.evaluate(id => window.__store.getState().setSelectedNodeIds([id]), id);
  await frame(1);
  assert.equal((await read()).data.fitContentHeight, true);
  await page.waitForFunction(({ id, height }) => {
    const card = document.querySelector(`.react-flow__node[data-id="${id}"] .conversation-node`);
    return card && Math.abs(card.offsetHeight - height) <= 2;
  }, { id, height: originalFit.outer });
  near((await fullyVisible('restored fit')).outer, originalFit.outer, 'Fit survives reload');
  await fitHeight();
  await settle();
  assert.equal((await read()).height, fixed.height, 'The return height also survives reload');
  await fitHeight();
  await settle();
  check('Fitted height follows answer growth and shrinkage and survives reopening the canvas');

  const restoredOuter = (await inspect()).outer;
  await drag('height', 0, -60);
  const dragged = await read();
  assert.ok(!dragged.data.fitContentHeight);
  near(dragged.height, restoredOuter - 60, 'Manual height adjustment starts at the fitted edge');
  await patch({ response: longer, responses: [longer] });
  await settle();
  near((await inspect()).outer, dragged.height, 'The manually sized card stays fixed when content grows');
  check('Dragging the height handle returns to a fixed reading height');

  await patch({ question: Array(12).fill(q).join('\n\n'), response: '', responses: [''] });
  await format({ height: 280 });
  await fitHeight();
  await settle();
  const question = await node().locator('.conversation-user-message').evaluate(element => ({
    client: element.clientHeight, scroll: element.scrollHeight,
  }));
  assert.ok(question.client > 280 && question.scroll <= question.client + 1,
    `The pending question is fully visible: ${JSON.stringify(question)}`);
  await patch({ isLoading: true, response: a, responses: [a] });
  await settle();
  const streaming = await fullyVisible('streaming begins');
  await patch({ response: longer, responses: [longer] });
  await settle();
  assert.equal((await read()).data.response, longer, 'Streaming preserves the complete answer source');
  assert.deepEqual(await node().locator('[data-conversation-answer] p').allTextContents(), longer.split('\n\n'),
    'Each source paragraph appears once in the rendered answer');
  assert.ok((await fullyVisible('streaming grows')).outer > streaming.outer + 100);
  await patch({ isLoading: false });
  await settle();
  await fullyVisible('stream completed');
  check('A pending question fits on its own and the card keeps fitting the entire streaming answer');

  {
    const label = 'standalone question';
    await patch({ stepKind: undefined, question: Array(3).fill(q).join('\n\n'), response: '', responses: [''] });
    await settle();
    await format({ width: 600, height: 240 });
    await frame(.65);
    const questionSize = (edge = 'start') => node().evaluate((el, edge) => {
      const card = el.querySelector('.conversation-node');
      const pane = card.querySelector('[data-conversation-split-question]');
      pane.scrollTop = edge === 'end' ? pane.scrollHeight : 0;
      const bubble = pane.querySelector('[data-conversation-user-message]');
      const actions = pane.querySelector('.conversation-question-actions').getBoundingClientRect();
      const text = bubble.getBoundingClientRect();
      const view = pane.getBoundingClientRect();
      return { card: card.offsetHeight, visible: pane.clientHeight, full: pane.scrollHeight,
        bubbleOverflow: bubble.scrollHeight - bubble.clientHeight, belowFold: actions.top >= view.bottom,
        actionsFit: text.bottom <= actions.top + 1 && actions.top >= view.top - 1 && actions.bottom <= view.bottom + 1 };
    }, edge);
    const small = await questionSize();
    assert.ok(small.visible >= 28 && small.bubbleOverflow <= 1 && small.belowFold, label + ': only the full turn scrolls at minimum height');
    assert.ok((await questionSize('end')).actionsFit, label + ': scrolling to the end reveals the entire action row');
    await fitHeight();
    await settle();
    const fit = await questionSize();
    assert.ok(fit.visible > 300 && fit.visible >= fit.full - 1 && fit.actionsFit);
    await startDrag('height', 0, -65);
    const preview = await questionSize();
    near(preview.visible, fit.visible - 100, label + ': resizing preserves the available reading space');
    await page.mouse.up();
    await settle();
    near((await questionSize()).visible, preview.visible, label + ': releasing preserves the preview');
    await drag('height', 0, 130);
    near((await questionSize()).card, fit.card, label + ': growth stops at the last row');
    await format({ width: 360, height: 100000 });
    await settle();
    assert.ok((await questionSize()).card > fit.card, label + ': a narrower question wraps');
    await format({ width: 600 });
    await settle();
    near((await questionSize()).card, fit.card, label + ': restoring width removes spare height');
    check(label + ' resizes continuously up to its own content ceiling');
  }

  assert.deepEqual(writes, [], 'Resizing never sends mutating API requests');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  check('All content-limit interactions finish without API side effects or runtime errors');
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, measurements, errors, writes }, null, 2));
  console.log(`${checks.length} content height checks passed.`);
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, measurements, errors, writes, failure: error.stack }, null, 2));
  throw error;
} finally {
  await browser.close();
}
