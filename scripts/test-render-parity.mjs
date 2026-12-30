// Compare the workbench product scene with the same node opened through Vite,
// the production preview and the Electron product shell. The local viewer keeps
// the copied fixture in memory and never opens a user's projects.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { chromium, _electron as electron } from 'playwright-core';
import { getViewportForBounds } from '@xyflow/react';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureId = 'question-reasoning';
const cardSelector = `.react-flow__node[data-id="${fixtureId}"]`;
const storyUrl = new URL('iframe.html', process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6006');
storyUrl.search = 'id=page-inspector--inspect&viewMode=story&wb-example=PageInspector&scene=canvas&scenario=lifecycle';
const devUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173');
const previewUrl = new URL(process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173');
for (const url of [storyUrl, devUrl, previewUrl]) {
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Render parity uses local services');
}

function browserExecutable() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
    '/usr/bin/google-chrome'].find(existsSync);
}

async function isolateRequests(context, origins) {
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue(); // the desktop splash
    if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    if (origins.has(url.origin) && ['GET', 'HEAD'].includes(req.method())) return route.continue();
    return route.abort();
  });
  await context.addInitScript(() => {
    const lighting = new URLSearchParams(location.search).get('parityLighting');
    if (!lighting) return;
    const preferences = {
      'thoughtdag.lighting': lighting, 'thoughtdag.lang': 'zh', 'thoughtdag.paper': 'plain',
      'thoughtdag.tutorialDone': '1', 'thoughtdag.canvasTypography': JSON.stringify(lighting === 'dark' ? {
        version: 1, settings: { bodySize: 16, bodyExponent: 1, summaryExponent: 0 }, overrides: {
          body: { kind: 'expression', source: '18 * min(z, 1)' }, edgeStroke: { kind: 'floor', base: 3, threshold: .5 },
        },
      } : { bodySize: 16, bodyExponent: 1, summaryExponent: 0 }),
    };
    const workbench = new URLSearchParams(location.search).get('wb-example') === 'PageInspector';
    for (const [name, value] of Object.entries(preferences)) {
      if (workbench) sessionStorage.setItem('wb:scenario:preferences:' + name, value);
      else localStorage.setItem(name, value);
    }
  });
}

async function launchDesktop(directory) {
  const executablePath = process.env.ELECTRON_PATH ?? createRequire(import.meta.url)('../desktop/node_modules/electron');
  const env = { ...process.env, THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_HOME: directory };
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({
    executablePath, cwd: root, env, timeout: 240_000,
    args: [`--user-data-dir=${directory}`, '--check-source', '--lang=zh-CN', '--force-device-scale-factor=1', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      path.join(root, 'scripts/fixtures/render-parity-electron.cjs')],
  });
}

