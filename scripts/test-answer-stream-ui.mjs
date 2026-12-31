// Real API streaming through the mounted node and focus-panel answer surfaces.
// The local SSE fixture stays open while the DOM is checked. No model or disk writes.
import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const touchInput = process.argv.includes('--touch');
const output = touchInput ? 'local-tests/answer-stream/touch' : 'local-tests/answer-stream';
await mkdir(output, { recursive: true });
const id = 'answer-stream-fixture';
const model = 'fixture-api';
const catalog = { default: model, models: [{ id: model, name: 'Fixture API', provider: 'fixture', vision: false }] };
const previousSource = { title: 'Previous answer source', url: 'https://old.example/source' };
const currentSource = { title: 'Current answer source', url: 'https://current.example/source' };
const lateImagePath = '/fixture-stream-image.svg';
let releaseImage;
const imageReady = new Promise(resolve => { releaseImage = resolve; });
const checks = [], errors = [], blocked = [], requests = [];
const check = label => { checks.push(label); console.log('PASS', label); };
const near = (a, b, label, tolerance = 2) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} versus ${b}`);
const stream = createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  if (req.method !== 'POST' || req.url !== '/api/stream') return res.writeHead(404, cors).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.flushHeaders();
  requests.push({ body, write: frame => res.write('data: ' + JSON.stringify(frame) + '\n\n'),
    end: () => res.end('data: [DONE]\n\n') });
});

process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ cacheDir: 'node_modules/.vite-answer-stream-tests', logLevel: 'error', server: { hmr: false,
  // Also support running this regression against a separate baseline worktree
  // that shares its installed dependencies with the checkout holding the test.
  fs: { allow: [process.cwd(), fileURLToPath(new URL('..', import.meta.url)), realpathSync('node_modules')] },
} });
let browser;
try {
  await Promise.all([vite.listen(), new Promise(resolve => stream.listen(0, '127.0.0.1', resolve))]);
  const origin = new URL(vite.resolvedUrls.local[0]).origin;
  const fixtureOrigin = `http://127.0.0.1:${stream.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: touchInput ? { width: 1440, height: 940 } : { width: 1760, height: 1100 },
    locale: touchInput ? 'en-US' : 'zh-CN', hasTouch: touchInput,
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(initNodePickerFixture);
  await context.addInitScript(({ language, lighting }) => {
    localStorage.setItem('thoughtdag.lang', language);
    localStorage.setItem('thoughtdag.lighting', lighting);
  }, { language: touchInput ? 'en' : 'zh', lighting: touchInput ? 'dark' : 'light' });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && url.pathname === lateImagePath) {
      await imageReady;
      return route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#56758b"/></svg>' });
    }
    if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    if (url.pathname === '/api/stream') return route.continue({ url: fixtureOrigin + '/api/stream' });
    if (url.pathname === '/api/models' || url.pathname === '/api/runtime-providers') return route.fulfill({ json: catalog });
    // Completed long answers may request a background summary. Keep it local too.
    if (url.pathname === '/api/claude') return route.fulfill({ json: { text: 'INSIGHT | Stream | Formatted text stays readable', model } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], sessions: [], items: [] } });
    if (url.origin !== origin) {
      blocked.push(url.href);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  const page = await context.newPage();
  const touch = touchInput ? await context.newCDPSession(page) : undefined;
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  const card = () => page.locator(`.react-flow__node[data-id="${id}"]`);
  const panel = () => page.locator(`[data-focus-panel][data-focus-node-id="${id}"]`);
  const pane = surface => page.locator(`[data-conversation-split="${surface}"][data-conversation-node-id="${id}"] [data-conversation-split-answer]`);
  const answer = surface => pane(surface).locator(surface === 'node' ? '.conversation-answer' : '.focus-assistant-message');
  const state = () => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id).data, id);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const savedGeometry = () => page.evaluate(id => {
    const node = window.__store.getState().nodes.find(node => node.id === id);
    return { position: node.position, width: node.width, height: node.height, style: node.style,
      ratio: node.data.questionHeightRatio };
  }, id);
  const setZoom = async zoom => {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 90, y: 150, zoom }, { duration: 0 }), zoom);
    // The API promise can settle before React Flow commits its transform.
    await page.waitForFunction(({ id, zoom }) => {
      const node = window.__store.getState().nodes.find(node => node.id === id);
      const card = document.querySelector(`.react-flow__node[data-id="${id}"]`);
      return card && Math.abs(window.__rf.getViewport().zoom - zoom) < .001
        && Math.abs(card.getBoundingClientRect().width - node.width * zoom) < 1;
    }, { id, zoom });
    await settle();
  };
  const tailGap = surface => answer(surface).evaluate(content => {
    const pane = content.closest('[data-conversation-split-answer]');
    const box = pane.getBoundingClientRect();
    const scale = box.height / pane.offsetHeight;
    const target = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight,
      (content.getBoundingClientRect().bottom - box.top) / scale + pane.scrollTop - pane.clientHeight));
    return target - pane.scrollTop;
  });
  const atTail = async surface => near(await tailGap(surface), 0, `${surface}: live text tail is visible`);
  const visiblePaneCenter = surface => pane(surface).evaluate(el => {
    const box = el.getBoundingClientRect();
    let top = Math.max(2, box.top + 3), bottom = Math.min(innerHeight - 2, box.bottom - 3);
    let left = Math.max(2, box.left + 3), right = Math.min(innerWidth - 2, box.right - 3);
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), clip = parent.getBoundingClientRect();
      if (css.overflowY !== 'visible') { top = Math.max(top, clip.top + 2); bottom = Math.min(bottom, clip.bottom - 2); }
      if (css.overflowX !== 'visible') { left = Math.max(left, clip.left + 2); right = Math.min(right, clip.right - 2); }
    }
    if (bottom <= top || right <= left) throw new Error('Answer pane has no visible scroll target');
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  });
  const scrollUp = async surface => {
    const { x, y } = await visiblePaneCenter(surface);
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const offset of [12, 24, 36, 48, 60]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + offset }] });
        await page.waitForTimeout(24);
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, -18);
    }
    // Native scrolling is composited and can finish after a frame callback.
    await page.waitForTimeout(180);
    await settle();
  };
  const returnToTail = async surface => {
    await answer(surface).evaluate(content => {
      const pane = content.closest('[data-conversation-split-answer]');
      const box = pane.getBoundingClientRect();
      const scale = box.height / pane.offsetHeight;
      pane.scrollTop = Math.max(0, (content.getBoundingClientRect().bottom - box.top) / scale + pane.scrollTop - pane.clientHeight);
      pane.dispatchEvent(new Event('scroll'));
    });
    await settle();
  };
  const paragraphPosition = surface => answer(surface).locator('p').filter({ hasText: /^Paragraph 10:/ }).evaluate(el => {
    const pane = el.closest('[data-conversation-split-answer]');
    const box = pane.getBoundingClientRect(), rect = el.getBoundingClientRect();
    const scale = box.height / pane.offsetHeight;
    return { top: (rect.top - box.top) / scale, bottom: (rect.bottom - box.top) / scale, height: pane.clientHeight };
  });
  const readMiddle = async surface => {
    await answer(surface).locator('p').filter({ hasText: /^Paragraph 10:/ }).evaluate(el => {
      const pane = el.closest('[data-conversation-split-answer]');
      const box = pane.getBoundingClientRect();
      const scale = box.height / pane.offsetHeight;
      pane.scrollTop += (el.getBoundingClientRect().top - box.top) / scale - 24;
    });
    await page.waitForTimeout(180);
    await settle();
    const position = await paragraphPosition(surface);
    near(position.top, 24, `${surface}: the reader has reached the middle paragraph`);
    assert.ok(position.bottom < position.height, `${surface}: the chosen paragraph is fully readable`);
    return position;
  };
  const start = async index => {
    await page.evaluate(id => { void window.__store.getState().rerunNode(id); }, id);
    const deadline = Date.now() + 12000;
    while (!requests[index] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(requests[index], `Expected local SSE request ${index + 1}`);
    assert.equal(requests[index].body.model, model);
    return requests[index];
  };
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated()
    && window.__projects?.getState().activeId && !window.__projects.getState().switching,
  undefined, { timeout: 90000 });
  await page.evaluate(async ({ id, model, catalog, previousSource, panelWidth }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    ui.setSelectedModel(model);
    ui.setPanelWidth(panelWidth);
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
    const previous = Array.from({ length: 20 }, (_, i) => `Previous paragraph ${i + 1}: saved content uses the earlier answer source [1].`).join('\n\n');
    const data = { question: '请在生成时显示格式，并允许我滚回阅读前文。',
      response: previous, responses: [previous], responseIndex: 0,
      references: [previousSource], model, executionKind: 'api',
      isLoading: false, isEditing: false, isEditingResponse: false, isCollapsed: false,
      detailLevel: 'full', questionHeightRatio: .35, tokenCount: 0, highlights: [], attachments: [],
      excludedAttachmentIds: [], includedAttachmentIds: [], webSearch: false, scholarSearch: false, mcpTools: false };
    const nodes = [{ id, type: 'thought', dragHandle: '.drag-handle', position: { x: 0, y: 0 },
      width: 600, height: 620, style: { width: 600, height: 620 }, data }];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    ui.setPanelOpen(true, id);
  }, { id, model, catalog, previousSource, panelWidth: touchInput ? 356 : 580 });
  await panel().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await window.__rf.setViewport({ x: 90, y: 160, zoom: 1 }, { duration: 0 });
  });
  await settle();

  const live = await start(0);
  for (const surface of ['node', 'panel']) {
    assert.equal(await pane(surface).getByText(/Previous paragraph 1:/).count(), 0,
      `${surface}: rerunning hides the previous answer before the first new chunk`);
  }
  let full = '';
  const append = async text => {
    full += text;
    live.write({ text });
    await page.waitForFunction(({ id, full }) => {
      const data = window.__store.getState().nodes.find(node => node.id === id)?.data;
      return data?.isLoading && data.response === full;
    }, { id, full });
    await settle();
    await page.waitForTimeout(120);
    await settle();
  };
  await append('# Streaming heading\n\n**bold');
  console.log('INFO initial live DOM', JSON.stringify(await Promise.all(['node', 'panel'].map(async surface => ({
    surface, headings: await answer(surface).locator('h1').count(), text: await answer(surface).textContent(),
  })))));
  for (const surface of ['node', 'panel']) {
    await answer(surface).locator('h1').waitFor({ state: 'attached' });
    assert.equal(await answer(surface).locator('h1').textContent(), 'Streaming heading');
    assert.equal(await answer(surface).locator('strong').count(), 0);
  }
  assert.equal((await state()).isLoading, true);
  check('A heading is rendered while the SSE request remains open; an incomplete emphasis token remains readable');
  for (const surface of ['node', 'panel']) {
    await atTail(surface);
    await scrollUp(surface);
  }

  await append(' text**\n\n- First item\n- Second item\n\n```js\nconst answer = 42;');
  for (const surface of ['node', 'panel']) {
    assert.equal(await answer(surface).locator('strong').textContent(), 'bold text');
    assert.equal(await answer(surface).locator('ul > li').count(), 2);
    assert.match(await answer(surface).locator('pre code').textContent(), /const answer = 42;/);
  }
  await append('\n```\n\n| Item | Value |\n| --- | --- |\n| A | 1 |\n\nA formula: $x^2 + y^2$.\n\n> Quoted paragraph.\n\nEvidence [1].\n\n```mermaid\nflowchart TD\n  A[Read] --> B[Answer]\n```\n\n<script>window.__streamScriptRan = true</script>\n\n<iframe src="https://blocked.example/embed"></iframe>\n\n');
  for (const surface of ['node', 'panel']) {
    assert.equal(await answer(surface).locator('table tbody tr').count(), 1);
    assert.ok(await answer(surface).locator('.katex').count() > 0);
    assert.match(await answer(surface).locator('blockquote').textContent(), /Quoted paragraph/);
    assert.equal(await answer(surface).locator('[data-diagram-placeholder]').count(), 1);
    assert.equal((await answer(surface).locator('[data-diagram-placeholder]').textContent()).trim(),
      touchInput ? 'Diagram · answer in progress' : '图表 · 回答生成中');
    assert.equal(await answer(surface).locator('[data-diagram]').count(), 0);
    assert.equal(await answer(surface).locator('script, iframe').count(), 0);
    assert.equal(await answer(surface).locator('a[href="https://old.example/source"]').count(), 0);
  }
  assert.equal(await page.evaluate(() => window.__streamScriptRan), undefined);
  check('Both live surfaces share lists, code, tables, math and sanitization; diagrams wait and old-version citations are not reused');
  await page.screenshot({ path: `${output}/formatting.png`, animations: 'disabled' });

  const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: the complete answer remains available while the reader inspects earlier text. 格式与前文都保留。`).join('\n\n');
  await append(paragraphs);
  assert.ok(full.length > 400);
  for (const surface of ['node', 'panel']) {
    assert.equal(await answer(surface).locator('h1').textContent(), 'Streaming heading', `${surface}: the source prefix is not truncated`);
    assert.ok(await tailGap(surface) > 20, `${surface}: upward intent on short text pauses before overflow`);
    near(await pane(surface).evaluate(el => el.scrollTop), 0, `${surface}: the first long chunk preserves the reader's position`);
    await returnToTail(surface);
  }
  await append(`\n\nAt the live tail again. ${'Earlier text remains available. '.repeat(20)}`);
  for (const surface of ['node', 'panel']) {
    await atTail(surface);
  }
  check('Both panes retain the original heading and resume following after upward intent on a short answer');

  const geometry = await savedGeometry();
  for (const zoom of [.65, 1.5]) {
    await setZoom(zoom);
    const before = await card().boundingBox();
    await append(`\n\nZoom ${zoom}: another paragraph with **formatted text**.`);
    const after = await card().boundingBox();
    near(after.width, before.width, `Zoom ${zoom}: streaming preserves fixed card width`);
    near(after.height, before.height, `Zoom ${zoom}: streaming preserves fixed card height`);
    await atTail('node');
    assert.deepEqual(await savedGeometry(), geometry);
  }
  // A zoom reflow can clamp the pane to its end even after following stopped.
  // Require a separate chunk to move the pane once text scaling has settled.
  await page.waitForFunction(() => !document.querySelector('.react-flow[data-reading-zoom-pending]'));
  await settle();
  const zoomedTop = await pane('node').evaluate(el => el.scrollTop);
  await append('\n\nAnother paragraph after the zoom reflow.');
  assert.ok(await pane('node').evaluate(el => el.scrollTop) > zoomedTop, 'Following stays active after zoom');
  await atTail('node');
  assert.deepEqual(await savedGeometry(), geometry);
  check('Canvas streaming follows in transformed coordinates without rewriting saved geometry at 65% and 150% zoom');

  await setZoom(1);
  for (const surface of ['node', 'panel']) {
    await returnToTail(surface);
    const camera = await page.evaluate(() => window.__rf.getViewport());
    await scrollUp(surface);
    const paused = await pane(surface).evaluate(el => el.scrollTop);
    assert.ok(await tailGap(surface) > 2, `${surface}: native upward input moved away from the tail`);
    await append(`\n\n${surface} pause check: ${'new text stays below the viewport. '.repeat(14)}`);
    near(await pane(surface).evaluate(el => el.scrollTop), paused, `${surface}: upward input pauses following`);
    assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), camera, `${surface}: reading does not move the camera`);
    await returnToTail(surface);
    const resumed = await pane(surface).evaluate(el => el.scrollTop);
    await append(`\n\n${surface} resume check: ${'new text returns to view. '.repeat(14)}`);
    assert.ok(await pane(surface).evaluate(el => el.scrollTop) > resumed + 20, `${surface}: returning to the tail resumes following`);
    await atTail(surface);
  }
  check(`${touchInput ? 'A native touch gesture' : 'A small native upward wheel'} pauses each surface independently; returning to its text tail resumes following`);
  await page.screenshot({ path: `${output}/streaming.png`, animations: 'disabled' });

  if (!touchInput) {
    await append(`\n\n\`\`\`js\nconst longCodeLine = '${'wide code content '.repeat(30)}';\n\`\`\`\n`);
    for (const surface of ['node', 'panel']) {
      const port = await answer(surface).locator('pre code').last().evaluateHandle(code => {
        const candidates = [code, code.closest('pre')];
        return candidates.find(el => el && el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX));
      });
      const box = await port.asElement()?.boundingBox();
      assert.ok(box, `${surface}: the wide code block has a horizontal scrollport`);
      const camera = await page.evaluate(() => window.__rf.getViewport());
      await page.mouse.move(box.x + 40, box.y + box.height / 2);
      await page.mouse.wheel(220, 0);
      await page.waitForFunction(el => el.scrollLeft > 0, port);
      assert.deepEqual(await page.evaluate(() => window.__rf.getViewport()), camera);
      await atTail(surface);
    }
    await append(`\n\n${'Horizontal scrolling kept following. '.repeat(14)}`);
    for (const surface of ['node', 'panel']) await atTail(surface);
    check('Horizontal code scrolling leaves the canvas camera and vertical following alone');

    for (const surface of ['node', 'panel']) {
      const copy = answer(surface).locator('pre').last().locator('..').getByRole('button');
      await copy.evaluate(el => el.focus({ preventScroll: true }));
      await page.keyboard.press('PageUp');
      await page.waitForTimeout(180);
      assert.ok(await tailGap(surface) > 20, `${surface}: Page Up reaches earlier text`);
      const paused = await pane(surface).evaluate(el => el.scrollTop);
      await append(`\n\n${'Keyboard reading remains at the previous position. '.repeat(14)}`);
      near(await pane(surface).evaluate(el => el.scrollTop), paused, `${surface}: Page Up pauses following`);
      await page.keyboard.press('End');
      await page.waitForTimeout(180);
      await atTail(surface);
      await append(`\n\n${'Keyboard following has resumed. '.repeat(14)}`);
      await atTail(surface);
    }
    check('Page Up pauses each answer pane and End returns to a following live tail');
  }

  await append(`\n\n![Delayed fixture image](${origin}${lateImagePath})\n\nText below the image.`);
  releaseImage();
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('img[alt="Delayed fixture image"]')];
    return images.length === 2 && images.every(image => image.complete && image.naturalWidth === 400);
  });
  await settle();
  for (const surface of ['node', 'panel']) await atTail(surface);
  assert.deepEqual(await savedGeometry(), geometry);
  check('A late image keeps the live tail in view and preserves saved canvas geometry');

  live.write({ sources: [currentSource] });
  await append('\n\nFinal evidence [1].');
  for (const surface of ['node', 'panel']) assert.equal(await answer(surface).getByRole('link', { name: /^\[1\] / }).count(), 0,
    `${surface}: source metadata is published with the completed version`);
  // The diagram is above this paragraph. Finishing replaces the live answer
  // DOM, inserts the work summary, and eventually expands the panel diagram.
  const completionAnchors = {};
  for (const surface of ['node', 'panel']) completionAnchors[surface] = { before: await readMiddle(surface) };
  live.end();
  await page.waitForFunction(id => !window.__store.getState().nodes.find(node => node.id === id).data.isLoading, id);
  const completed = await state();
  assert.equal(completed.response, full);
  assert.equal(completed.responses.at(-1), full);
  assert.deepEqual(completed.references, [currentSource]);
  assert.deepEqual(completed.priorReferences[0], [previousSource]);
  for (const surface of ['node', 'panel']) {
    await answer(surface).getByRole('link', { name: /^\[1\] / }).first().waitFor({ state: 'attached' });
    assert.equal(await answer(surface).getByRole('link', { name: /^\[1\] / }).first().getAttribute('href'), currentSource.url);
    assert.equal(await answer(surface).locator('h1').textContent(), 'Streaming heading');
  }
  assert.equal(await answer('node').locator('[data-diagram-placeholder]').count(), 1);
  await answer('panel').locator('[data-diagram] svg').waitFor({ state: 'attached', timeout: 60000 });
  await settle();
  await page.waitForTimeout(180);
  await settle();
  for (const surface of ['node', 'panel']) completionAnchors[surface].after = await paragraphPosition(surface);
  console.log('INFO completion reading anchors', JSON.stringify(completionAnchors));
  for (const surface of ['node', 'panel']) {
    const position = completionAnchors[surface].after;
    assert.ok(position.top >= -2 && position.bottom <= position.height + 2,
      `${surface}: the middle paragraph remains readable after completion`);
    near(position.top, completionAnchors[surface].before.top,
      `${surface}: completion and diagram layout preserve the reading offset`, 6);
  }
  check('Completion preserves exact Markdown, binds new-version citations and enables the panel diagram while the canvas keeps its placeholder');
  check('A reader paused below the diagram keeps the same paragraph in place through completion and delayed diagram layout');

  const stopped = await start(1);
  const partial = '## Stopped answer\n\n**Keep this partial response**\n\n- Saved item';
  stopped.write({ text: partial });
  await page.waitForFunction(({ id, partial }) => window.__store.getState().nodes.find(node => node.id === id).data.response === partial, { id, partial });
  for (const surface of ['node', 'panel']) await answer(surface).locator('h2').waitFor({ state: 'attached' });
  await page.evaluate(id => window.__store.getState().stopGeneration(id), id);
  await page.waitForFunction(id => !window.__store.getState().nodes.find(node => node.id === id).data.isLoading, id);
  const interrupted = await state();
  assert.equal(interrupted.response, partial);
  assert.equal(interrupted.responses.at(-1), partial);
  assert.equal(interrupted.generationFailed, undefined);
  assert.equal(interrupted.interruptedResponses.at(-1), true);
  for (const surface of ['node', 'panel']) {
    assert.equal(await answer(surface).locator('h2').textContent(), 'Stopped answer');
    assert.equal(await answer(surface).locator('strong').textContent(), 'Keep this partial response');
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  check('Stop keeps a formatted partial answer and records interruption without marking it as failed');
  await writeFile(`${output}/results.json`, JSON.stringify({ status: 'passed', checks, errors, blocked, generationRequests: requests.length,
    fixtureCharacters: full.length, savedGeometry: geometry, completionAnchors }, null, 2) + '\n');
} catch (error) {
  await writeFile(`${output}/results.json`, JSON.stringify({ status: 'failed', checks, errors, blocked,
    generationRequests: requests.length, failure: error instanceof Error ? error.message : String(error) }, null, 2) + '\n');
  throw error;
} finally {
  releaseImage();
  await browser?.close();
  stream.closeAllConnections();
  await Promise.all([vite.close(), new Promise(resolve => stream.close(resolve))]);
}
