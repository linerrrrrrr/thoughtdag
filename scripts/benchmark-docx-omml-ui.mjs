// Local equation typing is timed in the page: input capture -> first matching
// preview DOM -> the next matching animation frame. Playwright waiting and
// keyboard dispatch overhead are excluded from these durations.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cpus, release } from 'node:os';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { createDocxOmmlFixture } from './fixtures/docx-omml-fixture.mjs';

const { values } = parseArgs({ options: { copies: { type: 'string' }, engine: { type: 'string' },
  samples: { type: 'string' }, output: { type: 'string' } } });
const sizes = (values.copies ?? process.env.DOCX_OMML_COPIES ?? '20,200,2000').split(',').map(Number);
assert.ok(sizes.length && sizes.every(value => Number.isSafeInteger(value) && value >= 0 && value <= 10000));
const selectedEngine = values.engine ?? process.env.DOCX_OMML_ENGINE ?? 'both';
assert.ok(['standard', 'cjk', 'both'].includes(selectedEngine));
const sampleCount = Number(values.samples ?? 24);
assert.ok(Number.isInteger(sampleCount) && sampleCount >= 16 && sampleCount <= 24, 'Use 16–24 measured input events');
const output = path.resolve(values.output ?? `local-tests/docx-omml/perf-${new Date().toISOString().replaceAll(':', '-')}.json`);
assert.equal(existsSync(output), false, 'Choose a fresh report path to retain earlier measurements');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? undefined : await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null, open: false } });
await server?.listen();
const origin = process.env.APP_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
const report = { scenario: 'docx-omml-local-draft/v1', samplesPerCase: sampleCount, scenarios: [] };
const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { p50Ms: sorted[Math.ceil(sorted.length * .5) - 1], p95Ms: sorted[Math.ceil(sorted.length * .95) - 1], maxMs: sorted.at(-1) };
};
let browser;
await mkdir(path.dirname(output), { recursive: true });

