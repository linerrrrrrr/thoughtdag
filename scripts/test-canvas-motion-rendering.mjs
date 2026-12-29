// Exercise real pointer gestures and inspect the frames painted before release.
// This complements perf:canvas; its historic timing scenario stays comparable.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';
import { assertCanvasPaint, canvasPaintFloor, canvasPaintSample, canvasToolbarInkMask, recordCanvasFrames } from './fixtures/canvas-motion-paint.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: {
  headed: { type: 'boolean', default: false }, dpr: { type: 'string', default: '1' },
  'app-zoom': { type: 'string', default: '100' }, project: { type: 'string' }, output: { type: 'string' },
} });
const projectRoot = resolve(values.project ?? root);
const deviceScaleFactor = Number(values.dpr), appZoom = Number(values['app-zoom']);
assert.ok([1, 2].includes(deviceScaleFactor), 'Use --dpr 1 or --dpr 2');
assert.ok([80, 100, 125].includes(appZoom), 'Use --app-zoom 80, 100 or 125');
const viewport = { width: 1680, height: 1000 };
const output = resolve(values.output ?? 'local-tests/canvas-motion-rendering/' + new Date().toISOString().replaceAll(':', '-'));
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
await mkdir(output, { recursive: true });

async function installGraph(page) {
  await page.evaluate(() => {
    const nodes = [], edges = [];
    for (let row = 0; row < 6; row++) {
      for (let column = 0; column < 12; column++) {
        const id = `motion-${row}-${column}`;
        const question = `What does observation ${row + 1}.${column + 1} show?`;
        const response = 'The text and card remain readable while the camera moves.\n\n'
          + '- Preserve the visible observation.\n- Compare this result with the next card.\n\n'
          + '**A continuous view keeps the same underlying content.**\n\n'
          + 'Additional evidence stays available in the same scrollable answer.\n\n'.repeat(5);
        nodes.push({ id, type: 'thought', dragHandle: '.drag-handle',
          position: { x: (column - 3) * 600, y: (row - 2) * 460 }, width: 520, height: 380,
          data: { question, response, responses: [response], responseIndex: 0,
            displayName: `Observation ${row + 1}.${column + 1}`, summaries: ['The observation stays readable throughout the gesture.'],
            isLoading: false, isCollapsed: false, isEditing: false, isEditingResponse: false,
            tokenCount: 50, highlights: [], highlightMode: 'off', attachments: [],
            excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit' } });
        if (column) edges.push({ id: `wire-${id}`, source: `motion-${row}-${column - 1}`, target: id,
          type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top' });
      }
    }
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('auto');
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges }], historyIndex: 0 });
  });
  // Newly inserted graphs schedule their own arrival animation.
  await page.waitForTimeout(650);
  await waitForInitialCamera(page);
}

async function sceneSnapshot(page) {
  return page.evaluate(() => {
    const state = window.__store.getState();
    return { nodes: state.nodes.map(({ id, position, width, height, data }) => ({ id, position, width, height,
      question: data.question, response: data.response, responses: data.responses, detailLevel: data.detailLevel })),
      edges: state.edges.map(({ id, source, target }) => ({ id, source, target })), historyIndex: state.historyIndex,
      historyLength: state.history.length, drafts: window.__ui.getState().drafts };
  });
}

async function paintGeometry(page, tier) {
  return page.evaluate(({ viewport, tier }) => {
    const rect = element => {
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x + 2, y: bounds.y + 2, width: bounds.width - 4, height: bounds.height - 4 };
    };
    const toolbar = [...document.querySelectorAll('[data-top-toolbar]')].find(element => element.getBoundingClientRect().width > 0);
    const minimap = document.querySelector('.react-flow__minimap');
    if (!toolbar || !minimap) throw Error('The fixture must expose both fixed canvas tools');
    // Exclude fixed tools and the bottom dock from the graph pixel sample.
    const regions = { content: { x: 110, y: 120, width: viewport.width - 380, height: viewport.height - 300 },
      toolbar: rect(toolbar), minimap: rect(minimap) };
    const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
    const color = property => {
      const probe = document.createElement('span');
      probe.style.color = `var(${property})`; document.body.append(probe);
      const result = rgb(getComputedStyle(probe).color);
      probe.remove(); return result;
    };
    const minimapColors = [...new Set([...minimap.querySelectorAll('.react-flow__minimap-node')]
      .map(node => getComputedStyle(node).fill))].map(rgb);
    // Compact cards only show the name. Both summaries and full cards have a reading body.
    const surfaces = { toolbar: color('--color-panel-head'), minimap: color('--color-card'),
      content: color(tier === 'glyph' ? '--color-reading-meta' : '--color-card') };
    return { viewport, regions, colors: { ink: color('--color-ink'), muted: color('--color-ink-muted'), faint: color('--color-ink-faint'),
      surfaces, background: color('--color-surface'), accent: color('--color-accent'), minimap: minimapColors } };
  }, { viewport, tier });
}

