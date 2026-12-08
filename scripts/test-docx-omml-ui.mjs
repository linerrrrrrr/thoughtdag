// Native OMML user paths on both installed DOCX engines. The independent
// package inspector never uses the application's OMML model as its oracle.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import {
  OMML_NS, WORD_NS, OMML_CASES, SAME_TEXT_SUB, canonicalXml, parseFixtureXml,
  createDocxOmmlFixture, snapshotDocxMath, assertMathSnapshotEqual,
} from './fixtures/docx-omml-fixture.mjs';

const output = path.resolve(process.env.DOCX_OMML_OUTPUT ?? 'local-tests/docx-omml/result.json');
// Keep equations beyond the native page overscan window. With only 48
// repetitions, every formula can legitimately fit in the mounted early pages.
const copies = Number(process.env.DOCX_OMML_COPIES ?? 200);
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? undefined : await createTestServer({ logLevel: 'error', server: { hmr: false, watch: null, open: false } });
await server?.listen();
const origin = process.env.APP_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;
const report = { scenarios: [] };
await mkdir(path.dirname(output), { recursive: true });

const scenarios = [
  { caseName: 'standard-body', cjk: false, storyMath: false, expectedEngine: 'standard' },
  { caseName: 'cjk-stories', cjk: true, storyMath: true, expectedEngine: 'legacy' },
  { caseName: 'english-stories', cjk: false, storyMath: true, expectedEngine: 'legacy' },
];

