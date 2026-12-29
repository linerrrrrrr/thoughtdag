// Browser acceptance for runnable editing, geometry, details and execution state.
// The transport is controlled; real Python and shell coverage stays in test-runnable-nodes-ui.mjs.
import { clickNodeAction } from './fixtures/node-header-actions.mjs';
import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { installRunnableRunnerFixture, readRunnableDraft, replaceRunnableSource } from './fixtures/runnable-workspace.mjs';

const home = await mkdtemp(join(tmpdir(), 'thoughtdag-runnable-workspace-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '1';
const outputDir = 'local-tests/runnable-workspace';
await mkdir(outputDir, { recursive: true });
const checks = [], errors = [], measurements = [], consoleMessages = [];
const check = label => { checks.push(label); console.log('PASS', label); };
const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `${label}: expected ${expected}, received ${actual}`);
let server, browser, page, runner;

try {
  server = await createServer({ mode: 'test', logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const executablePath = process.env.CHROME_PATH || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync);
  assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 }, locale: 'zh-CN',
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(60000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type()) && consoleMessages.length < 100) {
      consoleMessages.push({ type: message.type(), text: message.text(), location: message.location() });
    }
  });
  await page.route('**/*', route => new URL(route.request().url()).origin !== origin
    ? route.fulfill({ json: {} }) : route.continue());
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [] } }));
  runner = await installRunnableRunnerFixture(page);
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.canvasDetail', 'full');
    if (!localStorage.getItem('thoughtdag.lang')) localStorage.setItem('thoughtdag.lang', 'zh');
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__projects && window.__ui && window.__rf);
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setCanvasDetail('full');
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-landing-page] [data-landing-document]').click(),
  ]);
  await chooser.setFiles({ name: 'workspace-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Runnable workspace fixture') });
  await page.locator('[data-file-text-preview]').first().waitFor();
  const closeReader = page.locator('[data-material-reader-close]');
  if (await closeReader.isVisible()) await closeReader.click();
  await page.locator('[data-creation-trigger="code"]').click();
  await page.locator('[data-content-palette] [data-create-runnable="python"]').click();
  const nodeId = await page.evaluate(() => window.__store.getState().nodes.at(-1).id);
  const card = () => page.locator(`.react-flow__node[data-id="${nodeId}"] [data-runnable-node="python"]`);
  const panel = () => page.locator(`[data-focus-panel][data-focus-node-id="${nodeId}"]`);
  const workspace = surface => surface === 'node' ? card().locator('[data-runnable-workspace="node"]')
    : panel().locator('[data-runnable-workspace="panel"]');
  const divider = surface => workspace(surface).locator('[data-runnable-divider]');
  const settle = async () => {
    // Camera publication deliberately defers the final reading scale. Pointer
    // tests must wait for that real layout boundary, not just two paint frames.
    await page.waitForFunction(() => !document.querySelector('[data-reading-zoom-pending]'));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const data = () => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id)?.data, nodeId);
  const ratio = surface => divider(surface).getAttribute('aria-valuenow').then(Number);
  const edit = async surface => {
    await workspace(surface).locator('[data-runnable-edit]').click();
    await workspace(surface).locator('[data-runnable-source] .monaco-editor').waitFor({ state: 'visible' });
  };
  const openPanel = async () => {
    await clickNodeAction(card(), '[data-node-details]');
    await workspace('panel').waitFor({ state: 'visible' });
    await settle();
  };
  const closePanel = async () => {
    await panel().locator('[data-node-details-close]').click();
    await panel().waitFor({ state: 'detached' });
    await settle();
  };
  const geometry = async surface => {
    await settle();
    const [whole, handle, node] = await Promise.all([workspace(surface), divider(surface), card()].map(locator => locator.boundingBox()));
    assert.ok(whole && handle && node, `${surface}: workspace, divider and node are rendered.`);
    return { whole, handle, node, ratio: await ratio(surface) };
  };
  const startDrag = async (surface, delta) => {
    const box = await divider(surface).boundingBox();
    assert.ok(box, `${surface}: divider is visible.`);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + delta, { steps: 8 });
    await settle();
  };
  const drag = async (surface, delta) => {
    await startDrag(surface, delta);
    await page.mouse.up();
    await settle();
  };

  const initialSource = Array.from({ length: 42 }, (_, index) => `value_${index} = ${index}  # Long source fixture`).join('\n');
  await page.evaluate(({ nodeId, source }) => {
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === nodeId ? {
      ...node, position: { x: 0, y: 0 }, width: 680, height: 700, style: { width: 680, height: 700 },
      data: { ...node.data, question: source, detailLevel: 'full', response: 'Earlier output\n'.repeat(24),
        responses: ['Earlier output\n'.repeat(24)], responseIndex: 0,
        runResult: { source, status: 'success', exitCode: 0, ranAt: new Date().toISOString() } },
    } : node) }));
    window.__rf.setViewport({ x: 80, y: 120, zoom: 1 }, { duration: 0 });
  }, { nodeId, source: initialSource });
  await divider('node').waitFor({ state: 'visible' });
  // New-node placement may still have an animation queued from the palette.
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 120, zoom: 1 }, { duration: 0 }));
  assert.equal(await divider('node').getAttribute('role'), 'separator');
  assert.equal(await divider('node').getAttribute('aria-orientation'), 'horizontal');
  assert.ok(await divider('node').getAttribute('aria-label'));
  const before = await geometry('node');
  await drag('node', 55);
  const resized = await geometry('node');
  assert.ok(resized.handle.y > before.handle.y + 20, 'Dragging grows the code region itself.');
  for (const axis of ['x', 'y', 'width', 'height']) near(resized.node[axis], before.node[axis], 1, `Resizing code keeps node ${axis}`);
  assert.ok(resized.ratio > before.ratio);
  measurements.push({ stage: 'resize', before, after: resized });
  check('The source divider changes code height without moving or resizing the canvas node');

  await divider('node').focus();
  const keyboardBefore = await ratio('node');
  await page.keyboard.press('ArrowUp');
  assert.ok(await ratio('node') < keyboardBefore, 'ArrowUp changes the code allocation.');
  await page.keyboard.press('Home');
  const minimum = await ratio('node');
  await page.keyboard.press('End');
  const maximum = await ratio('node');
  assert.ok(minimum < maximum && minimum >= 0 && maximum <= 100);
  await page.keyboard.press('ArrowDown');
  near(await ratio('node'), maximum, 0.1, 'The separator stays within its maximum');
  await divider('node').dblclick();
  const savedRatio = await ratio('node');
  await startDrag('node', 50);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle();
  near(await ratio('node'), savedRatio, 0.1, 'Escape cancels the pending resize');
  check('Keyboard adjustment, bounds, reset and Escape share one separator contract');

  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 120, zoom: .6 }, { duration: 0 }));
  const zoomBefore = await geometry('node');
  await drag('node', 30);
  const zoomAfter = await geometry('node');
  measurements.push({ stage: 'zoom-resize', before: zoomBefore, after: zoomAfter });
  assert.ok(zoomAfter.handle.y > zoomBefore.handle.y + 10, 'Zoomed dragging changes the visible source height.');
  for (const axis of ['x', 'y', 'width', 'height']) near(zoomAfter.node[axis], zoomBefore.node[axis], 1, `Zoomed resizing keeps node ${axis}`);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 120, zoom: 1 }, { duration: 0 }));
  check('Code resizing remains accurate after canvas zoom');

  // Hold the lazy module request so a fast local cache cannot skip loading.
  const loading = Promise.withResolvers();
  await page.route('**/src/lib/runnable-monaco.ts*', async route => {
    await loading.promise;
    await route.continue();
  }, { times: 1 });
  const codeEditor = workspace('node').locator('[data-runnable-code-editor]');
  await workspace('node').locator('[data-runnable-edit]').click();
  try {
    await codeEditor.locator('.runnable-code-loading').waitFor();
    await expectCursor(codeEditor, 'neutral');
  } finally {
    loading.resolve();
  }
  await codeEditor.locator('.monaco-editor').waitFor();
  await expectCursor(codeEditor, 'text');
  const draftSource = 'draft_value = 41\nprint(draft_value + 1)';
  await replaceRunnableSource(page, workspace('node'), draftSource);
  await page.mouse.click(1000, 880);
  await workspace('node').locator('[data-runnable-source]').waitFor({ state: 'detached' });
  assert.equal(await readRunnableDraft(page, nodeId), draftSource);
  assert.equal((await data()).question, initialSource);
  await openPanel();
  near(await ratio('panel'), await ratio('node'), 0.1, 'The panel shares the saved code allocation');
  await edit('panel');
  assert.equal(await readRunnableDraft(page, nodeId), draftSource);
  assert.match(await workspace('panel').locator('.monaco-editor .view-lines').innerText(), /draft_value/);
  await replaceRunnableSource(page, workspace('panel'), '');
  await closePanel();
  await openPanel();
  await edit('panel');
  assert.equal(await readRunnableDraft(page, nodeId), '');
  assert.equal((await data()).question, initialSource);
  check('Node and details share suspended drafts, including an explicitly empty draft');

  await replaceRunnableSource(page, workspace('panel'), 'typed_value: int = "wrong"');
  await workspace('panel').locator('[data-runnable-analysis="ready"]').waitFor();
  await workspace('panel').locator('[data-runnable-diagnostics] summary').click();
  assert.match(await workspace('panel').locator('[data-runnable-diagnostics]').innerText(), /Fixture assignment type mismatch/);
  assert.equal(runner.executions().length, 0, 'Static diagnostics never execute the source.');
  await replaceRunnableSource(page, workspace('panel'), 'fixture');
  await page.keyboard.press('Control+Space');
  const suggest = workspace('panel').locator('.monaco-editor .suggest-widget.visible');
  await suggest.waitFor({ state: 'visible' });
  const suggestionText = await suggest.innerText();
  if (!suggestionText.includes('fixture_value')) {
    const debug = await suggest.evaluate(element => {
      const describe = target => {
        const style = getComputedStyle(target), rect = target.getBoundingClientRect();
        return { tag: target.tagName, className: target.getAttribute('class'), display: style.display, visibility: style.visibility,
          opacity: style.opacity, color: style.color, fontSize: style.fontSize, overflow: style.overflow,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
      };
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), textNodes = [];
      for (let node = walker.nextNode(); node && textNodes.length < 80; node = walker.nextNode()) {
        if (!node.textContent?.trim() || !node.parentElement) continue;
        const ancestors = [];
        for (let parent = node.parentElement; parent && element.contains(parent) && ancestors.length < 6; parent = parent.parentElement) {
          ancestors.push(describe(parent));
        }
        textNodes.push({ text: node.textContent.slice(0, 160), ancestors });
      }
      return { outerHTML: new TextDecoder().decode(new TextEncoder().encode(element.outerHTML).slice(0, 12000)),
        textContent: element.textContent?.slice(0, 2000), textNodes };
    });
    await writeFile(`${outputDir}/suggest-debug.json`, JSON.stringify(debug, null, 2));
  }
  assert.match(suggestionText, /fixture_value/);
  await page.keyboard.press('Escape');
  await suggest.waitFor({ state: 'hidden' });
  assert.equal(await workspace('panel').locator('[data-runnable-source]').isVisible(), true);
  assert.equal(await readRunnableDraft(page, nodeId), 'fixture');
  check('Diagnostics and completion use the language service; suggestion Escape preserves the source editor');

  const nodeCount = await page.evaluate(() => window.__store.getState().nodes.length);
  const historyIndex = await page.evaluate(() => window.__store.getState().historyIndex);
  await replaceRunnableSource(page, workspace('panel'), 'alpha = 1');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.waitForFunction(id => window.__ui.getState().drafts[`runnable:${window.__projects.getState().activeId}:${id}`] === '', nodeId);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), nodeCount);
  assert.ok(await data(), 'Delete inside the editor leaves the node intact.');
  await page.keyboard.press('ControlOrMeta+Z');
  await page.waitForFunction(id => window.__ui.getState().drafts[`runnable:${window.__projects.getState().activeId}:${id}`]?.includes('alpha'), nodeId);
  assert.equal(await page.evaluate(() => window.__store.getState().historyIndex), historyIndex);
  const textarea = workspace('panel').locator('.monaco-editor textarea.inputarea');
  const input = await textarea.count() ? textarea : workspace('panel').locator('.monaco-editor .view-lines');
  await input.dispatchEvent('keydown', { key: 'Escape', code: 'Escape', isComposing: true, keyCode: 229, bubbles: true });
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, isComposing: true, keyCode: 229, bubbles: true });
  assert.equal(await workspace('panel').locator('[data-runnable-source]').isVisible(), true);
  assert.equal((await data()).question, initialSource);
  const draftBeforeFind = await readRunnableDraft(page, nodeId);
  await page.keyboard.press('ControlOrMeta+f');
  const find = workspace('panel').locator('.monaco-editor .find-widget');
  await workspace('panel').locator('.monaco-editor .find-widget.visible[aria-hidden="false"]').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await workspace('panel').locator('.monaco-editor .find-widget.visible').waitFor({ state: 'detached' });
  assert.equal(await find.getAttribute('aria-hidden'), 'true');
  // Monaco keeps the find box mounted and translates it beyond its clipping
  // ancestor. Its own nonzero box is not a reliable visibility assertion.
  const hiddenFind = await find.evaluate(async element => {
    await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = element.getBoundingClientRect();
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    const clippers = [];
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), box = ancestor.getBoundingClientRect();
      const clipsX = /^(hidden|clip|auto|scroll|overlay)$/.test(style.overflowX);
      const clipsY = /^(hidden|clip|auto|scroll|overlay)$/.test(style.overflowY);
      if (clipsX) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (clipsY) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
      if (clipsX || clipsY) clippers.push({ className: ancestor.className, overflowX: style.overflowX,
        overflowY: style.overflowY, x: box.x, y: box.y, width: box.width, height: box.height });
    }
    return { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, clippers,
      clippedWidth: Math.max(0, right - left), clippedHeight: Math.max(0, bottom - top),
      focusInsideFind: element.contains(document.activeElement),
      focusInsideEditor: !!element.closest('.monaco-editor')?.contains(document.activeElement) };
  });
  measurements.push({ stage: 'hidden-find', ...hiddenFind });
  assert.equal(hiddenFind.clippedWidth * hiddenFind.clippedHeight, 0, 'The closed find widget has no visible area after ancestor clipping.');
  assert.equal(hiddenFind.focusInsideFind, false);
  assert.equal(hiddenFind.focusInsideEditor, true, 'Closing find restores focus to the source editor.');
  assert.equal(await workspace('panel').locator('[data-runnable-source]').isVisible(), true,
    'Escape closes the inner find widget before cancelling the source editor.');
  assert.equal(await readRunnableDraft(page, nodeId), draftBeforeFind);
  await page.keyboard.press('Escape');
  await workspace('panel').locator('[data-runnable-source]').waitFor({ state: 'detached' });
  assert.equal(await panel().isVisible(), true, 'Escape closes only the editor, keeping the working panel.');
  assert.equal(await readRunnableDraft(page, nodeId), undefined);
  assert.equal(runner.executions().length, 0);
  check('Editor Delete, undo, IME and Escape stay inside the editing contract');

  await edit('panel');
  const executedSource = 'print("workspace-ok")';
  await replaceRunnableSource(page, workspace('panel'), executedSource);
  await workspace('panel').locator('[data-runnable-save]').click();
  await workspace('panel').locator('[data-runnable-source]').waitFor({ state: 'detached' });
  assert.equal((await data()).question, executedSource);
  assert.equal(runner.executions().length, 0, 'Saving does not execute code.');
  await workspace('panel').locator('[data-runnable-run]').click();
  await workspace('panel').locator('[data-runnable-status="success"]').waitFor();
  await page.waitForFunction(id => window.__store.getState().nodes.find(node => node.id === id)?.data.runResult?.source === 'print("workspace-ok")', nodeId);
  assert.equal(runner.executions().length, 1);
  assert.equal(runner.executions()[0].source, executedSource);
  assert.match(await workspace('panel').locator('[data-runnable-output]').first().textContent(), /fixture-output/);
  await edit('panel');
  await replaceRunnableSource(page, workspace('panel'), 'print("new-revision")');
  await workspace('panel').locator('[data-runnable-save]').click();
  await workspace('panel').locator('[data-runnable-stale]').waitFor();
  assert.equal((await data()).runResult.source, executedSource);
  assert.equal(runner.executions().length, 1);
  check('Explicit execution records its source; later edits keep the earlier output visibly stale');

  runner.enqueue({ hold: true });
  await workspace('panel').locator('[data-runnable-run]').click();
  await workspace('panel').locator('[data-runnable-status="running"]').waitFor();
  await closePanel();
  await openPanel();
  await workspace('panel').locator('[data-runnable-status="running"]').waitFor();
  assert.equal(runner.executions().length, 2, 'Opening details does not duplicate an active execution.');
  const runningDelete = panel().locator('[data-runnable-delete]');
  if (await runningDelete.isEnabled()) {
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/__thoughtdag_run'
        && response.request().method() === 'POST' && response.request().postDataJSON()?.op === 'runs'),
      runningDelete.click(),
    ]);
    await settle();
  }
  assert.ok(await data());
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'A running node must be interrupted before deletion.');
  await workspace('panel').locator('[data-runnable-interrupt]').click();
  await workspace('panel').locator('[data-runnable-status="interrupting"]').waitFor();
  assert.equal(runner.latest().status, 'interrupting');
  assert.equal(await workspace('panel').locator('[data-runnable-status="cancelled"]').count(), 0,
    'An interruption request is not reported as a completed interruption.');
  runner.finishLatest({ status: 'cancelled', exitCode: null, output: 'Interrupted fixture\n',
    outputs: [{ output_type: 'stream', name: 'stderr', text: 'Interrupted fixture\n' }] });
  await workspace('panel').locator('[data-runnable-status="cancelled"]').waitFor();
  check('Runs survive detail changes; deletion is guarded and interruption waits for a terminal state');

  const executionsBeforeEnvironment = runner.executions().length;
  await workspace('panel').locator('[data-runnable-environment]').click();
  await panel().locator('[data-runnable-local-python]').waitFor({ state: 'visible' });
  await panel().locator('[data-runnable-local-python]').fill('/fixture/another/python');
  await page.keyboard.press('Escape');
  await panel().locator('[data-runnable-environment-panel]').waitFor({ state: 'detached' });
  assert.equal((await data()).runnableEnvironment?.pythonPath, undefined, 'Cancelling configuration does not apply the interpreter draft.');

  const environmentButton = workspace('panel').locator('[data-runnable-environment]');
  const environmentPanel = panel().locator('[data-runnable-environment-panel]');
  const serverUrl = environmentPanel.locator('[data-runnable-jupyter-url]');
  const token = environmentPanel.locator('[data-runnable-jupyter-token]');
  const connect = environmentPanel.locator('[data-runnable-connect]');
  const reconnect = environmentPanel.locator('[data-runnable-reconnect]');
  const session = environmentPanel.locator('[data-runnable-kernel]');
  const spec = environmentPanel.locator('[data-runnable-kernel-spec]');
  const applyEnvironment = environmentPanel.locator('[data-runnable-environment-save]');
  const operations = op => runner.requests.filter(request => request.op === op);
  const saveEnvironment = async () => {
    await applyEnvironment.click();
    await environmentPanel.waitFor({ state: 'detached' });
  };
  const savedBeforeConnection = (await data()).question;
  const connectionDraft = 'print("waiting for my session")';
  await edit('panel');
  await replaceRunnableSource(page, workspace('panel'), connectionDraft);
  await environmentButton.click();
  await environmentPanel.locator('select').first().selectOption('jupyter');
  await serverUrl.fill('http://127.0.0.1:8888/?token=fixture-credential-not-a-secret');
  assert.equal(await serverUrl.inputValue(), 'http://127.0.0.1:8888/');
  assert.equal(await token.getAttribute('type'), 'password');
  assert.equal(await token.inputValue(), 'fixture-credential-not-a-secret');
  await environmentPanel.screenshot({ path: `${outputDir}/connect-server.png` });
  await connect.click();
  await session.waitFor({ state: 'visible' });
  await token.waitFor({ state: 'detached' });
  assert.equal(await session.inputValue(), '', 'Even a single existing session requires an explicit choice.');
  assert.ok(await applyEnvironment.isDisabled());
  assert.ok(await spec.isHidden());
  assert.equal(operations('connect').length, 1);
  assert.equal(operations('kernelAttach').length, 0);
  assert.equal(operations('kernelStart').length, 0);
  assert.equal(runner.executions().length, executionsBeforeEnvironment);
  assert.equal((await data()).question, savedBeforeConnection);
  assert.equal(await readRunnableDraft(page, nodeId), connectionDraft);
  await environmentPanel.screenshot({ path: `${outputDir}/select-session.png` });
  const serialized = await page.evaluate(() => JSON.stringify({
    nodes: window.__store.getState().nodes, drafts: window.__ui.getState().drafts,
    projects: window.__projects.getState().projects,
  }));
  assert.ok(!serialized.includes('fixture-credential-not-a-secret'), 'Credentials stay out of documents and generic drafts.');
  await session.selectOption('existing:fixture-kernel');
  assert.equal(operations('kernelAttach').length, 0);
  await saveEnvironment();
  const originalEnvironment = (await data()).runnableEnvironment;
  assert.equal(originalEnvironment.kernelId, 'fixture-kernel');
  assert.deepEqual(operations('kernelAttach').map(({ connectionId, kernelId }) => [connectionId, kernelId]),
    [[originalEnvironment.connectionId, originalEnvironment.kernelId]]);
  assert.equal((await data()).question, savedBeforeConnection, 'Applying a session must not save the source.');
  assert.equal(await readRunnableDraft(page, nodeId), connectionDraft);
  await workspace('panel').locator('[data-runnable-save]').waitFor({ state: 'visible' });
  assert.equal(runner.executions().length, executionsBeforeEnvironment);
  await workspace('panel').locator('[data-runnable-run]').click();
  await workspace('panel').locator('[data-runnable-status="success"]').waitFor();
  assert.equal(runner.executions().length, executionsBeforeEnvironment + 1);
  assert.equal(runner.executions().at(-1).source, connectionDraft, 'Run uses the restored editor draft.');
  assert.equal(runner.executions().at(-1).environment.type, 'jupyter');
  assert.equal(runner.executions().at(-1).environment.kernelId, 'fixture-kernel');
  check('Connecting protects credentials and preserves the unsaved draft for explicit execution');

  const executionsBeforeReconnect = runner.executions().length;
  const probesBeforeReconnect = operations('environments').length;
  const listingsBeforeReconnect = operations('connections').length;
  await environmentButton.click();
  await reconnect.waitFor({ state: 'visible' });
  runner.setServerOffline(true);
  await reconnect.click();
  await environmentPanel.getByRole('alert').filter({ hasText: /唤醒/ }).waitFor();
  assert.equal(operations('kernelAttach').length, 1);
  assert.equal(operations('kernelStart').length, 0);
  assert.equal(runner.executions().length, executionsBeforeReconnect);
  runner.setServerOffline(false);
  check('An unavailable server keeps its original binding and offers an explicit retry after wake-up');
  await environmentPanel.screenshot({ path: `${outputDir}/reconnect-session.png` });
  await reconnect.click();
  await environmentPanel.waitFor({ state: 'detached' });
  assert.ok(operations('connections').length > listingsBeforeReconnect);
  assert.equal(operations('environments').length, probesBeforeReconnect, 'Opening a bound session skips local Python discovery.');
  assert.equal(operations('connect').length, 1, 'Reusing the active connection needs no new credentials.');
  assert.deepEqual(operations('kernelAttach').map(request => request.kernelId), ['fixture-kernel', 'fixture-kernel']);
  assert.equal(operations('kernelAttach').at(-1).connectionId, originalEnvironment.connectionId);
  assert.equal(operations('kernelStart').length, 0);
  assert.equal(runner.executions().length, executionsBeforeReconnect);
  check('Reconnect verifies the original running session without starting a session or replaying code');

  await environmentButton.click();
  const disconnect = environmentPanel.locator('[data-runnable-disconnect]');
  const disconnectConfirmation = page.getByRole('alertdialog');
  await disconnect.click();
  await disconnectConfirmation.waitFor();
  await page.keyboard.press('Enter');
  await disconnectConfirmation.waitFor({ state: 'detached' });
  assert.equal(operations('disconnect').length, 0, 'Enter defaults to cancelling a disconnect.');
  await disconnect.click();
  await disconnectConfirmation.getByRole('button').last().click();
  await token.waitFor({ state: 'visible' });
  assert.deepEqual(operations('disconnect').map(request => request.connectionId), [originalEnvironment.connectionId]);
  assert.equal(await serverUrl.inputValue(), originalEnvironment.baseUrl);
  assert.equal(await token.inputValue(), '', 'Disconnect clears credentials and keeps the server address.');
  await token.fill('fixture-credential-not-a-secret');
  await connect.click();
  await session.waitFor({ state: 'visible' });
  assert.equal(await session.inputValue(), 'existing:fixture-kernel', 'The original session survives disconnect.');
  assert.equal(operations('connect').length, 2);
  assert.equal((await data()).runnableEnvironment.connectionId, originalEnvironment.connectionId,
    'Selecting the matching session does not apply the new connection before confirmation.');
  assert.equal(operations('kernelAttach').length, 2, 'Preselection waits for explicit confirmation.');
  assert.equal(operations('kernelStart').length, 0);
  assert.equal(runner.executions().length, executionsBeforeReconnect);
  check('Confirmed disconnect drops the connection and leaves its original session available after authentication');

  await environmentPanel.locator('[data-runnable-new-session]').click();
  await spec.waitFor({ state: 'visible' });
  if (!await spec.inputValue()) await spec.selectOption('python3');
  assert.equal(operations('kernelStart').length, 0, 'Choosing a runtime alone does not create a session.');
  await saveEnvironment();
  const createdEnvironment = (await data()).runnableEnvironment;
  assert.notEqual(createdEnvironment.connectionId, originalEnvironment.connectionId);
  assert.notEqual(createdEnvironment.kernelId, originalEnvironment.kernelId);
  assert.deepEqual(operations('kernelStart').map(request => request.kernelName), ['python3']);
  assert.deepEqual(runner.requests.filter(request => ['kernelStart', 'kernelAttach'].includes(request.op))
    .slice(-3).map(request => request.op), ['kernelStart', 'kernelAttach', 'kernelAttach'],
    'Only the readiness check may repeat while the new process is starting.');
  assert.equal(operations('kernelAttach').at(-1).kernelId, createdEnvironment.kernelId);
  assert.equal(runner.executions().length, executionsBeforeReconnect);
  check('Explicit creation starts exactly one new session and verifies it before use');

  const attachmentsBeforeLoss = operations('kernelAttach').length;
  runner.removeKernel(createdEnvironment.kernelId);
  await environmentButton.click();
  await reconnect.click();
  await session.waitFor({ state: 'visible' });
  assert.equal(await session.inputValue(), '', 'A missing session never silently switches to another available session.');
  assert.ok(await applyEnvironment.isDisabled());
  assert.ok(await spec.isHidden());
  assert.equal((await data()).runnableEnvironment.kernelId, createdEnvironment.kernelId);
  assert.ok(operations('kernelAttach').slice(attachmentsBeforeLoss).every(request => request.kernelId === createdEnvironment.kernelId),
    'The remaining session is not attached automatically.');
  assert.equal(operations('kernelStart').length, 1);
  await session.selectOption('existing:fixture-kernel');
  await saveEnvironment();
  assert.equal((await data()).runnableEnvironment.kernelId, originalEnvironment.kernelId);
  assert.equal(operations('kernelAttach').at(-1).kernelId, originalEnvironment.kernelId);
  assert.equal(operations('kernelStart').length, 1);
  assert.equal(runner.executions().length, executionsBeforeReconnect);
  check('A missing session requires a fresh choice without automatic creation or execution');

  await workspace('panel').locator('[data-runnable-environment]').click();
  await panel().locator('[data-runnable-restart]').click();
  let restartConfirmation = page.getByRole('alertdialog');
  await restartConfirmation.waitFor();
  await page.keyboard.press('Enter');
  await restartConfirmation.waitFor({ state: 'detached' });
  assert.equal(runner.requests.filter(request => request.op === 'kernelRestart').length, 0);
  await panel().locator('[data-runnable-restart]').click();
  restartConfirmation = page.getByRole('alertdialog');
  await restartConfirmation.getByRole('button').last().click();
  await panel().locator('[data-runnable-environment-panel]').waitFor({ state: 'detached' });
  assert.equal(runner.requests.filter(request => request.op === 'kernelRestart').length, 1);
  check('Kernel restart requires its explicit confirmation and defaults Enter to cancellation');

  const richExecutionCount = runner.executions().length + 1;
  assert.equal(await page.evaluate(() => window.__runnableOutputInjected), undefined);
  runner.enqueue({ result: {
    output: 'Fixture rich output\n', outputTruncated: true, outputIncomplete: true,
    outputs: [
      { output_type: 'display_data', metadata: {}, data: {
        'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGPQjdryv2LLnf8AE80FQuewpWwAAAAASUVORK5CYII=',
      } },
      { output_type: 'display_data', metadata: {}, data: {
        'text/html': '<table><caption>Fixture result</caption><tbody><tr><th>Value</th>'
          + '<td onclick="window.__runnableOutputInjected = \'click\'">42</td></tr></tbody></table>'
          + '<script>window.__runnableOutputInjected = "script";</script>'
          + '<iframe srcdoc="<script>parent.__runnableOutputInjected = \'frame\';</script>"></iframe>',
      } },
    ],
  } });
  const [richResponse] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/__thoughtdag_run'
      && response.request().method() === 'POST' && response.request().postDataJSON()?.op === 'start'),
    workspace('panel').locator('[data-runnable-run]').click(),
  ]);
  const richRunId = (await richResponse.json()).runId;
  await page.waitForFunction(({ nodeId, runId }) => {
    const result = window.__store.getState().nodes.find(node => node.id === nodeId)?.data.runResult;
    return result?.runId === runId && result.status === 'success';
  }, { nodeId, runId: richRunId });
  await workspace('panel').locator('[data-runnable-status="success"]').waitFor();
  assert.equal(runner.executions().length, richExecutionCount);
  const richOutput = workspace('panel').locator('[data-runnable-output]');
  const figure = richOutput.locator('img.runnable-output-image');
  await figure.waitFor({ state: 'visible' });
  const imageState = await figure.evaluate(async element => {
    await element.decode();
    return { complete: element.complete, width: element.naturalWidth, height: element.naturalHeight };
  });
  assert.deepEqual(imageState, { complete: true, width: 2, height: 1 }, 'The PNG output decodes into a real image.');
  const table = richOutput.locator('.runnable-output-html table');
  await table.waitFor({ state: 'visible' });
  assert.match(await table.innerText(), /Fixture result\s*Value\s*42/);
  assert.equal(await richOutput.locator('script, iframe').count(), 0);
  assert.equal(await richOutput.evaluate(element => [...element.querySelectorAll('*')]
    .some(child => [...child.attributes].some(attribute => /^on/i.test(attribute.name)))), false,
  'Output HTML contains no executable event attributes.');
  await table.locator('td').click();
  assert.equal(await page.evaluate(() => window.__runnableOutputInjected), undefined);
  await workspace('panel').getByText('输出超过保存上限，此处仅保留部分内容。', { exact: true }).waitFor({ state: 'visible' });
  await workspace('panel').getByText('连接中断期间可能有输出未收到，当前显示可能不完整。', { exact: true }).waitFor({ state: 'visible' });
  measurements.push({ stage: 'rich-output', runId: richRunId, image: imageState });
  check('Rich outputs decode images, retain readable tables, remove executable HTML and disclose incomplete output');

  const clickDeleteAndObserveRecovery = async () => {
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/__thoughtdag_run'
        && response.request().method() === 'POST' && response.request().postDataJSON()?.op === 'runs'),
      panel().locator('[data-runnable-delete]').click(),
    ]);
    await settle();
  };
  const external = runner.addEarlierExternalRun(nodeId);
  await clickDeleteAndObserveRecovery();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.ok(await data());
  assert.equal((await data()).runResult.status, 'success', 'The displayed latest run can be complete while an earlier external run is active.');

  // The host keeps its run while a real reload clears the browser's task map
  // and recovered listing. A failed GET probe must not turn that gap into
  // permission to delete, even though the persisted latest result succeeded.
  const executionsBeforeProbeFailure = runner.executions().length;
  const recoveriesBeforeProbeFailure = runner.requests.filter(request => request.op === 'runs').length;
  await closePanel();
  await page.evaluate(async () => {
    await (await import('/src/lib/persistence.ts')).flushPendingWrites();
    await (await import('/src/lib/disk-storage.ts')).flushDiskWrites();
  });
  runner.setProbeUnavailable(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(id => window.__store?.persist.hasHydrated() && window.__rf
    && window.__store.getState().nodes.some(node => node.id === id), nodeId);
  await page.evaluate(() => window.__rf.setViewport({ x: 80, y: 120, zoom: 1 }, { duration: 0 }));
  await openPanel();
  await page.waitForFunction(async () => (await import('/src/lib/runnable-node.ts')).useRunnableTasks.getState().available === false);
  const observationAfterReload = await page.evaluate(async () => {
    const runtime = await import('/src/lib/runnable-node.ts');
    return { eligible: runtime.isLocalRunnableApp(), available: runtime.useRunnableTasks.getState().available,
      active: runtime.useRunnableTasks.getState().active.size,
      recovered: runtime.getRecoveredRunnableRuns(window.__projects.getState().activeId) !== undefined };
  });
  assert.deepEqual(observationAfterReload, { eligible: true, available: false, active: 0, recovered: false });
  assert.equal(runner.snapshots().find(run => run.runId === external.runId)?.status, 'running');
  const [failedProbe] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/__thoughtdag_run'
      && response.request().method() === 'GET'),
    panel().locator('[data-runnable-delete]').click(),
  ]);
  assert.equal(failedProbe.status(), 503);
  await page.getByText('暂时无法确认运行状态，请稍后重试删除。', { exact: true }).last().waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'An unavailable runner cannot authorize deletion after reload.');
  assert.ok(await data());
  assert.equal(runner.executions().length, executionsBeforeProbeFailure);
  assert.equal(runner.requests.filter(request => request.op === 'runs').length, recoveriesBeforeProbeFailure);
  measurements.push({ stage: 'unavailable-runner-after-reload', ...observationAfterReload, probeStatus: failedProbe.status() });
  check('A failed local runner probe after reload blocks deletion even with no in-memory task or recovered run');
  runner.setProbeUnavailable(false);
  await clickDeleteAndObserveRecovery();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.ok(await data());
  runner.finishRun(external.runId, { status: 'cancelled', exitCode: null });
  runner.failNextRecovery();
  await clickDeleteAndObserveRecovery();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.ok(await data());
  check('Deletion checks all host runs and stays blocked when fresh execution state cannot be confirmed');

  // A normal deletion keeps the runnable child. Undo restores the parent and edge.
  const childId = 'runnable-workspace-child';
  const edgeId = 'runnable-workspace-edge';
  await page.evaluate(({ nodeId, childId, edgeId }) => {
    const store = window.__store.getState();
    const parent = store.nodes.find(node => node.id === nodeId);
    const child = { ...parent, id: childId, position: { x: 800, y: 0 },
      data: { ...parent.data, question: 'print("child")', response: '', responses: [], responseIndex: -1, runResult: undefined } };
    store.setNodes([...store.nodes, child]);
    store.setEdges([...store.edges, { id: edgeId, source: nodeId, target: childId, type: 'smoothstep' }]);
    store.pushHistory();
  }, { nodeId, childId, edgeId });
  await panel().locator('[data-runnable-delete]').click();
  const confirmation = page.getByRole('alertdialog');
  await confirmation.waitFor();
  assert.equal(await confirmation.getByRole('button', { name: '删除', exact: true }).evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'detached' });
  assert.ok(await data());
  await panel().locator('[data-runnable-delete]').click();
  await confirmation.waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => !window.__store.getState().nodes.some(node => node.id === id), nodeId);
  assert.ok(await page.evaluate(({ childId, edgeId }) => {
    const store = window.__store.getState();
    return store.nodes.some(node => node.id === childId) && !store.edges.some(edge => edge.id === edgeId);
  }, { childId, edgeId }));
  // The old click position now lands inside the surviving child's source view,
  // which intentionally owns undo. Return focus to the canvas first.
  await panel().waitFor({ state: 'detached' });
  await page.locator('.react-flow__pane').click({ position: { x: 260, y: 150 } });
  await page.keyboard.press('ControlOrMeta+Z');
  await page.waitForFunction(({ nodeId, childId, edgeId }) => {
    const store = window.__store.getState();
    return store.nodes.some(node => node.id === nodeId) && store.nodes.some(node => node.id === childId) && store.edges.some(edge => edge.id === edgeId);
  }, { nodeId, childId, edgeId });
  check('Deletion preserves confirmation focus, keeps the runnable child and supports graph undo');

  await page.evaluate(() => {
    window.__ui.getState().setPanelOpen(false);
    window.__rf.setViewport({ x: 80, y: 120, zoom: 1 }, { duration: 0 });
  });
  await divider('node').waitFor();
  const persistedRatio = await ratio('node');
  const executionCount = runner.executions().length;
  await page.evaluate(async () => {
    await (await import('/src/lib/persistence.ts')).flushPendingWrites();
    const settings = await import('/src/lib/disk-storage.ts');
    settings.appSettings.setItem('thoughtdag.panelWidth', '380');
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    await settings.flushDiskWrites();
  });
  await page.setViewportSize({ width: 1050, height: 900 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(id => window.__store?.persist.hasHydrated() && window.__rf
    && window.__store.getState().nodes.some(node => node.id === id), nodeId);
  await page.evaluate(() => window.__rf.setViewport({ x: 40, y: 100, zoom: .8 }, { duration: 0 }));
  await divider('node').waitFor();
  near(await ratio('node'), persistedRatio, 0.1, 'The code allocation survives reload');
  await openPanel();
  assert.equal(runner.executions().length, executionCount, 'Reloading never reruns saved code.');
  const bounds = await panel().evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth,
    rect: { left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right } }));
  assert.ok(bounds.scrollWidth <= bounds.width + 1, 'The narrow panel has no horizontal page overflow.');
  for (const selector of ['[data-runnable-run]', '[data-runnable-environment]', '[data-runnable-delete]', '[data-node-details-close]']) {
    const button = panel().locator(selector);
    const box = await button.boundingBox();
    assert.ok(box && box.x >= bounds.rect.left - 1 && box.x + box.width <= bounds.rect.right + 1, `${selector} stays inside the narrow panel.`);
  }
  assert.match(await divider('panel').getAttribute('aria-label'), /[A-Za-z]/);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  await page.screenshot({ path: `${outputDir}/narrow-dark-english.png` });
  await environmentButton.click();
  await environmentPanel.waitFor({ state: 'visible' });
  await environmentPanel.locator('select').first().selectOption('jupyter');
  await environmentPanel.locator('[data-runnable-connect], [data-runnable-reconnect]').first().waitFor();
  assert.ok(await environmentPanel.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await environmentPanel.screenshot({ path: `${outputDir}/server-dark-english.png` });
  await page.keyboard.press('Escape');
  await environmentPanel.waitFor({ state: 'detached' });
  check('Reload preserves geometry without execution; narrow dark English details keep essential controls reachable');

  assert.deepEqual(errors, [], 'No browser runtime errors.');
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ checks, measurements, errors, console: consoleMessages,
    operations: runner.requests.map(({ op, runId }) => ({ op, runId })) }, null, 2));
  console.log(`${checks.length} runnable workspace checks passed.`);
} catch (error) {
  await page?.screenshot({ path: `${outputDir}/failure.png` }).catch(() => {});
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ checks, measurements, errors, console: consoleMessages, failure: error.stack,
    operations: runner?.requests.map(({ op, runId }) => ({ op, runId })) }, null, 2));
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
