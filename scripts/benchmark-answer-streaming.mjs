// Record how concurrent growing answers affect rendering, input, and finalization.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const [reportPath, project = process.cwd()] = process.argv.slice(2);
assert.ok(reportPath && process.env.CHROME_PATH, 'Set CHROME_PATH and pass an output report path');
await mkdir(dirname(resolve(reportPath)), { recursive: true });
const viewport = { width: 1800, height: 1040 };
const cadenceMs = 140;
const model = 'pressure-fixture';
const catalog = { default: model, models: [{ id: model, name: 'Pressure fixture', provider: 'fixture' }] };
const errors = [];
const requests = [];
const cases = [];
const nodeCounts = (process.env.TD_PRESSURE_COUNTS ?? '1,3,5').split(',').map(Number);
const profile = process.env.TD_PRESSURE_PROFILE === '1';

function samplePart(sequence, size) {
  const section = `${sequence === 1 ? '# Stream pressure' : `## Section ${sequence}`}

The equation $x_{${sequence}}^2 + y^2$ follows from $f(x)=x^2+${sequence}$, and $\\theta_{${sequence}}$ stays visible.

$$\\sum_{i=1}^{${sequence + 1}} i^2 = \\frac{n(n+1)(2n+1)}{6}$$

| Term | Value | Unit |
| --- | ---: | --- |
| Sample ${sequence} | 24 | points |
| Estimate | 3.14 | radians |

\`\`\`ts
const sample = { index: ${sequence}, scale: 1.2, active: true };
export const result = [1, 2, 3].map(n => n * sample.scale);
\`\`\`

`;
  const end = `\n\nMARK-${sequence}\n\n`;
  const fillerLength = size - section.length - end.length;
  return section + 'Prose remains available above each new section in the same answer. '.repeat(40).slice(0, fillerLength) + end;
}

const stream = createServer(async (request, response) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (request.method === 'OPTIONS') return response.writeHead(204, cors).end();
  if (request.method !== 'POST' || request.url !== '/api/stream') return response.writeHead(404, cors).end();
  for await (const _chunk of request) { /* Drain the request before sending fixture events. */ }
  response.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  response.flushHeaders();
  requests.push(response);
});

const stages = [{ count: 5, size: 1000 }, { count: 10, size: 1500 }, { count: 15, size: 2000 }];
const quantile = (values, percentile) => values.length
  ? Math.round(values.toSorted((a, b) => a - b)[Math.ceil(values.length * percentile) - 1] * 10) / 10 : null;

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ root: resolve(project), logLevel: 'error', cacheDir: resolve(project, 'local-tests', 'cache-pressure'),
  server: { hmr: false, watch: null, fs: { allow: [resolve(project), process.cwd()] } } });
let browser;
const save = (status, failure) => writeFile(reportPath, JSON.stringify({ status, failure, project: resolve(project),
  browser: browser?.version(), viewport, cadenceMs, stages, cases, errors }, null, 2) + '\n');