async function dragCanvas(page, button) {
  const start = await page.evaluate(() => {
    for (let y = innerHeight - 190; y > 180; y -= 25) {
      for (let x = innerWidth / 3; x < innerWidth - 350; x += 15) {
        if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return { x, y };
      }
    }
    throw Error('The fixture needs an exposed canvas pane for trusted pointer input');
  });
  await page.mouse.move(start.x, start.y);
  await page.evaluate(() => {
    const flow = document.querySelector('.react-flow');
    const camera = flow.querySelector('.react-flow__viewport');
    const probe = window.__motionPaint = { samples: [], trustedMoves: 0, lastCamera: '', frame: 0 };
    const onMove = event => { if (event.isTrusted && event.buttons) probe.trustedMoves++; };
    const tick = time => {
      const transform = camera.style.transform;
      if (transform !== probe.lastCamera) {
        probe.lastCamera = transform;
        probe.samples.push({ time, viewport: window.__rf.getViewport(), transform, tier: flow.dataset.zoomTier,
          mountedNodes: flow.querySelectorAll('.react-flow__node').length,
          mountedEdges: flow.querySelectorAll('.react-flow__edge').length,
          headerMounted: !!document.querySelector('[data-canvas-header]'),
          minimapMounted: !!document.querySelector('.react-flow__minimap') });
      }
      probe.frame = requestAnimationFrame(tick);
    };
    document.addEventListener('pointermove', onMove, true);
    probe.finish = () => { cancelAnimationFrame(probe.frame); document.removeEventListener('pointermove', onMove, true); };
    probe.frame = requestAnimationFrame(tick);
  });
  const before = await page.evaluate(() => window.__rf.getViewport());
  await page.mouse.down({ button });
  const paintWindow = { start: Date.now() / 1000, end: 0 };
  try {
    for (let step = 1; step <= 24; step++) {
      const progress = step / 24;
      await page.mouse.move(start.x + 260 * progress, start.y - 70 * Math.sin(Math.PI * progress));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
    paintWindow.end = Date.now() / 1000;
    return await page.evaluate(({ before, paintWindow }) => {
      const probe = window.__motionPaint;
      probe.finish();
      return { before, after: window.__rf.getViewport(), paintWindow, timeOrigin: performance.timeOrigin,
        samples: probe.samples, trustedMoves: probe.trustedMoves };
    }, { before, paintWindow });
  } finally { await page.mouse.up({ button }); }
}

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ root: projectRoot, cacheDir: 'node_modules/.vite-motion-rendering', logLevel: 'error',
  server: { hmr: false, watch: null, open: false, fs: { allow: [root, projectRoot] } } });
