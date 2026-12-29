// Node and selection resize interactions, using isolated local fixtures only.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/node-resize';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce' });
await context.routeWebSocket('**', socket => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(12000);
const checks = [], errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [], hits: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh');
});

const check = name => { checks.push(name); console.log('PASS', name); };
const node = id => page.locator(`.react-flow__node[data-id="resize-${id}"]`);
const handle = (id, direction) => node(id).locator(`[data-node-resize="${direction}"]`);
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 2, `${message}: ${actual} versus ${expected}`);
const read = id => page.evaluate(id => window.__store.getState().nodes.find(item => item.id === `resize-${id}`), id);
const geometry = item => ({ width: item.width, height: item.height, position: item.position, keepOverviewHeight: item.data.keepOverviewHeight });
const edgeNames = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
async function assertInvisibleEdges(scope) {
  for (const edge of edgeNames) {
    const target = scope.locator(`[data-resize-edge="${edge}"]`);
    const info = await target.evaluate(el => {
      const rect = el.getBoundingClientRect(), css = getComputedStyle(el);
      return { width: rect.width, height: rect.height, fill: css.backgroundColor,
        border: css.borderWidth, children: el.childElementCount, tooltip: el.dataset.tooltip };
    });
    assert.equal(info.children, 0);
    assert.equal(info.fill, 'rgba(0, 0, 0, 0)');
    assert.equal(info.border, '0px');
    assert.equal(info.tooltip, '', 'The transparent resize band suppresses the enclosing tooltip');
    assert.ok(info.width > 0 && info.height > 0);
    if (!edge.includes('-')) near(['left', 'right'].includes(edge) ? info.width : info.height, 10, 'Continuous edge band');
  }
}
const selection = () => page.evaluate(() => [...window.__store.getState().selectedNodeIds].sort());
const select = async ids => {
  await page.evaluate(ids => window.__store.getState().setSelectedNodeIds(ids.map(id => `resize-${id}`)), ids);
  await settle();
};
const expandFormat = async () => {
  await page.locator('[data-node-format-panel]').waitFor();
  const reopen = page.locator('[data-node-format-reopen]');
  if (await reopen.isVisible()) await reopen.click();
};
const setZoom = async zoom => {
  await page.evaluate(zoom => window.__rf.setViewport({ x: 20, y: 20, zoom }, { duration: 0 }), zoom);
  await settle();
};
const frameNode = async (id, zoom) => {
  await page.evaluate(({ id, zoom }) => {
    const item = window.__store.getState().nodes.find(item => item.id === `resize-${id}`);
    return window.__rf.setViewport({ x: 40 - item.position.x * zoom, y: 180 - item.position.y * zoom, zoom }, { duration: 0 });
  }, { id, zoom });
  await page.waitForFunction(zoom => {
    const el = document.querySelector('.react-flow__viewport');
    return Math.abs(new DOMMatrix(getComputedStyle(el).transform).a - zoom) < .0001
      && Number(document.querySelector('.node-resize-controls').style.getPropertyValue('--resize-scale')) === zoom;
  }, zoom);
  await settle();
};
const startDrag = async (target, dx, dy, fraction = .36) => {
  const edge = await target.getAttribute('data-resize-edge');
  // Semantic-zoom rendering and the ResizeObserver can move a boundary just
  // after changing the viewport. Use a point on the settled, painted edge.
  let x, y, hit;
  for (let attempt = 0; attempt < 10; attempt++) {
    const box = await target.boundingBox();
    x = box.x + box.width * (edge === 'top' || edge === 'bottom' ? fraction : .5);
    y = box.y + box.height * (edge === 'left' || edge === 'right' ? fraction : .5);
    await page.mouse.move(x, y);
    hit = await target.evaluate((el, point) => {
      const top = document.elementFromPoint(point.x, point.y);
      const group = el.closest('[data-selection-resizer]');
      const sameGroupEdge = group && group === top?.closest('[data-selection-resizer]') && top.dataset.resizeEdge === el.dataset.resizeEdge;
      return el.contains(top) || sameGroupEdge ? null : top?.outerHTML.slice(0, 160);
    }, {x, y});
    if (hit === null) break;
    await settle();
  }
  assert.equal(hit, null, `The intended ${edge} edge owns its pointer position: ${hit}`);
  await target.evaluate(element => element.addEventListener('pointerdown', event => { element.__testPointerId = event.pointerId; }, { once: true }));
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await settle();
};
const drag = async (target, dx, dy) => {
  await startDrag(target, dx, dy);
  await page.mouse.up();
  await settle();
};
const screenshot = async name => { await page.mouse.move(10, 110); await settle(); await page.screenshot({ path: `${output}/${name}.png` }); };
const appearance = mode => page.evaluate(async mode => (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(mode), mode);
const seed = async (overview = false) => {
  await page.evaluate(overview => {
    window.__canvasEditing.getState().reset();
    // Keep the general resize gestures below the separately tested content
    // height ceiling; short conversations now intentionally stop growing.
    const response = Array.from({ length: 12 }, () => '拖动边缘进行快速调整，在对象格式中输入精确数值。自动高度跟随内容，固定高度保留阅读窗口。').join('\n\n');
    const data = (name, material = false) => ({
      question: material ? '材料节点与对话节点共享尺寸控件，保持不同的内容身份。\n\n调整宽度只改变换行；手动调整高度后，正文在卡片内部滚动。' : '节点的宽度与高度应该怎样协调？',
      response: material ? '' : response,
      responses: material ? [''] : [response],
      responseIndex: 0, displayName: name, detailLevel: 'full', ...(material ? { stepKind: 'markdown' } : {}),
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: 60, highlights: [], highlightMode: 'tag', attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit'});
    const nodes = [
      { id: 'resize-a', type: 'thought', dragHandle: '.drag-handle', position: { x: 80, y: 180 }, width: 420, selected: true, data: data('对话节点') },
      { id: 'resize-b', type: 'thought', dragHandle: '.drag-handle', position: { x: 940, y: 180 }, width: 380, selected: false, data: data('材料节点', true) },
      { id: 'resize-c', type: 'thought', dragHandle: '.drag-handle', position: { x: 1110, y: 690 }, width: 400, height: 260, selected: false, data: data('连接目标') },
    ];
    const edges = [];
    if (overview) {
      const chapters = Array.from({ length: 12 }, (_, i) => '## Heading ' + i + '\n\nParagraph ' + i).join('\n\n');
      nodes.forEach((node, index) => {
        node.position = { x: 0, y: -270 * index };
        node.width = index ? 700 : 777.35;
        delete node.height;
        node.data = { ...data(node.id), response: chapters, responses: [chapters], detailLevel: 'compact' };
        if (index) edges.push({ id: 'wire-' + index, type: 'smoothstep', source: node.id, target: nodes[index - 1].id, data: {} });
      });
    }
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0, selectedNodeIds: ['resize-a'], selectedNodeId: 'resize-a' });
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail(overview ? 'compact' : 'full');
  }, overview);
  await page.waitForFunction(() => window.__store.getState().nodes.every(item => item.measured?.width && item.measured?.height));
  await page.waitForTimeout(550);
  await setZoom(1);
};

try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5293', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui
    && window.__projects?.getState().activeId && !window.__projects.getState().switching);
  await page.evaluate(() => {
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse().find(entry => new URL(entry.name).pathname === path)?.name ?? path);
  });
  await seed(true);
  await expandFormat();
  const shell = node('a').locator('[data-node-overview-surface]');
  const heightField = page.locator('[data-node-format-field="height"]');
  const widthField = page.locator('[data-node-format-field="width"]');
  const original = geometry(await read('a'));
  for (const zoom of [.04, .115, .16]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 225, y: 650, zoom }, { duration: 0 }), zoom);
    await settle();
    // The tick and contour can share a pixel. The inside of the band remains usable.
    const box = await shell.boundingBox();
    const x = box.x + box.width - 3.5, y = box.y + box.height / 3;
    await page.mouse.move(x, y);
    await settle();
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.dataset.resizeEdge, { x, y }),
      'right', 'The reading button leaves room for width changes at ' + zoom);
  }
  for (const zoom of [.33, .7]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 225, y: 650, zoom }, { duration: 0 }), zoom);
    await settle();
    const box = await shell.boundingBox();
    const x = box.x + box.width, y = box.y + box.height / 3;
    await page.mouse.move(x, y);
    await settle();
    assert.equal(await heightField.getAttribute('placeholder'), '自动');
    assert.equal(await heightField.inputValue(), '');
    const targets = await shell.evaluate((el, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const ownsCenter = selector => {
        const b = el.querySelector(selector).getBoundingClientRect();
        return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest(selector);
      };
      const b = el.getBoundingClientRect();
      return {
        edge: hit.dataset.resizeEdge, cursor: getComputedStyle(hit).cursor,
        middle: document.elementFromPoint(b.right, b.top + b.height / 2)?.dataset.resizeEdge,
        port: ownsCenter('[data-connection-side="right"][data-connection-role="source"]'),
        ruler: ownsCenter('[data-overview-ruler-mark]'), reader: ownsCenter('.node-overview-action button'),
      };
    }, { x, y });
    assert.deepEqual(targets, { edge: 'right', cursor: 'ew-resize', middle: 'right', port: true, ruler: true, reader: true },
      'The visible contour and adjacent controls have distinct targets at ' + zoom);
    await page.mouse.down();
    // Sample the painted card and SVG on the same frame, including reversals.
    await shell.evaluate(el => {
      const path = document.querySelector('[data-graph-edge="wire-1"] .react-flow__edge-path');
      const tick = el.querySelector('[data-overview-ruler-mark]');
      const gap = tick.getBoundingClientRect().x - el.getBoundingClientRect().right;
      const frames = [];
      const collect = () => {
        const b = el.getBoundingClientRect();
        const tip = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
        frames.push({ width: b.width, wire: tip.x - b.x - b.width / 2, ruler: tick.getBoundingClientRect().x - b.right - gap });
        el.sampleId = requestAnimationFrame(collect);
      };
      el.finishSampling = () => { cancelAnimationFrame(el.sampleId); return frames; };
      collect();
    });
    for (const dx of [-75, 20, -105]) {
      await page.mouse.move(x + dx, y - 30, { steps: 4 });
      await settle();
      const current = await shell.boundingBox();
      near(current.x, box.x, 'The opposite edge stays fixed');
      near(current.width, box.width + dx, 'The visible edge follows the pointer in screen pixels');
      near(Number(await widthField.inputValue()) * zoom, current.width, 'The field agrees with the painted card before release');
      assert.deepEqual(geometry(await read('a')), original, 'No intermediate geometry is saved');
    }
    const frames = await shell.evaluate(el => el.finishSampling());
    assert.ok(new Set(frames.map(f => f.width)).size >= 4);
    for (const { wire, ruler } of frames) {
      assert.ok(Math.abs(wire) < 1 && Math.abs(ruler) < 1, 'Wire and ruler track every preview frame ' + JSON.stringify({ wire, ruler, zoom }));
    }
    const preview = await shell.boundingBox();
    await page.mouse.up();
    await settle();
    near((await shell.boundingBox()).width, preview.width, 'No jump on release');
    near((await read('a')).width * zoom, preview.width, 'Release stores the last preview');
    assert.equal((await read('a')).height, undefined);
    assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 2);
    await page.evaluate(() => window.__store.getState().undo());
    await settle();
    assert.deepEqual(geometry(await read('a')), original);
    near((await shell.boundingBox()).width, box.width, 'One undo restores the painted card');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 42, y + 18);
    await settle();
    near((await shell.boundingBox()).width, box.width + 42, 'Crossing the ruler keeps the same drag');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
    near((await shell.boundingBox()).width, box.width, 'Escape restores the visible width');
    near(Number(await widthField.inputValue()), original.width, 'Escape restores the field');
    assert.deepEqual(geometry(await read('a')), original);
  }
  check('Dense chapter rulers leave the right edge usable at 33% and 70%. Width, wire and ticks follow each reversal before release');
  await seed();
  await select([]);
  const checkContour = async id => {
    const results = await node(id).evaluate(node => {
      const box = node.firstElementChild.getBoundingClientRect();
      const points = [];
      // Keep these resize samples on the contour beside the centered ports.
      for (const f of [.28, .37, .79]) {
        const x = box.x + box.width * f, y = box.y + box.height * f;
        points.push([x, box.y, 'top'], [x, box.bottom, 'bottom'], [box.x, y, 'left'], [box.right, y, 'right']);
      }
      points.push([box.x,box.y,'top-left'], [box.right,box.y,'top-right'],
        [box.x,box.bottom,'bottom-left'], [box.right,box.bottom,'bottom-right']);
      return points.map(([x,y,wanted])=>[wanted,document.elementFromPoint(x,y)?.closest('[data-resize-edge]')?.getAttribute('data-resize-edge')]);
    });
    for(const [edge,hit] of results) assert.equal(hit,edge,`${id}: the contour receives ${edge} outside the ports`);
  };
  await node('a').hover(); await checkContour('a');
  const unselected = await read('a');
  await startDrag(handle('a','top-left'), -32, -26);
  await page.mouse.up(); await settle();
  const fromCorner = await read('a');
  near(fromCorner.position.x, unselected.position.x - 32, 'Dragging an unselected left side selects and resizes immediately');
  near(fromCorner.position.y, unselected.position.y - 26, 'The top edge follows the same first gesture');
  assert.deepEqual(await selection(), ['resize-a']);
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  for (const id of ['a', 'b']) {
    await select([id]);
    for (const direction of ['width', 'height', 'both']) {
      assert.equal(await handle(id, direction).count(), 1);
      assert.ok(await handle(id, direction).getAttribute('aria-label'), 'Every resize action is named');
      assert.equal(await handle(id, direction).isVisible(), true);
    }
    const before = await read(id);
    await startDrag(handle(id, 'width'), 40, 0);
    near((await node(id).locator('[data-node-detail-level]').boundingBox()).width, before.width + 40, 'The card previews its new width before release');
    await page.mouse.up();
    await settle();
    near((await read(id)).width, before.width + 40, 'Width responds to dragging');
    assert.equal((await read(id)).height, undefined, 'Width-only resizing preserves automatic height');
  }
  check('Conversation and material cards share direct edge gestures and preserve automatic height during width changes');

  await select(['a']);
  const autoBox = await node('a').boundingBox();
  await drag(handle('a', 'height'), 0, 70);
  const fixed = await read('a');
  near(fixed.height, autoBox.height + 70, 'Height begins from the visible edge');
  await drag(handle('a', 'width'), 30, 0);
  near((await read('a')).height, fixed.height, 'Width-only resizing preserves fixed height');
  const beforeCorner = await read('a');
  await drag(handle('a', 'both'), 0, 50);
  const afterCorner = await read('a');
  near(afterCorner.height, beforeCorner.height + 50, 'A vertical corner gesture changes height');
  near(afterCorner.width, beforeCorner.width, 'A vertical corner gesture preserves unlocked width');
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual(geometry(await read('a')), geometry(beforeCorner), 'One undo restores the whole drag');
  await page.evaluate(() => window.__store.getState().redo());
  assert.deepEqual(geometry(await read('a')), geometry(afterCorner), 'One redo restores the whole drag');
  check('Independent axes and vertical corner drags work; each gesture has one undo and redo');

  for (const cancellation of ['Escape', 'pointercancel']) {
    const before = await read('a');
    await startDrag(handle('a', 'both'), 45, 35);
    const preview = await page.evaluate(() => window.__rf.getNode('resize-a'));
    assert.notDeepEqual(geometry(preview), geometry(before), 'The resize preview is visible during the gesture');
    assert.deepEqual(geometry(await read('a')), geometry(before), 'Preview geometry stays out of the saved graph');
    if (cancellation === 'Escape') await page.keyboard.press('Escape');
    else await handle('a', 'both').evaluate(element => element.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: element.__testPointerId, pointerType: 'mouse' })));
    await page.mouse.up();
    await settle();
    assert.deepEqual(geometry(await read('a')), geometry(before), `${cancellation} restores original geometry`);
    assert.deepEqual((await read('a')).data, before.data, `${cancellation} preserves content`);
    assert.deepEqual(await selection(), ['resize-a'], `${cancellation} preserves selection`);
  }
  const beforeKeys = await read('a');
  await handle('a', 'width').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  near((await read('a')).width, beforeKeys.width + 11, 'Keyboard adjusts by 1 and 10 units');
  near((await read('a')).height, beforeKeys.height, 'Width keyboard control preserves height');
  check('Escape and pointer cancellation restore the card; keyboard resizing uses fine and coarse steps');

  await expandFormat();
  await page.locator('[data-node-format-lock]').check();
  const locked = await read('a');
  await drag(handle('a', 'both'), 0, 60);
  const lockedAfter = await read('a');
  assert.ok(lockedAfter.height > locked.height + 40);
  assert.ok(Math.abs(lockedAfter.width / lockedAfter.height - locked.width / locked.height) < .001, 'Lock preserves the original ratio for a vertical gesture');
  await expandFormat();
  assert.equal(await page.locator('[data-node-format-height-mode], [data-node-format-auto-height]').count(), 0);
  const typedWidth = Math.round(lockedAfter.width * 1.1);
  await page.locator('[data-node-format-field="width"]').fill(String(typedWidth));
  near(Number(await page.locator('[data-node-format-field="height"]').inputValue()), typedWidth * lockedAfter.height / lockedAfter.width, 'Typing a width synchronizes height before applying');
  await page.locator('[data-node-format-field="width"]').press('Enter');
  near((await read('a')).width, typedWidth, 'Typed width applies');
  near((await read('a')).height, typedWidth * lockedAfter.height / lockedAfter.width, 'The matching height applies with width');
  assert.equal((await read('a')).data.response, lockedAfter.data.response);
  await page.evaluate(() => window.__store.getState().undo());
  assert.deepEqual(geometry(await read('a')), geometry(lockedAfter), 'Paired dimensions form one undoable action');
  assert.equal((await read('a')).data.lockAspectRatio, true);
  await page.evaluate(() => window.__store.getState().redo());
  check('Ratio locking follows vertical gestures and typed dimensions stay synchronized');

  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-a'], { width: 600, height: 300, lockAspectRatio: false }));
  await expandFormat();
  await page.locator('[data-node-format-field="width"]').fill('800');
  await page.locator('[data-node-format-lock]').check();
  near((await read('a')).width, 800, 'Lock applies the pending width');
  near((await read('a')).height, 300, 'Lock adopts the newly edited shape');
  assert.equal((await read('a')).data.lockAspectRatio, true);
  await page.evaluate(() => window.__store.getState().undo());
  near((await read('a')).width, 600, 'One undo restores the width before the combined edit');
  near((await read('a')).height, 300, 'One undo preserves the original height');
  assert.equal(!!(await read('a')).data.lockAspectRatio, false);
  check('Applying a pending dimension and locking its new ratio is one undoable edit');

  const beforeMetadata = await read('a');
  await node('a').locator('[data-node-metadata-toggle]').click();
  const metadataTitle = node('a').locator('[data-node-title-input]');
  const metadataSummary = node('a').locator('[data-node-summary-input]');
  await metadataTitle.fill('调整宽度时保留名称草稿');
  await metadataSummary.fill('名称与摘要展开时，临时自然高度不应覆盖已保存的固定高度。');
  assert.equal(await handle('a', 'width').isVisible(), true);
  assert.equal(await handle('a', 'height').isVisible(), true);
  assert.equal(await handle('a', 'both').isVisible(), true);
  near((await node('a').boundingBox()).height, beforeMetadata.height, 'The metadata editor keeps the saved height');
  await drag(handle('a', 'width'), 40, 0);
  near((await read('a')).width, beforeMetadata.width + 40, 'Metadata editing still allows width adjustments');
  near((await read('a')).height, beforeMetadata.height, 'Width adjustments preserve the saved fixed height');
  assert.equal(await metadataTitle.inputValue(), '调整宽度时保留名称草稿');
  assert.equal(await metadataSummary.inputValue(), '名称与摘要展开时，临时自然高度不应覆盖已保存的固定高度。');
  assert.equal((await read('a')).data.displayName, beforeMetadata.data.displayName, 'Resizing does not submit metadata drafts');
  await node('a').locator('[data-node-metadata-toggle]').click();
  await settle();
  near((await node('a').boundingBox()).height, beforeMetadata.height, 'Closing metadata restores the visible fixed height');
  assert.equal(await handle('a', 'height').isVisible(), true);
  assert.equal(await handle('a', 'both').isVisible(), true);
  await expandFormat();
  await page.locator('[data-node-format-lock]').check();
  await node('a').locator('[data-node-metadata-toggle]').click();
  assert.equal(await metadataTitle.inputValue(), '调整宽度时保留名称草稿', 'Reopening restores the retained metadata draft');
  for (const direction of ['width', 'height', 'both']) assert.equal(await handle('a', direction).isVisible(), true, 'Locked cards retain proportional resizing while metadata is open');
  await node('a').locator('[data-node-metadata-cancel]').click();
  await settle();
  near((await node('a').boundingBox()).height, beforeMetadata.height, 'Cancel restores the fixed card size');
  assert.equal((await read('a')).data.displayName, beforeMetadata.data.displayName);
  check('Metadata drafts survive width changes and the card retains its saved height when the editor opens');

  await seed();
  await select(['a', 'b']);
  await page.locator('[data-selection-resizer]').waitFor();
  assert.equal(await page.locator('[data-selection-region-edge]').count(), 8, 'The group range exposes four sides and four corners');
  for (const id of ['a', 'b']) for (const direction of ['width', 'height', 'both']) assert.equal(await handle(id, direction).isVisible(), false, 'Multi-selection has one active resize boundary');
  const groupPort = node('a').locator('[data-connection-role="source"][data-connection-side="bottom"]');
  const multiHit = await groupPort.evaluate(port => {
    const box = port.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit === port ? 'port' : hit?.getAttribute('data-resize-edge') ?? hit?.className;
  });
  assert.notEqual(multiHit, 'port', 'A group member port does not receive the selection gesture');
  assert.equal(await groupPort.evaluate(port => getComputedStyle(port).pointerEvents), 'none',
    'The entire port, including parts outside the selection contour, is inactive during multi-selection');
  const outsidePort = node('c').locator('.tdag-output-port.tdag-port-used').first();
  const portEvents = () => outsidePort.evaluate(port => getComputedStyle(port).pointerEvents);
  const restingEvents = await portEvents();
  assert.notEqual(restingEvents, 'none', 'An unselected output remains usable before the resize');
  await startDrag(page.locator('[data-shape-node-id="resize-a"] [data-resize-edge="right"]'), 24, 0);
  assert.equal(await page.locator('[data-selection-gesture="right"]').count(), 1);
  assert.equal(await portEvents(), 'none', 'Group resize suppresses ports outside the selection too');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle();
  assert.equal(await portEvents(), restingEvents, 'Cancelling the group resize releases the ports');
  const portBoxInGroup = await groupPort.boundingBox();
  const destination = await node('c').boundingBox();
  await page.mouse.move(portBoxInGroup.x + portBoxInGroup.width / 2, portBoxInGroup.y + portBoxInGroup.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 15 });
  await page.mouse.up();
  await settle();
  assert.deepEqual(await page.evaluate(() => window.__store.getState().edges), [], 'Dragging a covered port does not create a wire');
  await seed();
  await select(['a', 'b']);
  const beforeGroup = await Promise.all(['a', 'b'].map(read));
  const initialRange = await page.locator('[data-selection-resizer]').boundingBox();
  await drag(page.locator('[data-selection-region-edge="left"]'), -35, 0);
  near((await page.locator('[data-selection-region]').boundingBox()).width, initialRange.width + 35, 'Group range follows its right edge');
  assert.deepEqual(await Promise.all(['a', 'b'].map(read)), beforeGroup);
  await appearance('dark');
  await screenshot('dark-multiselection');
  check('The multi-selection boundary adjusts the range and preserves node geometry');

  await seed();
  const source = node('a').locator('[data-connection-role="source"][data-connection-side="bottom"]');
  await node('a').hover();
  const sourceBox = await source.boundingBox();
  assert.ok(sourceBox);
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sourceBox.x + 70, sourceBox.y + 90, { steps: 8 });
  await settle();
  for (const direction of ['width', 'height', 'both']) assert.equal(await handle('a', direction).isVisible(), false, 'Connection gestures hide size controls');
  const sourceNodeBox = await node('a').boundingBox();
  await page.mouse.move(sourceNodeBox.x + 80, sourceNodeBox.y + 24);
  await page.mouse.up();
  await settle();
  await select(['a']);
  await startDrag(handle('a', 'width'), 35, 0);
  const resizingPorts = await node('a').evaluate(element => ({
    active: element.querySelector('[data-node-resizing]')?.getAttribute('data-node-resizing'),
    ports: [...element.querySelectorAll('.tdag-auto-handle')].map(port => ({ role: port.dataset.connectionRole, side: port.dataset.connectionSide, pointerEvents: getComputedStyle(port).pointerEvents })),
  }));
  assert.equal(resizingPorts.active, 'width', 'The width gesture is active');
  assert.equal(resizingPorts.ports.every(port => port.pointerEvents === 'none'), true, `Connection ports cannot intercept a resize gesture: ${JSON.stringify(resizingPorts)}`);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle();
  check('Connection and sizing gestures expose only their relevant controls');

  const zooms = [.25, .6, 1, 1.5, 2];
  await page.evaluate(() => {
    window.__store.getState().setSelectionGeometry(['resize-a', 'resize-b'], { width: 600, height: 360, lockAspectRatio: false });
    window.__store.setState(state => ({ nodes: state.nodes.map(item => item.id === 'resize-a' ? { ...item, position: { x: 80, y: 100 } }
      : item.id === 'resize-b' ? { ...item, position: { x: 800, y: 180 } } : item) }));
  });
  await settle();
  for (const theme of ['dark', 'light']) {
    await appearance(theme);
    for (const zoom of zooms) {
      await setZoom(zoom);
      for (const id of ['a','b']) {
        await select([id]); await frameNode(id, zoom);
        await assertInvisibleEdges(node(id).locator('.node-resize-controls'));
      }
      await select(['a']);
      await frameNode('a', zoom);
      await screenshot(`${theme}-${Math.round(zoom * 100)}-percent`);
    }
  }
  check('All eight transparent edges follow the same geometry at five zoom levels in two themes');

  await select(['a']);
  for (const zoom of zooms) {
    await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-a'], { width: 600, height: 360, lockAspectRatio: false }));
    await frameNode('a', zoom);
    const before = await read('a');
    await drag(handle('a', 'width'), 24, 0);
    const afterWidth = await read('a');
    near(afterWidth.width, before.width + 24 / zoom, `Width drag uses canvas units at ${zoom}`);
    near(afterWidth.height, before.height, `Width drag preserves height at ${zoom}`);
    await drag(handle('a', 'height'), 0, 20);
    const afterHeight = await read('a');
    near(afterHeight.height, afterWidth.height + 20 / zoom, `Height drag uses canvas units at ${zoom}`);
    near(afterHeight.width, afterWidth.width, `Height drag preserves width at ${zoom}`);
    assert.deepEqual(afterHeight.position, before.position, 'Resizing does not move the card');
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(geometry(await read('a')), geometry(afterWidth), `One undo reverses the height drag at ${zoom}`);
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(geometry(await read('a')), geometry(before), `One undo reverses the width drag at ${zoom}`);
  }
  check('Actual width and height drags use screen distance divided by zoom and remain independently undoable from 25% to 200%');

  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-a'], { width: 600, height: 360, lockAspectRatio: true }));
  await frameNode('a', .25);
  const beforeCrowdedDrag = await read('a');
  await startDrag(handle('a', 'width'), -40, 0);
  assert.equal(await handle('a', 'width').isVisible(), true, 'An active handle stays available when proportional resizing makes the card crowded');
  assert.equal(await handle('a', 'width').getAttribute('data-resize-active'), 'true');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle();
  assert.deepEqual(geometry(await read('a')), geometry(beforeCrowdedDrag), 'Escape still restores a gesture that crosses the crowding threshold');
  check('Crossing a crowding threshold during an active drag preserves the gesture and its Escape restoration');

  await seed();
  await page.evaluate(() => {
    window.__store.getState().setSelectionGeometry(['resize-a', 'resize-b'], { width: 360, height: 240, lockAspectRatio: false });
  });
  for (const zoom of [.15, .04]) {
    await frameNode('a', zoom);
    await assertInvisibleEdges(node('a').locator('.node-resize-controls'));
    await screenshot(`crowded-${Math.round(zoom * 100)}-percent`);
  }
  check('Zoomed-out working cards retain edge gestures without adding any marks');

  await seed();
  await select(['a']);
  const beforeAutomatic = geometry(await read('a'));
  await page.evaluate(() => {
    window.__ui.getState().setCanvasDetail('auto');
    window.__store.setState(state => ({ nodes: state.nodes.map(item => ({ ...item, data: { ...item.data, detailLevel: undefined } })) }));
  });
  for (const zoom of [.6, .25]) {
    await frameNode('a', zoom);
    const original = await read('a'), before = await node('a').boundingBox();
    await drag(handle('a', 'height'), 0, 20);
    const resized = await read('a'), after = await node('a').boundingBox();
    near(after.height, before.height + 20, 'A reduced card follows the dragged edge');
    assert.equal(resized.height, original.height, 'The full card keeps its height');
    assert.ok(resized.data.overviewResizeHeight > before.height / zoom);
    await page.evaluate(() => window.__store.getState().undo()); await settle();
    assert.equal((await read('a')).data.overviewResizeHeight, original.data.overviewResizeHeight);
  }
  await setZoom(1);
  assert.deepEqual(geometry(await read('a')), beforeAutomatic, 'Semantic zoom does not change stored full-card geometry');
  check('Summary and compact card edges resize their preview separately, with undo');

  for (const kind of ['frame','python']) {
    await seed();
    await page.evaluate(kind => {
      const a = window.__store.getState().nodes[0];
      const n = {...a, width: 460, height: 310, selected:false, data:{...a.data,stepKind:kind}};
      window.__store.setState({nodes:[n],edges:[],selectedNodeIds:[],selectedNodeId:null,history:[{nodes:[n],edges:[]}],historyIndex:0});
    },kind);
    await page.evaluate(() => window.__rf.setViewport({x:180,y:40,zoom:1},{duration:0}));
    await settle();
    const box = await node('a').boundingBox();
    await page.mouse.move(box.x, box.y + box.height / 2);
    await checkContour('a');
    const initial=await read('a');
    await startDrag(handle('a','top-left'),-21,-18);await page.mouse.up();await settle();
    const next=await read('a');
    near(next.position.x,-21+initial.position.x,kind+' left edge follows pointer');
    near(next.position.y,-18+initial.position.y,kind+' top edge follows pointer');
    near(next.position.x+next.width,initial.position.x+initial.width,kind+' fixed opposite right edge');
    near(next.position.y+next.height,initial.position.y+initial.height,kind+' fixed opposite bottom edge');
  }
  check('Frame and runnable cards resize from their visible contour on the first press');

  await seed();
  await setZoom(1);
  await select(['b']);
  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-b'], { width: 380, height: 120 }));
  await settle();
  await node('b').hover();
  const rightPort = node('b').locator('[data-connection-role="source"][data-connection-side="right"]');
  const portBox = await rightPort.boundingBox();
  assert.ok(portBox);
  assert.equal(await handle('b', 'width').isVisible(), true, 'A 120px material has a directly draggable edge');
  assert.equal(await handle('b', 'both').isVisible(), true, 'A short material keeps corner resizing available');
  assert.equal(await rightPort.evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2 - 5, box.y + box.height / 2);
    return hit === element || element.contains(hit);
  }), true, 'The right connection port remains directly clickable on a 120px material card');
  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-b'], { height: 160 }));
  await settle();
  assert.equal(await handle('b', 'width').isVisible(), true, 'A 160px material has room for the width handle');
  const beforeSide = await read('b');
  await startDrag(handle('b', 'width'), 12, 0, .75); await page.mouse.up(); await settle();
  near((await read('b')).width, beforeSide.width + 12, 'The side remains draggable away from its port');
  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-b'], { height: 120 }));
  await settle();
  const materialBody = node('b').locator('[data-content-body]');
  const shortCard = await node('b').boundingBox();
  const shortBody = await materialBody.boundingBox();
  assert.ok(shortCard && shortBody && shortBody.y + shortBody.height <= shortCard.y + shortCard.height + 1, 'A short material reading area stays inside its card');
  assert.ok(shortCard.y + shortCard.height - shortBody.y - shortBody.height >= 15, 'The short reading window leaves its bottom inset clear');
  assert.equal(await materialBody.evaluate(element => element.scrollHeight > element.clientHeight), true, 'Short materials keep their content scrollable');
  await appearance('dark');
  await screenshot('dark-material-120-height');
  const materialParagraph = materialBody.locator('.markdown-body p').first();
  await materialParagraph.scrollIntoViewIfNeeded();
  await materialParagraph.dblclick();
  const markdownEditor = node('b').locator('[data-markdown-editor]');
  const editedMarkdown = `${(await read('b')).data.question}\n\n${Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 段。滚动正文时，标题和编辑按钮保持原位。调大高度后，卡片提供更大的阅读空间。`).join('\n\n')}`;
  await markdownEditor.locator('textarea').fill(editedMarkdown);
  const saveMarkdown = markdownEditor.getByRole('button', { name: '保存', exact: true });
  await saveMarkdown.scrollIntoViewIfNeeded();
  assert.equal(await saveMarkdown.evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit === element || element.contains(hit);
  }), true, 'The save action remains reachable inside a 120px material card');
  await saveMarkdown.click();
  assert.equal((await read('b')).data.question, editedMarkdown);
  near((await read('b')).height, 120, 'Editing content preserves fixed height');
  await expandFormat();
  await page.locator('[data-node-format-field="height"]').fill('360');
  await page.locator('[data-node-format-field="height"]').press('Enter');
  assert.equal((await read('b')).height, 360);
  await page.waitForFunction(() => document.querySelector('.react-flow__node[data-id="resize-b"]').getBoundingClientRect().height > 300);
  assert.ok((await node('b').boundingBox()).height > shortCard.height + 180, 'Typed height changes the rendered card, not just its stored value');
  assert.equal((await read('b')).data.question, editedMarkdown, 'Changing height preserves the complete edited material');
  await screenshot('dark-material-resized-height');
  check('Short materials contain and scroll their content, keep Save reachable, and visibly resize when height is entered');
  await select(['a']);
  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-a'], { width: 420, height: 360 }));
  await expandFormat();
  await screenshot('dark-format-dimensions');
  await appearance('light');
  await select(['a']);
  await page.setViewportSize({ width: 900, height: 760 });
  await page.evaluate(() => window.__store.getState().setSelectionGeometry(['resize-a'], { width: 380, height: 360 }));
  await expandFormat();
  await screenshot('light-380-node-narrow-window');
  await page.evaluate(async () => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en'));
  await screenshot('light-380-node-english');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  check('380px cards and a narrow English window retain usable controls');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, [], 'Geometry editing never calls model APIs');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` });
  throw error;
} finally {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes }, null, 2));
  await context.close();
  await browser.close();
}