try {
  await Promise.all([vite.listen(), new Promise(done => stream.listen(0, '127.0.0.1', done))]);
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const sse = `http://127.0.0.1:${stream.address().port}/api/stream`;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const concurrentNodes of nodeCounts) {
    const context = await browser.newContext({ viewport, locale: 'en-US', reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      await context.addInitScript(initNodePickerFixture);
      await context.routeWebSocket('**', socket => socket.close());
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/stream') return route.continue({ url: sse });
        if (['/api/models', '/api/runtime-providers'].includes(url.pathname)) return route.fulfill({ json: catalog });
        if (url.pathname === '/api/claude') return route.fulfill({ json: { text: 'INSIGHT | Fixture | Load is measured', model } });
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], items: [], sessions: [] } });
        if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
        return url.origin === origin ? route.continue() : route.abort('blockedbyclient');
      });
      const page = await context.newPage();
      const profiler = profile ? await context.newCDPSession(page) : undefined;
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated()
        && window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 90000 });
      const ids = Array.from({ length: concurrentNodes }, (_, i) => `pressure-${i}`);
      await page.evaluate(async ({ ids, model, catalog }) => {
        const ui = window.__ui.getState();
        ui.setTutorialOpen(false);
        ui.setReleaseNotesOpen(false);
        ui.setCanvasDetail('full');
        ui.setSelectedModel(model);
        ui.setPanelWidth(470);
        (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
        const nodes = ids.map((id, i) => ({ id, type: 'thought', dragHandle: '.drag-handle',
          position: { x: i % 3 * 380, y: Math.floor(i / 3) * 420 }, width: 350, height: 380,
          style: { width: 350, height: 380 }, data: { question: `Pressure fixture ${i + 1}`, response: 'Saved fixture response.',
            responses: ['Saved fixture response.'], responseIndex: 0, model, executionKind: 'api',
            isLoading: false, isEditing: false, isEditingResponse: false,
            isCollapsed: false, detailLevel: 'full', tokenCount: 0, highlights: [], attachments: [],
            questionHeightRatio: .3, excludedAttachmentIds: [], includedAttachmentIds: [] } }));
        window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
          history: [{ nodes, edges: [] }], historyIndex: 0 });
        ui.setPanelOpen(true, ids[0]);
        await window.__rf.setViewport({ x: 65, y: 120, zoom: 1 }, { duration: 0 });
        await document.fonts.ready;
      }, { ids, model, catalog });
      const selectors = [...ids.map(id => `.react-flow__node[data-id="${id}"] [data-conversation-answer]`),
        '[data-focus-panel] .focus-assistant-message'];
      await page.waitForFunction(ids => ids.every(id => document.querySelector(`.react-flow__node[data-id="${id}"]`)), ids);
      await page.locator('[data-focus-panel] [data-conversation-split-answer]').waitFor();
      await page.evaluate(selectors => {
        const clock = () => performance.timeOrigin + performance.now();
        const samples = selectors.map(() => []);
        const frames = [];
        const scrolls = [];
        let lastFrame;
        let wheel;
        const panel = document.querySelector('[data-focus-panel] [data-conversation-split-answer]');
        panel.addEventListener('wheel', event => {
          if (event.deltaY < 0) wheel = { received: clock(), previousTop: panel.scrollTop };
        }, { passive: true, capture: true });
        panel.addEventListener('scroll', () => {
          if (!wheel || panel.scrollTop >= wheel.previousTop - 1) return;
          scrolls.push({ ...wheel, scrolled: clock(), pixels: wheel.previousTop - panel.scrollTop });
          wheel = undefined;
        }, { passive: true });
        function sample() {
          const time = clock();
          if (lastFrame) frames.push({ time, interval: time - lastFrame });
          lastFrame = time;
          for (const [i, selector] of selectors.entries()) {
            const content = document.querySelector(selector);
            if (!content) continue;
            // Each synthetic chunk ends in a marker paragraph. Some older builds append a cursor.
            const tail = content.lastElementChild;
            const lastBlock = tail?.tagName === 'P' ? tail : tail?.previousElementSibling;
            if (lastBlock?.tagName !== 'P') continue;
            const match = /^MARK-(\d+)$/.exec(lastBlock.textContent.trim());
            if (!match?.[1]) continue;
            const sequence = Number(match[1]);
            if ((samples[i].at(-1)?.sequence ?? 0) < sequence) samples[i].push({ time, sequence });
          }
          requestAnimationFrame(sample);
        }
        window.pressure = { samples, frames, scrolls };
        requestAnimationFrame(sample);
      }, selectors);
      if (profiler) {
        await profiler.send('Profiler.enable');
        await profiler.send('Profiler.setSamplingInterval', { interval: 2000 });
        await profiler.send('Profiler.start');
      }
      const requestStart = requests.length;
      await page.evaluate(ids => { for (const id of ids) void window.__store.getState().rerunNode(id); }, ids);
      const deadline = Date.now() + 20000;
      while (requests.length < requestStart + concurrentNodes && Date.now() < deadline) await delay(25);
      const active = requests.slice(requestStart);
      assert.equal(active.length, concurrentNodes, 'Every test node must establish a local SSE request');
      let full = '', sequence = 0;
      const results = [];
      const result = { concurrentNodes, detailPanes: 1, results };
      cases.push(result);
      for (const stage of stages) {
        const sent = [];
        const firstSequence = sequence + 1;
        let wheelRequested;
        if (sequence) {
          const panel = page.locator('[data-focus-panel] [data-conversation-split-answer]');
          const rect = await panel.boundingBox();
          await page.mouse.move(rect.x + rect.width / 3, rect.y + rect.height / 2);
        }
        const writing = (async () => {
          for (let i = 0; i < stage.count; i++) {
            const part = samplePart(++sequence, stage.size);
            full += part;
            sent.push({ sequence, time: Date.now() });
            for (const response of active) response.write(`data: ${JSON.stringify({ text: part })}\n\n`);
            if (i < stage.count - 1) await delay(cadenceMs);
          }
        })();
        const reading = firstSequence > 1 ? (async () => {
          await delay(335);
          wheelRequested = Date.now();
          await page.mouse.wheel(0, -110);
        })() : Promise.resolve();
        await Promise.all([writing, reading]);
        await page.waitForFunction(sequence => window.pressure.samples.every(surface => surface.at(-1)?.sequence === sequence),
          sequence, { timeout: 90000 });
        const { frames, samples, scrolls } = await page.evaluate(() => window.pressure);
        const scroll = scrolls.find(event => event.received >= wheelRequested);
        const surfaces = samples.map((sample, index) => {
          const points = sample.filter(point => point.sequence >= firstSequence);
          const latencies = points.map(point => point.time - sent.find(entry => entry.sequence === point.sequence).time);
          const start = sample.find(point => point.sequence >= firstSequence - 1)?.time ?? sent[0].time;
          const times = [start, ...points.map(point => point.time)];
          return { surface: index === samples.length - 1 ? 'detail' : ids[index], renderedUpdates: points.length,
            firstVisibleMs: Math.round(points[0].time - sent[0].time), chunkToVisibleP95Ms: quantile(latencies, .95),
            lastChunkToVisibleMs: Math.round(latencies.at(-1)),
            longestVisibleGapMs: Math.round(Math.max(...times.slice(1).map((time, i) => time - times[i]))) };
        });
        const end = Math.max(...samples.map(surface => surface.at(-1).time));
        const stageFrames = frames.filter(frame => frame.time >= sent[0].time && frame.time <= end).map(frame => frame.interval);
        results.push({ charactersPerNode: full.length, producedUpdates: stage.count, frameP95Ms: quantile(stageFrames, .95),
          maxFrameMs: quantile(stageFrames, 1), wheelToScrollMs: scroll ? Math.round(scroll.scrolled - wheelRequested) : null,
          wheelHandlerToScrollMs: scroll ? Math.round(scroll.scrolled - scroll.received) : null, surfaces, sent });
        console.log(JSON.stringify({ concurrentNodes, ...results.at(-1), sent: undefined }));
      }
      const detail = page.locator('[data-focus-panel] .focus-assistant-message');
      assert.equal(await detail.locator('.katex').count(), 120);
      assert.equal(await detail.locator('table').count(), 30);
      result.formattedCanvasNodes = await page.locator('.react-flow__node [data-conversation-answer] h1').count();
      result.formattedDetail = await detail.locator('h1').count();
      const anchor = detail.locator('p').filter({ hasText: /^MARK-10$/ });
      const anchorOffset = (anchor, move) => anchor.evaluate((element, move) => {
        const pane = element.closest('[data-conversation-split-answer]');
        const scale = pane.getBoundingClientRect().height / pane.offsetHeight;
        const offset = () => (element.getBoundingClientRect().top - pane.getBoundingClientRect().top) / scale;
        if (move) pane.scrollTop += offset() - 28;
        return offset();
      }, move);
      const before = await anchorOffset(anchor, true);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const ending = Date.now();
      for (const response of active) response.end('data: [DONE]\n\n');
      await page.waitForFunction(ids => ids.every(id => !window.__store.getState().nodes.find(node => node.id === id).data.isLoading),
        ids, { timeout: 90000 });
      const versions = await page.evaluate(ids => ids.map(id => {
        const data = window.__store.getState().nodes.find(node => node.id === id).data;
        return { response: data.response, saved: data.responses.at(-1) };
      }), ids);
      assert.ok(versions.every(version => version.response === full && version.saved === full));
      await detail.locator('table').last().waitFor({ state: 'attached' });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      result.completion = { settleMs: Date.now() - ending, anchorBefore: before, anchorAfter: await anchorOffset(anchor, false) };
      console.log(JSON.stringify({ concurrentNodes, completion: result.completion, formattedCanvasNodes: result.formattedCanvasNodes }));
      if (profiler) {
        const capture = await profiler.send('Profiler.stop');
        await writeFile(`${reportPath}-${concurrentNodes}.cpuprofile`, JSON.stringify(capture.profile));
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  await save('completed');
} catch (error) {
  await save('failed', error.stack);
  throw error;
} finally {
  await browser?.close();
  stream.closeAllConnections();
  await Promise.all([vite.close(), new Promise(done => stream.close(done))]);
}