let browser, page, currentScenario, currentEvidence;
let currentFrames = [];
const errors = [], writes = [], results = [], negativeControls = [];
let environment;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath, headless: !values.headed });
  const context = await browser.newContext({ viewport, deviceScaleFactor, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + url.pathname);
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [] } });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(appZoom => {
    localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lighting', 'dark'); localStorage.setItem('thoughtdag.appZoom', String(appZoom));
    localStorage.setItem('thoughtdag.paper', 'plain');
  }, appZoom);
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => document.fonts.ready);
  await installGraph(page);
  const browserCdp = await browser.newBrowserCDPSession();
  const gpu = await browserCdp.send('SystemInfo.getInfo').then(info => info.gpu).catch(error => ({ unavailable: String(error) }));
  await browserCdp.detach();
  environment = { browser: browser.version(), headed: values.headed, platform: process.platform,
    viewport, deviceScaleFactor, appZoom, gpu };

  for (const [tier, zoom] of [['work', 1], ['map', .65], ['glyph', .28]]) {
    for (const button of ['middle', 'left']) {
      currentScenario = `${tier}-${button}`;
      currentEvidence = undefined;
      currentFrames = [];
      const control = page.locator('.react-flow__controls-pan');
      if ((await control.getAttribute('aria-pressed') === 'true') !== (button === 'left')) await control.click();
      await page.evaluate(({ zoom, scale }) => window.__rf.setViewport({ x: 140, y: 160, zoom: zoom * scale }, { duration: 0 }),
        { zoom, scale: appZoom / 100 });
      await waitForInitialCamera(page);
      await page.mouse.move(900, 890);
      const stateBefore = await sceneSnapshot(page);
      if (tier === 'work') {
        const distant = page.locator('.react-flow__node[data-id="motion-5-11"]');
        assert.ok(await distant.evaluate(el => el.getBoundingClientRect().left > innerWidth));
        assert.equal(await distant.locator('[data-highlight-turn="question"]').textContent(), 'What does observation 6.12 show?');
        assert.match(await distant.locator('[data-conversation-answer]').textContent(), /Additional evidence/);
      }
      const geometry = await paintGeometry(page, tier);
      // Request CSS-resolution references and motion frames. The browser still
      // paints at the requested device scale; validate the actual rasters below
      // because CDP's maximum dimensions do not guarantee an exact output size.
      const beforeBytes = await page.screenshot({ scale: 'css' });
      const { result: gesture, frames } = await recordCanvasFrames(page, () => dragCanvas(page, button));
      const afterBytes = await page.screenshot({ scale: 'css' });
      currentFrames = frames;
      await writeFile(`${output}/${currentScenario}-before.png`, beforeBytes);
      await writeFile(`${output}/${currentScenario}-after.png`, afterBytes);
      geometry.toolbarInkMask = canvasToolbarInkMask([beforeBytes, afterBytes], geometry);
      const references = [beforeBytes, afterBytes].map(bytes => canvasPaintSample(bytes, geometry));
      currentEvidence = { geometry, references, gesture, frames: frames.length };
      assert.ok(gesture.trustedMoves >= 20, currentScenario + ': expected trusted pointer movement while held');
      assert.ok(gesture.after.x - gesture.before.x > 240, currentScenario + ': gesture did not pan the canvas');
      assert.ok(Math.abs(gesture.after.zoom - gesture.before.zoom) < .0001, currentScenario + ': panning changed the zoom');
      assert.ok(gesture.samples.length >= 12, currentScenario + ': expected continuous camera presentations');
      assert.ok(frames.length >= 4, currentScenario + ': expected at least four presented frames during movement');
      assert.ok(gesture.samples.every(sample => sample.tier === tier && sample.mountedNodes === stateBefore.nodes.length
        && sample.mountedEdges === stateBefore.edges.length && sample.headerMounted && sample.minimapMounted),
      currentScenario + ': a node, connection, fixed control or semantic tier changed during pan');
      references.forEach((reference, index) => assert.deepEqual(reference.raster, viewport,
        `${currentScenario} reference ${index}: capture raster mismatch`));
      const samples = frames.map(frame => ({ timestamp: frame.timestamp, paint: canvasPaintSample(frame.bytes, geometry) }));
      samples.forEach((sample, index) => assert.deepEqual(sample.paint.raster, references[0].raster,
        `${currentScenario} frame ${index}: capture raster mismatch`));
      const floors = canvasPaintFloor(references);
      samples.forEach((sample, index) => assertCanvasPaint(sample.paint, floors, `${currentScenario} frame ${index}`));
      assert.deepEqual(await sceneSnapshot(page), stateBefore, currentScenario + ': camera movement changed content, geometry, drafts or history');
      results.push({ scenario: currentScenario, frames: frames.length, geometry, floors, samples, gesture });
      await writeFile(`${output}/${currentScenario}.png`, frames[Math.floor(frames.length / 2)].bytes);
      console.log(`PASS ${currentScenario}: ${frames.length} painted frames, ${gesture.trustedMoves} trusted moves`);

      if (tier === 'work' && button === 'middle') {
        const beforeCount = await page.locator('.react-flow__node').count();
        for (const [name, selector, expected] of [['graph', '.react-flow__viewport', 'content lost painted'],
          ['wires', '.react-flow__edge', 'content lost painted wire'], ['toolbar', '[data-canvas-header]', 'toolbar lost painted'],
          ['minimap', '.react-flow__minimap', 'minimap lost painted']]) {
          const hide = await page.addStyleTag({ content: `${selector} { opacity: 0 !important; }` });
          try {
            const screenshot = `${currentScenario}-negative-${name}.png`;
            const evidence = { name, selector, expected, screenshot, rejected: false };
            negativeControls.push(evidence);
            const hidden = await page.locator(selector).evaluateAll(elements => ({ count: elements.length,
              opacities: [...new Set(elements.map(element => getComputedStyle(element).opacity))] }));
            evidence.hidden = hidden;
            assert.ok(hidden.count > 0, `The negative control must match ${selector}`);
            assert.deepEqual(hidden.opacities, ['0'], `The negative control must hide every ${selector}`);
            assert.equal(await page.locator('.react-flow__node').count(), beforeCount, 'The negative control must leave nodes mounted');
            // Let this deliberate style change reach presentation. This wait is
            // outside the real gesture capture and is only for negative controls.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const bytes = await page.screenshot({ scale: 'css' });
            await writeFile(`${output}/${screenshot}`, bytes);
            const blank = canvasPaintSample(bytes, geometry);
            // Record evidence before asserting so a failed negative control
            // retains its actual pixels and scores in the failure artifact.
            evidence.paint = blank;
            assert.deepEqual(blank.raster, references[0].raster, 'Negative control: capture raster mismatch');
            assert.throws(() => assertCanvasPaint(blank, floors, 'negative control'), new RegExp(expected),
              `The pixel oracle must reject missing ${selector} paint even when its DOM still exists`);
            evidence.rejected = true;
          } finally { await hide.evaluate(element => element.remove()); }
        }
        console.log('PASS independent missing-paint controls: graph, wires, toolbar, minimap');
      }
    }
  }
  assert.deepEqual(errors, [], 'Uncaught browser errors');
  assert.deepEqual(writes, [], 'Panning must not write to a model or local disk service');
  await writeFile(`${output}/result.json`, JSON.stringify({ environment, results, negativeControls, errors, writes }, null, 2));
  console.log('PASS continuous canvas paint, fixed controls, semantic detail and unchanged document state');
  console.log('Report:', output);
} catch (error) {
  await Promise.all(currentFrames.map((frame, index) => writeFile(`${output}/${currentScenario}-${String(index).padStart(3, '0')}.png`, frame.bytes)));
  await writeFile(`${output}/failure.json`, JSON.stringify({ environment, currentScenario, currentEvidence,
    error: String(error.stack ?? error), results, negativeControls, errors, writes }, null, 2));
  await page?.screenshot({ path: `${output}/failure.png`, scale: 'css' }).catch(() => {});
  throw error;
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
