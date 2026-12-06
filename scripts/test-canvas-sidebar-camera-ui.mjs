import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? undefined : await createTestServer({ logLevel: 'error',
  server: { hmr: false, watch: null, open: false } });
await server?.listen();
const url = process.env.APP_URL ?? 'http://127.0.0.1:' + server.httpServer.address().port;
const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const { context, close } = await documentBrowser(url, { executablePath, viewport: { width: 1600, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/__thoughtdag_*', route => route.fulfill({ status: 404 }));
await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});

const frames = (viewer = page) => viewer.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const canvas = page.locator('.react-flow');
const dock = page.locator('[data-reader-docked]');
const details = page.locator('[data-focus-panel]');
const openReader = () => page.locator('[data-open-export-reader="material"]').click();
const closeReader = () => page.locator('[data-material-reader-close]').click();
const openDetails = () => page.locator('[data-node-details="target"]:visible').first().click();
const closeDetails = () => page.locator('[data-node-details-close]').click();
const textBounds = (id = 'target') => page.locator(`.react-flow__node[data-id="${id}"] [data-node-name]`).evaluate(element => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().toJSON();
});
const position = (x, zoom) => page.evaluate(({ x, zoom }) => window.__rf.setViewport({ x, y: 275.5, zoom }), { x, zoom });
const viewport = () => page.evaluate(() => window.__rf.getViewport());
const geometry = () => page.evaluate(() => window.__store.getState().nodes.map(({ id, position }) => [id, position]));
const near = (actual, expected, label, tolerance = 2) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} vs ${expected}`);

async function drag(selector, dx) {
  const box = await page.locator(selector).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 12 });
  await page.mouse.up();
  await frames();
}

// Sample actual rendered nodes through opens, intermediate drag frames and closes.
// Compare every frame with the original positions, including the final round trip.
async function stationary(label, action, viewer = page) {
  await frames(viewer);
  await viewer.evaluate(() => {
    const nodes = ['target', 'witness'].map(id => document.querySelector(`.react-flow__node[data-id="${id}"]`));
    const origins = nodes.map(node => node.getBoundingClientRect());
    const world = document.querySelector('.react-flow__viewport');
    const scale = () => new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
    const zoom = scale();
    let max = 0, peak;
    function sample() {
      if (scale() !== zoom) throw new Error('Panel operation changed the zoom');
      nodes.forEach((node, i) => {
        const rect = node.getBoundingClientRect();
        const dx = rect.x - origins[i].x, dy = rect.y - origins[i].y;
        const distance = Math.hypot(dx, dy);
        if (distance > max) {
          max = distance;
          peak = { id: node.dataset.id, dx, dy, transform: getComputedStyle(world).transform,
            canvas: document.querySelector('.react-flow').getBoundingClientRect().toJSON(),
            focus: document.activeElement.outerHTML.slice(0, 160) };
        }
      });
      return { max, peak };
    }
    let frame;
    const tick = () => { sample(); frame = requestAnimationFrame(tick); };
    tick();
    window.finishCameraSample = () => { cancelAnimationFrame(frame); return sample(); };
  });
  await action();
  await frames(viewer);
  const { max, peak } = await viewer.evaluate(() => window.finishCameraSample());
  near(max, 0, label + ' ' + JSON.stringify(peak));
  return max;
}

try {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    const cite = id => `<mark class="cite-chip" data-node-cite="${id}">${id}</mark>`;
    const base = (id, x, y, width, data) => ({
      id, type: 'thought', position: { x, y }, width, style: { width }, dragHandle: '.drag-handle',
      data: { question: id, response: 'Answer', responses: [data.response ?? 'Answer'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [],
        includedAttachmentIds: [], ...data },
    });
    window.__store.setState({ nodes: [base('target', 0, 0, 440, { displayName: 'Title', detailLevel: 'summary', response: cite('distant') }),
      base('witness', 0, 180, 920, { detailLevel: 'full' }),
      base('distant', 5200, 0, 440, { displayName: 'Distant', detailLevel: 'summary', response: cite('target') }),
      base('material', -160, -100, 400, { stepKind: 'markdown', detailLevel: 'full' })], edges: [] });
    window.__store.getState().setSelectedNodeId('witness');
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setReaderMode('dock');
  });
  // The fixture creates nodes through the store, which initiates the normal new-node flight.
  await page.waitForTimeout(700);
  const originalGeometry = await geometry();

  for (const zoom of [.5, 1, 2]) {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.evaluate(() => {
      window.__ui.getState().setReaderWidth(560);
      window.__ui.getState().setPanelWidth(520);
    });
    await position(620.25, zoom);
    const offsets = [];
    offsets.push(await stationary('Left reader at ' + zoom, async () => {
      await openReader();
      const before = await dock.boundingBox();
      await drag('[data-reader-resize]', 67);
      near((await dock.boundingBox()).width - before.width, 67, 'Left drag follows the pointer');
      await closeReader();
    }));
    await page.evaluate(() => window.__store.getState().setSelectedNodeId('witness'));
    const closeProperties = page.locator('[data-selection-properties-close]');
    if (await closeProperties.isVisible()) await closeProperties.click();
    offsets.push(await stationary('Right details at ' + zoom, async () => {
      await openDetails();
      assert.equal(await details.getAttribute('data-focus-node-id'), 'target');
      assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'witness');
      const before = await details.boundingBox();
      await drag('[data-panel-resize]', -71);
      near((await details.boundingBox()).width - before.width, 71, 'Right drag follows the pointer');
      // A deferred recenter would still move the camera after the panel had settled.
      await page.waitForTimeout(420);
      await closeDetails();
    }));
    await page.evaluate(() => window.__ui.getState().setPanelWidth(520));

    // The short title fits even when the rest of the card extends under the panel.
    // Move only its last 37.5 screen pixels across the new right edge.
    await openDetails();
    const edge = (await details.boundingBox()).x;
    await closeDetails();
    await frames();
    await position((await viewport()).x + edge + 37.5 - (await textBounds()).right, zoom);
    await frames();
    const clipped = await textBounds();
    // Request details independently of the selection, including when the button is off screen.
    await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'target'));
    await details.waitFor();
    await frames();
    const revealed = await textBounds();
    near(revealed.right, edge, 'Just the clipped title becomes visible');
    near(revealed.y, clipped.y, 'Horizontal occlusion preserves y');
    await closeDetails();
    await frames();
    near((await textBounds()).x, revealed.x, 'Close preserves the revealed position');
    assert.equal(await page.locator('.react-flow__node[data-id="distant"]').count(), 0);
    await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'target'));
    await details.waitFor();
    await details.locator('[data-node-cite="distant"]').click();
    await page.waitForFunction(() => document.querySelector('.react-flow__node[data-id="distant"] [data-node-name]'));
    await frames();
    near((await textBounds('distant')).right, edge, 'Culled title revealed at the nearest edge');
    await details.locator('[data-node-cite="target"]').click();
    await page.waitForFunction(() => document.querySelector('.react-flow__node[data-id="target"] [data-node-name]'));
    await frames();
    near((await textBounds()).left, 0, 'Returning from the other side reveals only the title');
    await closeDetails();

    await position(620.25, zoom);
    await frames();
    const identity = page.locator('.react-flow__node[data-id="witness"] .node-header-author');
    const full = await identity.boundingBox();
    await position(620.25 + edge + 23 - (full.x + full.width), zoom);
    await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'witness'));
    await details.waitFor();
    await frames();
    const fullRevealed = await identity.boundingBox();
    near(fullRevealed.x + fullRevealed.width, edge, 'Full card header moves just into view');
    near(fullRevealed.y, full.y, 'Full card keeps its vertical position');
    await closeDetails();

    await page.setViewportSize({ width: 960, height: 900 });
    await position(424.25, zoom);
    await page.evaluate(() => {
      window.__ui.getState().setReaderWidth(560);
      window.__ui.getState().setReaderNodeId('material');
      window.__ui.getState().setPanelOpen(true, 'target');
    });
    await dock.waitFor();
    offsets.push(await stationary('Equal center widths at ' + zoom, async () => {
      const before = await canvas.boundingBox();
      await drag('[data-panel-resize]', -24);
      const after = await canvas.boundingBox();
      near(after.width, before.width, 'Center column stays at its minimum width', .1);
      near(before.x - after.x, 24, 'Both dividers move');
      await closeDetails();
      await closeReader();
    }));
    await page.evaluate(() => window.__ui.getState().setPanelWidth(520));
    await page.setViewportSize({ width: 900, height: 900 });
    await position(414.25, zoom);
    await page.evaluate(() => window.__ui.getState().setReaderWidth(480));
    // Both the expanded column and the strip leave the leading points of both nodes visible.
    offsets.push(await stationary('Reader folds and reopens at ' + zoom, async () => {
      for (let i = 0; i < 6; i++) {
        await page.evaluate(() => window.__ui.getState().setReaderNodeId('material'));
        await dock.waitFor();
        await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'target'));
        await page.locator('[data-reader-strip]').waitFor();
        await closeDetails();
        await dock.waitFor();
        await closeReader();
      }
    }));
    near((await viewport()).x, 414.25, 'Round trip camera', .01);
    assert.equal((await viewport()).zoom, zoom);
    assert.deepEqual(await geometry(), originalGeometry);
    console.log(`${zoom * 100}% | max stationary displacement ${Math.max(...offsets).toFixed(3)} CSS px | title correction ${(revealed.x - clipped.x).toFixed(3)} CSS px`);
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await position(620.25, 1);
  await frames();
  const html = await page.evaluate(async () => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    return buildCanvasHtml('Reading columns', window.__store.getState().nodes, []);
  });
  const offline = await context.newPage();
  offline.on('pageerror', error => errors.push(error.message));
  await offline.setContent(html);
  await stationary('Exported reading columns', async () => {
    await offline.locator('[data-open-export-reader="material"]').click();
    await offline.locator('[data-reader-docked]').waitFor();
    await offline.locator('[data-node-details="target"]').click();
    await offline.locator('[data-focus-panel]').waitFor();
    await offline.locator('[data-node-details-close]').click();
    await offline.locator('[data-material-reader-close]').click();
  }, offline);
  console.log('PASS exported reading columns');
  assert.deepEqual(errors, []);
} finally {
  try { await close(); } finally { await server?.close(); }
}
