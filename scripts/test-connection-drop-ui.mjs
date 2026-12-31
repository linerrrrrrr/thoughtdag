// Exercise wire creation against rendered ports, without touching user storage or model APIs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5176';
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/connection-drop';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 2600, height: 1600 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  writes.push(route.request().url());
  return route.abort('blockedbyclient');
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const fixture = async (zoom, theme, paper, layout) => {
  await page.evaluate(async ({ theme, paper, layout }) => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting(theme);
    useAppearance.getState().setPaper(paper);
    const { useConnectionLayoutPreferences } = await import('/src/lib/connection-layout-preferences.ts');
    useConnectionLayoutPreferences.getState().setSettings(layout ? { enabled: true, layout } : { enabled: false });
    window.__canvasEditing.getState().reset();
    const node = { id: 'source', type: 'thought', position: { x: 0, y: 0 }, width: 420, height: 320,
      dragHandle: '.drag-handle', data: {
        question: '继续分析这项研究', response: '从这个节点拖线，在预期位置松开。', responses: ['已有回答'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 30,
        highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
        roleMode: 'inherit', layoutDirection: 'vertical',
      } };
    window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0,
      selectedNodeIds: [], selectedNodeId: null, staleIds: [], staleFps: {}, staleVerdicts: {} });
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.setState({ drafts: {} });
  }, { theme, paper, layout });
  // Let initial-canvas framing finish before fixing the camera for a gesture.
  await page.waitForTimeout(650);
  await page.evaluate(zoom => window.__rf.setViewport({ x: 1200 - 210 * zoom, y: 700 - 160 * zoom, zoom }, { duration: 0 }), zoom);
  await page.waitForTimeout(100);
};
const geometry = () => page.evaluate(() => {
  const state = window.__store.getState(), target = state.nodes.find(node => node.id !== 'source');
  const edge = window.__rf.getEdges()[0];
  const path = document.querySelector('.react-flow__edge-path');
  const handle = target && edge && document.querySelector(`.react-flow__node[data-id="${target.id}"] [data-handleid="${edge.targetHandle}"]`);
  if (!path || !handle) return null;
  const point = path.getPointAtLength(path.getTotalLength());
  const end = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM());
  const box = handle.getBoundingClientRect();
  const side = edge.targetHandle.replace('in-', '');
  return { end: { x: end.x, y: end.y }, port: {
    x: side === 'left' ? box.x : side === 'right' ? box.right : box.x + box.width / 2,
    y: side === 'top' ? box.y : side === 'bottom' ? box.bottom : box.y + box.height / 2 },
    side: edge.targetHandle, position: target.position, width: target.width, nodeId: target.id, data: state.edges[0].data,
    historyIndex: state.historyIndex, editing: target.data.isEditing, response: target.data.response };
});
const near = (actual, expected, label) => assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 1.5,
  `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
try {
  await page.goto(appUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__canvasEditing);
  for (const zoom of [1, 0.65, 1.3]) {
    const cases = ['down', 'right', 'up', 'left', 'diagonal'].map(direction => ({ direction }));
    if (zoom === 1) cases.push({ direction: 'left', layout: 'sidebar' }, { direction: 'up', layout: 'top' }, { direction: 'diagonal', layout: 'dock' });
    for (const { direction, layout } of cases) {
      const theme = zoom === 0.65 ? 'dark' : 'light';
      await fixture(zoom, theme, zoom === 1.3 ? 'grid' : 'plain', layout);
      const side = layout ? (layout === 'top' ? 'bottom' : 'right')
        : { down: 'bottom', right: 'right', up: 'top', left: 'left', diagonal: 'bottom' }[direction];
      if (layout) await page.locator(`[data-fixed-connection-layout="${layout}"]`).waitFor();
      const source = page.locator('.react-flow__node[data-id="source"]');
      if (direction === 'down' && zoom === 1.3) {
        // Finish the marquee at the bottom contour so both resize bands
        // coincide with the output port.
        const card = await source.boundingBox();
        await page.mouse.move(card.x - 30, card.y - 30);
        await page.mouse.down();
        await page.mouse.move(card.x + card.width + 30, card.y + card.height + 2, { steps: 12 });
        await page.mouse.up();
        await page.locator('[data-single-selection-move]').waitFor();
      } else if (direction === 'down' && zoom === 0.65) {
        await page.evaluate(() => window.__store.getState().setSelectedNodeId('source'));
      }
      const port = source.locator(`[data-connection-role="source"][data-connection-side="${side}"]`);
      await source.hover();
      const box = await port.boundingBox();
      const sideY = box.y + box.height / 2;
      const hit = await port.evaluate(port => {
        const box = port.getBoundingClientRect();
        const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return target === port ? 'port' : target?.getAttribute('data-resize-edge') ?? target?.tagName;
      });
      assert.equal(hit, 'port', `${layout ?? 'auto'} ${side} at ${zoom}: visible output port center must start a wire`);
      const end = { down: { x: 1200, y: 1033 }, right: { x: 1843, y: sideY + 13 },
        up: { x: 1200, y: 353 }, left: { x: 703, y: sideY - 11 }, diagonal: { x: 1823, y: 1033 } }[direction];
      const viewport = await page.evaluate(() => window.__rf.getViewport());
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 18 });
      await page.mouse.up();
      await page.waitForFunction(() => window.__store.getState().nodes.length === 2
        && window.__store.getState().nodes.every(node => node.measured?.width && node.measured?.height));
      await page.waitForTimeout(650);
      const actual = await geometry();
      assert.ok(actual, 'The new continuation and its input port must render');
      assert.equal(actual.width, 420, 'Dragging a wire copies the source width in canvas units');
      near(actual.end, end, `${direction} ${zoom}: wire endpoint`);
      near(actual.port, end, `${direction} ${zoom}: input port`);
      assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), viewport, 'Wire creation keeps the camera and zoom unchanged');
      assert.equal(actual.editing, true);
      assert.equal(actual.response, '');
      assert.ok(!actual.data?.isCrossLink, 'An empty-canvas drop remains a continuation');
      if (layout) assert.equal(actual.side, layout === 'top' ? 'in-top' : 'in-left');
      else if (direction !== 'diagonal') assert.equal(actual.side, { down: 'in-top', right: 'in-left', up: 'in-bottom', left: 'in-right' }[direction]);
      if (direction === 'diagonal') await page.screenshot({ path: `${output}/${theme}-${zoom}.png` });
      await page.evaluate(() => window.__store.getState().undo());
      assert.deepEqual(await page.evaluate(() => ({ nodes: window.__store.getState().nodes.map(node => node.id), edges: window.__store.getState().edges.length })),
        { nodes: ['source'], edges: 0 }, 'One undo removes both the node and its edge');
      await page.evaluate(() => window.__store.getState().redo());
      const restored = await page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id)?.position, actual.nodeId);
      assert.deepEqual(restored, actual.position, 'Redo restores the measured placement');
      checks.push(`${layout ?? 'auto'} ${direction} at ${zoom} in ${theme}`);
      console.log(`PASS ${checks.at(-1)}`);
    }
  }
  const bottomExtensions = new Map();
  for (const { side, layout, zoom = 1, keyboard = false } of [
    { side: 'bottom' }, { side: 'right' }, { side: 'left', zoom: 0.65 }, { side: 'top' },
    { side: 'right', layout: 'sidebar' }, { side: 'bottom', layout: 'top' },
    { side: 'bottom', keyboard: true }, { side: 'bottom', layout: 'top', keyboard: true },
  ]) {
    await fixture(zoom, zoom < 1 ? 'dark' : 'light', 'plain', layout);
    const source = page.locator('.react-flow__node[data-id="source"]');
    const port = source.locator(`[data-connection-role="source"][data-connection-side="${side}"]`);
    if (keyboard) {
      await source.locator('.drag-handle').first().click({ position: { x: 175, y: 14 } });
      assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['source']);
      await page.keyboard.press('Tab');
    } else {
      await source.hover();
      await port.click();
      assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 1, 'A single click leaves the graph alone');
      await port.dblclick();
    }
    await page.waitForFunction(() => window.__store.getState().nodes.length === 2 && window.__rf.getEdges().length === 1);
    await page.waitForFunction(() => !!document.querySelector('.react-flow__edge-path'));
    const extension = await page.evaluate(() => {
      const state = window.__store.getState();
      const [edge] = window.__rf.getEdges();
      const draft = state.nodes.find(node => node.id === edge.target);
      return { source: edge.source, sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle,
        sourceBox: window.__rf.getNodesBounds([edge.source]), targetBox: window.__rf.getNodesBounds([edge.target]),
        crossLink: !!edge.data?.isCrossLink, editing: draft.data.isEditing, question: draft.data.question, response: draft.data.response };
    });
    const opposite = { bottom: 'top', right: 'left', left: 'right', top: 'bottom' }[side];
    assert.equal(extension.source, 'source');
    assert.equal(extension.sourceHandle, `out-${side}`);
    assert.equal(extension.targetHandle, `in-${opposite}`);
    assert.deepEqual([extension.crossLink, extension.editing, extension.question, extension.response], [false, true, '', '']);
    const { sourceBox, targetBox } = extension;
    assert.equal(targetBox.width, sourceBox.width, 'Extending an output keeps both cards equally wide');
    const clearance = { bottom: targetBox.y - sourceBox.y - sourceBox.height, right: targetBox.x - sourceBox.x - sourceBox.width,
      left: sourceBox.x - targetBox.x - targetBox.width, top: sourceBox.y - targetBox.y - targetBox.height }[side];
    assert.ok(clearance > 0, 'The draft is beyond the clicked side of the node');
    if (keyboard) {
      assert.deepEqual(extension, bottomExtensions.get(layout), 'Tab matches the bottom double-click placement, ports and draft');
      await page.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement
        && document.activeElement.closest('.react-flow__node')?.dataset.id === window.__store.getState().edges[0].target);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 2, 'Tab in the draft never extends the graph');
    } else if (side === 'bottom') bottomExtensions.set(layout, extension);
    if (side === 'bottom' && !layout && !keyboard) {
      await page.waitForTimeout(600);
      await source.hover();
      // The first press clears the draft selection. Its click cannot also
      // count toward a shortcut, even when the next press follows immediately.
      const current = () => page.evaluate(() => {
        const { nodes, edges, selectedNodeId } = window.__store.getState();
        return { nodes: nodes.map(node => node.id), edges: edges.map(edge => edge.id), selectedNodeId };
      });
      const initial = await current();
      assert.equal(initial.selectedNodeId, initial.nodes[1]);
      await port.dblclick();
      const dismissed = await current();
      assert.notEqual(dismissed.selectedNodeId, initial.selectedNodeId);
      assert.deepEqual(dismissed.nodes, initial.nodes, 'Dismissing a selection must not extend a branch');
      assert.deepEqual(dismissed.edges, initial.edges);
      await port.dblclick();
      await page.waitForFunction(() => window.__rf.getEdges().length === 2);
      const gap = await page.evaluate(() => {
        const [first, second] = window.__rf.getEdges().map(edge => window.__rf.getNodesBounds([edge.target]));
        return second.y - first.y - first.height;
      });
      assert.ok(gap > 0, 'A second extension clears the existing draft');
      await page.evaluate(() => window.__store.getState().undo());
      assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 1);
    }
    await page.evaluate(() => window.__store.getState().undo());
    assert.deepEqual(await page.evaluate(() => ({ nodes: window.__store.getState().nodes.map(node => node.id), edges: window.__store.getState().edges.length })),
      { nodes: ['source'], edges: 0 }, 'One undo removes the shortcut draft and its wire');
    checks.push(`${layout ?? 'auto'} ${side} ${keyboard ? 'Tab' : 'double-click'} at ${zoom}`);
    console.log(`PASS ${checks.at(-1)}`);
  }
  await fixture(1, 'dark', 'plain');
  await page.evaluate(() => {
    const [turn] = window.__store.getState().nodes;
    const material = { ...turn, width: 260, data: { ...turn.data, stepKind: 'markdown' } };
    const others = [420, 600, 960].map((width, index) => ({
      ...turn, id: 'far-' + index, width, position: { x: 20000, y: index * 500 },
    }));
    const nodes = [material, ...others];
    window.__store.setState({ nodes, history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__rf.setViewport({ x: 800, y: 480, zoom: 1 }, { duration: 0 }));
  const material = page.locator('.react-flow__node[data-id="source"]');
  await material.hover();
  await material.locator('[data-connection-role="source"][data-connection-side="right"]').dblclick();
  await page.waitForFunction(() => window.__store.getState().edges.length === 1);
  const continuation = page.locator('.react-flow__node:has([data-awaiting-ask])');
  await continuation.waitFor();
  assert.equal((await continuation.boundingBox()).width, (await material.boundingBox()).width,
    'A question also matches a source narrower than the question resize minimum');
  await page.evaluate(() => window.__store.getState().undo());
  await continuation.waitFor({ state: 'detached' });
  await page.mouse.dblclick(500, 500);
  await continuation.waitFor();
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.at(-1).width), 800,
    'A blank question keeps its default width regardless of the other turns and material');
  assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 0);
  checks.push('mixed kinds and offscreen widths');
  console.log(`PASS ${checks.at(-1)}`);
  assert.deepEqual(errors, [], 'No browser errors');
  assert.deepEqual(writes, [], 'Extending a wire leaves a draft without an API write');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` });
  console.error(await geometry().catch(() => null));
  throw error;
} finally {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes }, null, 2));
  await browser.close();
}