async function scenario(cjk, copies) {
  // Keep a true worker-engine case after capability-based story routing.
  const fixture = await createDocxOmmlFixture({ cjk, storyMath: cjk, copies });
  const opening = cjk ? '中文 公式编辑验收 mixed content.' : 'Native equation editing acceptance.';
  const result = { engine: cjk ? 'cjk' : 'standard', extraCopies: copies, bodyEquations: fixture.expectedBodyEquations,
    bytes: fixture.buffer.length, phase: 'opening', failures: [], actions: {} };
  report.scenarios.push(result);
  const context = await browser.newContext({ viewport: { width: 1540, height: 1020 }, deviceScaleFactor: 1,
    locale: cjk ? 'zh-CN' : 'en', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const engine = page.locator('[data-superdoc-scroll="omml-perf-file"]');
  try {
    await page.goto(origin);
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await page.evaluate(({ content, size }) => {
      const node = { id: 'omml-perf-node', type: 'thought', position: { x: 80, y: 115 }, width: 890, height: 800,
        dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
          tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
          attachments: [{ id: 'omml-perf-file', name: 'Equation-performance.docx', content, size,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
      window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
    }, { content: fixture.buffer.toString('base64'), size: fixture.buffer.length });
    // Initial node mounting can run fitView. Position the camera after the
    // preview exists, just as the interaction regression's openPreview does.
    await page.locator('[data-docx-preview]').waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.react-flow__viewport');
      if (!viewport || document.querySelector('[data-reading-zoom-pending]')) return false;
      const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
      return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .01 && Math.abs(matrix.f) < .01;
    });
    const openedAt = performance.now();
    await page.locator('[data-docx-preview]').getByText(opening, { exact: true }).first().click();
    await engine.locator('.superdoc-text-run').first().waitFor({ timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="omml-perf-file"]')?.__docxSession?.status === 'ready');
    assert.equal(await engine.evaluate(root => root.classList.contains('docx-cjk-editor')), cjk);
    result.actions.openDocumentMs = performance.now() - openedAt;
    const equationOpenedAt = performance.now();
    const formula = engine.locator('.superdoc-page math').filter({ hasText: /^x2$/ }).first();
    await formula.scrollIntoViewIfNeeded();
    // Hit the intended base rather than assuming that an equation's center
    // always chooses its first slot in the in-page editor.
    const base = await formula.locator('msup > :first-child').boundingBox();
    assert.ok(base && base.width > 0 && base.height > 0, 'The native script base is painted before double-click');
    await page.mouse.dblclick(base.x + base.width / 2, base.y + base.height / 2);
    const input = page.locator('[data-docx-equation-input]');
    await input.waitFor();
    if (await input.inputValue() !== 'x') await page.locator('[data-docx-equation-preview] [data-omml-field]').filter({ hasText: /^x$/ }).click();
    await page.waitForFunction(() => {
      const field = document.querySelector('[data-docx-equation-input]');
      return field?.value === 'x' && document.activeElement === field;
    });
    result.actions.openEquationMs = performance.now() - equationOpenedAt;
    await input.fill('warm');
    await input.press('End');
    await input.press('1');
    await input.press('2');
    await input.fill('x');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    result.phase = 'measuring';
    await engine.evaluate(async root => {
      const session = root.__docxSession, instance = session.instance, doc = instance.activeEditor.doc;
      const input = document.querySelector('[data-docx-equation-input]');
      const counts = { exports: 0, queries: 0, mathParses: 0, mathSerializations: 0 };
      const originalExport = instance.export, originalMatch = doc.query.match;
      const originalParser = window.DOMParser, originalSerializer = window.XMLSerializer;
      instance.export = function (...args) { counts.exports++; return originalExport.apply(this, args); };
      doc.query.match = function (...args) { counts.queries++; return originalMatch.apply(this, args); };
      window.DOMParser = class extends originalParser {
        parseFromString(source, type) {
          if (source.includes('http://schemas.openxmlformats.org/officeDocument/2006/math')) counts.mathParses++;
          return super.parseFromString(source, type);
        }
      };
      window.XMLSerializer = class extends originalSerializer {
        serializeToString(node) {
          if (node.namespaceURI === 'http://schemas.openxmlformats.org/officeDocument/2006/math') counts.mathSerializations++;
          return super.serializeToString(node);
        }
      };
      const { hasPendingDocxEquations } = await import('/src/lib/docx-equation-operations.ts');
      const samples = [], longTasks = [];
      const version = instance.ui.document.getVersion(), generation = session.generation;
      const observer = new PerformanceObserver(entries => {
        for (const entry of entries.getEntries()) longTasks.push({ startTime: entry.startTime, duration: entry.duration });
      });
      observer.observe({ type: 'longtask' });
      let pending = false, failure = null;
      const handleInput = event => {
        if (pending) { failure = 'The next measured input arrived before the previous sample completed'; return; }
        pending = true;
        const start = performance.now(), value = input.value;
        const sample = { inputType: event.inputType, characters: value.length, startedAt: start, firstDomMs: null, twoFrameMs: null, frames: 0 };
        let previousMatch = false;
        const frame = () => {
          sample.frames++;
          const active = document.querySelector('[data-docx-equation-preview] [data-omml-active="true"]');
          const inlineInput = active?.querySelector('[data-docx-equation-input]');
          // The inline projection carries the same real input throughout
          // typing. Its sizer confirms the draft render has caught up, and
          // the actual visible field must still own focus and the same value.
          // The fallback keeps the protocol usable on the earlier panel UI.
          const matches = inlineInput ? inlineInput === input && document.activeElement === input
            && inlineInput.value === value && active.querySelector('.docx-equation-input-sizer')?.textContent === value
            : active?.textContent === value;
          if (matches && sample.firstDomMs === null) sample.firstDomMs = performance.now() - start;
          if (matches && previousMatch) {
            sample.twoFrameMs = performance.now() - start;
            samples.push(sample); pending = false; return;
          }
          if (performance.now() - start > 5000) { failure = 'The active preview did not show the input value in two consecutive frames'; pending = false; return; }
          previousMatch = matches;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      };
      input.addEventListener('input', handleInput, true);
      window.__ommlTypingProbe = {
        samples, get failure() { return failure; },
        finish() {
          input.removeEventListener('input', handleInput, true); observer.disconnect();
          instance.export = originalExport; doc.query.match = originalMatch;
          window.DOMParser = originalParser; window.XMLSerializer = originalSerializer;
          return { samples, counts, longTasks, failure, sameInstance: instance === session.instance,
            sameGeneration: generation === session.generation, sameVersion: version === instance.ui.document.getVersion(),
            pendingNativeEquation: hasPendingDocxEquations(instance), visibleMath: root.querySelectorAll('.superdoc-page math').length,
            visiblePages: root.querySelectorAll('.superdoc-page').length, focused: document.activeElement === input,
            visibility: document.visibilityState };
        },
      };
    });
    await input.press('End');
    const keys = 'abcdefghijklmnopqrstuvwx';
    for (let index = 0; index < sampleCount; index++) {
      await input.press(keys[index]);
      await page.waitForFunction(count => window.__ommlTypingProbe.failure || window.__ommlTypingProbe.samples.length === count, index + 1);
      assert.equal(await page.evaluate(() => window.__ommlTypingProbe.failure), null);
    }
    Object.assign(result, await page.evaluate(() => window.__ommlTypingProbe.finish()));
    assert.equal(result.samples.length, sampleCount);
    assert.equal(result.counts.exports, 0);
    assert.equal(result.counts.queries, 0, 'Local input must not query the native document');
    assert.equal(result.counts.mathParses, 0, 'Local input edits an existing tree instead of reparsing it');
    assert.equal(result.counts.mathSerializations, sampleCount, 'Each changed draft serializes once despite repeated UI consumers');
    assert.ok(result.sameInstance && result.sameGeneration && result.sameVersion && !result.pendingNativeEquation);
    assert.equal(result.visibility, 'visible');
    assert.equal(result.focused, true);
    assert.deepEqual(errors, []);
    result.firstDom = summarize(result.samples.map(sample => sample.firstDomMs));
    result.twoFrames = summarize(result.samples.map(sample => sample.twoFrameMs));

    // Keep the cost moved out of keystrokes visible. These action timings are
    // end-to-end browser automation wall time, not input-to-frame samples.
    result.phase = 'structure-apply-save-reopen';
    const formulaText = await input.inputValue() + '2';
    const shapeAt = performance.now();
    const options = page.locator('[data-docx-equation-tools] .docx-equation-options');
    if (await options.count() && !await options.evaluate(element => element.open)) await options.locator('summary').click();
    await page.locator('[data-docx-equation-script-type]').selectOption('sSub');
    await page.locator('[data-docx-equation-preview] msub').waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    result.actions.structureActionMs = performance.now() - shapeAt;
    const appliedAt = performance.now();
    await page.locator('[data-docx-apply-equation]').click();
    await page.locator('[data-docx-equation-editor]').waitFor({ state: 'detached' });
    const appliedFormula = () => engine.locator('.superdoc-page math').filter({ hasText: new RegExp('^' + formulaText + '$') }).first();
    await appliedFormula().locator('msub').waitFor();
    result.actions.applyMs = performance.now() - appliedAt;
    const savedAt = performance.now();
    await page.locator('[data-docx-save]').click();
    await page.waitForFunction(() => {
      const session = document.querySelector('[data-superdoc-scroll="omml-perf-file"]')?.__docxSession;
      return session?.attachment.editedDocxRevision && !session.dirty && !session.saving;
    });
    await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
    result.actions.saveMs = performance.now() - savedAt;
    await page.reload();
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await page.locator('[data-docx-preview]').waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.react-flow__viewport');
      if (!viewport || document.querySelector('[data-reading-zoom-pending]')) return false;
      const matrix = new DOMMatrix(getComputedStyle(viewport).transform);
      return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .01 && Math.abs(matrix.f) < .01;
    });
    const reopenedAt = performance.now();
    await page.locator('[data-docx-preview]').getByText(opening, { exact: true }).first().click();
    await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="omml-perf-file"]')?.__docxSession?.status === 'ready', undefined, { timeout: 120000 });
    await appliedFormula().locator('msub').waitFor();
    result.actions.reopenDocumentMs = performance.now() - reopenedAt;
    assert.deepEqual(errors, []);
    result.phase = 'complete';
    console.log(JSON.stringify({ engine: result.engine, extraCopies: copies, bodyEquations: result.bodyEquations,
      firstDom: result.firstDom, twoFrames: result.twoFrames, counts: result.counts, actions: result.actions }));
  } catch (error) {
    result.failures.push(String(error.stack ?? error));
    result.partial = await page.evaluate(() => window.__ommlTypingProbe?.finish()).catch(() => null);
    result.appState = await page.evaluate(() => ({
      storePresent: !!window.__store, hydrated: window.__store?.persist.hasHydrated(),
      uiPresent: !!window.__ui, canvasPresent: !!window.__rf,
      rootChildren: document.getElementById('root')?.childElementCount,
      rootText: document.getElementById('root')?.textContent?.slice(0, 800),
    })).catch(() => null);
    await page.screenshot({ path: path.join(path.dirname(output), `perf-${result.engine}-${copies}-failure.png`) }).catch(() => {});
    throw error;
  } finally {
    result.browserErrors = errors;
    await context.close();
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  }
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.environment = { browser: browser.version(), node: process.version, cpu: cpus()[0]?.model,
    platform: process.platform, release: release(), viewport: { width: 1540, height: 1020 }, deviceScaleFactor: 1,
    app: process.env.APP_URL ? 'external-server' : 'isolated-vite', inputProtocol: 'capture-input/two-consecutive-rAF-with-matching-active-preview',
    actionProtocol: 'automation-wall-time; document open/reopen excludes application reload; actions are separate from typing samples' };
  for (const cjk of [false, true]) {
    if (selectedEngine !== 'both' && selectedEngine !== (cjk ? 'cjk' : 'standard')) continue;
    for (const copies of sizes) await scenario(cjk, copies);
  }
} finally {
  await browser?.close(); await server?.close();
}