async function scenario({ caseName, cjk, storyMath, expectedEngine }) {
  const fixture = await createDocxOmmlFixture({ cjk, storyMath, copies });
  const original = await snapshotDocxMath(fixture.buffer);
  const opening = cjk ? '中文 公式编辑验收 mixed content.' : 'Native equation editing acceptance.';
  const result = { caseName, expectedEngine, actualEngine: null, fixture: { cjk, storyMath, copies, bodyEquations: fixture.expectedBodyEquations },
    phase: 'start', checks: [], failures: [], actionTimings: [] };
  report.scenarios.push(result);
  const phase = value => { result.phase = value; console.log(caseName + ': ' + value); };
  const check = (condition, message) => { assert.ok(condition, message); result.checks.push(message); };
  const action = async (operation, detail, run) => {
    const timing = { phase: result.phase, operation, ...detail, milliseconds: null, completed: false };
    result.actionTimings.push(timing);
    const start = performance.now();
    try { const value = await run(); timing.completed = true; return value; }
    finally { timing.milliseconds = performance.now() - start; }
  };
  const context = await browser.newContext({ viewport: { width: 1540, height: 1020 }, deviceScaleFactor: 1,
    locale: cjk ? 'zh-CN' : 'en', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
    return url.origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
  await context.addInitScript(cjk => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', cjk ? 'zh' : 'en');
  }, cjk);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [], consoleMessages = [], failedScripts = [];
  const retain = (list, item) => { if (list.length >= 50) list.shift(); list.push({ phase: result.phase, ...item }); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => retain(consoleMessages, { type: message.type(), text: message.text().slice(0, 1200) }));
  page.on('requestfailed', request => {
    if (request.resourceType() === 'script') retain(failedScripts, { url: request.url(), failure: request.failure()?.errorText });
  });
  page.on('response', response => {
    if (response.status() >= 400 && response.request().resourceType() === 'script') {
      retain(failedScripts, { url: response.url(), status: response.status() });
    }
  });
  const engine = page.locator('[data-superdoc-scroll="omml-file"]');
  const editor = page.locator('[data-docx-equation-editor]');
  const tools = page.locator('[data-docx-equation-tools]');
  const input = page.locator('[data-docx-equation-input]');
  const preview = page.locator('[data-docx-equation-preview]');
  // The draft now lives inside the document root. Only the native page's
  // math can prove a successful native commit or unchanged native source.
  const formula = text => engine.locator('.superdoc-page math').filter({ hasText: new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }).first();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const openPreview = async text => {
    const cold = page.locator('[data-docx-preview]');
    await cold.waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => {
      const view = document.querySelector('.react-flow__viewport');
      if (!view || document.querySelector('[data-reading-zoom-pending]')) return false;
      const matrix = new DOMMatrix(getComputedStyle(view).transform), camera = window.__rf.getViewport();
      return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .01 && Math.abs(matrix.f) < .01
        && camera.zoom === 1 && camera.x === 0 && camera.y === 0;
    });
    await cold.getByText(text, { exact: true }).first().click();
    await engine.locator('.superdoc-text-run').first().waitFor({ timeout: 90000 });
    await page.waitForFunction(() => document.querySelector('[data-superdoc-scroll="omml-file"]')?.__docxSession?.status === 'ready');
    result.actualEngine = await engine.evaluate(root => root.classList.contains('docx-cjk-editor') ? 'legacy' : 'standard');
    check(result.actualEngine === expectedEngine, 'The fixture opens or reopens its intended native engine: ' + expectedEngine);
    await engine.locator('.superdoc-text-run').filter({ hasText: text }).first().click();
    await page.waitForFunction(async () => {
      const session = document.querySelector('[data-superdoc-scroll="omml-file"]')?.__docxSession;
      const { isDocxInputTarget } = await import('/src/lib/docx-input-boundary.ts');
      return session && isDocxInputTarget(session.instance, document.activeElement);
    });
    await page.locator('[data-docx-toolbar]').waitFor();
    await settle();
    await engine.evaluate(root => {
      const instance = root.__docxSession.instance, original = instance.export;
      window.__ommlExportCalls = 0;
      instance.export = function (...args) { window.__ommlExportCalls++; return original.apply(this, args); };
    });
  };
  const exportBytes = async expectedNative => {
    const before = await page.evaluate(() => window.__ommlExportCalls);
    const download = page.waitForEvent('download');
    await page.locator('[data-docx-export]').click();
    const bytes = await readFile(await (await download).path());
    if (expectedNative !== undefined) assert.equal(await page.evaluate(() => window.__ommlExportCalls) - before, expectedNative ? 1 : 0,
      expectedNative ? 'Dirty export must run the native serializer' : 'Clean export should return the saved package');
    return bytes;
  };
  const selectField = async value => {
    if (await input.inputValue() !== value) {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await preview.locator('[data-omml-field]').filter({ hasText: new RegExp('^' + escaped + '$') }).first().click();
      await page.waitForFunction(value => document.querySelector('[data-docx-equation-input]')?.value === value, value);
    }
    await page.waitForFunction(() => document.activeElement === document.querySelector('[data-docx-equation-input]'));
  };
  const openOptions = async () => {
    const options = tools.locator('.docx-equation-options');
    if (await options.count() && !await options.evaluate(element => element.open)) await options.locator('summary').click();
  };
  const openEquation = (text, fieldValue) => action('open-equation', { via: 'double-click', text, endpoint: 'editor-ready' }, async () => {
    await formula(text).scrollIntoViewIfNeeded();
    await settle();
    // The page overlay owns native pointer input; the painted math is only
    // its visual target. Resolve it again after scrolling can replace pages.
    const box = await formula(text).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'The target formula has a current visible bounding box');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await editor.waitFor();
    await input.waitFor();
    await settle();
    // A double-click chooses the nearest slot. Select the intended field
    // explicitly where the scenario modifies a particular argument.
    if (fieldValue !== undefined) await selectField(fieldValue);
  });
  const applyEquation = (detail, painted) => action('apply-equation', { ...detail, endpoint: 'native-paint' }, async () => {
    await page.locator('[data-docx-apply-equation]').click();
    await editor.waitFor({ state: 'detached' });
    await painted();
  });
  const nativeHistory = async command => {
    // Opening an equation selects Insert. Native history lives on Text, so
    // every history action establishes its own visible toolbar prerequisite.
    await page.locator('[data-docx-tab="text"]').click();
    await page.locator(`[data-docx-command="${command}"]`).click();
  };
  const nativeScript = kind => page.waitForFunction(kind => {
    const root = document.querySelector('[data-superdoc-scroll="omml-file"]');
    return [...root.querySelectorAll('.superdoc-page math')].some(math => math.textContent === 'x2' && math.querySelector(kind));
  }, kind);
  const nativeVersion = () => engine.evaluate(root => root.__docxSession.instance.ui.document.getVersion());
  const saved = async () => {
    await page.waitForFunction(() => {
      const session = document.querySelector('[data-superdoc-scroll="omml-file"]')?.__docxSession;
      return session?.attachment.editedDocxRevision && !session.dirty && !session.saving;
    });
    // Match the application navigation contract: persist the canvas pointer
    // to the new attachment revision before deliberately reloading the page.
    await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
  };
  const selectedEquationReady = () => page.waitForFunction(async () => {
    const instance = document.querySelector('[data-superdoc-scroll="omml-file"]')?.__docxSession?.instance;
    if (!instance) return false;
    const { hasSelectedDocxEquation } = await import('/src/lib/docx-equation-native.ts');
    const { isDocxInputTarget } = await import('/src/lib/docx-input-boundary.ts');
    return isDocxInputTarget(instance, document.activeElement) && hasSelectedDocxEquation(instance);
  });
  const currentStory = () => engine.evaluate(async root => {
    const instance = root.__docxSession.instance;
    if (root.classList.contains('docx-cjk-editor')) return instance.activeEditor.presentationEditor?.getActiveStoryLocator() ?? null;
    const target = (await instance.activeEditor.doc.selection.current()).selectionTarget;
    return target?.story ?? (target?.start.kind === 'text' ? target.start.story : target?.start.node.story) ?? null;
  });
  const assertStory = (actual, expected) => {
    assert.ok(actual, `The ${expected.kind} formula must activate a non-body story`);
    if (actual.storyType === 'headerFooterPart') assert.equal(actual.refId, expected.refId, 'The active story must match the original package relationship');
    else {
      assert.equal(actual.storyType, 'headerFooterSlot');
      assert.equal(actual.headerFooterKind, expected.kind);
      assert.equal(actual.variant, 'default');
    }
  };

  try {
    phase('load-application');
    await page.goto(origin);
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await page.evaluate(({ content, size }) => {
      const node = { id: 'omml-node', type: 'thought', position: { x: 80, y: 115 }, width: 890, height: 800,
        dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
          tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
          attachments: [{ id: 'omml-file', name: 'Equations.docx', content, size,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
      window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
      window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    }, { content: fixture.buffer.toString('base64'), size: fixture.buffer.length });
    phase('open-native-document');
    await openPreview(opening);
    check(await formula('x2').locator('msup').count() === 1, 'The initial native formula renders an actual superscript');
    assert.deepEqual(await exportBytes(false), fixture.buffer, 'Clean export preserves the untouched package bytes');

    phase('dirty-native-roundtrip');
    // This forces the native serializer; a clean export would simply return
    // the attachment's original bytes and could conceal lost math structures.
    const ordinaryEdit = await engine.evaluate(async (root, opening) => {
      const doc = root.__docxSession.instance.activeEditor.doc;
      const found = await doc.query.match({ select: { type: 'text', pattern: opening },
        in: { kind: 'story', storyType: 'body' }, limit: 1 });
      const matched = found.items[0]?.target;
      if (!matched || matched.start.kind !== 'text' || matched.start.offset !== 0) {
        throw new Error('The independent ordinary-text fixture starts at a known paragraph boundary');
      }
      // Use an addressed native insertion to prepare the dirty package. This
      // fixture setup must not race a page painter's delayed mouse selection
      // or accidentally replace a word before the equation tests begin.
      return doc.insert({ type: 'text', value: 'OUTSIDE-EDIT ', target: { kind: 'selection',
        start: matched.start, end: matched.start, story: matched.story } },
      { changeMode: 'direct', expectedRevision: found.evaluatedRevision });
    }, opening);
    assert.equal(ordinaryEdit.success, true, 'The ordinary-text setup uses a real native transaction');
    await page.waitForFunction(opening => {
      const root = document.querySelector('[data-superdoc-scroll="omml-file"]');
      return root?.__docxSession.dirty && root.textContent.includes('OUTSIDE-EDIT ' + opening);
    }, opening);
    const dirtyBytes = await exportBytes(true);
    assertMathSnapshotEqual(await snapshotDocxMath(dirtyBytes), original);
    result.checks.push('Editing ordinary text preserves every imported OMML subtree, story and mathPr');

    // Keep bounded native API/transaction evidence for a failed capture or
    // commit. These hooks observe the real calls and preserve their receipts.
    await engine.evaluate(root => {
      const native = root.__docxSession.instance.activeEditor, doc = native.doc;
      const trace = window.__ommlNativeTrace = [];
      const text = value => {
        try { return JSON.stringify(value)?.slice(0, 4000); }
        catch { return String(value).slice(0, 1000); }
      };
      const wrap = (owner, name, label) => {
        const original = owner?.[name];
        if (typeof original !== 'function') return;
        owner[name] = function (...args) {
          const entry = { operation: label, started: performance.now(), input: text(args) };
          if (trace.length >= 60) trace.shift();
          trace.push(entry);
          const finish = (result, error) => {
            entry.duration = performance.now() - entry.started;
            if (error) entry.error = String(error.stack ?? error);
            else entry.output = text(result);
            if (error) throw error;
            return result;
          };
          try {
            const result = original.apply(this, args);
            return result && typeof result.then === 'function'
              ? result.then(value => finish(value), error => finish(undefined, error)) : finish(result);
          } catch (error) { return finish(undefined, error); }
        };
      };
      wrap(doc.selection, 'extractOoxml', 'selection.extractOoxml');
      for (const operation of ['insert', 'replace', 'delete']) wrap(doc, operation, operation);
      // V1 uses a public ProseMirror transaction because its document API
      // cannot author raw OOXML. Record steps, never serialize the document.
      if (root.classList.contains('docx-cjk-editor') && native.state?.doc && typeof native.dispatch === 'function') {
        const dispatch = native.dispatch;
        native.dispatch = function (transaction) {
          if (transaction.docChanged) {
            if (trace.length >= 60) trace.shift();
            trace.push({ operation: 'native.dispatch', started: performance.now(),
              input: text(transaction.steps.map(step => step.toJSON())) });
          }
          return dispatch.call(this, transaction);
        };
      }
    });

    phase('local-draft-and-same-text-structure');
    await openEquation('x2', 'x');
    const beforeDraft = await nativeVersion();
    await engine.evaluate(root => {
      const session = root.__docxSession, instance = session.instance, doc = instance.activeEditor.doc;
      const counts = { exports: 0, fullQueries: 0 };
      const originalExport = instance.export;
      instance.export = function (...args) { counts.exports++; return originalExport.apply(this, args); };
      const originalMatch = doc.query.match;
      doc.query.match = function (...args) {
        const query = args[0];
        if (query?.select?.pattern === '.+' && !query.within && (!query.in || query.in.kind === 'story')) counts.fullQueries++;
        return originalMatch.apply(this, args);
      };
      window.__ommlDraftProbe = { counts, instance, generation: session.generation, version: instance.ui.document.getVersion(),
        stop() { instance.export = originalExport; doc.query.match = originalMatch; } };
    });
    await openOptions();
    await page.locator('[data-docx-equation-script-type]').selectOption('sSub');
    check(await preview.locator('msub').count() === 1, 'The local draft changes upper to lower script with identical flattened text');
    check(await formula('x2').locator('msup').count() === 1, 'Typing a local draft does not mutate the native document');
    assert.equal(await nativeVersion(), beforeDraft, 'A local draft does not create native history');
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'detached' });
    await openEquation('x2', 'x');
    await openOptions();
    assert.equal(await page.locator('[data-docx-equation-script-type]').inputValue(), 'sSub', 'Escape retains the local equation draft');
    await page.locator('[data-docx-cancel-equation]').click();
    await editor.waitFor({ state: 'detached' });
    await openEquation('x2', 'x');
    await openOptions();
    assert.equal(await page.locator('[data-docx-equation-script-type]').inputValue(), 'sSup', 'Explicit cancel discards the local equation draft');
    const longValue = 'x'.repeat(32_768);
    await input.fill(longValue);
    await page.locator('[data-docx-equation-preview-limited]').waitFor();
    assert.equal(await input.inputValue(), longValue, 'A bounded preview preserves the complete editable field');
    assert.ok(await preview.locator('*').count() < 12, 'A long math run must not expand into thousands of preview tokens');
    await input.press('Tab');
    assert.equal(await input.inputValue(), '2', 'The other equation fields remain reachable in simplified preview');
    await input.press('Shift+Tab');
    assert.equal(await input.inputValue(), longValue);
    if (caseName === 'standard-body') {
      const originalCamera = await page.evaluate(() => window.__rf.getViewport());
      const waitForCanvasPaint = async (camera, sourceLeft = null) => {
        await page.evaluate(() => { delete window.__ommlNarrowPaint; });
        await page.waitForFunction(({ camera, sourceLeft }) => {
          const viewport = document.querySelector('.react-flow__viewport');
          const source = [...document.querySelectorAll('[data-superdoc-scroll="omml-file"] .superdoc-page math')]
            .find(math => math.textContent === 'x2');
          const inline = document.querySelector('[data-docx-equation-editor]');
          if (!viewport || !source || !inline || document.querySelector('[data-reading-zoom-pending]')) return false;
          const matrix = new DOMMatrix(getComputedStyle(viewport).transform), actual = window.__rf.getViewport();
          const box = source.getBoundingClientRect(), inlineBox = inline.getBoundingClientRect();
          const ready = Math.abs(matrix.a - camera.zoom) < .001 && Math.abs(matrix.d - camera.zoom) < .001
            && Math.abs(matrix.e - camera.x) < .1 && Math.abs(matrix.f - camera.y) < .1
            && Math.abs(actual.zoom - camera.zoom) < .001 && Math.abs(actual.x - camera.x) < .1
            && Math.abs(actual.y - camera.y) < .1 && box.width > 0 && box.height > 0
            && (sourceLeft === null || Math.abs(box.left - sourceLeft) < .5);
          const values = [box.left, box.top, box.width, box.height,
            inlineBox.left, inlineBox.top, inlineBox.width, inlineBox.height];
          const previous = window.__ommlNarrowPaint;
          const stable = ready && previous?.ready
            && values.every((value, index) => Math.abs(value - previous.values[index]) < .1);
          window.__ommlNarrowPaint = { ready, values, frames: stable ? previous.frames + 1 : 0 };
          return ready && window.__ommlNarrowPaint.frames >= 3;
        }, { camera, sourceLeft }, { polling: 'raf' });
        await page.evaluate(() => { delete window.__ommlNarrowPaint; });
      };
      await page.setViewportSize({ width: 360, height: 800 });
      await waitForCanvasPaint(originalCamera);
      // A narrow browser does not resize or move the user's canvas node.
      // Pan the document into view as a user would before continuing to type;
      // the in-document input must stay anchored to its native equation.
      const narrowCamera = await formula('x2').evaluate(math => {
        const camera = window.__rf.getViewport();
        return { ...camera, x: camera.x + 24 - math.getBoundingClientRect().left };
      });
      await page.evaluate(camera => window.__rf.setViewport(camera, { duration: 0 }), narrowCamera);
      await waitForCanvasPaint(narrowCamera, 24);
      result.narrowLayout = await editor.evaluate(inline => {
        const rect = element => {
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        };
        const panel = document.querySelector('[data-docx-equation-tools]');
        const source = [...document.querySelectorAll('[data-superdoc-scroll="omml-file"] .superdoc-page math')]
          .find(math => math.textContent === 'x2');
        return { viewport: { width: innerWidth, height: innerHeight }, camera: window.__rf.getViewport(),
          source: rect(source), panel: rect(panel), inline: rect(inline),
          input: rect(inline.querySelector('[data-docx-equation-input]')),
          controls: ['[data-docx-apply-equation]', '[data-docx-cancel-equation]']
            .map(selector => rect(panel.querySelector(selector))) };
      });
      assert.ok(Math.abs(result.narrowLayout.inline.left - result.narrowLayout.source.left) < 1
        && Math.abs(result.narrowLayout.inline.top - result.narrowLayout.source.top) < 1,
      'Panning the narrow document keeps the inline editor anchored to the native equation');
      assert.ok([result.narrowLayout.panel, result.narrowLayout.inline, result.narrowLayout.input,
        ...result.narrowLayout.controls].every(box => box.left >= 0
        && box.right <= 360 && box.top >= 0 && box.bottom <= 800), 'The narrow editor stays within the viewport');
      assert.ok(result.narrowLayout.input.top >= result.narrowLayout.inline.top
        && result.narrowLayout.input.bottom <= result.narrowLayout.inline.bottom,
      'The inline equation must not clip its active input');
      assert.ok(result.narrowLayout.controls.every(box => box.top >= result.narrowLayout.panel.top
        && box.bottom <= result.narrowLayout.panel.bottom), 'The scrollable equation tools must not clip explicit actions');
      await page.screenshot({ path: path.join(path.dirname(output), 'equation-narrow-bounded.png') });
      await page.setViewportSize({ width: 1540, height: 1020 });
      await page.evaluate(camera => window.__rf.setViewport(camera, { duration: 0 }), originalCamera);
      await waitForCanvasPaint(originalCamera);
    }
    await page.locator('[data-docx-cancel-equation]').click();
    await editor.waitFor({ state: 'detached' });
    await openEquation('x2', 'x');
    assert.equal(await input.inputValue(), 'x', 'Cancel still discards the complete long draft');
    result.checks.push('An oversized local equation has a bounded preview while retaining its complete input and native source');
    const draftProbe = await engine.evaluate(async root => {
      const probe = window.__ommlDraftProbe, session = root.__docxSession;
      const { hasPendingDocxEquations } = await import('/src/lib/docx-equation-operations.ts');
      probe.stop();
      return { ...probe.counts, sameInstance: probe.instance === session.instance,
        sameGeneration: probe.generation === session.generation, sameVersion: probe.version === session.instance.ui.document.getVersion(),
        pendingNativeEquation: hasPendingDocxEquations(session.instance) };
    });
    result.draftProbe = draftProbe;
    assert.deepEqual(draftProbe, { exports: 0, fullQueries: 0, sameInstance: true, sameGeneration: true, sameVersion: true, pendingNativeEquation: false });
    result.checks.push('Local draft/close/cancel performs no export, full scan, native transaction or editor rebuild');
    await openOptions();
    await page.locator('[data-docx-equation-script-type]').selectOption('sSub');
    phase('save-waits-for-equation-apply');
    try {
      await engine.evaluate(root => {
        const session = root.__docxSession, instance = session.instance, doc = instance.activeEditor.doc;
        const legacy = root.classList.contains('docx-cjk-editor');
        const owner = legacy ? doc.protection : doc, name = legacy ? 'get' : 'replace';
        const original = owner[name];
        if (typeof original !== 'function') throw new Error('The native equation write gate is unavailable');
        let release;
        const held = new Promise(resolve => { release = resolve; });
        const gate = { session, instance, entered: false, saveSettled: false, saveError: null,
          version: instance.ui.document.getVersion(), exports: window.__ommlExportCalls, release };
        function wrapped(...args) {
          // Only pause this first real write. Its original implementation and
          // receipt still run, and other native calls retain normal behavior.
          owner[name] = original;
          gate.entered = true;
          return held.then(() => original.apply(this, args));
        }
        gate.restore = () => { if (owner[name] === wrapped) owner[name] = original; };
        window.__ommlSaveBarrier = gate;
        owner[name] = wrapped;
      });
      await action('save-barrier-regression', { target: 'same-text-script', controlledNativeGate: true, endpoint: 'saved-clean' }, async () => {
        await page.locator('[data-docx-apply-equation]').click();
        await page.waitForFunction(() => window.__ommlSaveBarrier?.entered);
        await page.evaluate(async () => {
          const { saveDocxSession } = await import('/src/lib/docx-session.ts');
          const gate = window.__ommlSaveBarrier;
          gate.savePromise = saveDocxSession(gate.session);
          gate.savePromise.then(() => { gate.saveSettled = true; }, error => {
            gate.saveSettled = true;
            gate.saveError = String(error.stack ?? error);
          });
        });
        await settle();
        result.saveBarrier = await page.evaluate(async () => {
          const { hasPendingDocxEquations } = await import('/src/lib/docx-equation-operations.ts');
          const gate = window.__ommlSaveBarrier;
          return { saving: gate.session.saving, pending: hasPendingDocxEquations(gate.instance),
            exports: window.__ommlExportCalls - gate.exports,
            sameVersion: gate.instance.ui.document.getVersion() === gate.version,
            saveSettled: gate.saveSettled, saveError: gate.saveError };
        });
        assert.deepEqual(result.saveBarrier, { saving: true, pending: true, exports: 0,
          sameVersion: true, saveSettled: false, saveError: null }, 'Save must wait for the actual pending native equation write');
        await page.evaluate(async () => {
          const gate = window.__ommlSaveBarrier;
          gate.release();
          await gate.savePromise;
        });
        await editor.waitFor({ state: 'detached' });
        await nativeScript('msub');
        await saved();
        assert.equal(await page.evaluate(() => window.__ommlExportCalls - window.__ommlSaveBarrier.exports), 1,
          'The waiting Save serializes the native document once after Apply finishes');
      });
      const barrierSaved = await snapshotDocxMath(await exportBytes(false));
      assertMathSnapshotEqual(barrierSaved, original, { except: [{ part: 'word/document.xml', index: 0 }] });
      assert.deepEqual(barrierSaved.stories['word/document.xml'][0].tree, canonicalXml(SAME_TEXT_SUB),
        'The saved package contains the completed same-text structure change');
      result.checks.push('External Save waits for pending Apply, then saves the actual native subscript and returns clean');
    } finally {
      await page.evaluate(() => {
        window.__ommlSaveBarrier?.release();
        window.__ommlSaveBarrier?.restore();
        delete window.__ommlSaveBarrier;
      }).catch(() => {});
    }
    await nativeHistory('undo');
    await nativeScript('msup');
    await nativeHistory('redo');
    await nativeScript('msub');
    result.checks.push('Applying a same-text structure change redraws native math and is one undo/redo operation');

    phase('edit-numerator-and-input-contract');
    await openEquation('ab', 'a');
    const numeratorVersion = await nativeVersion();
    const started = performance.now();
    await input.fill('n+1');
    await page.waitForFunction(() => document.querySelector('[data-docx-equation-preview]')?.textContent === 'n+1b');
    result.numeratorActionMs = performance.now() - started;
    await page.locator('[data-docx-equation-undo]').click();
    assert.equal(await input.inputValue(), 'a');
    await page.locator('[data-docx-equation-redo]').click();
    assert.equal(await input.inputValue(), 'n+1');
    await input.evaluate(element => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }));
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
    });
    check(await editor.isVisible(), 'Composing Enter/Escape does not apply or dismiss the equation editor');
    assert.equal(await nativeVersion(), numeratorVersion, 'Local undo/redo and IME guards do not touch native history');
    result.previewMetrics = await editor.evaluate(root => Object.fromEntries([
      ['inline', root], ['panel', document.querySelector('[data-docx-equation-tools]')],
      ['input', root.querySelector('input')], ['preview', root.querySelector('[data-docx-equation-preview]')],
      ['math', root.querySelector('math')], ['numerator', root.querySelector('mfrac > :first-child')],
    ].filter(([, element]) => element).map(([name, element]) => {
      const style = getComputedStyle(element), box = element.getBoundingClientRect();
      return [name, { fontSize: style.fontSize, mathDepth: style.mathDepth, zoom: style.zoom,
        width: box.width, height: box.height, bodyRole: style.getPropertyValue('--text-body') }];
    })));
    await editor.screenshot({ path: path.join(path.dirname(output), caseName + '-equation-light.png') });
    await tools.screenshot({ path: path.join(path.dirname(output), caseName + '-equation-tools-light.png') });
    await page.evaluate(async () => (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark'));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await settle();
    await editor.screenshot({ path: path.join(path.dirname(output), caseName + '-equation-dark.png') });
    await tools.screenshot({ path: path.join(path.dirname(output), caseName + '-equation-tools-dark.png') });
    await applyEquation({ target: 'fraction-numerator' }, () => formula('n+1b').waitFor());
    const updated = await snapshotDocxMath(await exportBytes(true));
    assertMathSnapshotEqual(updated, original, { except: [{ part: 'word/document.xml', index: 0 }, { part: 'word/document.xml', index: 1 }] });
    assert.deepEqual(updated.stories['word/document.xml'][0].tree, canonicalXml(SAME_TEXT_SUB));
    const expectedFraction = parseFixtureXml(OMML_CASES[1].xml);
    expectedFraction.getElementsByTagNameNS(OMML_NS, 'num')[0].getElementsByTagNameNS(OMML_NS, 't')[0].textContent = 'n+1';
    assert.deepEqual(updated.stories['word/document.xml'][1].tree, canonicalXml(expectedFraction.documentElement));
    result.checks.push('Only the intended two equations change; opaque XML, complex equations, Word formatting and mathPr remain intact');

    phase('save-reopen');
    const beforeSave = await page.evaluate(() => window.__ommlExportCalls);
    await action('save-document', { endpoint: 'saved-clean' }, async () => {
      await page.locator('[data-docx-save]').click();
      await saved();
    });
    assert.equal(await page.evaluate(() => window.__ommlExportCalls) - beforeSave, 1, 'Saving applied formulas serializes the native document');
    const savedBytes = await exportBytes(false);
    assertMathSnapshotEqual(await snapshotDocxMath(savedBytes), updated);
    const savedXml = parseFixtureXml(await (await JSZip.loadAsync(savedBytes)).file('word/document.xml').async('string'));
    check(Array.from(savedXml.getElementsByTagNameNS(WORD_NS, 't')).some(node => node.textContent.includes('OUTSIDE-EDIT')),
      'Saving formula changes also preserves the ordinary-text edit');
    result.nativeTrace = await page.evaluate(() => window.__ommlNativeTrace ?? []);
    await action('reopen-document', { endpoint: 'both-applied-equations-painted' }, async () => {
      await page.reload();
      await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
      await openPreview('OUTSIDE-EDIT ' + opening);
      await nativeScript('msub');
      await formula('n+1b').waitFor();
    });
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), updated);
    result.checks.push('Both applied equations survive save, reload and native repaint');

    for (const placement of ['inline', 'display']) {
      phase('insert-' + placement + '-equation');
      await engine.locator('.superdoc-text-run').filter({ hasText: 'OUTSIDE-EDIT ' + opening }).first().click();
      await page.keyboard.press('End');
      await page.locator('[data-docx-tab="insert"]').click();
      await page.locator('[data-docx-equation]').click();
      await editor.waitFor();
      assert.equal(await page.locator('[data-docx-delete-equation]').count(), 0, 'A collapsed text caret creates a new equation draft');
      const numerator = 'NEW_' + placement.toUpperCase();
      await input.fill(numerator);
      await input.press('Control+a');
      await page.locator('[data-docx-equation-template="fraction"]').click();
      await input.fill('7');
      await openOptions();
      await page.locator('[data-docx-equation-placement]').selectOption(placement);
      await applyEquation({ target: 'new-' + placement }, () => formula(numerator + '7').waitFor());
      const inserted = await snapshotDocxMath(await exportBytes());
      const equations = inserted.stories['word/document.xml'];
      assert.equal(equations.length, updated.stories['word/document.xml'].length + 1);
      const index = equations.findIndex(equation => equation.xml.includes(numerator));
      assert.ok(index >= 0);
      const newRoot = parseFixtureXml(equations[index].xml).documentElement;
      assert.equal(newRoot.localName, placement === 'inline' ? 'oMath' : 'oMathPara');
      assert.equal(newRoot.getElementsByTagNameNS(OMML_NS, 'num')[0].textContent, numerator);
      assert.equal(newRoot.getElementsByTagNameNS(OMML_NS, 'den')[0].textContent, '7');
      assertMathSnapshotEqual({ ...inserted, stories: { ...inserted.stories,
        'word/document.xml': equations.filter((_, item) => item !== index) } }, updated);
      await nativeHistory('undo');
      await formula(numerator + '7').waitFor({ state: 'detached' });
      assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), updated);
      await nativeHistory('redo');
      await formula(numerator + '7').waitFor();
      await openEquation(numerator + '7');
      await page.locator('[data-docx-delete-equation]').click();
      await editor.waitFor({ state: 'detached' });
      await formula(numerator + '7').waitFor({ state: 'detached' });
      assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), updated);
      result.checks.push(`New ${placement} native formula supports template insertion, undo, redo and explicit deletion without changing its neighbors`);
    }

    phase('keyboard-equation-entry');
    // Legacy double-click capture can leave the native caret before the atom;
    // its temporary restored selection is not a keyboard-entry prerequisite.
    await openEquation('x2', 'x');
    await page.locator('[data-docx-cancel-equation]').click();
    await editor.waitFor({ state: 'detached' });
    if (result.actualEngine === 'legacy') {
      await settle();
      await page.keyboard.press('ArrowRight');
      // Native selection follows browser selection on its next frame. Let
      // the caret reach the atom's end before extending back over it.
      await settle();
      await page.keyboard.press('Shift+ArrowLeft');
      await settle();
    }
    await selectedEquationReady();
    const keyboardVersion = await nativeVersion();
    for (const key of ['F2', 'Enter']) {
      await selectedEquationReady();
      await action('open-equation', { via: key, text: 'x2', endpoint: 'editor-ready' }, async () => {
        await page.keyboard.press(key);
        await editor.waitFor();
        await input.waitFor();
      });
      await openOptions();
      assert.equal(await page.locator('[data-docx-equation-script-type]').inputValue(), 'sSub', `${key} opens the selected existing formula`);
      assert.equal(await page.locator('[data-docx-delete-equation]').count(), 1);
      assert.equal(await page.locator('[data-docx-apply-equation]').isDisabled(), true, 'Opening an unchanged formula creates no draft mutation');
      await page.locator('[data-docx-cancel-equation]').click();
      await editor.waitFor({ state: 'detached' });
      await settle();
      await selectedEquationReady();
      assert.equal(await nativeVersion(), keyboardVersion, `${key} and Cancel must not insert a paragraph or native history item`);
    }
    result.checks.push('F2 and Enter open the selected native formula and cancel without changing the document');

    phase('keyboard-equation-insertion');
    await engine.locator('.superdoc-text-run').filter({ hasText: 'OUTSIDE-EDIT ' + opening }).first().click();
    await page.keyboard.press('End');
    await page.waitForFunction(async () => {
      const instance = document.querySelector('[data-superdoc-scroll="omml-file"]')?.__docxSession?.instance;
      if (!instance) return false;
      const { isDocxInputTarget } = await import('/src/lib/docx-input-boundary.ts');
      const native = instance.activeEditor.presentationEditor?.getActiveEditor() ?? instance.activeEditor;
      const empty = native.state?.selection ? native.state.selection.empty : instance.ui.selection.getSnapshot().empty;
      return empty && isDocxInputTarget(instance, document.activeElement);
    });
    await action('open-equation', { via: 'Alt+=', endpoint: 'new-editor-ready' }, async () => {
      await page.keyboard.press('Alt+=');
      await editor.waitFor();
      await input.waitFor();
    });
    assert.equal(await page.locator('[data-docx-delete-equation]').count(), 0, 'Alt+= at a collapsed text caret creates a new equation');
    await input.fill('KEYBOARD_EQUATION');
    await applyEquation({ target: 'keyboard-inserted' }, () => formula('KEYBOARD_EQUATION').waitFor());
    const keyboardInserted = await snapshotDocxMath(await exportBytes(true));
    const keyboardEquations = keyboardInserted.stories['word/document.xml'];
    const keyboardIndex = keyboardEquations.findIndex(equation => parseFixtureXml(equation.xml).documentElement.textContent === 'KEYBOARD_EQUATION');
    assert.ok(keyboardIndex >= 0);
    assert.equal(keyboardEquations.length, updated.stories['word/document.xml'].length + 1);
    assertMathSnapshotEqual({ ...keyboardInserted, stories: { ...keyboardInserted.stories,
      'word/document.xml': keyboardEquations.filter((_, index) => index !== keyboardIndex) } }, updated);
    await openEquation('KEYBOARD_EQUATION');
    await page.locator('[data-docx-delete-equation]').click();
    await editor.waitFor({ state: 'detached' });
    await formula('KEYBOARD_EQUATION').waitFor({ state: 'detached' });
    // Deleting the newly inserted atom can restore the saved content exactly;
    // the legacy engine then correctly takes the clean-package export path.
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), updated);
    result.checks.push('Alt+= inserts one native equation at the caret and explicit deletion restores the original equation set');

    if (storyMath) {
      phase('header-footer-equations');
      const archive = await JSZip.loadAsync(fixture.buffer);
      const relationships = parseFixtureXml(await archive.file('word/_rels/document.xml.rels').async('string'));
      const relationshipNodes = Array.from(relationships.getElementsByTagNameNS('http://schemas.openxmlformats.org/package/2006/relationships', 'Relationship'));
      const stories = ['header', 'footer'].map(kind => {
        const part = Object.keys(original.stories).find(name => new RegExp(`^word/${kind}\\d+\\.xml$`).test(name));
        assert.ok(part);
        const relationship = relationshipNodes.find(node => {
          const target = node.getAttribute('Target');
          return (target.startsWith('/') ? target.slice(1) : path.posix.normalize('word/' + target)) === part;
        });
        assert.ok(relationship, `The fixture has a relationship for ${part}`);
        return { kind, part, refId: relationship.getAttribute('Id'), text: kind + 'Math', replacement: kind.toUpperCase() + '_EDIT' };
      });
      const beforeStoriesBytes = await exportBytes();
      const beforeStoriesArchive = await JSZip.loadAsync(beforeStoriesBytes);
      const bodyBeforeStories = canonicalXml(parseFixtureXml(await beforeStoriesArchive.file('word/document.xml').async('string'))
        .getElementsByTagNameNS(WORD_NS, 'body')[0]);
      let previousStories = await snapshotDocxMath(beforeStoriesBytes);
      result.storyEdits = [];
      for (const story of stories) {
        phase(story.kind + '-equation-edit');
        await openEquation(story.text, story.text);
        const before = await currentStory();
        assertStory(before, story);
        assert.equal(await input.inputValue(), story.text);
        await input.fill(story.replacement);
        await applyEquation({ target: story.kind, part: story.part }, () => formula(story.replacement).waitFor());
        const after = await currentStory();
        assertStory(after, story);
        const bytes = await exportBytes(true), next = await snapshotDocxMath(bytes);
        const index = previousStories.stories[story.part].findIndex(equation => parseFixtureXml(equation.xml).documentElement.textContent === story.text);
        assert.ok(index >= 0, `${story.part} has the selected equation`);
        const expected = parseFixtureXml(previousStories.stories[story.part][index].xml);
        const leaf = Array.from(expected.getElementsByTagNameNS(OMML_NS, 't')).find(node => node.textContent === story.text);
        assert.ok(leaf);
        leaf.textContent = story.replacement;
        assertMathSnapshotEqual(next, previousStories, { except: [{ part: story.part, index }] });
        assert.deepEqual(next.stories[story.part][index].tree, canonicalXml(expected.documentElement));
        const document = parseFixtureXml(await (await JSZip.loadAsync(bytes)).file('word/document.xml').async('string'));
        assert.deepEqual(canonicalXml(document.getElementsByTagNameNS(WORD_NS, 'body')[0]), bodyBeforeStories,
          'Header/footer formula editing must not modify any body text, formatting, structure or equation');
        result.storyEdits.push({ kind: story.kind, part: story.part, expectedRefId: story.refId, before, after });
        previousStories = next;
        result.checks.push(`The ${story.kind} formula activates its own story and changes only that story's selected equation`);
      }
    }
    result.visibleMath = await engine.locator('.superdoc-page math').count();
    check(result.visibleMath < fixture.expectedBodyEquations, 'The native view retains a bounded window instead of painting every distant equation');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    result.phase = 'complete';
    console.log('PASS OMML', caseName, result.actualEngine, result.checks);
  } catch (error) {
    result.failures.push(String(error.stack ?? error));
    result.consoleMessages = consoleMessages;
    result.failedScripts = failedScripts;
    result.diagnostic = await page.evaluate(() => {
      const root = document.querySelector('[data-superdoc-scroll="omml-file"]'), session = root?.__docxSession;
      return { status: session?.status, dirty: session?.dirty, saving: session?.saving,
        engineClass: root?.className, activeElement: document.activeElement?.outerHTML.slice(0, 800),
        inline: document.querySelector('[data-docx-equation-editor]')?.innerText,
        panel: document.querySelector('[data-docx-equation-tools]')?.innerText,
        math: [...(root?.querySelectorAll('.superdoc-page math') ?? [])].slice(0, 20).map(math => ({ text: math.textContent, xml: math.outerHTML.slice(0, 1200) })),
        camera: window.__rf?.getViewport(), transform: document.querySelector('.react-flow__viewport')
          ? getComputedStyle(document.querySelector('.react-flow__viewport')).transform : null };
    }).catch(error => ({ failed: String(error) }));
    const nativeTrace = await page.evaluate(() => window.__ommlNativeTrace ?? []).catch(() => []);
    result.activeStory = await currentStory().catch(error => ({ failed: String(error) }));
    if (nativeTrace.length) result.nativeTrace = nativeTrace;
    await page.screenshot({ path: path.join(path.dirname(output), caseName + '-failure.png') }).catch(() => {});
    console.error('FAIL OMML', caseName, result.actualEngine, result.phase, error);
  } finally {
    result.browserErrors = errors;
    await context.close();
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  }
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  report.environment = { viewport: '1540x1020', deviceScaleFactor: 1, node: process.version,
    copies, app: process.env.APP_URL ? 'external-server' : 'isolated-vite',
    actionTimingProtocol: 'Node performance.now end-to-end wallclock, includes Playwright transport and explicit readiness waits; separate from browser input latency' };
  const selectedEngine = process.env.DOCX_OMML_ENGINE === 'cjk' ? 'legacy' : process.env.DOCX_OMML_ENGINE;
  const selectedCases = scenarios.filter(candidate => (!selectedEngine || candidate.expectedEngine === selectedEngine)
    && (!process.env.DOCX_OMML_CASE || candidate.caseName === process.env.DOCX_OMML_CASE));
  assert.ok(selectedCases.length, 'DOCX_OMML_ENGINE and DOCX_OMML_CASE must select at least one defined scenario');
  for (const candidate of selectedCases) {
    await scenario(candidate);
  }
  assert.equal(report.scenarios.flatMap(result => result.failures).length, 0, 'See ' + output);
} finally {
  await browser?.close();
  await server?.close();
}
