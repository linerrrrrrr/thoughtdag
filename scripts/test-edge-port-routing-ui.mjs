// The reported skill-card arrangement, verified against rendered SVG and DOM
// geometry. Preferences never mutate stored handles or conversation semantics.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/edge-port-routing';
await mkdir(output, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = process.env.APP_URL ? null : await createTestServer({
  cacheDir: 'node_modules/.vite-edge-port-routing', server: { open: false, hmr: false, watch: null }, logLevel: 'error',
});
const started = performance.now(), checks = [], errors = [], writes = [], cases = [];
const near = (actual, expected, message, tolerance = 0.6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} != ${expected}`);
const check = name => { checks.push(name); console.log(`PASS ${name}`); };
let browser, page, passed = false;
try {
  await vite?.listen();
  const appUrl = process.env.APP_URL ?? vite.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 }, locale: 'zh-CN',
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        writes.push(url.pathname);
        return route.abort('blockedbyclient');
      }
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    return url.origin === new URL(appUrl).origin ? route.continue() : route.abort('blockedbyclient');
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.lighting', 'dark');
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**', socket => socket.close());
  await page.goto(appUrl, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui && window.__canvasEditing,
    undefined, { timeout: 120000 });
  await page.evaluate(async () => {
    const load = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    window.__portRouting = (await load('/src/lib/edge-routing-preferences.ts')).useEdgeRoutingPreferences;
    window.__portAppearance = (await load('/src/lib/appearance.ts')).useAppearance;
    window.__portLayout = (await load('/src/lib/connection-layout-preferences.ts')).useConnectionLayoutPreferences;
    window.__portExport = (await load('/src/lib/canvas-html.ts')).buildCanvasHtml;
    window.__portContext = (await load('/src/store/context-builder.ts')).buildContext;
    window.__portLayout.getState().setSettings({ enabled: false });
    window.__canvasEditing.getState().reset();
    const make = (id, x, y, width, height, name) => ({ id, type: 'thought', position: { x, y }, width, height,
      measured: { width, height }, dragHandle: '.drag-handle', data: {
        question: name, displayName: name, response: `${name}：用于验证节点连线的方向、避障和引出长度。`.repeat(8),
        responses: [`${name}：用于验证节点连线的方向、避障和引出长度。`.repeat(8)], responseIndex: 0,
        summaries: [], detailLevel: 'full', isCollapsed: false, isEditing: false, isEditingResponse: false,
        isLoading: false, tokenCount: 60, highlights: [], attachments: [], layoutDirection: 'vertical',
      } });
    const nodes = [make('source', 686, 398, 328, 272, '上方 skill 下载'),
      make('target', 1032, 788, 330, 234, '下方 skill 下载'),
      make('neighbor', 680, 788, 330, 304, 'skill 调用说明')];
    const edges = [
      { id: 'download', source: 'source', target: 'target', sourceHandle: 'out-right', targetHandle: 'in-left' },
      { id: 'usage', source: 'source', target: 'neighbor', sourceHandle: 'out-bottom', targetHandle: 'in-top' },
    ].map(edge => ({ ...edge, type: 'smoothstep', data: {}, style: { stroke: '#a99af3', strokeWidth: 2 } }));
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setCanvasDetail('full');
    window.__rf.setViewport({ x: -480, y: -230, zoom: 1 }, { duration: 0 });
  });
  const settle = () => page.waitForTimeout(250);
  await settle();
  const graph = () => page.evaluate(() => {
    const state = window.__store.getState();
    return { edges: state.edges.map(({ id, source, target, sourceHandle, targetHandle, data }) =>
      ({ id, source, target, sourceHandle, targetHandle, data })),
      nodes: state.nodes.map(({ id, position, width, height, data }) => ({ id, position, width, height, data })),
      historyIndex: state.historyIndex, historyLength: state.history.length,
      context: JSON.stringify(window.__portContext('target', state.nodes, state.edges).messages) };
  });
  const original = await graph();
  const settings = async (mode, leadLength, endpointPerpendicularity = 1, curvature = 0.25) => {
    await page.evaluate(({ mode, leadLength, endpointPerpendicularity, curvature }) => {
      const preferences = window.__portRouting.getState();
      preferences.setSettings({ ...preferences.settings, defaultRoute: mode, leadLength,
        cornerRadius: 12, curvature, endpointPerpendicularity, avoidObstacles: true, obstacleClearance: 20 });
    }, { mode, leadLength, endpointPerpendicularity, curvature });
    await settle();
  };
  const geometry = (surface = page) => surface.evaluate(() => {
    const plan = document.querySelector('[data-export-routes]')?.dataset.exportRoutes;
    const edges = window.__rf?.getEdges() ?? JSON.parse(plan).edges;
    const nodes = [...document.querySelectorAll('.react-flow__node[data-id]')];
    return edges.map(edge => {
      const path = document.querySelector(`[data-graph-edge="${edge.id}"] .react-flow__edge-path`);
      if (!path) return { id: edge.id, absent: true };
      const d = path.getAttribute('d'), length = path.getTotalLength(), matrix = path.getScreenCTM();
      const at = distance => { const p = path.getPointAtLength(Math.max(0, Math.min(length, distance))); return { x: p.x, y: p.y }; };
      const start = at(0), end = at(length);
      const samples = Array.from({ length: 1201 }, (_, i) => at(length * i / 1200));
      const screenSamples = samples.map(point => new DOMPoint(point.x, point.y).matrixTransform(matrix));
      const hits = nodes.filter(node => {
        const r = node.getBoundingClientRect();
        return screenSamples.some(p => p.x > r.left + 0.6 && p.x < r.right - 0.6 && p.y > r.top + 0.6 && p.y < r.bottom - 0.6);
      }).map(node => node.dataset.id);
      const side = handle => handle.replace(/^(in|out)-/, '');
      const tip = (id, handle) => {
        const element = nodes.find(node => node.dataset.id === id).querySelector(`[data-handleid="${handle}"]`);
        const r = element.getBoundingClientRect(), s = side(handle);
        const x = s === 'left' ? r.left : s === 'right' ? r.right : r.left + r.width / 2;
        const y = s === 'top' ? r.top : s === 'bottom' ? r.bottom : r.top + r.height / 2;
        const p = new DOMPoint(x, y).matrixTransform(matrix.inverse());
        return { x: p.x, y: p.y };
      };
      const segments = (d.match(/[MLCQ][^MLCQ]*/g) ?? []).map(segment => ({ command: segment[0],
        numbers: (segment.slice(1).match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number) }));
      const firstLine = segments[1]?.command === 'L' ? { x: segments[1].numbers[0], y: segments[1].numbers[1] } : null;
      const beforeLast = segments.at(-1)?.command === 'L' ? segments.at(-2)?.numbers.slice(-2) : null;
      const lastLine = beforeLast ? { x: beforeLast[0], y: beforeLast[1] } : null;
      const group = path.closest('[data-graph-edge]');
      const purpose = group.dataset.edgePurpose;
      const arrows = group.querySelectorAll('[data-edge-direction], [marker-start], [marker-end]');
      const arrow = group.querySelector('[data-edge-end="target"]');
      let arrowError = null;
      if (arrow) {
        const arrowMatrix = matrix.inverse().multiply(arrow.getScreenCTM());
        const gap = point => Math.hypot(point.x - arrowMatrix.e, point.y - arrowMatrix.f);
        const closest = samples.reduce((best, point, index) => gap(point) < gap(samples[best]) ? index : best, 0);
        const arrowBefore = at(length * closest / 1200 - 1), arrowAfter = at(length * closest / 1200 + 1);
        const actualAngle = Math.atan2(arrowMatrix.b, arrowMatrix.a), expectedAngle = Math.atan2(arrowAfter.y - arrowBefore.y, arrowAfter.x - arrowBefore.x);
        arrowError = Math.abs(Math.atan2(Math.sin(actualAngle - expectedAngle), Math.cos(actualAngle - expectedAngle))) * 180 / Math.PI;
      }
      return { id: edge.id, sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle, d, length, start, end,
        purpose, arrowCount: arrows.length,
        sourceTip: tip(edge.source, edge.sourceHandle), targetTip: tip(edge.target, edge.targetHandle),
        afterStart: at(0.1), beforeEnd: at(length - 0.1), firstLine, lastLine, hits, arrowError,
        samples: Array.from({ length: 51 }, (_, i) => at(length * i / 50)), scale: matrix.a };
    });
  });
  const normals = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
  const assertRoute = (route, leadLength) => {
    assert.equal(route.absent, undefined);
    assert.ok(Number.isFinite(route.length) && route.length > 0);
    assert.deepEqual(route.hits, [], `${route.id} must clear each actual rendered card`);
    near(route.start.x, route.sourceTip.x, 'source handle x'); near(route.start.y, route.sourceTip.y, 'source handle y');
    near(route.end.x, route.targetTip.x, 'target handle x'); near(route.end.y, route.targetTip.y, 'target handle y');
    for (const [port, next, handle] of [[route.start, route.afterStart, route.sourceHandle], [route.end, route.beforeEnd, route.targetHandle]]) {
      const normal = normals[handle.replace(/^(in|out)-/, '')], dx = next.x - port.x, dy = next.y - port.y;
      assert.ok(dx * normal.x + dy * normal.y > 0, `${handle} must point outward from the card`);
      assert.ok(Math.abs(dx * normal.y - dy * normal.x) < 0.015, `${handle} must preserve its normal`);
    }
    if (route.purpose === 'bidirectional' || route.purpose === 'association') {
      assert.equal(route.arrowCount, 0, route.id);
    } else {
      assert.equal(route.arrowCount, 1, route.id);
      assert.ok(route.arrowError !== null && route.arrowError < 2, `${route.id}: arrow follows the rendered curve (${route.arrowError}°)`);
    }
    if (leadLength > 0) {
      assert.ok(route.firstLine && route.lastLine, 'both endpoints have real straight segments');
      for (const [a, b, handle] of [[route.start, route.firstLine, route.sourceHandle], [route.end, route.lastLine, route.targetHandle]]) {
        const n = normals[handle.replace(/^(in|out)-/, '')];
        assert.ok(Math.abs((b.x - a.x) * n.y - (b.y - a.y) * n.x) < 0.001, 'the entire lead stays on the normal');
        const lead = Math.hypot(b.x - a.x, b.y - a.y);
        assert.ok(lead > 0 && lead <= leadLength + 0.01, 'lead shortens only within the requested bound');
      }
    }
  };
  const record = (name, routes) => cases.push({ name, routes: routes.map(({ samples, ...route }) => route) });
  for (const mode of ['curve', 'orthogonal']) for (const leadLength of [0, 28, 80]) {
    await settings(mode, leadLength);
    const routes = await geometry(), download = routes.find(route => route.id === 'download');
    record(`${mode}-${leadLength}`, routes);
    assert.equal(download.sourceHandle, 'out-bottom');
    assert.equal(download.targetHandle, 'in-left');
    for (const route of routes) assertRoute(route, leadLength);
    if (leadLength === 28) near(Math.hypot(download.firstLine.x - download.start.x, download.firstLine.y - download.start.y), 28, 'source lead remains a full 28 canvas units', 0.01);
    assert.deepEqual(await graph(), original, 'display routing must leave stored handles, context, positions and history unchanged');
    await page.screenshot({ path: `${output}/${mode}-${leadLength}.png` });
  }
  check('the skill-card arrangement chooses bottom-to-left and remains clear in both styles at 0, 28 and 80 px');

  for (const [mode, leadLength, perpendicularity, curvature = 0.25] of [
    ['curve', 2, 1, 0.5], ['curve', 28, 1], ['curve', 48, 0.5], ['orthogonal', 80, 0.5],
  ]) {
    await settings(mode, leadLength, perpendicularity, curvature);
    const before = await geometry();
    const html = await page.evaluate(async () => {
      const { nodes, edges } = window.__store.getState();
      return window.__portExport('连线回归示例', nodes, edges);
    });
    const offlineContext = await browser.newContext({ viewport: { width: 1440, height: 1040 }, serviceWorkers: 'block' });
    await offlineContext.setOffline(true);
    const offline = await offlineContext.newPage();
    offline.on('pageerror', error => errors.push(`offline: ${error.message}`));
    await offline.setContent(html, { waitUntil: 'load' });
    await offline.evaluate(() => document.fonts.ready);
    await offline.waitForTimeout(300);
    const savedSettings = await offline.locator('[data-export-routes]').evaluate(flow => JSON.parse(flow.dataset.exportRoutes).settings);
    assert.equal(savedSettings.leadLength, leadLength); assert.equal(savedSettings.cornerRadius, 12);
    assert.equal(savedSettings.curvature, curvature);
    assert.equal(savedSettings.endpointPerpendicularity, perpendicularity);
    const after = await geometry(offline);
    for (const route of after) {
      const expected = before.find(item => item.id === route.id);
      assertRoute(route, leadLength);
      assert.equal(route.sourceHandle, expected.sourceHandle); assert.equal(route.targetHandle, expected.targetHandle);
      route.samples.forEach((point, index) => {
        near(point.x, expected.samples[index].x, 'offline path x', 1);
        near(point.y, expected.samples[index].y, 'offline path y', 1);
      });
    }
    record(`offline-${mode}-${leadLength}`, after);
    await offline.screenshot({ path: `${output}/offline-${mode}-${leadLength}.png` });
    await offlineContext.close();
  }
  check('standalone offline HTML retains the chosen ports, straight leads, style and rendered geometry');

  await settings('curve', 28);
  for (const [layout, sourceHandle, targetHandle] of [['sidebar', 'out-right', 'in-left'], ['top', 'out-bottom', 'in-top']]) {
    await page.evaluate(layout => window.__portLayout.getState().setSettings({ enabled: true, layout }), layout);
    await settle();
    const routes = await geometry(), download = routes.find(route => route.id === 'download');
    assert.equal(download.sourceHandle, sourceHandle); assert.equal(download.targetHandle, targetHandle);
    for (const route of routes) assertRoute(route, 28);
    assert.deepEqual(await graph(), original, 'fixed port preferences keep graph semantics unchanged');
    record(`fixed-${layout}`, routes);
  }
  await page.evaluate(() => window.__portLayout.getState().setSettings({ enabled: false }));
  await settle();
  check('fixed input layouts retain their specified ports instead of being overridden by automatic routing');

  await page.evaluate(() => window.__store.getState().setSelectedNodeId('source'));
  const target = page.locator('.react-flow__node[data-id="target"]');
  const dragPoint = await target.locator('[data-node-details-header]').evaluate(header => {
    const r = header.getBoundingClientRect();
    for (const y of [r.top + 4, r.bottom - 4]) for (const x of [r.left + r.width * 0.4, r.left + r.width * 0.6]) {
      const hit = document.elementFromPoint(x, y);
      if (hit?.closest('.drag-handle') === header && !hit.closest('button,input,textarea,.nodrag')) return { x, y };
    }
    throw new Error('No unblocked header drag point');
  });
  const scale = (await geometry())[0].scale;
  const beforeMove = await target.boundingBox();
  await page.mouse.move(dragPoint.x, dragPoint.y);
  await page.mouse.down();
  await page.mouse.move(dragPoint.x + 188 * scale, dragPoint.y - 390 * scale, { steps: 16 });
  // The live move is painted before its position is committed to the graph.
  await page.waitForFunction(({ x, y, scale }) => {
    const box = document.querySelector('.react-flow__node[data-id="target"]').getBoundingClientRect();
    return box.x > x + 150 * scale && box.y < y - 350 * scale;
  }, { ...beforeMove, scale });
  await page.mouse.up();
  await settle();
  const moved = (await geometry()).find(route => route.id === 'download');
  assert.equal(moved.sourceHandle, 'out-right'); assert.equal(moved.targetHandle, 'in-left');
  assertRoute(moved, 28);
  assert.deepEqual((await graph()).edges, original.edges, 'dragging a card must not rewrite edge semantics or persisted handle aliases');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['target']);
  record('drag-released', await geometry());
  check('a real header drag recomputes port orientation on release and keeps the wire attached');

  const source = page.locator('.react-flow__node[data-id="source"]');
  const beforeResize = await source.boundingBox();
  const resizePoint = { x: beforeResize.x + beforeResize.width, y: beforeResize.y + beforeResize.height * 0.65 };
  await page.mouse.click(resizePoint.x, resizePoint.y);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), [], 'A click on an outside resize handle only clears selection');
  near((await source.boundingBox()).width, beforeResize.width, 'A stationary press cannot resize');
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('target'));
  await page.mouse.move(resizePoint.x, resizePoint.y);
  await page.mouse.down();
  await page.mouse.move(resizePoint.x + 70 * scale, resizePoint.y, { steps: 8 });
  await page.mouse.up();
  await settle();
  const afterResize = await source.boundingBox();
  assert.ok(afterResize.width > beforeResize.width + 50 * scale, 'the actual right resize handle changes card width');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['source']);
  const resized = (await geometry()).find(route => route.id === 'download');
  assertRoute(resized, 28);
  assert.notEqual(resized.d, moved.d, 'resizing redraws the route against the measured card boundary');
  assert.deepEqual((await graph()).edges, original.edges);
  record('resized', await geometry());
  await page.screenshot({ path: `${output}/drag-and-resize.png` });
  check('resizing a node reconciles the actual handle measurement without crossing a card');
  await page.evaluate(() => {
    const state = window.__store.getState();
    state.setSelectedNodeIds([]);
    const edges = state.edges.map(edge => ({ ...edge, data: {
      isBidirectional: true, contextOrder: 0, reverseContextOrder: edge.id === 'download' ? 1 : 0,
    } }));
    edges.push({ ...edges[0], id: 'extra', source: 'neighbor', target: 'target', data: { contextOrder: 1 } });
    window.__store.setState({ edges });
  });
  await settle();
  const retired = page.locator('[data-graph-edge="download"]');
  assert.equal(await retired.getAttribute('data-edge-purpose'), 'association');
  assert.equal(await retired.locator('[data-edge-direction], [marker-start], [marker-end]').count(), 0);
  assert.equal(await page.locator('[data-context-edge-id="download"]').count(), 0);
  const assertTwoWay = async edge => {
    assert.equal(await edge.getAttribute('data-edge-purpose'), 'bidirectional');
    assert.equal(await edge.locator('.react-flow__edge-path').evaluate(path => getComputedStyle(path).strokeDasharray), 'none');
    assert.equal(await edge.locator('[data-edge-direction], [marker-start], [marker-end]').count(), 0);
  };
  assert.equal(await page.locator('[data-edge-direction="extra"][data-edge-end="target"]').count(), 1);
  check('a retired two-way wire has no arrows or input order');

  await page.evaluate(async () => {
    window.__contextInspection.getState().close();
    const state = window.__store.getState();
    // Feed legacy dimensions through the same import path as a saved map.
    // The editor measures the topic after dropping the retired fixed height.
    const { normalizeConversationNode } = await import('/src/lib/normalize-graph.ts');
    const nodes = state.nodes.slice(0, 2).map((node, index) => normalizeConversationNode({
      ...node, width: 184, height: 52, measured: undefined, position: { x: 720 + 294 * index, y: 560 },
      data: { ...node.data, stepKind: 'markdown', mindMap: { color: '#7744dd', side: 'right' } },
    }));
    const edges = [{ ...state.edges[0], data: { mindMap: true, isAssociation: true }, style: { stroke: '#7744dd', strokeWidth: 3 } }];
    window.__store.setState({ nodes, edges });
  });
  await settle();
  const branch = page.locator('[data-mindmap-edge][data-edge-purpose="bidirectional"]');
  await assertTwoWay(branch);
  const branchStroke = () => branch.locator('.react-flow__edge-path').evaluate(path => getComputedStyle(path).stroke);
  const darkStroke = await branchStroke();
  const outline = await page.locator('[data-mindmap-topic][data-node-id="target"]').evaluate(el => getComputedStyle(el, '::before').boxShadow);
  assert.ok(outline.includes(darkStroke), 'The dark outline and its incoming branch share one color');
  await page.evaluate(() => window.__portAppearance.getState().setLighting('light'));
  await settle();
  const lightStroke = await branchStroke();
  assert.equal(lightStroke, 'rgb(119, 68, 221)');
  assert.notEqual(darkStroke, lightStroke);
  await page.evaluate(() => window.__portAppearance.getState().setLighting('dark'));
  await settle();
  assert.equal(await branchStroke(), darkStroke);
  assert.equal(await page.evaluate(() => window.__store.getState().edges[0].style.stroke), '#7744dd');
  await page.screenshot({ path: `${output}/mind-map-branch.png` });
  check('legacy mind map branches keep their color and two-way context on one arrowless route');
  await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    const material = (id, kind, x, y) => ({ ...nodes[0], id, width: 320, height: 220, measured: undefined,
      position: { x, y }, data: { ...nodes[0].data, stepKind: kind, question: id, mindMap: undefined } });
    const link = (source, target) => ({ id: source + '-' + target, type: 'smoothstep', source, target,
      sourceHandle: 'branch', targetHandle: 'left', data: { isBidirectional: true } });
    window.__store.setState({
      nodes: [...nodes, material('note', 'markdown', 1400, 520), material('file', 'file', 930, 854),
        material('snapshot', 'link', 1400, 854)],
      edges: [...edges, link('target', 'note'), link('file', 'target'), link('note', 'snapshot'), link('snapshot', 'file')],
    });
  });
  const attached = routes => {
    assert.equal(routes.length, 5);
    for (const route of routes) {
      assert.ok(!route.absent, route.id + ' has a visible path');
      assert.equal(route.purpose, route.id === 'download' ? 'bidirectional' : 'association');
      assert.equal(route.arrowCount, 0, route.id);
      near(route.start.x, route.sourceTip.x, route.id + ' starts at output x');
      near(route.start.y, route.sourceTip.y, route.id + ' starts at output y');
      near(route.end.x, route.targetTip.x, route.id + ' ends at input x');
      near(route.end.y, route.targetTip.y, route.id + ' ends at input y');
    }
  };
  for (const layout of [null, 'sidebar', 'dock', 'top']) {
    await page.evaluate(layout => window.__portLayout.getState().setSettings({ enabled: !!layout, layout }), layout);
    await settle();
    const routes = await geometry();
    attached(routes);
    assert.equal(routes[0].sourceHandle, 'out-right');
    assert.equal(routes[0].targetHandle, 'in-left');
    if (layout) {
      for (const route of routes.filter(route => route.id === 'note-snapshot' || route.id === 'snapshot-file')) {
        assert.equal(route.sourceHandle, layout === 'top' ? 'out-bottom' : 'out-right');
        assert.equal(route.targetHandle, layout === 'top' ? 'in-top' : 'in-left');
      }
    }
  }
  check('all material types receive wires; mixed topic connections and legacy handles follow the active layout');
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id !== 'source'
    ? node : { ...node, data: { ...node.data, mindMap: { ...node.data.mindMap, folded: true } } }) })));
  await page.evaluate(() => window.__rf.setViewport({ x: -560, y: -360, zoom: 1 }, { duration: 0 }));
  await settle();
  assert.equal(await branch.count(), 0);
  const foldedHtml = await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return window.__portExport('折叠的思维导图', nodes, edges);
  });
  const foldedContext = await browser.newContext({ viewport: { width: 1440, height: 1040 }, offline: true });
  const expanded = await foldedContext.newPage();
  expanded.on('pageerror', error => errors.push('offline: ' + error.message));
  await expanded.setContent(foldedHtml, { waitUntil: 'load' });
  await expanded.evaluate(() => document.fonts.ready);
  await expanded.waitForTimeout(300);
  await expanded.screenshot({ path: `${output}/expanded-export.png` });
  attached(await geometry(expanded));
  await foldedContext.close();
  check('offline HTML restores folded branches, arrowless two-way connections and material input ports');
  for (const [from, to] of [['source', 'file'], ['snapshot', 'source'], ['note', 'file']]) {
    const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
    await card(from).hover();
    if (from === 'source') await card(from).locator('.mind-map-topic-label').click();
    const origin = from === 'source' ? page.locator('[data-topic-action="associate"]')
      : card(from).locator('[data-handleid="out-bottom"]');
    await origin.waitFor();
    if (from === 'source') await settle();
    const output = await origin.boundingBox();
    const input = await card(to).locator('[data-handleid="in-top"]').boundingBox();
    await page.mouse.move(output.x + output.width / 2, output.y + output.height / 2);
    await page.mouse.down();
    await page.mouse.move(input.x + input.width / 2, input.y + input.height / 2, { steps: 18 });
    await page.mouse.up();
    await settle();
    const added = await page.evaluate(([from, to]) =>
      window.__store.getState().edges.find(edge => edge.source === from && edge.target === to), [from, to]);
    assert.ok(added, `${from} can connect to the input port on ${to}`);
    if (from === 'source') assert.ok(added.data.isAssociation && !added.data.mindMap);
    assert.equal(await page.locator(`[data-graph-edge="${added.id}"] .react-flow__edge-path`).count(), 1);
  }
  check('real fixed-port gestures connect topics and materials in either direction and between materials');

  await page.evaluate(async () => {
    window.__portLayout.getState().setSettings({ enabled: false });
    const prefs = window.__portRouting.getState();
    prefs.setSettings({ ...prefs.settings, defaultRoute: 'curve', curvature: 1, endpointPerpendicularity: 0,
      leadLength: 10, avoidObstacles: false });
    const topic = (id, x, y, color, title) => ({ id, type: 'thought', width: 160, position: { x, y },
      dragHandle: '.drag-handle', data: { stepKind: 'markdown', question: title, response: '', highlights: [], attachments: [],
        layoutDirection: 'horizontal', mindMap: { color, ...(id === 'root' ? { layout: 'right' } : { side: 'right' }) } } });
    const nodes = [topic('root', 600, 390, '#1E96EB', '中心主题'), topic('below', 600, 560, '#1E96EB', '下方主题'),
      topic('offset', 1016, 364, '#D55B88', '右侧主题')];
    const edges = nodes.slice(1).map(node => ({ id: 'to-' + node.id, source: 'root', target: node.id, type: 'smoothstep',
      sourceHandle: 'out-right', targetHandle: 'in-left', data: { mindMap: true, isBidirectional: true },
      style: { stroke: node.data.mindMap.color, strokeWidth: 3 } }));
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  });
  await settle();
  const savedBranches = (await graph()).edges;
  const verifyBranches = async surface => {
    const routes = await geometry(surface);
    const vertical = routes.find(r => r.id === 'to-below'), shallow = routes.find(r => r.id === 'to-offset');
    for (const route of [vertical, shallow]) {
      assertRoute(route, 10);
      assert.equal(route.purpose, 'bidirectional');
    }
    assert.deepEqual([vertical.sourceHandle, vertical.targetHandle], ['out-bottom', 'in-top']);
    near(vertical.length, vertical.end.y - vertical.start.y, 'stacked branches take the straight route');
    assert.deepEqual([shallow.sourceHandle, shallow.targetHandle], ['out-right', 'in-left']);
    const [first, second] = shallow.d.match(/C[^CML]+/g).map(segment => segment.slice(1).trim().split(/[ ,]+/).map(Number));
    const [, , x1, y1, x, y] = first;
    assert.ok(Math.abs(y - y1) < 0.5 * (x - x1) && Math.abs(second[1] - y) < 0.5 * (second[0] - x),
      'the measured shallow curve cannot kink at the midpoint at full bend');
    return routes;
  };
  record('topic-full-bend', await verifyBranches(page));
  await page.screenshot({ path: `${output}/topic-full-bend.png` });
  const html = await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return window.__portExport('分支走向', nodes, edges);
  });
  const reader = await browser.newContext({ viewport: { width: 1440, height: 1040 }, offline: true });
  const offline = await reader.newPage();
  offline.on('pageerror', error => errors.push('offline: ' + error.message));
  await offline.setContent(html, { waitUntil: 'load' });
  await offline.evaluate(() => document.fonts.ready);
  record('offline-topic-full-bend', await verifyBranches(offline));
  await reader.close();
  for (const zoom of [0.4, 1]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 0, y: 0, zoom }, { duration: 0 }), zoom);
    await settle();
    await verifyBranches(page);
  }
  const lower = await page.locator('[data-mindmap-topic][data-node-id="below"]').boundingBox();
  const root = await page.locator('[data-mindmap-topic][data-node-id="root"]').boundingBox();
  await page.mouse.move(lower.x + lower.width / 2, lower.y + lower.height / 2);
  await page.mouse.down();
  await page.mouse.move(root.x - 1.8 * root.width, root.y + root.height / 2, { steps: 16 });
  await page.mouse.up();
  await settle();
  const left = (await geometry()).find(route => route.id === 'to-below');
  assert.deepEqual([left.sourceHandle, left.targetHandle], ['out-left', 'in-right']);
  assertRoute(left, 10);
  assert.deepEqual((await graph()).edges, savedBranches, 'rerouting cannot rewrite branch hierarchy, context or saved aliases');
  check('full-bend topic routes stay smooth across zoom and offline export, then reorient after a real drag');
  // A mixed cluster is a single wire on the canvas with independently
  // editable source ranges. Exercise the mounted rail and real drag pipeline.
  await page.evaluate(async () => {
    const question = '# 城市树荫\n\n路面温度下降。\n\n' + '比较相同时间的观测结果。\n\n'.repeat(70);
    const nodes = [{ id: 'report', type: 'thought', width: 480, height: 450, position: { x: 96, y: 160 },
      dragHandle: '.drag-handle', data: { stepKind: 'markdown', question, response: '', responses: [], responseIndex: -1,
        detailLevel: 'full', tokenCount: 0, attachments: [], highlightMode: 'tag',
        highlights: [{ id: 'shade', text: '城市树荫' }, { id: 'cool', text: '路面温度下降' }] } }];
    window.__canvasEditing.getState().reset();
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  });
  await settle();
  const cluster = page.locator('[data-id=report] [data-mixed-stack]').first();
  const referenceMenu = page.locator('[data-ref-menu]');
  const checklist = referenceMenu.locator('[data-ref-check]');
  const releaseCluster = async (x, y, cancel = false) => {
    const bounds = await cluster.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 16 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    if (!cancel) await page.locator('[data-drop-picker]').waitFor();
  };
  await cluster.click();
  const sourceRows = await checklist.evaluateAll(items => items.map(item => item.dataset.refCheck));
  assert.ok(sourceRows.length >= 2);
  assert.ok(sourceRows.some(id => id.includes('/chapter/')) && sourceRows.some(id => id.includes('/text/')));
  await page.keyboard.press('Escape');
  await releaseCluster(1010, 376, true);
  await settle();
  assert.equal(await referenceMenu.count(), 0);
  assert.equal((await graph()).nodes.length, 1);
  await releaseCluster(1010, 376);
  assert.deepEqual(await checklist.evaluateAll(items => items.map(item => item.dataset.refCheck)), sourceRows);
  const confirmRefs = referenceMenu.locator('[data-commit-refs]');
  assert.ok(await confirmRefs.isDisabled());
  await referenceMenu.locator('[data-check-all]').click();
  assert.equal((await graph()).edges.length, 0);
  await page.keyboard.press('Escape');
  assert.equal((await graph()).edges.length, 0);
  await releaseCluster(1010, 376);
  await referenceMenu.locator('[data-check-all]').click();
  await confirmRefs.click();
  await settle();
  const assertCluster = async () => {
    assert.equal(await page.locator('.react-flow__edge-path').count(), 1);
    assert.equal(await page.locator('[data-edge-direction]').count(), 1);
    assert.equal(await page.locator('.react-flow__node [data-highlight-branch-for]').count(), sourceRows.length);
    assert.equal(await page.locator('[data-highlight-branch-for]').filter({ hasText: 'Apply the following user request' }).count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__store.getState().edges.map(e => e.sourceHandle)), sourceRows);
  };
  await assertCluster();
  // Only the selected node renders its context trigger.
  assert.equal(await page.locator('[data-context-sources-trigger]').getAttribute('aria-label'), `引用 · ${sourceRows.length} 项`);
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  assert.equal((await graph()).edges.length, 0);
  await page.evaluate(() => window.__store.getState().redo());
  await settle();
  await assertCluster();
  await page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    window.__store.setState(JSON.parse(JSON.stringify({ nodes, edges })));
  });
  await settle();
  await assertCluster();
  check('mixed ruler choices, cancellation, a single path and arrow, independent references, undo and reload');
  const report = page.locator('.react-flow__node[data-id="report"]');
  for (const level of ['summary', 'compact', 'full']) {
    await page.evaluate(async level => {
      const { setNodeDetail } = await import('/src/lib/node-detail.ts');
      setNodeDetail('report', level);
    }, level);
    await report.locator(`[data-node-detail-level="${level}"]`).waitFor();
    await settle();
    assert.equal(await report.locator('[data-overview-ruler]').count(), 1);
    await assertCluster();
  }
  check('changing source detail preserves one line and arrow for the same mixed reference group');
  const chapterBox = page.locator('[data-highlight-branch-for]').filter({ hasText: '第 01 章' });
  await chapterBox.click();
  const branchEditor = page.locator('[data-branch-prompt-editor] textarea');
  await branchEditor.press('Control+Home');
  await page.keyboard.insertText('比较 ');
  await page.locator('[data-branch-prompt-editor] [data-editor-action="save"]').click();
  await settle();
  assert.match(await chapterBox.textContent(), /比较 城市树荫/);
  const draftNode = page.locator('.react-flow__node:not([data-id="report"])');
  const draftBounds = await draftNode.boundingBox();
  await releaseCluster(draftBounds.x + 90, draftBounds.y + 64);
  assert.equal(await referenceMenu.locator('[data-ref-check]:disabled').count(), sourceRows.length);
  assert.ok(await confirmRefs.isDisabled());
  await page.keyboard.press('Escape');
  await assertCluster();
  const groupPoint = await page.locator('.react-flow__edge-path').evaluate(path => {
    const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return [point.x, point.y];
  });
  await page.mouse.click(...groupPoint);
  await settle();
  assert.equal(await page.evaluate(() => window.__store.getState().edges.filter(edge => edge.selected).length), sourceRows.length);
  await page.keyboard.press('Delete');
  const deletion = page.getByRole('alertdialog');
  assert.match(await deletion.innerText(), /1 条连线/);
  await deletion.locator('[data-button="danger"]').click();
  await settle();
  assert.equal((await graph()).edges.length, 0);
  assert.equal((await graph()).nodes.length, 2);
  await page.evaluate(() => window.__store.getState().undo());
  await settle();
  await assertCluster();
  assert.match(await chapterBox.textContent(), /比较 城市树荫/);
  check('chapter edits survive grouped selection, removal and undo without duplicating existing inputs');
  const stackExport = await page.evaluate(async () => {
    const { nodes, edges } = window.__store.getState();
    const html = await window.__portExport('章节与高亮', nodes, edges);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return [doc.querySelectorAll('.react-flow__edge-path').length, doc.querySelectorAll('[data-edge-direction]').length];
  });
  assert.deepEqual(stackExport, [1, 1]);
  check('offline export of the active graph preserves one path and arrow per ruler stack and destination');
  assert.deepEqual(errors, []); assert.deepEqual(writes, []);
  passed = true;
} finally {
  if (!passed && page) await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  const elapsedMs = performance.now() - started;
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes, elapsedMs, cases }, null, 2));
  console.log(`Routing browser checks: ${(elapsedMs / 1000).toFixed(1)}s`);
  await browser?.close();
  await vite?.close();
}