async function waitForViewerFit(page, label) {
  await page.bringToFront();
  await page.locator(cardSelector).waitFor({ state: 'attached', timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const geometry = await page.locator(cardSelector).evaluate(async (node, label) => {
    const flow = node.closest('.react-flow');
    let last, actual, repeats = 0;
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const position = new DOMMatrix(getComputedStyle(node).transform);
      const transform = getComputedStyle(node.closest('.react-flow__viewport')).transform;
      actual = { width: flow.clientWidth, height: flow.clientHeight,
        bounds: { x: position.e, y: position.f, width: node.offsetWidth, height: node.offsetHeight },
        transform, publishedZoom: Number(flow.style.getPropertyValue('--tdag-zoom')),
        pending: flow.hasAttribute('data-reading-zoom-pending') };
      const current = JSON.stringify(actual);
      const ready = !actual.pending && Math.abs(new DOMMatrix(transform).a - actual.publishedZoom) < .0001;
      if (ready && current === last && ++repeats === 3) return actual;
      if (!ready || current !== last) repeats = 0;
      last = current;
    }
    throw new Error(`${label} viewer mount did not settle: ${JSON.stringify(actual)}`);
  }, label);
  // Each viewer boots a fresh, single-node graph, including the dark-theme
  // navigation. Async arrival can also schedule a 400ms recenter after 100ms.
  // The four stable samples above span that delay without requiring either
  // startup camera as the final state. Now finish one explicit public fit,
  // after measurement, before requesting any test zoom. No dev hook is needed.
  const expected = getViewportForBounds(geometry.bounds, geometry.width, geometry.height, .04, 2, .1);
  await page.locator('[data-canvas-controls] .react-flow__controls-fitview').click();
  try {
    await page.waitForFunction(({ selector, expected }) => {
      const flow = document.querySelector(selector)?.closest('.react-flow');
      const viewport = flow?.querySelector('.react-flow__viewport');
      if (!viewport) return false;
      const camera = new DOMMatrix(getComputedStyle(viewport).transform);
      return Math.abs(camera.a - expected.zoom) < .0001 && Math.abs(camera.e - expected.x) < .08
        && Math.abs(camera.f - expected.y) < .08
        && Math.abs(Number(flow.style.getPropertyValue('--tdag-zoom')) - expected.zoom) < .0001
        && !flow.hasAttribute('data-reading-zoom-pending');
    }, { selector: cardSelector, expected }, { timeout: 10_000, polling: 50 });
  } catch (error) {
    const actual = await page.locator(cardSelector).evaluate(node => {
      const flow = node.closest('.react-flow');
      return { transform: getComputedStyle(node.closest('.react-flow__viewport')).transform,
        publishedZoom: flow.style.getPropertyValue('--tdag-zoom'), pending: flow.hasAttribute('data-reading-zoom-pending'),
        width: flow.clientWidth, height: flow.clientHeight, nodeWidth: node.offsetWidth, nodeHeight: node.offsetHeight };
    });
    throw new Error(`${label} initial viewer fit did not complete: ${JSON.stringify({ geometry, expected, actual })}`, { cause: error });
  }
  return { geometry, expected };
}

async function zoomAtNode(page, zoom) {
  // The product's modified-wheel handler zooms about the canvas center.
  const gesture = await page.locator(cardSelector).evaluate((node, target) => {
    const flow = node.closest('.react-flow');
    const scale = Number(flow.style.getPropertyValue('--tdag-zoom'));
    if (!Number.isFinite(scale) || !scale) throw new Error('Missing product viewport zoom');
    const before = { publishedZoom: scale,
      transform: getComputedStyle(node.closest('.react-flow__viewport')).transform };
    const deltaY = -Math.log2(target / scale) / .002;
    let defaultPrevented = null;
    if (Math.abs(scale - target) > .0001) {
      const pane = flow.querySelector('.react-flow__pane');
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window,
        ctrlKey: true, deltaMode: WheelEvent.DOM_DELTA_PIXEL, deltaY });
      pane.dispatchEvent(event);
      defaultPrevented = event.defaultPrevented;
    }
    return { target, before, deltaY, defaultPrevented };
  }, zoom);
  try {
    // Retain the former four 3-second attempts' total budget with one gesture.
    await page.waitForFunction(target => {
      const flow = document.querySelector('.react-flow');
      const rendered = new DOMMatrix(getComputedStyle(flow.querySelector('.react-flow__viewport')).transform).a;
      return Math.abs(rendered - target) < .0001 && Math.abs(Number(flow.style.getPropertyValue('--tdag-zoom')) - target) < .0001;
    }, zoom, { timeout: 12_000, polling: 50 });
  } catch (error) {
    const actual = await page.evaluate(selector => {
      const node = document.querySelector(selector);
      const flow = node?.closest('.react-flow') ?? document.querySelector('.react-flow');
      const viewport = flow?.querySelector('.react-flow__viewport');
      return { transform: viewport ? getComputedStyle(viewport).transform : null,
        publishedZoom: flow?.style.getPropertyValue('--tdag-zoom') ?? null,
        pending: flow?.hasAttribute('data-reading-zoom-pending') ?? null,
        visibility: document.visibilityState, hidden: document.hidden, focused: document.hasFocus(),
        fixture: node ? { connected: node.isConnected, display: getComputedStyle(node).display,
          visibility: getComputedStyle(node).visibility, transform: getComputedStyle(node).transform,
          rect: node.getBoundingClientRect().toJSON(), width: node.offsetWidth, height: node.offsetHeight,
          detail: node.querySelector('[data-node-detail-level]')?.getAttribute('data-node-detail-level') } : null };
    }, cardSelector).catch(diagnosticError => ({ diagnosticError: String(diagnosticError) }));
    throw new Error(`Canvas target zoom did not settle: ${JSON.stringify({ gesture, actual })}`, { cause: error });
  }
}

