import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

await withInteractionApp(async (page, settle) => {
  const tick = id => page.locator('[data-timeline-dot="' + id + '"]');
  const geometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position, width, height, data }) =>
    ({ id, position, width, height, collapsed: data.isCollapsed, lock: data.detailLevel })));
  await page.evaluate(() => {
    const nodes = [
      ['wide', -750, 85, 1080, 570], ['slim', -650, 860, 270, 255],
      ['tall', 635, 300, 1100, 1860], ['large', 3450, 540, 2600, 1900],
      ['folded', -2300, 2100, 600, 750], ['automatic', 2800, 2700, 480],
      ['locked', 6300, 720, 850, 850],
    ].map(([id, x, y, width, height], i) => {
      // Keep saved heights below natural content limits so navigation is independent of legacy height repair.
      const response = id === 'wide' ? '<mark class="cite-chip" data-node-cite="slim">来源</mark>\n\n第一段' + '\n\n水位变化。'.repeat(20)
        : '雨后河水涨到了台阶边。\n\n'.repeat(id === 'automatic' ? 4 : 75);
      return { id, type: 'thought', width, height, position: { x, y }, data: {
        question: '观察记录 ' + id, response, responses: [response], responseIndex: 0,
        displayName: id, displaySummary: '河畔的台阶', isCollapsed: id === 'folded',
        detailLevel: id === 'locked' ? 'summary' : undefined,
        highlights: [], highlightMode: 'off', tokenCount: 0, attachments: [],
        createdAt: '2026-12-0' + (i + 1) + 'T12:00:00Z',
      } };
    });
    window.__ui.getState().setCanvasDetail('auto');
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForFunction(() => window.__rf.getNodes().length === 7 && window.__rf.getNodes().every(n => n.measured?.height > 0));
  await waitForInitialCamera(page);
  const original = await geometry();
  const reset = async () => {
    await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 62, zoom: .4 }, { duration: 0 }));
    await tick('wide').waitFor();
    await waitForInitialCamera(page);
    await settle();
  };
  const check = async (id, zoom, detail = 'full') => {
    await waitForInitialCamera(page);
    const bounds = await page.evaluate(id => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect();
      const canvas = box('.react-flow');
      const node = document.querySelector('.react-flow__node[data-id="' + id + '"]');
      const r = node.getBoundingClientRect();
      return { id: window.__store.getState().selectedNodeId, zoom: window.__rf.getZoom(),
        detail: node.querySelector('[data-node-detail-level]').dataset.nodeDetailLevel,
        dx: r.left + r.width / 2 - canvas.left - canvas.width / 2,
        dy: r.top + r.height / 2 - canvas.top - canvas.height / 2,
        left: r.left - box('[data-content-palette]').right, top: r.top - box('[data-canvas-header]').bottom };
    }, id);
    const message = id + ' ' + JSON.stringify(bounds);
    assert.equal(bounds.id, id);
    assert.equal(bounds.zoom, zoom, message);
    assert.equal(bounds.detail, detail, message);
    if (id === 'large' && zoom === 1) assert.ok(bounds.left >= 0 && bounds.left <= 20, message);
    else assert.ok(Math.abs(bounds.dx) <= 1, message);
    if (['tall', 'large'].includes(id) && zoom === 1) assert.ok(bounds.top >= 0 && bounds.top <= 20, message);
    else assert.ok(Math.abs(bounds.dy) <= 1, message);
  };

  await reset();
  const opacity = id => tick(id).locator('span').first().evaluate(el => Number(el.style.opacity));
  assert.equal(await opacity('wide'), 1, 'The right edge of a wide card still intersects the canvas');
  assert.equal(await opacity('slim'), .45, 'A narrower card further right has left the canvas');
  await tick('slim').focus();
  await page.keyboard.press('Enter');
  await check('slim', .4, 'summary');
  assert.equal(await opacity('slim'), 1);
  for (const id of ['wide', 'slim', 'tall', 'large', 'folded', 'automatic', 'locked']) {
    await tick(id).click();
    await check(id, .4, 'summary');
    await tick(id).dblclick();
    await check(id, 1, ['folded', 'locked'].includes(id) ? 'summary' : 'full');
    assert.equal(await page.locator('[data-timeline-bar]').count(), 0);
    if (id === 'wide') {
      await page.locator('.react-flow__node[data-id="wide"] [data-node-cite="slim"]').click();
      await check('slim', 1);
    }
    await reset();
  }
  console.log('PASS timeline intersection, keyboard and pointer jumps, fixed, folded, locked, auto and oversized cards, in-card citations');

  await page.locator('[data-timeline-overview-btn]').click();
  const dialog = page.locator('[data-timeline-overview-dialog]');
  const locate = dialog.locator('[data-entry="wide"] button');
  await locate.waitFor();
  await page.mouse.move(2, 2);
  for (let i = 0; i < 12 && !await locate.evaluate(b => b === document.activeElement); i++) await page.keyboard.press('Tab');
  assert.ok(await locate.evaluate(b => {
    const r = b.getBoundingClientRect();
    return b.matches(':focus-visible') && getComputedStyle(b).opacity === '1'
      && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), 'Locate is visible and reachable without a pointer over the entry');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await check('wide', 1);
  await page.locator('[data-search-entry]').click();
  await page.locator('[data-search-input]').fill('观察记录 slim');
  await page.locator('[data-search-result="slim"] button').click();
  await check('slim', 1);
  await page.keyboard.press('Escape');
  await reset();
  // A delayed correction for an auto-height card must yield to a newer pan.
  await tick('automatic').dblclick();
  await page.waitForFunction(() => window.__rf.getZoom() === 1);
  const pan = { x: 155, y: 244, zoom: 1 };
  await page.evaluate(view => window.__rf.setViewport(view), pan);
  await waitForInitialCamera(page);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), pan);
  assert.deepEqual(await geometry(), original, 'Navigation must not rewrite dimensions, locks or positions');
  console.log('PASS overview focus and hit, search, superseding pan and unchanged graph geometry');

  // The same column contains the creation palette, the timeline and zoom
  // tools. Test their actual hit areas before and after a short viewport.
  const initial = page.viewportSize();
  const showAll = page.locator('[data-timeline-overview-btn]');
  const nav = page.locator('[data-timeline-bar]');
  const entry = page.locator('[data-continue-pill]');
  const verifyChrome = async (width, height) => {
    await page.setViewportSize({ width, height });
    await settle();
    const result = await page.evaluate(() => {
      const layers = ['[data-canvas-header]', '[data-content-palette]', '[data-timeline-bar]', '.react-flow__controls',
        '[data-continue-pill]', '.react-flow__minimap'];
      const errors = [];
      for (const [index, name] of layers.entries()) {
        const layer = document.querySelector(name), rect = layer.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.top < -1 || rect.left < -1 ||
          rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) errors.push(name + ' beyond viewport');
        for (const other of layers.slice(index + 1)) {
          const b = document.querySelector(other).getBoundingClientRect();
          if (Math.min(rect.right, b.right) > Math.max(rect.left, b.left) + 1 &&
            Math.min(rect.bottom, b.bottom) > Math.max(rect.top, b.top) + 1) errors.push(name + ' and ' + other);
        }
        if (index === 0) continue;
        const targets = layer.matches('button, .react-flow__minimap') ? [layer] : layer.querySelectorAll(':scope > button');
        for (const target of targets) {
          const b = target.getBoundingClientRect();
          // Off-screen rows are traversed one by one in test-canvas-creation-ui.
          if (b.top < rect.top - 1 || b.bottom > rect.bottom + 1) {
            if (layer.scrollHeight <= layer.clientHeight) errors.push(name + ' clipped button');
            continue;
          }
          const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          if (!target.contains(hit)) errors.push(name + ' hit belongs to ' + hit?.tagName);
        }
      }
      const ticks = document.querySelector('[data-timeline-entries]');
      const first = ticks.querySelector('[data-timeline-dot]');
      if (ticks.clientHeight && ticks.clientHeight < first.offsetHeight) errors.push('Partially usable list');
      if (!ticks.clientHeight && ticks.getClientRects().length) errors.push('Zero-height tab stops');
      return errors;
    });
    assert.deepEqual(result, [], width + ' × ' + height);
  };
  // The selection inspector intentionally overlays canvas tools in a narrow pane.
  // Close the inspector explicitly, leaving the selection and all tools in place.
  await page.locator('[data-selection-properties-close]').click();
  await page.locator('[data-selection-properties]').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'automatic');
  await reset();
  await tick('locked').focus();
  await verifyChrome(970, 600);
  assert.ok(await tick('locked').evaluate(el => {
    const b = el.getBoundingClientRect(), list = el.closest('[data-timeline-entries]').getBoundingClientRect();
    return document.activeElement === el && b.top >= list.top - 1 && b.bottom <= list.bottom + 1;
  }), 'Keep the last focused row visible when the rail becomes shorter');
  await verifyChrome(320, 344);
  assert.ok(await nav.evaluate(el => el.hasAttribute('data-compact')));
  assert.equal(await showAll.evaluate(el => document.activeElement === el), true);
  assert.equal(await entry.getAttribute('aria-label'), '继续上次思路');
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  for (const [w, h] of [[970, 600], [820, 490], [820, 430], [730, 374], [390, 520], [390, 288],
    [300, 325], [240, 300], [1360, 238]]) {
    await verifyChrome(w, h);
    await page.locator('.react-flow__minimap').hover();
    await verifyChrome(w, h);
    await page.mouse.move(1, 1);
  }
  // Browser zoom and graph zoom are independent. Keep the map tier and
  // repeat the collision checks with both groups having to scroll.
  const magnify = percent => page.evaluate(async p => {
    localStorage.setItem('thoughtdag.appZoom', String(p));
    (await window.__importLive('/src/lib/app-zoom.ts')).initAppZoom();
    window.dispatchEvent(new Event('resize'));
    await window.__rf.setViewport({ x: 80, y: 62, zoom: .4 * p / 100 }, { duration: 0 });
  }, percent);
  for (const [width, height, percent] of [[320, 380, 200], [390, 520, 200], [480, 340, 175], [285, 335, 125]]) {
    await magnify(percent);
    await verifyChrome(width, height);
  }
  await magnify(100);
  await verifyChrome(initial.width, initial.height);
  assert.ok(!await nav.evaluate(el => el.hasAttribute('data-compact')));
  await tick('wide').waitFor();
  console.log('PASS reachable navigation after shrink, minimap hover, keyboard overview and regrowth');

  // Creating a node queues a writing-position adjustment. A newer camera
  // command wins even if the node is still present when that timer fires.
  const override = { x: 45, y: 45, zoom: .78 };
  await page.evaluate(async view => {
    const state = window.__store.getState();
    const added = { ...state.nodes[1], id: 'appended', position: { x: 1500, y: 920 } };
    window.__store.setState({ nodes: [...state.nodes, added] });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await window.__rf.setViewport(view, { duration: 0 });
  }, override);
  await waitForInitialCamera(page);
  assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), override, 'User zoom after insertion wins');
  console.log('PASS no delayed writing jump after changing zoom');
}, undefined, { reducedMotion: 'no-preference' });
