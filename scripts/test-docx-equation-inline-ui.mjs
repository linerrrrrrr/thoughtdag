// Exercise the actual in-page caret and keyboard path on both native DOCX
// engines. Expected saved math comes from independent OOXML fixture constants.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  OMML_NS, OMML_CASES, canonicalXml, parseFixtureXml,
  createDocxOmmlFixture, snapshotDocxMath, assertMathSnapshotEqual,
} from './fixtures/docx-omml-fixture.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const output = path.resolve(process.env.DOCX_INLINE_OUTPUT ?? 'local-tests/docx-equation-inline/result.json');
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = process.env.APP_URL ? undefined : await createTestServer({
  logLevel: 'error', server: { hmr: false, watch: null, open: false },
});
await server?.listen();
const origin = process.env.APP_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
const report = { scenarios: [] };
await mkdir(path.dirname(output), { recursive: true });
let browser;

const scenarios = [
  { name: 'standard-body', cjk: false, storyMath: false, engine: 'standard' },
  { name: 'cjk-stories', cjk: true, storyMath: true, engine: 'legacy' },
];

async function scenario({ name, cjk, storyMath, engine: expectedEngine }) {
  const fixture = await createDocxOmmlFixture({ cjk, storyMath, copies: 20 });
  const original = await snapshotDocxMath(fixture.buffer);
  const opening = cjk ? '中文 公式编辑验收 mixed content.' : 'Native equation editing acceptance.';
  const result = { name, expectedEngine, phase: 'start', checks: [], failures: [], geometry: [] };
  report.scenarios.push(result);
  const phase = value => { result.phase = value; console.log(`${name}: ${value}`); };
  const check = (condition, message) => { assert.ok(condition, message); result.checks.push(message); };
  const context = await browser.newContext({ viewport: { width: 1540, height: 1020 },
    deviceScaleFactor: 1, locale: cjk ? 'zh-CN' : 'en', reducedMotion: 'reduce', serviceWorkers: 'block' });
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
  const errors = [], consoleMessages = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (consoleMessages.length >= 40) consoleMessages.shift();
    consoleMessages.push({ phase: result.phase, type: message.type(), text: message.text().slice(0, 1200) });
  });
  const engine = page.locator('[data-superdoc-scroll="inline-file"]');
  const editor = page.locator('[data-docx-equation-editor]');
  const input = page.locator('[data-docx-equation-input]');
  const preview = page.locator('[data-docx-equation-preview]');
  // Exclude the draft projection so native repaint assertions cannot pass on
  // the editor's own preview (which is now inside the native document root).
  const formula = text => engine.locator('.superdoc-page math').filter({
    hasText: new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'),
  }).first();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const nativeVersion = () => engine.evaluate(root => root.__docxSession.instance.ui.document.getVersion());
  const nativeReady = () => page.waitForFunction(() => {
    const root = document.querySelector('[data-superdoc-scroll="inline-file"]');
    return root?.__docxSession?.status === 'ready' && root.querySelector('.superdoc-page math');
  });
  const focusIsInline = () => page.waitForFunction(() => {
    const root = document.querySelector('[data-superdoc-scroll="inline-file"]'), session = root?.__docxSession;
    const input = document.querySelector('[data-docx-equation-input]');
    return input instanceof HTMLInputElement && input.namespaceURI === 'http://www.w3.org/1999/xhtml'
      && document.activeElement === input && session?.instance.element.contains(input)
      && !!input.closest('[data-docx-equation-preview]');
  });
  const openPreview = async () => {
    await page.locator('[data-docx-preview]').waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 }));
    await page.waitForFunction(() => {
      const element = document.querySelector('.react-flow__viewport');
      if (!element || document.querySelector('[data-reading-zoom-pending]')) return false;
      const matrix = new DOMMatrix(getComputedStyle(element).transform);
      return Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.e) < .01 && Math.abs(matrix.f) < .01;
    });
    await page.locator('[data-docx-preview]').getByText(opening, { exact: true }).first().click();
    await nativeReady();
    await engine.locator('.superdoc-text-run').filter({ hasText: opening }).first().click();
    await page.locator('[data-docx-toolbar]').waitFor();
    const actual = await engine.evaluate(root => root.classList.contains('docx-cjk-editor') ? 'legacy' : 'standard');
    assert.equal(actual, expectedEngine, 'The fixture must exercise its intended native engine');
    result.actualEngine = actual;
    await settle();
  };
  const selectField = async value => {
    if (await input.inputValue() !== value) {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await preview.locator('[data-omml-field]').filter({ hasText: new RegExp('^' + escaped + '$') }).first().click();
      await page.waitForFunction(value => document.querySelector('[data-docx-equation-input]')?.value === value, value);
    }
    await focusIsInline();
  };
  const openEquation = async (text, fieldValue) => {
    await formula(text).scrollIntoViewIfNeeded();
    await settle();
    const box = await formula(text).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'The native equation is mounted and visible before double-click');
    // Native selection layers own the click target. Use the actual painted
    // coordinates rather than forcing a synthetic event on hidden MathML.
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await editor.waitFor();
    await focusIsInline();
    await settle();
    // Double-click chooses the slot nearest the pointer. Tests that edit a
    // particular numerator must select that slot instead of assuming the
    // equation's center always activates its first field.
    if (fieldValue !== undefined) await selectField(fieldValue);
    return box;
  };
  const assertInlineGeometry = async (text, label) => {
    const native = await formula(text).evaluate(element => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
        fontSize: getComputedStyle(element).fontSize };
    });
    const metrics = await editor.evaluate(element => {
      const rect = target => {
        const box = target.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      const field = element.querySelector('[data-docx-equation-input]');
      const preview = element.querySelector('[data-docx-equation-preview]');
      const session = document.querySelector('[data-superdoc-scroll="inline-file"]')?.__docxSession;
      return { inline: element.hasAttribute('data-docx-equation-inline'), input: rect(field), preview: rect(preview),
        inPreview: preview.contains(field), inNativeRoot: session.instance.element.contains(field),
        htmlInput: field instanceof HTMLInputElement, inputNamespace: field.namespaceURI,
        fieldValue: field.value,
        inputFontSize: getComputedStyle(field).fontSize, previewFontSize: getComputedStyle(preview).fontSize,
        active: document.activeElement === field, detachedFieldRows: element.querySelectorAll('.docx-equation-field-row').length,
        hitIsInput: field.contains(document.elementFromPoint(rect(field).left + Math.min(3, rect(field).width / 2),
          rect(field).top + rect(field).height / 2)) };
    });
    result.geometry.push({ label, native, ...metrics });
    assert.ok(metrics.inline && metrics.inPreview && metrics.inNativeRoot,
      'The editable field lives in the equation on the native document surface');
    assert.ok(metrics.htmlInput, 'The active field is a native HTMLInputElement, not an input-shaped MathML element');
    assert.equal(metrics.inputNamespace, 'http://www.w3.org/1999/xhtml', 'The equation field belongs to the HTML namespace');
    assert.ok(metrics.active && metrics.hitIsInput, 'The equation caret owns focus and pointer input at its painted position');
    assert.equal(metrics.detachedFieldRows, 0, 'There is no separate parameter input row below the equation');
    assert.ok(metrics.input.width > 0 && metrics.input.height > 0, 'The actual editable input is visibly sized');
    assert.ok(metrics.input.left >= metrics.preview.left - 2 && metrics.input.right <= metrics.preview.right + 2
      && metrics.input.top >= metrics.preview.top - 2 && metrics.input.bottom <= metrics.preview.bottom + 2,
    'The input caret is inside the rendered equation, not in a detached form');
    assert.ok(Math.abs(metrics.preview.left - native.left) < 24
      && metrics.preview.top < native.bottom + 16 && metrics.preview.bottom > native.top - 16,
    'The formula editing surface overlaps the original equation location');
    return { native, ...metrics };
  };
  const nativeDimensions = text => formula(text).evaluate(element => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
  const waitForPaintedZoom = async (text, baseline, ratio, zoom) => {
    // The published zoom can advance before native pages repaint. Require
    // the actual source equation to reach the expected size and then remain
    // stable for three animation frames, without a fixed delay.
    await engine.evaluate(root => { delete root.__inlineZoomSample; });
    await page.waitForFunction(({ text, baseline, ratio, zoom }) => {
      const root = document.querySelector('[data-superdoc-scroll="inline-file"]');
      const source = [...(root?.querySelectorAll('.superdoc-page math') ?? [])].find(math => math.textContent === text);
      if (!source || Math.abs(root.__docxSession.viewport.getSnapshot().value - zoom) > .01) return false;
      const rect = source.getBoundingClientRect();
      const expected = { width: baseline.width * ratio, height: baseline.height * ratio };
      if (!rect.width || !rect.height || ['width', 'height'].some(dimension =>
        Math.abs(rect[dimension] - expected[dimension]) > Math.max(.4, expected[dimension] * .04))) {
        delete root.__inlineZoomSample;
        return false;
      }
      const previous = root.__inlineZoomSample;
      const stable = previous && ['left', 'top', 'width', 'height'].every(dimension => Math.abs(rect[dimension] - previous[dimension]) < .15);
      const sample = { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
        frames: stable ? previous.frames + 1 : 1 };
      root.__inlineZoomSample = sample;
      return sample.frames >= 3;
    }, { text, baseline, ratio, zoom }, { polling: 'raf' });
    await engine.evaluate(root => { delete root.__inlineZoomSample; });
  };
  const cancel = async () => {
    await page.locator('[data-docx-cancel-equation]').click();
    await editor.waitFor({ state: 'detached' });
    await settle();
  };
  const beginInsertion = async () => {
    await engine.locator('.superdoc-text-run').filter({ hasText: opening }).first().click();
    await page.keyboard.press('End');
    await settle();
    await page.keyboard.press('Alt+=');
    await editor.waitFor();
    await focusIsInline();
    assert.equal(await input.inputValue(), '', 'Alt+= opens an empty equation at the document caret');
  };
  const previewText = () => preview.evaluate(root => {
    const clone = root.cloneNode(true);
    for (const sizer of clone.querySelectorAll('.docx-equation-input-sizer, [data-omml-input-sizer]')) sizer.remove();
    for (const field of clone.querySelectorAll('input')) field.replaceWith(field.value);
    return clone.textContent.replaceAll('□', '').trim();
  });
  const exportBytes = async () => {
    const download = page.waitForEvent('download');
    await page.locator('[data-docx-export]').click();
    return readFile(await (await download).path());
  };
  const nativeHistory = async command => {
    await page.locator('[data-docx-tab="text"]').click();
    await page.locator(`[data-docx-command="${command}"]`).click();
    await settle();
  };
  const completeWithKeyboard = async paintedText => {
    await focusIsInline();
    await input.press('Control+Enter');
    await editor.waitFor({ state: 'detached' });
    await formula(paintedText).waitFor();
    await page.waitForFunction(async () => {
      const instance = document.querySelector('[data-superdoc-scroll="inline-file"]')?.__docxSession?.instance;
      const { isDocxInputTarget } = await import('/src/lib/docx-input-boundary.ts');
      return instance && isDocxInputTarget(instance, document.activeElement);
    });
  };

  try {
    phase('load-application');
    await page.goto(origin);
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await page.evaluate(({ content, size }) => {
      const node = { id: 'inline-node', type: 'thought', position: { x: 80, y: 115 }, width: 890, height: 800,
        dragHandle: '.drag-handle', data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0,
          tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
          attachments: [{ id: 'inline-file', name: 'Inline-equations.docx', content, size,
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] } };
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setCanvasDetail('full');
      window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
      window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    }, { content: fixture.buffer.toString('base64'), size: fixture.buffer.length });
    await openPreview();

    phase('navigation-only-structure-exit');
    const navigationVersion = await nativeVersion();
    await openEquation('ab', 'b');
    await input.press('End');
    await input.press('ArrowRight');
    await focusIsInline();
    assert.equal(await input.inputValue(), '', 'ArrowRight at the denominator boundary reaches the insertion point after the fraction');
    assert.equal(await input.evaluate(field => !!field.closest('mfrac')), false,
      'The insertion caret is outside the fraction rather than inside its denominator');
    assert.equal(await preview.locator('mfrac').count(), 1);
    assert.equal(await previewText(), 'ab', 'Moving out of a structure leaves its mathematical content unchanged');
    assert.equal(await page.locator('[data-docx-apply-equation]').isDisabled(), true,
      'A navigation-only insertion point does not make the equation dirty');
    assert.equal(await page.locator('[data-docx-equation-undo]').isDisabled(), true,
      'Moving the caret out of a structure creates no local content history');
    assert.equal(await nativeVersion(), navigationVersion, 'Direction-key navigation creates no native transaction before completion');
    await input.press('Enter');
    await editor.waitFor({ state: 'detached' });
    assert.equal(await nativeVersion(), navigationVersion, 'Completing a navigation-only session does not insert an empty OMML run');
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), original);
    await openEquation('ab', 'a');
    await input.press('Home');
    await input.press('ArrowLeft');
    await focusIsInline();
    assert.equal(await input.inputValue(), '', 'ArrowLeft at the numerator boundary reaches the insertion point before the fraction');
    assert.equal(await input.evaluate(field => !!field.closest('mfrac')), false);
    assert.equal(await previewText(), 'ab');
    assert.equal(await page.locator('[data-docx-apply-equation]').isDisabled(), true);
    assert.equal(await page.locator('[data-docx-equation-undo]').isDisabled(), true);
    assert.equal(await nativeVersion(), navigationVersion);
    await cancel();
    assert.equal(await nativeVersion(), navigationVersion, 'Cancelling navigation-only editing creates no native transaction');
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), original);
    check(true, 'Left/right structure exits retain a real document caret without changing OMML, dirty state or history');

    phase('edit-after-navigation-insertion-point');
    await openEquation('ab', 'b');
    await input.press('End');
    await input.press('ArrowRight');
    await focusIsInline();
    assert.equal(await input.inputValue(), '');
    await selectField('a');
    await input.fill('c');
    await completeWithKeyboard('cb');
    const afterNavigationEdit = await snapshotDocxMath(await exportBytes());
    const expectedNavigationEdit = parseFixtureXml(OMML_CASES[1].xml);
    expectedNavigationEdit.getElementsByTagNameNS(OMML_NS, 'num')[0].getElementsByTagNameNS(OMML_NS, 't')[0].textContent = 'c';
    assertMathSnapshotEqual(afterNavigationEdit, original, { except: [{ part: 'word/document.xml', index: 1 }] });
    assert.deepEqual(afterNavigationEdit.stories['word/document.xml'][1].tree, canonicalXml(expectedNavigationEdit.documentElement),
      'Editing a different argument after leaving the structure changes only its text leaf, without persisting a temporary empty run');
    await nativeHistory('undo');
    await formula('cb').waitFor({ state: 'detached' });
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), original);
    check(true, 'Returning from a temporary insertion point to edit an argument preserves the original OMML structure');

    phase('cancel-ime-candidate-at-navigation-insertion-point');
    await openEquation('ab', 'b');
    await input.press('End');
    await input.press('ArrowRight');
    await focusIsInline();
    assert.equal(await input.inputValue(), '');
    const compositionVersion = await nativeVersion();
    await input.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true })));
    const compositionInput = async value => {
      await input.evaluate((element, value) => {
        // Bypass React's value tracker exactly as native input does, then
        // deliver a composing InputEvent. Merely dispatching keydown does
        // not exercise cancellation after a candidate changed the model.
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(element, value);
        element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText',
          data: value, isComposing: true }));
      }, value);
      await page.waitForFunction(value => {
        const field = document.querySelector('[data-docx-equation-input]');
        const sizer = document.querySelector('[data-docx-equation-preview] .docx-equation-input-sizer');
        return field?.value === value && sizer?.textContent === (value || '□');
      }, value);
    };
    await compositionInput('n');
    await focusIsInline();
    await compositionInput('');
    await input.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true })));
    await focusIsInline();
    await page.waitForFunction(() => document.querySelector('[data-docx-apply-equation]')?.disabled
      && document.querySelector('[data-docx-equation-undo]')?.disabled);
    assert.equal(await previewText(), 'ab', 'Cancelling the composed candidate restores the pre-composition formula');
    assert.equal(await nativeVersion(), compositionVersion);
    await input.press('Enter');
    await editor.waitFor({ state: 'detached' });
    assert.equal(await nativeVersion(), compositionVersion, 'Completing after IME cancellation does not create a native edit');
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), original);
    check(true, 'A composing candidate followed by cancellation at a temporary insertion point leaves no dirty state, history or empty OMML run');

    phase('in-page-caret-and-field-navigation');
    await openEquation('ab', 'a');
    await assertInlineGeometry('ab', 'initial');
    assert.equal(await input.inputValue(), 'a');
    const version = await nativeVersion();
    // A double-click inside the real field selects text, without triggering
    // the native formula-opening listener again and replacing the draft.
    await input.fill('n+1');
    await input.dblclick();
    assert.equal(await editor.count(), 1);
    assert.equal(await input.inputValue(), 'n+1');
    await focusIsInline();
    await input.press('Tab');
    assert.equal(await input.inputValue(), 'b', 'Tab enters the denominator inside the formula');
    await input.press('Shift+Tab');
    assert.equal(await input.inputValue(), 'n+1', 'Shift+Tab returns to the numerator');
    await input.press('ArrowDown');
    assert.equal(await input.inputValue(), 'b', 'ArrowDown enters the denominator');
    await input.press('ArrowUp');
    assert.equal(await input.inputValue(), 'n+1', 'ArrowUp returns to the numerator');
    await focusIsInline();
    assert.equal(await nativeVersion(), version, 'Field navigation and typing keep native history unchanged until completion');
    check(true, 'Double-click and field navigation keep the real caret inside the document formula');

    phase('local-undo-ime-and-retained-draft');
    await input.fill('\\lambda');
    await input.press('Space');
    assert.equal(await input.inputValue(), 'λ', 'Space expands a math autocorrect command in the active slot');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), '\\lambda', 'Shortcut expansion is one local undo step');
    await input.press('Control+Shift+z');
    assert.equal(await input.inputValue(), 'λ');
    await input.fill('\\alpha');
    await input.evaluate(element => {
      for (const key of [' ', 'Enter', 'Escape']) element.dispatchEvent(new KeyboardEvent('keydown', {
        key, ctrlKey: key === 'Enter', isComposing: true, bubbles: true, cancelable: true,
      }));
    });
    check(await editor.isVisible() && await input.inputValue() === '\\alpha',
      'Composing Space, Enter and Escape do not expand, commit or dismiss the equation');
    assert.equal(await nativeVersion(), version);
    await input.fill('n+1');
    await input.press('Escape');
    await editor.waitFor({ state: 'detached' });
    await openEquation('ab', 'n+1');
    assert.equal(await input.inputValue(), 'n+1', 'Escape retains the draft for the same native formula');
    await engine.locator('.superdoc-text-run').filter({ hasText: opening }).first().click();
    await editor.waitFor({ state: 'detached' });
    await openEquation('ab', 'n+1');
    assert.equal(await input.inputValue(), 'n+1', 'Outside click retains the draft without a hidden native commit');
    assert.equal(await nativeVersion(), version);
    await cancel();
    await openEquation('ab', 'a');
    assert.equal(await input.inputValue(), 'a', 'Explicit cancel discards the local draft');
    await cancel();

    phase('document-zoom-and-source-alignment');
    await page.evaluate(() => document.fonts.ready);
    const beforeZoom = await nativeDimensions('ab');
    const previousZoom = await engine.evaluate(root => root.__docxSession.viewport.getSnapshot().value);
    await engine.evaluate(root => root.__docxSession.viewport.setZoom(100));
    await waitForPaintedZoom('ab', beforeZoom, 100 / previousZoom, 100);
    const nativeAt100 = await nativeDimensions('ab');
    await engine.evaluate(root => root.__docxSession.viewport.setZoom(75));
    await waitForPaintedZoom('ab', nativeAt100, .75, 75);
    await openEquation('ab', 'a');
    const geometryAt75 = await assertInlineGeometry('ab', 'document-75-percent');
    await engine.evaluate(root => root.__docxSession.viewport.setZoom(100));
    await waitForPaintedZoom('ab', nativeAt100, 1, 100);
    await focusIsInline();
    const geometryAt100 = await assertInlineGeometry('ab', 'document-100-percent-live-change');
    assert.equal(geometryAt75.fieldValue, 'a');
    assert.equal(geometryAt100.fieldValue, 'a', 'Changing zoom preserves the same active mathematical argument');
    const zoomRatios = { inputWidth: geometryAt100.input.width / geometryAt75.input.width,
      inputHeight: geometryAt100.input.height / geometryAt75.input.height,
      sourceWidth: (geometryAt100.native.right - geometryAt100.native.left) / (geometryAt75.native.right - geometryAt75.native.left),
      sourceHeight: (geometryAt100.native.bottom - geometryAt100.native.top) / (geometryAt75.native.bottom - geometryAt75.native.top) };
    result.zoomRatios = zoomRatios;
    assert.ok(Math.abs(zoomRatios.inputWidth / zoomRatios.sourceWidth - 1) <= .15
      && Math.abs(zoomRatios.inputHeight / zoomRatios.sourceHeight - 1) <= .15,
    'The same active input scales with the actually painted native formula, not just the published zoom value');
    await editor.screenshot({ path: path.join(path.dirname(output), `${name}-inline-caret.png`) });
    await cancel();
    check(true, 'Formula caret remains attached to its source through document zoom');

    phase('keyboard-shortcut-structures');
    for (const sample of [
      { input: '\\alpha', text: 'α' }, { input: '\\tau', text: 'τ' },
      { input: 'a/b', structure: 'mfrac', text: 'ab' },
      { input: 'x^2', structure: 'msup', text: 'x2' },
      { input: 'x_1', structure: 'msub', text: 'x1' },
      { input: '\\sqrt{x}', structure: 'msqrt', text: 'x' },
      { input: '\\frac', structure: 'mfrac', text: '' },
    ]) {
      await beginInsertion();
      const before = await nativeVersion();
      await input.pressSequentially(sample.input);
      await input.press('Space');
      await focusIsInline();
      if (sample.structure) assert.equal(await preview.locator(sample.structure).count(), 1, `${sample.input} constructs an editable structure`);
      assert.equal(await previewText(), sample.text, `${sample.input} displays the expected mathematical content`);
      assert.equal(await nativeVersion(), before, 'Unfinished shortcut editing does not write the document');
      await cancel();
    }
    await beginInsertion();
    await input.pressSequentially('\\unknown');
    await input.press('Space');
    assert.equal(await input.inputValue(), '\\unknown ', 'An unknown command remains literal input');
    await cancel();
    check(true, 'Real keyboard Space builds symbols, fractions, scripts and radicals in the document equation');

    phase('native-commit-history-and-fidelity');
    await openEquation('ab', 'a');
    await input.fill('n+1');
    await completeWithKeyboard('n+1b');
    const expectedFraction = parseFixtureXml(OMML_CASES[1].xml);
    expectedFraction.getElementsByTagNameNS(OMML_NS, 'num')[0].getElementsByTagNameNS(OMML_NS, 't')[0].textContent = 'n+1';
    const edited = await snapshotDocxMath(await exportBytes());
    assertMathSnapshotEqual(edited, original, { except: [{ part: 'word/document.xml', index: 1 }] });
    assert.deepEqual(edited.stories['word/document.xml'][1].tree, canonicalXml(expectedFraction.documentElement));
    await nativeHistory('undo');
    await formula('n+1b').waitFor({ state: 'detached' });
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), original);
    await nativeHistory('redo');
    await formula('n+1b').waitFor();
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), edited);
    check(true, 'Keyboard completion writes one native undo step and preserves all unedited OMML and math properties');

    phase('shortcut-created-native-equation');
    await beginInsertion();
    await input.pressSequentially('u/v');
    await input.press('Space');
    await completeWithKeyboard('uv');
    const inserted = await snapshotDocxMath(await exportBytes());
    const equations = inserted.stories['word/document.xml'];
    const insertedIndex = equations.findIndex(equation => parseFixtureXml(equation.xml).documentElement.textContent === 'uv');
    assert.ok(insertedIndex >= 0, 'The shortcut creates a real OMML equation in the exported document');
    const insertedRoot = parseFixtureXml(equations[insertedIndex].xml).documentElement;
    assert.equal(insertedRoot.getElementsByTagNameNS(OMML_NS, 'f').length, 1);
    assert.equal(insertedRoot.getElementsByTagNameNS(OMML_NS, 'num')[0].textContent, 'u');
    assert.equal(insertedRoot.getElementsByTagNameNS(OMML_NS, 'den')[0].textContent, 'v');
    assertMathSnapshotEqual({ ...inserted, stories: { ...inserted.stories,
      'word/document.xml': equations.filter((_, index) => index !== insertedIndex) } }, edited);
    check(true, 'A keyboard-created fraction exports as editable OMML and leaves neighboring equations intact');

    phase('save-and-reopen');
    await page.locator('[data-docx-save]').click();
    await page.waitForFunction(() => {
      const session = document.querySelector('[data-superdoc-scroll="inline-file"]')?.__docxSession;
      return session?.attachment.editedDocxRevision && !session.dirty && !session.saving;
    });
    await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), inserted);
    await page.reload();
    await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
    await openPreview();
    await formula('n+1b').waitFor();
    await formula('uv').waitFor();
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), inserted);
    await openEquation('uv');
    await assertInlineGeometry('uv', 'saved-and-reopened');
    await cancel();
    check(true, 'Saved formulas reopen as native editable math with the same structure and local caret');

    phase('read-only-invalidation');
    await openEquation('uv');
    await input.fill('unsaved');
    await engine.evaluate(root => root.__docxSession.instance.setDocumentMode('viewing'));
    await editor.waitFor({ state: 'detached' });
    await engine.evaluate(root => root.__docxSession.instance.setDocumentMode('editing'));
    await engine.locator('.superdoc-text-run').filter({ hasText: opening }).first().click();
    await page.locator('[data-docx-toolbar]').waitFor();
    assertMathSnapshotEqual(await snapshotDocxMath(await exportBytes()), inserted);
    check(true, 'Changing to read-only dismisses the caret without applying an unsaved equation draft');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    result.phase = 'complete';
    console.log('PASS inline equation', name, result.checks);
  } catch (error) {
    result.failures.push(String(error.stack ?? error));
    result.consoleMessages = consoleMessages;
    result.diagnostic = await page.evaluate(() => {
      const root = document.querySelector('[data-superdoc-scroll="inline-file"]'), session = root?.__docxSession;
      const input = document.querySelector('[data-docx-equation-input]');
      return { status: session?.status, dirty: session?.dirty, mode: session?.instance.ui.document.getSnapshot().mode,
        activeElement: document.activeElement?.outerHTML.slice(0, 1600), value: input?.value,
        htmlInput: input instanceof HTMLInputElement, inputNamespace: input?.namespaceURI,
        editor: document.querySelector('[data-docx-equation-editor]')?.outerHTML.slice(0, 10000),
        nativeMath: [...(root?.querySelectorAll('.superdoc-page math') ?? [])].slice(0, 8).map(math => ({
          text: math.textContent, html: math.outerHTML.slice(0, 1200), rect: math.getBoundingClientRect().toJSON(),
        })), camera: window.__rf?.getViewport() };
    }).catch(error => ({ failed: String(error) }));
    await page.screenshot({ path: path.join(path.dirname(output), `${name}-failure.png`) }).catch(() => {});
    console.error('FAIL inline equation', name, result.phase, error);
  } finally {
    result.browserErrors = errors;
    await context.close();
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  }
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  report.environment = { viewport: '1540x1020', node: process.version, app: process.env.APP_URL ? 'external-server' : 'isolated-vite' };
  const selected = scenarios.filter(candidate => !process.env.DOCX_INLINE_CASE || candidate.name === process.env.DOCX_INLINE_CASE);
  assert.ok(selected.length, 'DOCX_INLINE_CASE must name a defined scenario');
  for (const candidate of selected) await scenario(candidate);
  assert.equal(report.scenarios.flatMap(result => result.failures).length, 0, 'See ' + output);
} finally {
  await browser?.close();
  await server?.close();
}