async function snapshot(page, lighting, zoom) {
  await page.bringToFront();
  await page.locator(cardSelector).waitFor({ state: 'attached' });
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, lighting);
  await page.evaluate(() => document.fonts.ready);
  await zoomAtNode(page, zoom);
  return page.locator(cardSelector).evaluate(async (node, expected) => {
    const flow = node.closest('.react-flow');
    const viewport = node.closest('.react-flow__viewport');
    const shell = node.querySelector('[data-node-detail-level]');
    const content = node.querySelector('.conversation-node-content');
    const pane = node.querySelector('[data-highlight-turn="response"]');
    // Camera and reading scale commit separately. Check all requested state
    // throughout the stability window: a one-time zoom check can pass before
    // a later fit-to-view or the deferred reading-scale publication finishes.
    let last, renderState, repeats = 0, settled = false;
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const transform = getComputedStyle(viewport).transform;
      const shellStyle = getComputedStyle(shell);
      renderState = {
        theme: document.documentElement.dataset.theme,
        transform, cameraZoom: new DOMMatrix(transform).a,
        publishedZoom: Number(flow.style.getPropertyValue('--tdag-zoom')),
        readingPending: flow.hasAttribute('data-reading-zoom-pending'),
        zoomTier: flow.dataset.zoomTier, detail: shell.dataset.nodeDetailLevel,
        overview: shell.getAttribute('data-node-overview-surface'),
        overviewSized: shell.hasAttribute('data-overview-sized'),
        contentZoom: parseFloat(getComputedStyle(content).zoom),
        conversationScale: parseFloat(shellStyle.getPropertyValue('--canvas-conversation-scale')),
        interiorScale: shellStyle.getPropertyValue('--node-interior-scale'),
        interfaceScale: getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'),
        bodyZoom: getComputedStyle(document.body).zoom, viewportZoom: getComputedStyle(flow).zoom,
        answerWidth: pane?.getBoundingClientRect().width, nodeWidth: node.getBoundingClientRect().width,
      };
      const ready = renderState.theme === expected.lighting && !renderState.readingPending
        && Math.abs(renderState.cameraZoom - expected.zoom) < .0001
        && Math.abs(renderState.publishedZoom - expected.zoom) < .0001
        && Math.abs(renderState.contentZoom - expected.interiorScale) < .001
        && Math.abs(renderState.conversationScale - expected.interiorScale) < .001
        && renderState.zoomTier === expected.zoomTier && renderState.detail === 'full'
        && renderState.overview === null && !renderState.overviewSized;
      const current = JSON.stringify(renderState);
      if (ready && current === last && ++repeats === 3) { settled = true; break; }
      if (!ready || current !== last) repeats = 0;
      last = current;
    }
    if (!settled) throw new Error('Canvas layout did not settle: ' + JSON.stringify({ expected, actual: renderState }));
    // Measure in the same browser task as the final successful readiness check.
    const track = shell.querySelector('[data-overview-ruler-track]');
    const marks = shell.querySelectorAll('[data-overview-ruler-mark]');
    const question = shell.querySelector('[data-highlight-turn="question"]');
    const answer = shell.querySelector('[data-highlight-turn="response"]');
    const controls = document.querySelector('[data-canvas-controls] .react-flow__controls-zoomin');
    if (!track || marks.length !== 1 || !question || !answer || !controls) {
      throw new Error('The fixture needs its full conversation, one overview mark, and canvas controls');
    }
    const shellRect = shell.getBoundingClientRect(), tick = marks[0].getBoundingClientRect();
    const axis = track.getBoundingClientRect(), axisX = axis.left + axis.width / 2;
    const shellStyle = getComputedStyle(shell), bodyStyle = getComputedStyle(answer);
    const button = controls.getBoundingClientRect();
    // Canonicalize different Chromium CSS color serialization formats to sRGB.
    const ctx = document.createElement('canvas').getContext('2d');
    function color(value) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }
    const layout = [];
    for (let element = answer; element && element !== node; element = element.parentElement) {
      const style = getComputedStyle(element);
      layout.push([element.classList[0], element.offsetWidth, element.clientWidth, style.overflowY,
        style.paddingLeft, style.paddingRight]);
    }
    return {
      layout, renderState,
      identity: [shell.dataset.nodeDetailLevel, question.textContent.trim(), answer.textContent.trim()],
      text: [bodyStyle.fontFamily, bodyStyle.fontWeight, shellStyle.borderRightStyle],
      colors: {
        surface: color(shellStyle.backgroundColor), border: color(shellStyle.borderRightColor),
        answer: color(bodyStyle.color), track: color(getComputedStyle(track).backgroundColor),
        tick: color(getComputedStyle(marks[0]).backgroundColor),
      },
      metrics: {
        canvasZoom: new DOMMatrix(getComputedStyle(node.closest('.react-flow__viewport')).transform).a,
        nodeWidth: shellRect.width, border: parseFloat(shellStyle.borderRightWidth),
        corner: parseFloat(shellStyle.borderTopRightRadius), answerFont: parseFloat(bodyStyle.fontSize),
        answerLine: parseFloat(bodyStyle.lineHeight), questionFont: parseFloat(getComputedStyle(question).fontSize),
        answerWidth: answer.getBoundingClientRect().width, rulerGap: axisX - axis.width / 2 - shellRect.right,
        rulerTip: tick.right - shellRect.right,
        trackWidth: axis.width, tickWidth: tick.width, tickHeight: tick.height,
        interfaceScale: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')),
        conversationScale: parseFloat(shellStyle.getPropertyValue('--canvas-conversation-scale')),
        controlWidth: button.width, controlHeight: button.height,
      },
    };
  }, { lighting, zoom, interiorScale: lighting === 'dark' ? 18 / 16 : 1, zoomTier: zoom === 1 ? 'work' : 'glyph' });
}

