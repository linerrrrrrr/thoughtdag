import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';

// Sample the composited edge. Computed borders and section boxes still look
// correct when a positioned child paints over the inner part of the rail.
const dpr = 2;
const output = 'local-tests/start-node-outline';
const near = (pixel, color) => pixel.every((c, i) => Math.abs(c - color[i]) <= 6);

await withInteractionApp(async (page, settle) => {
  const card = page.locator('.react-flow__node[data-id="turn"] > [data-node-detail-level]');
  await page.evaluate(() => {
    const response = 'Walk along the river, cross the old bridge and return through the market.';
    const nodes = ['source', 'turn'].map(id => ({
      id, type: 'thought', dragHandle: '.drag-handle', width: 720, height: 430,
      position: { x: id === 'source' ? -1200 : 0, y: 0 },
      data: { question: '老城区只有半天，怎么安排步行路线？', response, responses: [response], responseIndex: 0,
        displayName: 'The old city', displaySummary: response, detailLevel: 'full',
        isCollapsed: false, isLoading: false, isEditing: false, isEditingResponse: false,
        highlights: [], highlightMode: 'tag', attachments: [], roleMode: 'inherit' },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await card.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await waitForInitialCamera(page);

  async function show(layout, detail, zoom) {
    await page.mouse.move(1600, 980);
    await page.evaluate(async ({ layout, detail, zoom }) => {
      const prefs = await window.__importLive('/src/lib/connection-layout-preferences.ts');
      prefs.useConnectionLayoutPreferences.getState().setSettings(layout === 'auto'
        ? { enabled: false } : { enabled: true, layout });
      window.__store.setState(s => ({ nodes: s.nodes.map(n => ({ ...n, data: { ...n.data, detailLevel: detail } })) }));
      await window.__rf.setViewport({ x: 120, y: 100, zoom }, { duration: 0 });
    }, { layout, detail, zoom });
    await page.waitForFunction(({ layout, detail, zoom }) => {
      const node = document.querySelector('.react-flow__node[data-id="turn"] > [data-node-detail-level]');
      const flow = document.querySelector('.react-flow');
      return (node?.dataset.connectionLayout ?? 'auto') === layout && node?.dataset.nodeDetailLevel === detail &&
        !flow.hasAttribute('data-reading-zoom-pending') && Math.abs(+flow.style.getPropertyValue('--tdag-zoom') - zoom) < .001;
    }, { layout, detail, zoom });
    await settle();
  }

  const failures = [];
  async function inspect(label, { start = true, selected = false } = {}) {
    await settle();
    const sample = await card.evaluate(root => {
      const edge = root.dataset.connectionLayout === 'dock'
        ? root.querySelector(':scope > :is(.conversation-node-content, [data-glyph-node])') : root;
      const { x, y, height } = edge.getBoundingClientRect();
      const zoom = window.__rf.getZoom();
      const radius = Math.ceil(parseFloat(getComputedStyle(edge).borderTopLeftRadius) * edge.getBoundingClientRect().width / edge.offsetWidth);
      const ports = [...root.querySelectorAll('[data-connection-side="left"]')].map(port => port.getBoundingClientRect())
        .filter(r => r.left <= x + 2 && r.right >= x).map(r => [r.top, r.bottom]);
      const rgb = role => {
        const context = document.createElement('canvas').getContext('2d');
        context.fillStyle = getComputedStyle(root).getPropertyValue('--color-' + role);
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const overview = root.hasAttribute('data-node-overview-surface');
      const name = overview && root.querySelector('.node-summary-heading, .node-overview').getBoundingClientRect();
      const body = root.querySelector('.node-summary-body')?.getBoundingClientRect();
      return { x, y, height, radius, zoom, ports, accent: rgb('accent'), head: rgb('reading-head'), meta: rgb('reading-meta'), card: rgb('card'),
        bodyY: body && body.y + 3,
        name: name && { x: name.x + name.width / 2, y: name.y + 3 } };
    });
    const { x, y, height, radius, zoom, ports, accent, name, meta } = sample;
    const clip = { x: Math.floor(x) - 1, y: Math.floor(y), width: name ? Math.ceil(name.x - x) + 5 : radius + 8,
      height: Math.ceil(height) + 1 };
    const bytes = await page.screenshot({ clip, animations: 'disabled' });
    const image = pngPixels(bytes);
    assert.equal(image.height, clip.height * dpr, label + ' must fit in the viewport');
    // At 2x DPR even a half-scale working card has three solid pixels.
    // Overview compensation keeps 2 units at the fixture's 0.75 UI density.
    // Ignore fractional coverage at either end, but check every row at the joins.
    const left = Math.ceil((x - clip.x) * dpr - .01);
    const width = (name ? 1.5 : 3 * zoom) * dpr;
    const min = Math.floor((x - clip.x) * dpr + width + .01) - left;
    let checked = 0;
    try {
      for (let row = 0; row < image.height; row++) {
        const cy = clip.y + row / dpr;
        if (cy < y + radius + 1 || cy >= y + height - radius - 1 ||
            ports.some(([top, bottom]) => cy >= top - 1 && cy < bottom + 1)) continue;
        let ink = 0;
        while (ink < width + 2 && near(image.color(left + ink, row), accent)) ink++;
        assert.ok(start ? ink >= min && ink <= Math.ceil(width) : ink === 0,
          `${label} at y=${cy}: expected ${start ? min + '–' + Math.ceil(width) : 0} accent pixels, saw ${ink}`);
        checked++;
      }
      assert.ok(checked > 8, label + ' needs a visible straight edge');
      if (selected) {
        // The old transparent border left a card-colored strip between the
        // outline and the header, even when the rail itself was continuous.
        for (let row = 0; row < 3 * dpr; row++) {
          assert.ok(near(image.color(left + (radius + 4) * dpr, row), sample.head),
            `${label} header gap at row ${row}`);
        }
      }
      if (start && !name && (zoom === 1 || zoom === 2)) {
        // The outer arc meets the selection outline. The inner arc is an
        // ellipse inset by the rail horizontally, tapering to zero vertically.
        const r = radius * dpr;
        for (const bottom of [false, true]) {
          const edge = Math.round((y - clip.y + (bottom ? height : 0)) * dpr);
          for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) {
            const dx = r - i - .5, dy = r - j - .5;
            const inner = Math.hypot(dx * r / (r - width), dy) - r;
            // Allow one physical pixel of antialiasing at the inner edge.
            if (Math.abs(inner) <= 1 || Math.hypot(dx, dy) > r + (selected ? .5 : -1)) continue;
            const ink = near(image.color(left + i, bottom ? edge - j - 1 : edge + j), accent);
            assert.equal(ink, inner > 0, `${label} ${bottom ? 'bottom' : 'top'} corner at ${i},${j}`);
          }
        }
      }
      if (name) assert.ok(near(image.color(Math.round((name.x - clip.x) * dpr), Math.round((name.y - clip.y) * dpr)), meta),
        label + ' must paint the name on reading-meta');
      if (sample.bodyY) assert.ok(near(image.color(Math.round((name.x - clip.x) * dpr), Math.round((sample.bodyY - clip.y) * dpr)), sample.card),
        label + ' must paint summary content on the reading surface');
    } catch (error) {
      await mkdir(output, { recursive: true });
      await writeFile(`${output}/${label}.png`, bytes);
      failures.push(error.message);
    }
  }

  async function inspectRightEdge(label) {
    const box = await card.boundingBox();
    const header = await card.locator('.thought-node-header').boundingBox();
    const meta = await card.locator('.node-metadata, .node-summary-heading, .todo-bar').first().boundingBox();
    const clip = { x: box.x + box.width - 5, y: box.y, width: 6, height: Math.ceil(meta.y + 10 - box.y) };
    const image = pngPixels(await page.screenshot({ clip, animations: 'disabled' }));
    // The sidebar's output port sits near the bottom of the header.
    for (const y of [header.y + header.height / 2, meta.y + 8]) {
      const row = Math.round((y - clip.y) * dpr);
      const fill = image.color(0, row);
      for (let col = 1; col < 5 * dpr; col++) {
        assert.ok(near(image.color(col, row), fill), `${label} right gap at ${col},${row}`);
      }
    }
  }

  for (const [theme, lang] of [['light', 'zh'], ['dark', 'en']]) {
    await page.evaluate(async ({ theme, lang }) => {
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
    }, { theme, lang });
    for (const zoom of [.5, .67, .75, 1.5, 2, 1]) {
      await show('auto', 'full', zoom);
      await card.locator('[data-highlight-disclosure][aria-expanded="false"]').waitFor();
      await inspect(`${theme}-full-${zoom}`);
      if (zoom === 2 || zoom === 1) {
        await page.evaluate(() => window.__store.getState().setSelectedNodeId('turn'));
        await card.and(page.locator('.node-selected')).waitFor();
        await inspect(`${theme}-selected-${zoom}`, { selected: true });
        if (zoom === 1) await inspectRightEdge(theme + '-full');
        await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
      }
    }
    const click = async selector => {
      await card.locator(selector).click();
      await page.mouse.move(1600, 980);
      await settle();
    };
    await click('[data-highlight-disclosure]');
    await card.locator('[data-highlight-list]').waitFor();
    await inspect(theme + '-expanded');
    await click('[data-node-metadata-toggle]');
    await card.locator('[data-node-metadata-editor]').waitFor();
    await inspect(theme + '-editing');
    await click('[data-node-metadata-cancel]');
    await click('[data-highlight-disclosure]');
    await card.locator('.thought-node-header').click();
    await card.locator('[data-connection-role="source"][data-connection-side="left"]').hover({ trial: true });
    await card.locator('[data-resize-edge="left"]').hover({ trial: true });
    await page.mouse.click(1250, 830);
    for (const layout of ['auto', 'top', 'sidebar', 'dock']) {
      for (const [detail, zoom] of [['full', 1], ['summary', .5], ['compact', .25]]) {
        if (layout === 'auto' && detail === 'full') continue;
        await show(layout, detail, zoom);
        await inspect([theme, layout, detail].join('-'));
        if (layout !== 'dock' && detail === 'summary') {
          await page.evaluate(() => window.__store.getState().setSelectedNodeId('turn'));
          await settle();
          await inspectRightEdge(`${theme}-${layout}-summary`);
          await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
        }
      }
    }
  }

  await show('dock', 'full', 1);
  const geometry = () => card.evaluate(root =>
    [...root.querySelectorAll('[data-thought-body], [data-conversation-answer], [data-connection-side]')]
      .map(el => el.getBoundingClientRect().toJSON()));
  const before = await geometry();
  await page.evaluate(() => window.__store.getState().setEdges([{ id: 'edge', source: 'source', target: 'turn', data: {} }]));
  await card.locator('[data-thought-body]').waitFor();
  await inspect('continuation', { start: false });
  assert.deepEqual(await geometry(), before, 'adding a continuation must preserve the reading area and ports');
  await show('auto', 'full', 1);
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('turn'));
  await inspect('selected-continuation', { start: false, selected: true });
  await inspectRightEdge('selected-continuation');
  await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
  await show('dock', 'full', 1);
  await page.evaluate(() => window.__store.getState().updateSelectedEdges(['edge'], { relation: 'reference' }));
  await inspect('reference');
  assert.deepEqual(await geometry(), before, 'a reference restores the rail without moving content');
  await page.evaluate(() => window.__store.getState().undo());
  await inspect('undo', { start: false });
  for (const [detail, zoom] of [['summary', .5], ['compact', .25]]) {
    await show('dock', detail, zoom);
    await inspect('continuation-' + detail, { start: false });
  }
  await show('auto', 'full', 1);
  await page.evaluate(() => window.__store.setState(s => ({
    edges: [], nodes: s.nodes.map(n => n.id === 'turn' ? { ...n, data: { ...n.data, stepKind: 'todo' } } : n),
  })));
  await card.locator('.todo-body').waitFor();
  const controls = () => card.evaluate(root => [...root.querySelectorAll('.todo-disclose, [data-connection-side]')]
    .map(el => el.getBoundingClientRect().toJSON()));
  const idle = await controls();
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('turn'));
  await inspect('selected-todo', { selected: true });
  await inspectRightEdge('selected-todo');
  assert.deepEqual(await controls(), idle, 'selection must preserve task controls and ports');
  assert.deepEqual(failures, [], 'Inspect failed edge strips in ' + output);
  console.log('PASS start rails, selected corners, section joins, detached overview fills and unchanged geometry after rewiring');
}, undefined, { deviceScaleFactor: dpr });
