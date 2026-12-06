// Pin three rows of real cards, then measure their painted borders as the camera zooms.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const output = resolve(process.env.SPACING_OUTPUT ?? 'local-tests/canvas-zoom-spacing/current');
await mkdir(output, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ cacheDir: 'node_modules/.vite-zoom-spacing', server: { hmr: false, watch: null }, logLevel: 'error' });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const pdf = await PDFDocument.create();
const pdfPage = pdf.addPage([360, 470]);
pdfPage.drawText('Reading notes', { x: 30, y: 406, size: 24 });
pdfPage.drawText('1. Observations\n2. Results', { x: 30, y: 352, size: 14 });
const bytes = await pdf.save();
const viewport = { width: 1620, height: 950 };
let browser;
try {
  await vite.listen();
  const url = new URL(vite.resolvedUrls.local[0]);
  browser = await chromium.launch({ executablePath, headless: true });
  const ctx = await browser.newContext({ viewport, locale: 'zh-CN', reducedMotion: 'reduce', deviceScaleFactor: 1 });
  await ctx.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin !== url.origin) return route.abort();
    if (request.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    if (request.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [] } });
    return route.continue();
  });
  await ctx.addInitScript(theme => {
    for (const [key, value] of Object.entries({ seeded: 'yes', tutorialDone: '1', lang: 'zh', lighting: theme, paper: 'plain' })) {
      localStorage.setItem('thoughtdag.' + key, value);
    }
  }, process.env.SPACING_THEME === 'dark' ? 'dark' : 'light');
  const page = await ctx.newPage();
  page.on('pageerror', error => console.error('Canvas page error:', error.message));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated(), undefined, { timeout: 90000 });
  await page.evaluate(({ content, size }) => {
    const files = ['方法说明', '访谈记录', '结果汇总'];
    const rows = ['file', 'chat', 'source'];
    const nodes = rows.flatMap((row, r) => files.map((name, c) => {
      const isFile = r === 0 || (r === 2 && c !== 1);
      const isFull = r === 2 && c !== 0;
      const width = 430, height = isFull ? 280 : 90;
      const data = {
        nodeNumber: r * 3 + c + 1, detailLevel: isFull ? 'full' : 'compact',
        displayName: r === 1 ? '中文 PDF' : isFile ? name + '.pdf' : '阅读笔记',
        question: r === 1 ? name + '的要点是什么？' : r === 2 && c === 1 ? '记录观察、方法和结论。' : '',
        response: r === 1 ? '整理为三个要点。' : '', responses: [], responseIndex: 0,
        isEditing: false, isLoading: false, isCollapsed: false, highlights: [], tokenCount: 0,
        attachments: isFile ? [{ id: row + c, name: name + '.pdf', type: 'application/pdf', content, size, extractedText: 'Reading notes' }] : [],
        excludedAttachmentIds: [], includedAttachmentIds: [],
      };
      if (isFile) data.stepKind = 'file';
      else if (r === 2) data.stepKind = 'markdown';
      return { id: row + '-' + c, type: 'thought', dragHandle: '.drag-handle', width, height,
        position: { x: c * 512, y: [0, 176, 324][r] }, style: { width, height }, data };
    }));
    const edges = files.flatMap((_, c) => rows.slice(1).map((row, i) => ({
      id: row + '-wire-' + c, source: rows[i] + '-' + c, target: row + '-' + c, type: 'smoothstep',
    })));
    const ui = window.__ui.getState();
    ui.setPanelOpen(false);
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    window.__store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
  }, { content: Buffer.from(bytes).toString('base64'), size: bytes.length });
  const graphState = () => page.evaluate(() => {
    const { nodes, edges, historyIndex } = window.__store.getState();
    return {
      nodes: nodes.map(({ id, position, style, data }) => [id, position, style.width, style.height, data.detailLevel]),
      edges: edges.map(({ id, source, target }) => [id, source, target]),
      historyIndex,
    };
  });
  const saved = await graphState();
  await page.evaluate(() => document.fonts.ready);
  // The editor centers newly seeded graphs with an initial animation.
  await page.waitForTimeout(750);
  const samples = [];
  async function setZoom(zoom) {
    await page.evaluate(({ zoom, viewport }) => window.__rf.setViewport({
      x: Math.round((viewport.width - 1454 * zoom) / 2),
      y: Math.round((viewport.height - 604 * zoom) / 2), zoom,
    }, { duration: 0 }), { zoom, viewport });
    await page.waitForFunction(zoom => Math.abs(Number(document.querySelector('.react-flow')?.style.getPropertyValue('--tdag-zoom')) - zoom) < .0001, zoom);
    await page.locator('[data-id="source-2"] .pdf-document-canvas').first().waitFor({ state: 'attached' });
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    });
  }
  const captureZooms = [1, .5, .22, .12, .04];
  for (const zoom of [1, .5, .44, .4, .36, .3201, .32, .3, .26, .2201, .22, .16, .12, .08, .04, .5]) {
    await setZoom(zoom);
    const boxes = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.react-flow__node[data-id]')].map(node => {
      const { x, y, width, height } = node.querySelector('[data-type-surface="canvas-geometry"]').getBoundingClientRect();
      return [node.dataset.id, { x, y, width, height }];
    })));
    assert.equal(Object.keys(boxes).length, 9);
    const rows = ['file', 'chat', 'source'];
    const card = (row, col) => boxes[`${row}-${col}`];
    const horizontal = rows.flatMap(row => [0, 1].map(col => {
      const left = card(row, col), right = card(row, col + 1);
      return right.x - (left.x + left.width);
    }));
    const vertical = rows.slice(0, 2).flatMap((row, i) => [0, 1, 2].map(col => {
      const upper = card(row, col), lower = card(rows[i + 1], col);
      return lower.y - (upper.y + upper.height);
    }));
    const sample = { zoom, horizontal, vertical, boxes };
    for (const value of horizontal) {
      assert.ok(Math.abs(value - 82 * zoom) < .1, 'Horizontal clearance follows the world coordinates at ' + zoom);
    }
    for (const id of ['source-1', 'source-2']) {
      assert.ok(Math.abs(boxes[id].width - 430 * zoom) < .1 && Math.abs(boxes[id].height - 280 * zoom) < .1,
        'Locked full-size ' + id + ' preserves its geometry at ' + zoom);
    }
    if (zoom === .5) {
      const normalGaps = [34.5, 34.5, 34.5, 36.5, 36.5, 36.5];
      assert.ok(vertical.every((gap, i) => Math.abs(gap - normalGaps[i]) < 1), '50% retains normal reading clearance');
    }
    const minimum = Math.min(3, 25 * zoom);
    assert.ok(vertical.every(gap => gap >= minimum - .15), 'Clear space between painted rows at ' + zoom + ': ' + vertical);
    if (samples.some(s => s.zoom === zoom)) {
      const previous = samples.find(s => s.zoom === zoom);
      for (const [id, box] of Object.entries(boxes)) for (const field of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(box[field] - previous.boxes[id][field]) < 1, id + ' returns to its original ' + field + ' at 50%');
      }
      break;
    }
    samples.push(sample);
    if (!captureZooms.includes(zoom)) continue;
    const rects = Object.values(boxes);
    const left = Math.max(0, Math.floor(Math.min(...rects.map(b => b.x)) - 12));
    const top = Math.max(0, Math.floor(Math.min(...rects.map(b => b.y)) - 12));
    const right = Math.min(viewport.width, Math.ceil(Math.max(...rects.map(b => b.x + b.width)) + 12));
    const bottom = Math.min(viewport.height, Math.ceil(Math.max(...rects.map(b => b.y + b.height)) + 12));
    await page.screenshot({ path: resolve(output, 'canvas-' + Math.round(zoom * 100) + '.png'),
      animations: 'disabled', clip: { x: left, y: top, width: right - left, height: bottom - top } });
    console.log(Math.round(zoom * 100) + '% horizontal ' + horizontal.map(v => v.toFixed(1)).join(', ') +
      ' | vertical ' + vertical.map(v => v.toFixed(1)).join(', '));
  }
  assert.deepEqual(await graphState(), saved, 'Camera navigation preserves the saved graph');
  await writeFile(resolve(output, 'measurements.json'), JSON.stringify(samples, null, 2));
  // Manually superimposed cards remain superimposed; camera navigation never runs layout.
  await page.evaluate(() => {
    const graph = window.__store.getState();
    const origin = graph.nodes.find(node => node.id === 'chat-0').position;
    graph.setNodes(graph.nodes.map(node => node.id === 'chat-1' ? { ...node, position: { ...origin } } : node));
  });
  const overlappedState = await graphState();
  await setZoom(.12);
  const left = await page.locator('[data-id="chat-0"] [data-type-surface="canvas-geometry"]').boundingBox();
  const right = await page.locator('[data-id="chat-1"] [data-type-surface="canvas-geometry"]').boundingBox();
  assert.ok(left && right && Math.abs(left.x - right.x) < .1 && Math.abs(left.y - right.y) < .1,
    'Manual overlap remains visible at overview zoom');
  assert.deepEqual(await graphState(), overlappedState);
} finally {
  await browser?.close();
  await vite.close();
}