function compare(reference, sample, label) {
  assert.deepEqual(sample.identity, reference.identity, label + ' conversation');
  assert.deepEqual(sample.text, reference.text, label + ' typography and border');
  for (const [key, channels] of Object.entries(reference.colors)) {
    // Converting wide-gamut CSS colors to 8-bit sRGB can round by one channel unit.
    channels.forEach((value, i) => assert.ok(Math.abs(sample.colors[key][i] - value) <= 1, label + ' ' + key));
  }
  for (const [key, expected] of Object.entries(reference.metrics)) {
    // DOMRect values are CSS pixels. Two transformed boundaries can each be
    // quantized to a 1/64 CSS pixel layout unit, plus float matrix rounding.
    const tolerance = key === 'canvasZoom' || key === 'interfaceScale' ? .0001 : .08;
    assert.ok(Math.abs(sample.metrics[key] - expected) <= tolerance,
      `${label} ${key}: got ${sample.metrics[key]}, expected ${expected} ±${tolerance}. ` +
      `Layout: ${JSON.stringify(sample.layout)} against ${JSON.stringify(reference.layout)}. ` +
      `Render state: ${JSON.stringify(sample.renderState)} against ${JSON.stringify(reference.renderState)}`);
  }
}

async function rendererSnapshot(name, page, lighting, zoom) {
  try { return await snapshot(page, lighting, zoom); }
  catch (error) { throw new Error(`${name} ${lighting} ${zoom} snapshot failed on ${new URL(page.url()).origin}`, { cause: error }); }
}

const directory = await mkdtemp(path.join(tmpdir(), 'thoughtdag-render-parity-'));
let desktop, browser;
try {
  browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
  desktop = await launchDesktop(directory);
  const window = await desktop.firstWindow({ timeout: 240_000 });
  await window.waitForURL(url => url.protocol === 'http:' && url.hostname === '127.0.0.1', { timeout: 240_000 });
  const electronUrl = new URL(window.url());
  assert.ok(await window.evaluate(() => /Electron\//.test(navigator.userAgent) && typeof window.desktop?.getPathForFile === 'function'),
    'The real desktop renderer and product preload must be active');
  const guidance = await window.evaluate(async () => {
    const bridge = window.desktopAgents;
    const lookup = { requestId: crypto.randomUUID(),
      target: { projectId: 'parity-fixture', nodeId: 'fixture-node', runId: 'fixture-run', versionKey: 'fixture-version' } };
    const capabilities = await bridge.guidanceCapabilities();
    const before = await bridge.guidanceReceipt(lookup);
    const rejected = await bridge.guidanceSend({ ...lookup, nativeRunId: 'missing-fixture-run', prompt: 'Fixture', files: [] });
    return { capabilities, before, rejected, after: await bridge.guidanceReceipt(lookup) };
  });
  assert.deepEqual(guidance.capabilities, { version: 1, managedAttachments: true });
  assert.equal(guidance.before.outcome, 'unknown');
  assert.equal(guidance.rejected.outcome, 'not-accepted');
  assert.equal(guidance.rejected.reason, 'run-unavailable');
  assert.deepEqual(guidance.after, guidance.rejected);
  const viewport = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const origins = new Set([storyUrl.origin, devUrl.origin, previewUrl.origin, electronUrl.origin]);
  await isolateRequests(desktop.context(), origins);
  for (const lighting of ['light', 'dark']) {
    await window.emulateMedia({ colorScheme: lighting, reducedMotion: 'reduce' });
    const context = await browser.newContext({ viewport, locale: 'zh-CN', colorScheme: lighting,
      reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      await isolateRequests(context, origins);
      const story = await context.newPage();
      storyUrl.searchParams.set('globals', 'theme:' + lighting);
      storyUrl.searchParams.set('parityLighting', lighting);
      await story.goto(storyUrl.href, { waitUntil: 'domcontentloaded' });
      await story.waitForFunction(() => document.documentElement.dataset.scenarioReady === 'true',
        undefined, { timeout: 90_000 });
      // Read the workbench's copy of the displayed sample. This works with its
      // static build as well as its dev server, without product debug globals.
      const node = await story.evaluate(async id => {
        const key = 'thoughtdag:project:wb-scenario-canvas';
        const cached = sessionStorage.getItem('wb:scenario:graph:' + key);
        let saved;
        if (cached !== null) saved = JSON.parse(cached);
        else {
          // Large workbench scenes spill over from sessionStorage to IndexedDB.
          const read = request => new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const db = await read(indexedDB.open('thoughtdag-storybook-samples'));
          try {
            const tab = sessionStorage.getItem('wb:scenario:session');
            saved = await read(db.transaction('records').objectStore('records').get([tab, key]));
          } finally { db.close(); }
        }
        const envelope = typeof saved === 'string' ? JSON.parse(saved) : saved;
        return envelope?.state?.nodes?.find(item => item.id === id);
      }, fixtureId);
      assert.ok(node?.data.highlights?.length === 1, 'Expected the highlighted question from the workbench lifecycle scene');
      const hash = 'view=' + deflateRawSync(JSON.stringify({ nodes: [node], edges: [] })).toString('base64url');
      const targets = [['Vite', await context.newPage(), devUrl],
        ['production preview', await context.newPage(), previewUrl], ['Electron', window, electronUrl]];
      for (const [name, page, base] of targets) {
        const url = new URL(base);
        url.searchParams.set('parityLighting', lighting);
        url.hash = hash;
        await page.goto(url.href, { waitUntil: 'domcontentloaded' });
        await waitForViewerFit(page, `${name} ${lighting}`);
      }
      for (const zoom of [1, .215]) {
        const ref = await rendererSnapshot('Workbench', story, lighting, zoom);
        const tickHeight = (lighting === 'dark' ? 3 * Math.max(.5, zoom) : 2.5 * zoom) * 1.04 * .6;
        // The default number-line preset has a bare 2 px rail. Its ticks
        // still end at the far edge of the full chapter label and dash.
        const trackWidth = 2 * zoom;
        const rulerTip = (10 + 17 * 8 / 12 + 1 + 12 * .45) * zoom;
        for (const [name, expected] of Object.entries({ rulerGap: 10 * zoom, rulerTip, tickWidth: 15 * zoom, tickHeight, trackWidth })) {
          assert.ok(Math.abs(ref.metrics[name] - expected) < .08, `Workbench ruler ${name} at ${zoom}×: ${ref.metrics[name]}`);
        }
        assert.ok(Math.abs(ref.metrics.conversationScale - (lighting === 'dark' ? 18 / 16 : 1)) < .001,
          'The workbench must apply the fixture’s canvas typography setting');
        for (const [name, page] of targets) compare(ref, await rendererSnapshot(name, page, lighting, zoom), `${name} ${lighting} ${zoom}`);
        console.log(`PASS workbench, Vite, production preview and Electron: ${lighting}, ${zoom * 100}% zoom`);
      }
    } finally {
      await context.close();
    }
  }
  // Compare the app setting with the actual commands behind the shell shortcuts.
  const runMenuZoom = role => desktop.evaluate(({ BrowserWindow, Menu }, role) => {
    const win = BrowserWindow.getAllWindows()[0];
    const item = Menu.getApplicationMenu().items.flatMap(menu => menu.submenu?.items ?? [])
      .find(entry => entry.role === role);
    item.click({}, win, win.webContents);
    return win.webContents.getZoomFactor();
  }, role);
  for (const [direction, role] of [[1, 'zoomin'], [-1, 'zoomout']]) {
    const expected = await runMenuZoom(role);
    await runMenuZoom('resetzoom');
    await window.evaluate(direction => window.desktop.pageZoom.step(direction), direction);
    await window.waitForFunction(value => Math.abs(window.desktop.pageZoom.factor() - value) < .0001, expected);
    await window.evaluate(() => window.desktop.pageZoom.step(0));
    await window.waitForFunction(() => window.desktop.pageZoom.factor() === 1);
  }
  console.log('PASS app zoom and native menu zoom use identical factors and reset');
} finally {
  try { await desktop?.close(); }
  finally {
    try { await browser?.close(); }
    finally { await rm(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }); }
  }
}
