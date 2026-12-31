import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { assertControlLayout } from './fixtures/control-layout.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const deletePromptLabel = '删除提示词';
const directory = await mkdtemp(join(tmpdir(), 'thoughtdag-prompt-queue-ui-'));
process.env.THOUGHTDAG_HOME = directory;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const executablePath = process.env.CHROME_PATH || [
  chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
let server, browser;
const apiCalls = [];
try {
  server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
  await server.listen();
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1700, height: 940 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/api/**', route => {
    if (route.request().url().endsWith('/api/pdf-extract')) {
      return route.fulfill({ json: { text: 'Queue PDF vault fixture', numPages: 1 } });
    }
    if (!route.request().url().endsWith('/api/stream')) {
      return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
    }
    return new Promise(resolve => apiCalls.push({ route, settle: resolve, body: route.request().postDataJSON() }));
  });
  const finish = async (index, output, complete = true) => {
    const request = apiCalls[index];
    assert.ok(request, 'Expected a model request');
    try {
      await request.route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body:
        'data: ' + JSON.stringify({ text: output }) + '\n\n' + (complete ? 'data: [DONE]\n\n' : '') });
    } finally { request.settle(); }
  };
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const url = server.resolvedUrls.local[0];
  await checkQueueLayers(browser, url);
  const hydrated = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId,
    undefined, { timeout: 90000 });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await hydrated();
  const project = await page.evaluate(() => window.__projects.getState().activeId);
  const hostId = await page.evaluate(() => {
    const store = window.__store, ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    store.setState({ nodes: [], edges: [], history: [{ nodes: [], edges: [] }], historyIndex: 0 });
    void store.getState().addQuestion('主问题');
    const node = store.getState().nodes.find(item => item.data.question === '主问题');
    store.setState({ nodes: [{ ...node, width: 560, height: 360, position: { x: 0, y: 0 } }] });
    return node.id;
  });
  await waitFor(() => apiCalls.length === 1, 'The parent did not start');
  await page.waitForTimeout(600); // The ordinary new-node camera settles before the pointer gesture.
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: -115, zoom: 1 }));
  const host = page.locator(`.react-flow__node[data-id="${hostId}"]`);
  const port = host.locator('[data-connection-side="right"][data-connection-role="source"]');
  await port.waitFor();
  await host.locator('[data-connection-side="right"][data-prompt-proxy-offset]').waitFor();
  const drag = async (locator, x, y, beforeRelease, startFraction = .5) => {
    await locator.scrollIntoViewIfNeeded();
    const rect = await locator.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x + rect.width * startFraction, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 14 });
    try { await beforeRelease?.(x, y); }
    finally { await page.mouse.up(); }
  };
  const wireHits = await page.evaluate(() => {
    const hits = [];
    window.__queueWireHits = hits;
    for (const type of ['mousedown', 'mouseup']) document.addEventListener(type, event => hits.push({
      type, x: event.clientX, y: event.clientY,
      hit: event.target instanceof Element ? event.target.getAttribute('class') : null,
      connecting: document.body.classList.contains('tdag-connecting'),
    }), { capture: true, once: true });
    return hits;
  });
  assert.deepEqual(wireHits, []);
  await drag(port, 760, 108);
  const queue = page.locator('[data-prompt-queue]');
  const rows = queue.locator('[data-prompt-row]');
  const body = rows.locator('textarea');
  await queue.waitFor({ timeout: 7000 }).catch(async error => {
    const diagnostic = await page.evaluate(() => ({
      events: window.__queueWireHits, viewport: window.__rf.getViewport(),
      queues: Object.keys(window.__store.getState().queueEntries), nodes: window.__store.getState().nodes.map(node => [node.id, node.data.question]),
    }));
    throw new Error(`Queue gesture did not render: ${JSON.stringify({ ...diagnostic, pageErrors })}. ${error.message}`);
  });
  const queueLocation = () => page.evaluate(() => {
    const [entry] = Object.values(window.__store.getState().queueEntries);
    return [entry.state.document.id, entry.dock.anchor.side, Object.keys(window.__store.getState().queueEntries).length];
  });
  const list = queue.locator('.prompt-queue-list');
  const initialQueue = await queueLocation();
  const [queueId] = initialQueue;
  assert.deepEqual(initialQueue, [queueId, 'bottom', 1], 'Dragging from a side proxy opens a bottom dock');
  const reopen = async (gesture, legacyDock = false) => {
    await page.evaluate(async ({ project, queueId, legacyDock }) => {
      const { hidePromptQueue } = await import('/src/store/prompt-queues.ts');
      if (legacyDock) window.__store.setState(state => {
        const entry = state.queueEntries[queueId];
        return { queueEntries: { ...state.queueEntries, [queueId]: { ...entry,
          dock: { ...entry.dock, anchor: { ...entry.dock.anchor, side: 'right', offsetY: 56 } } } } };
      });
      hidePromptQueue({ projectId: project, queueId });
      await window.__rf.setViewport({ x: 180, y: 180, zoom: 1 });
    }, { project, queueId, legacyDock });
    await queue.waitFor({ state: 'detached' });
    await host.hover();
    await gesture();
    await queue.waitFor();
    assert.deepEqual(await queueLocation(), initialQueue, 'The gesture reuses the queue at the bottom of the node');
  };
  for (const side of ['right', 'left', 'top', 'bottom']) {
    const output = host.locator(`[data-connection-side="${side}"][data-connection-role="source"]`);
    await reopen(() => output.dblclick(), side === 'right');
    await reopen(() => drag(output, side === 'left' ? 75 : 840, 260));
  }
  await reopen(async () => {
    await host.locator('.drag-handle').first().click({ position: { x: 200, y: 14 } });
    assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), [hostId]);
    await page.keyboard.press('Tab');
  });
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 1, 'Queue gestures keep one conversation node');
  assert.equal(apiCalls.length, 1, 'Queue gestures leave the running request alone');
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 170, zoom: 1 }));
  await checkBottomDock(page, host, hostId, queue, rows, body, drag);

  const add = queue.getByRole('button', { name: '添加提示词' });
  const emptyHint = '写一条提示词…';
  await body.hover();
  assert.equal(await body.getAttribute('placeholder'), emptyHint);
  await rows.click({ position: { x: 60, y: 2 } });
  assert.ok(await body.evaluate(el => el === document.activeElement), 'Queue row padding focuses the draft');
  assert.equal(await body.getAttribute('placeholder'), null);
  await body.press('Tab');
  await rows.locator('.prompt-queue-attach:focus').waitFor();
  assert.equal(await body.getAttribute('placeholder'), null);
  await page.keyboard.press('Escape');
  await rows.locator('.prompt-queue-grip:focus').waitFor();
  assert.equal(await body.getAttribute('placeholder'), emptyHint);
  await add.click();
  await queue.locator('textarea:focus').waitFor();
  assert.equal(await body.first().getAttribute('placeholder'), emptyHint);
  assert.equal(await body.nth(1).getAttribute('placeholder'), null);
  await page.locator('.react-flow__pane').click({ position: { x: 1400, y: 650 } });
  assert.equal(await body.nth(1).getAttribute('placeholder'), emptyHint);
  const deleteTip = page.locator('.tdag-tooltip').filter({ hasText: deletePromptLabel });
  const deleteBlank = rows.nth(1).getByRole('button', { name: deletePromptLabel });
  await deleteBlank.hover();
  await deleteTip.waitFor();
  await deleteBlank.click();
  assert.equal(await rows.count(), 1);
  await rows.locator('.prompt-queue-grip:focus').waitFor();
  assert.equal(await body.getAttribute('placeholder'), emptyHint);

  await body.fill('第一项\n第二行用来核对长正文与按钮换行。\n' + '长度核对。'.repeat(45));
  await body.press('End');
  await body.press('Enter');
  assert.match(await body.inputValue(), /\n$/);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '拼音', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.insertText', { text: '中文' });
  assert.match(await body.inputValue(), /中文$/);
  assert.equal(apiCalls.length, 1);
  await rows.locator('input[type=file]').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('immutable input') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('another revision') },
  ]);
  await queue.locator('[data-prompt-attachment]').nth(1).waitFor();
  const run = queue.getByRole('button', { name: '执行提示词列表' });
  const modes = queue.locator('.prompt-queue-mode');
  await modes.click();
  await run.click();
  await page.waitForFunction(() => Object.values(window.__store.getState().queueEntries)[0].state.runtime.reason === 'steer-unsupported');
  assert.equal(apiCalls.length, 1);
  await modes.click();
  for (const [width, zoom] of [[360, .6], [560, 1], [800, 1.5], [560, 1]]) {
    await page.evaluate(({ hostId, width, zoom }) => {
      window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === hostId ? { ...node, width } : node) }));
      return window.__rf.setViewport({ x: 80, y: 120, zoom });
    }, { hostId, width, zoom });
    await page.waitForFunction(({ hostId, width, zoom }) => {
      const node = document.querySelector(`.react-flow__node[data-id="${hostId}"]`);
      const row = document.querySelector('[data-prompt-row]');
      const queue = document.querySelector('[data-prompt-queue]');
      return node && row && queue && Math.abs(row.getBoundingClientRect().width - width * zoom) < 2
        && Math.abs(row.getBoundingClientRect().width - node.getBoundingClientRect().width) < 2
        && queue.getBoundingClientRect().width > row.getBoundingClientRect().width;
    }, { hostId, width, zoom });
    const [leftGap, rightGap] = await rows.first().evaluate(row => {
      const iconEdges = selector => {
        const icon = row.querySelector(selector);
        const { x, width } = icon.getBBox();
        const transform = icon.getScreenCTM();
        return [x, x + width].map(edge => new DOMPoint(edge, 0).matrixTransform(transform).x);
      };
      const [, attachmentRight] = iconEdges('.prompt-queue-attach svg');
      const [deleteLeft] = iconEdges('.prompt-queue-delete svg');
      const label = row.querySelector('.prompt-queue-mode > span').getBoundingClientRect();
      return [label.left - attachmentRight, deleteLeft - label.right];
    });
    assert.ok(leftGap > 0 && rightGap > 0 && Math.abs(leftGap - rightGap) <= 1,
      `Prompt actions should have equal visible gaps at ${width}px and ${zoom}× (${leftGap}, ${rightGap})`);
    if (width === 360) {
      const actions = ['.prompt-queue-attach', '.prompt-queue-mode', '.prompt-queue-delete'];
      await assertControlLayout(rows.first(), 'Narrow prompt with text and attachments', {
        required: ['.prompt-queue-text', '.prompt-queue-file-open', ...actions], singleRow: actions.join(', '),
      });
    }
  }
  if (process.env.TD_PROMPT_QUEUE_SCREENSHOT) await page.screenshot({ path: process.env.TD_PROMPT_QUEUE_SCREENSHOT });
  const firstDraft = await body.inputValue();
  await add.click();
  await body.nth(1).fill('最终待发问题');
  await add.click();
  await body.nth(2).fill('拖出后仍未发送');
  await rows.first().locator('.prompt-queue-mode').focus();
  await page.keyboard.press('Tab');
  await rows.first().locator('.prompt-queue-delete:focus').waitFor();
  await deleteTip.waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await rows.count(), 2);
  assert.equal(await body.first().inputValue(), '最终待发问题');
  await rows.first().locator('.prompt-queue-grip:focus').waitFor();
  await page.keyboard.press('Control+z');
  assert.equal(await body.first().inputValue(), firstDraft);
  assert.equal(await rows.first().locator('[data-prompt-attachment]').count(), 2);
  await page.keyboard.press('Control+y');
  assert.equal(await rows.count(), 2);
  await page.keyboard.press('Control+z');
  assert.equal(await rows.count(), 3);
  await rows.nth(2).locator('.prompt-queue-grip').press('ArrowUp');
  assert.equal(await body.nth(1).inputValue(), '拖出后仍未发送');
  const blank = await page.evaluate(() => {
    const list = document.querySelector('.prompt-queue-list').getBoundingClientRect();
    const candidates = [[1570, 700], [1430, 740], [140, 730], [1050, 720], [400, 750]];
    return candidates.find(([x, y]) => (x > list.right + 58 || x < list.left - 58 || y > list.bottom + 58)
      && document.elementFromPoint(x, y)?.matches('.react-flow__pane'));
  });
  assert.ok(blank, 'The fixture needs a blank point beyond the queue');
  await page.evaluate(() => {
    window.__promptDetachPointer = [];
    for (const name of ['pointerdown', 'gotpointercapture', 'lostpointercapture', 'pointerup', 'pointercancel']) {
      document.addEventListener(name, event => {
        window.__promptDetachPointer.push({ name, target: event.target.className, x: event.clientX, y: event.clientY,
          hit: document.elementFromPoint(event.clientX, event.clientY)?.getAttribute('class') });
      }, true);
    }
  });
  const detachDiagnostic = () => page.evaluate(() => ({ pointer: window.__promptDetachPointer,
    status: document.querySelector('[data-prompt-status]')?.textContent, pageCursor: document.body.className,
    queues: Object.values(window.__store.getState().queueEntries).map(entry => entry.state.document.detached),
    drafts: window.__store.getState().nodes.map(node => node.data.initialDraftText) }));
  const grip = rows.nth(1).locator('.prompt-queue-grip');
  await expectCursor(list, 'native');
  await expectCursor(rows.nth(1), 'text');
  await expectCursor(grip, 'draggable');
  await drag(grip, ...blank, async () => {
    await page.locator('[data-prompt-drag-preview]').waitFor({ timeout: 3500 }).catch(async error => {
      throw new Error(`Drag preview did not render: ${JSON.stringify(await detachDiagnostic())}. ${error.message}`);
    });
    const ghost = page.locator('[data-prompt-drag-preview] [data-prompt-row]');
    assert.ok(await ghost.evaluate(row => {
      const preview = row.closest('[data-prompt-drag-preview]');
      return !preview.closest('.react-flow__node') && getComputedStyle(preview).pointerEvents === 'none';
    }), 'Only the inert drag preview leaves the owner layer');
    await expectCursor(list, 'dragging');
    await expectCursor(queue.locator('[data-prompt-placeholder] .prompt-queue-grip'), 'dragging');
    await expectCursor(ghost, 'neutral');
    await expectCursor(ghost.locator('.prompt-queue-grip'), 'neutral');
  });
  await expectCursor(list, 'native');
  await page.waitForFunction(() => window.__store.getState().nodes.some(node => node.data.initialDraftText === '拖出后仍未发送' && !node.data.isLoading),
    undefined, { timeout: 7000 }).catch(async error => {
    const diagnostic = await detachDiagnostic();
    throw new Error(`Detach did not create an unsent node: ${JSON.stringify(diagnostic)}. ${error.message}`);
  });
  assert.equal(await rows.count(), 2);
  assert.equal(await page.locator('[data-prompt-drag-preview]').count(), 0);
  await page.evaluate(() => window.__store.getState().undo());
  await body.nth(2).waitFor();
  assert.equal(await body.nth(1).inputValue(), '拖出后仍未发送');
  await rows.nth(1).locator('.prompt-queue-grip').press('Delete');
  assert.equal(await rows.count(), 2);
  assert.equal(apiCalls.length, 1);

  await queue.getByRole('button', { name: '添加提示词' }).click();
  await run.click();
  const otherProject = await page.evaluate(async () => (await import('/src/store/projects.ts')).createProject('Background queue test'));
  await finish(0, '原轮正常结束。');
  await waitFor(() => apiCalls.length === 2, 'The first queued prompt did not start');
  const sent = apiCalls[1].body.messages.map(item => item.content).join('\n');
  assert.match(sent, /immutable input/);
  assert.match(sent, /another revision/);
  await finish(1, '第一条正常结束。');
  await waitFor(() => apiCalls.length === 3, 'The second queued prompt did not start');
  assert.equal(await page.evaluate(() => window.__projects.getState().activeId), otherProject);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 0);
  await page.evaluate(async id => (await import('/src/store/projects.ts')).switchProject(id), project);
  await finish(2, '连接结束前收到的回答片段。', false);
  await page.waitForFunction(() => {
    const state = window.__store.getState();
    const [{ state: queue }] = Object.values(state.queueEntries);
    return Object.values(queue.document.attempts).filter(attempt => attempt.phase === 'accepted').length === 2
      && queue.runtime.enabled === false && queue.runtime.run?.status === 'failed';
  });
  assert.ok(await queue.evaluate((element, original) => {
    const [entry] = Object.values(window.__store.getState().queueEntries);
    const owner = entry.state.document.ownerNodeId;
    return owner !== original && element.closest('.react-flow__node')?.dataset.id === owner;
  }, hostId), 'Remaining rows share the new conversation node after a queue advances');
  await page.evaluate(() => window.__store.getState().undo());
  await page.evaluate(() => window.__store.getState().redo());
  assert.equal(apiCalls.length, 3);
  await page.evaluate(async () => {
    const { flushPendingWrites } = await import('/src/lib/persistence.ts');
    await flushPendingWrites();
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await hydrated();
  const saved = await page.evaluate(() => {
    const state = window.__store.getState();
    const [entry] = Object.values(state.queueEntries);
    return { paused: !entry.state.runtime.enabled, project: entry.state.document.projectId, attempts: Object.values(entry.state.document.attempts).length };
  });
  assert.deepEqual(saved, { paused: true, project, attempts: 2 });
  assert.equal(apiCalls.length, 3);
  await page.evaluate(() => window.__rf.setViewport({ x: 50, y: 60, zoom: .5 }));
  const pdf = pdfFixture();
  await rows.last().locator('input[type=file]').setInputFiles({ name: 'queue-only.pdf', mimeType: 'application/pdf', buffer: pdf });
  await queue.locator('[data-prompt-attachment]').waitFor();
  await page.waitForFunction(() => Object.values(window.__store.getState().queueEntries)
    .some(entry => entry.state.document.order.some(id => entry.state.document.items[id].attachments.some(file => file.name === 'queue-only.pdf' && !file.isExtracting))));
  const restoredFile = await page.evaluate(async () => {
    const store = window.__store, projects = window.__projects;
    const { buildCanvasBackup, importNativeCanvas } = await import('/src/lib/export.ts');
    const { gcVaultAtBoot } = await import('/src/lib/attachment-vault-boot.ts');
    const { flushPendingWrites } = await import('/src/lib/persistence.ts');
    const { switchProject } = await import('/src/store/projects.ts');
    const { loadAttachmentContent } = await import('/src/lib/attachment-vault.ts');
    const owner = projects.getState().activeId;
    await flushPendingWrites();
    await gcVaultAtBoot();
    const payload = await buildCanvasBackup({ name: 'PDF 队列备份', id: owner }, store.getState());
    const backedUp = Object.values(payload.promptQueues.resources).find(file => file.name === 'queue-only.pdf');
    const ids = projects.getState().projects.map(item => item.id);
    const result = await importNativeCanvas(new File([JSON.stringify(payload)], 'queue.thoughtdag.json'), { quiet: true, activate: false });
    const copy = projects.getState().projects.find(item => !ids.includes(item.id))?.id;
    if (result !== 'imported' || !copy) throw new Error('Queue backup did not import');
    await switchProject(copy);
    const current = store.getState();
    const resource = Object.values(current.queueResources).find(file => file.name === 'queue-only.pdf');
    const entry = Object.values(current.queueEntries)[0];
    return { copied: copy !== owner && entry.state.document.projectId === copy, paused: !entry.state.runtime.enabled,
      backupBytes: backedUp.content, restoredBytes: await loadAttachmentContent(resource), vaulted: resource.contentInVault };
  });
  assert.deepEqual(restoredFile, { copied: true, paused: true, backupBytes: pdf.toString('base64'),
    restoredBytes: pdf.toString('base64'), vaulted: true });
  assert.equal(apiCalls.length, 3);
  assert.deepEqual(pageErrors, []);
  console.log('PASS canvas gesture, widths and zoom, placeholder and row actions, IME, deletion and drag undo, serial generation, interrupted stream, paused restore, queue-only PDF vault and backup');
  await checkLateGuidance(browser, url, directory);
} finally {
  for (const { settle } of apiCalls) settle();
  try {
    await browser?.close();
    await server?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkQueueLayers(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
  });
  const ready = () => page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId);
  const queue = page.locator('[data-queue-owner="owner"]');
  const field = queue.locator('textarea').first();
  const action = async name => {
    await page.locator('[data-selection-layers]').click();
    await page.locator(`[data-layer-action="${name}"]`).click();
  };
  const expectLayer = async (front, dimmed = false) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const actual = await queue.evaluate(element => {
      const owner = document.querySelector('.react-flow__node[data-id="owner"]');
      const wire = document.querySelector('.prompt-queue-wire path');
      const hit = (x, y) => {
        const top = document.elementFromPoint(x, y);
        return top.closest('[data-queue-owner]') ? 'queue' : top.closest('.react-flow__node')?.dataset.id;
      };
      const center = selector => {
        const box = element.querySelector(selector).getBoundingClientRect();
        return hit(box.x + box.width / 2, box.y + box.height / 2);
      };
      const card = owner.getBoundingClientRect();
      const point = wire.getPointAtLength(wire.getTotalLength() / 2).matrixTransform(wire.getScreenCTM());
      return {
        card: hit(card.x + card.width / 2, card.bottom - 20),
        row: center('textarea'), rail: center('.prompt-queue-add'), throughWire: hit(point.x, point.y),
        shared: [element, wire].every(part => part.closest('.react-flow__node') === owner),
        dimmed: Number(getComputedStyle(owner).opacity) < 1,
      };
    });
    assert.deepEqual(actual, { card: front ? 'owner' : 'cover', row: front ? 'queue' : 'cover',
      rail: front ? 'queue' : 'cover', throughWire: 'cover', shared: true, dimmed });
  };
  try {
    await page.goto(url + '?lang=zh', { waitUntil: 'domcontentloaded' });
    await ready();
    const queueId = await page.evaluate(async () => {
      const { ensurePromptQueue } = await import('/src/store/prompt-queues.ts');
      const { useAppearance } = await import('/src/lib/appearance.ts');
      useAppearance.getState().setLighting('dark', { persist: false });
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setCanvasDetail('full');
      const nodes = ['owner', 'cover'].map((id, index) => ({
        id, type: 'thought', dragHandle: '.drag-handle', position: { x: -80 + index * 150, y: 50 + index * 190 },
        width: 520, height: 260, data: { question: index ? '前景节点' : '有消息队列的节点',
          response: '回答内容。'.repeat(120), responses: ['回答内容。'.repeat(120)], responseIndex: 0, isLoading: false, isCollapsed: false,
          highlights: [], attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [], roleMode: 'inherit' },
      }));
      window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
      const id = ensurePromptQueue(window.__projects.getState().activeId, 'owner', { nodeId: 'owner', side: 'bottom', offsetY: 0 },
        { ...nodes[0].position, width: 520, height: 260 });
      window.__store.getState().setSelectedNodeId('cover');
      return id;
    });
    assert.ok(queueId, 'Layer fixture needs a queue');
    await field.waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 200, y: 90, zoom: .75 }));
    if (process.env.TD_PROMPT_QUEUE_LAYER_SCREENSHOT) await page.screenshot({ path: process.env.TD_PROMPT_QUEUE_LAYER_SCREENSHOT });
    await expectLayer(false, true);
    const port = page.locator('.react-flow__node[data-id="cover"] [data-connection-side="bottom"][data-connection-role="source"]');
    const target = await field.boundingBox();
    await port.hover();
    await page.mouse.down();
    await page.mouse.move(target.x + 16, target.y + target.height / 2, { steps: 8 });
    await page.locator('body.tdag-connecting').waitFor();
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => [window.__store.getState().nodes.length, window.__store.getState().edges.length]),
      [2, 0], 'Dropping a connection on an exposed queue row does not change the graph');
    await page.evaluate(() => {
      window.__store.getState().setSelectedNodeId('owner');
      window.__canvasEditing.getState().requestProperties();
    });
    await expectLayer(true);
    await action('front');
    await expectLayer(true);
    await field.fill('保留草稿');
    await queue.locator('.prompt-queue-add').click();
    await action('back');
    await expectLayer(true);
    const exported = await page.evaluate(async () => {
      const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
      const { nodes, edges } = window.__store.getState();
      const html = await buildCanvasHtml('Queue layers', nodes, edges);
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const layers = [...doc.querySelectorAll('.react-flow__node[data-export-node]')]
        .sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex)).map(node => node.dataset.exportNode);
      return { layers, hasDraft: html.includes('保留草稿') || html.includes('data-queue-owner="owner"') };
    });
    assert.deepEqual(exported, { layers: ['owner', 'cover'], hasDraft: false },
      'Read-only HTML keeps the authored stacking and excludes the queue and draft');
    await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
    await expectLayer(false);
    await page.evaluate(() => window.__store.getState().undo());
    await expectLayer(true);
    await page.evaluate(() => window.__store.getState().redo());
    await expectLayer(false);
    assert.equal(await field.inputValue(), '保留草稿');
    await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushPendingWrites());
    await page.goto(url + '?lang=en', { waitUntil: 'domcontentloaded' });
    await ready();
    await field.waitFor();
    await page.evaluate(async () => {
      const { useAppearance } = await import('/src/lib/appearance.ts');
      useAppearance.getState().setLighting('light', { persist: false });
      window.__store.getState().setSelectedNodeId(null);
      await window.__rf.setViewport({ x: 210, y: 85, zoom: 1 });
    });
    await page.locator('[data-search-entry]:visible').click();
    await page.locator('[data-search-input]').fill('前景节点');
    await page.locator('[data-search-result="cover"] [aria-selected="true"]').waitFor();
    // Keyboard choices update immediately. Dimming belongs to the canvas and
    // follows the last input, even while a queued draft is mounted.
    await page.locator('[data-searching] .react-flow__node.search-hit[data-id="cover"]').waitFor();
    await expectLayer(false, true);
    assert.equal(await field.inputValue(), '保留草稿');
    const hide = hidden => page.evaluate(hidden => window.__store.setState(state => ({
      nodes: state.nodes.map(node => node.id === 'owner' ? { ...node, hidden } : node),
    })), hidden);
    await hide(true);
    await queue.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.prompt-queue-wire').count(), 0);
    await hide(false);
    await expectLayer(false, true);
    assert.equal(await field.inputValue(), '保留草稿');
    assert.deepEqual(errors, []);
    console.log('PASS queue, rail and wire share owner stacking, focus and search dimming across layer edits, undo/redo and reload');
  } finally {
    await page.close();
  }
}

async function checkBottomDock(page, host, hostId, queue, rows, body, drag) {
  await page.evaluate(async () => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting('dark', { persist: false });
  });
  const bottomPort = host.locator('[data-connection-side="bottom"][data-connection-role="source"]');
  const wire = page.locator('.prompt-queue-wire path');
  const openBelow = async () => {
    const box = await host.boundingBox();
    await drag(bottomPort, box.x + box.width / 2, box.y + box.height + 120);
    await queue.waitFor();
    assert.equal(await rows.count(), 1);
  };
  const expectGap = (gap, height) => page.waitForFunction(({ hostId, gap, height }) => {
    const node = document.querySelector(`.react-flow__node[data-id="${hostId}"]`)?.getBoundingClientRect();
    const row = document.querySelector('[data-prompt-row]')?.getBoundingClientRect();
    const path = document.querySelector('.prompt-queue-wire path');
    if (!node || !row || !path || Math.abs(node.height - height) > 2 || Math.abs(row.top - node.bottom - gap) > 2) return false;
    const matrix = path.getScreenCTM();
    const start = path.getPointAtLength(0).matrixTransform(matrix);
    const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
    const center = node.left + node.width / 2;
    return Math.abs(start.y - node.bottom) < 2 && Math.abs(end.y - row.top) < 2
      && Math.abs(start.x - center) < 2 && Math.abs(end.x - center) < 2;
  }, { hostId, gap, height }, { timeout: 5000 });
  await openBelow();
  for (const zoom of [1, .75]) {
    await page.evaluate(zoom => window.__rf.setViewport({ x: 100, y: 170, zoom }), zoom);
    await expectGap(36 * zoom, 360 * zoom);
    const resize = host.locator('[data-resize-edge="bottom"]');
    const handle = await resize.boundingBox();
    await drag(resize, handle.x + handle.width / 3, handle.y + handle.height / 2 - 100 * zoom,
      () => expectGap(36 * zoom, 260 * zoom), 1 / 3);
    await expectGap(36 * zoom, 260 * zoom);
    if (zoom === .75 && process.env.TD_PROMPT_QUEUE_BOTTOM_SCREENSHOT) {
      await page.screenshot({ path: process.env.TD_PROMPT_QUEUE_BOTTOM_SCREENSHOT });
    }
    await page.evaluate(() => window.__store.getState().undo());
    await expectGap(36 * zoom, 360 * zoom);
  }
  const expectEmpty = async () => {
    await queue.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await wire.count(), 0);
    assert.equal(await page.locator('[data-prompt-queue-layer], .prompt-queue-position, .prompt-queue-rail').count(), 0);
  };
  await body.fill('唯一一条待发消息');
  await rows.locator('.prompt-queue-grip').press('Delete');
  await expectEmpty();
  const offscreen = { x: 100, y: -700, zoom: .75 };
  await page.evaluate(view => window.__rf.setViewport(view), offscreen);
  await page.evaluate(() => window.__store.getState().undo());
  await body.waitFor();
  assert.equal(await body.inputValue(), '唯一一条待发消息');
  const viewport = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.__rf.getViewport();
  });
  assert.deepEqual(viewport, offscreen, 'Undo restores the row without replaying the earlier reveal');
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 170, zoom: .75 }));
  await drag(rows.locator('.prompt-queue-grip'), 1400, 680);
  await page.waitForFunction(() => window.__store.getState().nodes.some(node => node.data.initialDraftText === '唯一一条待发消息'));
  await expectEmpty();
  assert.equal(await page.locator('[data-prompt-status]').textContent(), '已创建问题草稿');
  await page.evaluate(() => window.__store.getState().undo());
  await body.waitFor();
  assert.equal(await body.inputValue(), '唯一一条待发消息');
  await page.evaluate(() => window.__store.getState().redo());
  await expectEmpty();
  await openBelow();
  assert.equal(await body.inputValue(), '');
  await page.evaluate(async () => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting('light', { persist: false });
    await window.__rf.setViewport({ x: 100, y: 170, zoom: 1 });
  });
  console.log('PASS bottom queue follows the node during resize and undo at 100% and 75%; last-row deletion, detach, undo, redo, and reopen');
}

async function checkLateGuidance(browser, url, cwd) {
  // Keep the default 800px card and the entire right-hand queue in view at 100%.
  const page = await browser.newPage({ viewport: { width: 1920, height: 940 } });
  let nativeRequest, request, receipt, acknowledge;
  let queryCount = 0;
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  await page.exposeFunction('fixtureRun', value => { nativeRequest = value; return 'native-fixture-run'; });
  await page.exposeFunction('fixtureGuide', value => {
    request = value;
    return new Promise(resolve => { acknowledge = resolve; });
  });
  await page.exposeFunction('fixtureReceipt', value => {
    queryCount++;
    return receipt?.requestId === value.requestId ? receipt : { ...value, version: 1, outcome: 'unknown' };
  });
  await page.addInitScript(cwd => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    window.desktopAgents = {
      available: async () => ({ codex: 'fixture' }),
      models: async which => which === 'codex'
        ? { installed: true, default: 'codex/test', models: [{ provider: 'codex', id: 'test', name: 'Test' }] }
        : { installed: false, models: [] },
      workspace: async () => cwd, canvasWorkspace: async () => cwd,
      writeMaterials: async () => ({ dir: null, written: [] }),
      onEvent: callback => { window.fixtureAgentEvent = callback; },
      run: request => window.fixtureRun(request), abort: async () => true,
      guidanceCapabilities: async () => ({ version: 1, managedAttachments: false }),
      guidanceSend: request => window.fixtureGuide(request), guidanceReceipt: request => window.fixtureReceipt(request),
    };
  }, cwd);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId);
    const initial = await page.evaluate(() => {
      const store = window.__store;
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setCanvasDetail('full');
      void store.getState().addQuestion('原轮问题', { execution: { executionKind: 'codex', model: 'codex/codex/test' } });
      return { projectId: window.__projects.getState().activeId,
        nodeId: store.getState().nodes.find(node => node.data.question === '原轮问题').id };
    });
    await waitFor(() => !!nativeRequest, 'Native guidance fixture did not start');
    assert.equal(nativeRequest.queueRun.projectId, initial.projectId);
    assert.equal(nativeRequest.queueRun.nodeId, initial.nodeId);
    await page.waitForTimeout(600);
    const queueId = await page.evaluate(async ({ projectId, nodeId }) => {
      window.fixtureAgentEvent({ runId: 'native-fixture-run', event: { type: 'session', turnId: 'fixture-turn', sessionId: 'fixture-thread' } });
      window.fixtureAgentEvent({ runId: 'native-fixture-run', event: { type: 'activity',
        item: { id: 'turn-activity', kind: 'status', status: 'running', sourceType: 'turn', startedAt: Date.now() } } });
      const { ensurePromptQueue } = await import('/src/store/prompt-queues.ts');
      const node = window.__store.getState().nodes.find(item => item.id === nodeId);
      const bounds = { ...node.position, width: node.width, height: 300 };
      await window.__rf.setViewport({ x: 65 - bounds.x, y: 135 - bounds.y, zoom: 1 });
      return ensurePromptQueue(projectId, nodeId, { nodeId, side: 'right', offsetY: 56 }, bounds, { x: bounds.x + bounds.width + 36, y: bounds.y + 56 });
    }, initial);
    const queue = page.locator('[data-prompt-queue]'), field = queue.locator('textarea');
    await field.fill('已发送的引导');
    await queue.locator('.prompt-queue-mode').click();
    await page.waitForFunction(id => window.__store.getState().queueEntries[id].state.runtime.run?.canSteer, queueId);
    await queue.getByRole('button', { name: '执行提示词列表' }).click();
    await waitFor(() => !!request && !!acknowledge, 'Guidance dispatch did not receive a structured request');
    assert.deepEqual(request.target, nativeRequest.queueRun);
    assert.equal(await queue.getByRole('button', { name: deletePromptLabel }).isDisabled(), true);
    await field.fill('等待期间写入的新草稿');
    const otherId = await page.evaluate(async ({ nodeId }) => {
      const { createProject } = await import('/src/store/projects.ts');
      const existing = window.__store.getState().nodes.find(node => node.id === nodeId);
      const id = await createProject('另一张画布');
      window.__store.setState({ nodes: [{ ...existing, data: { ...existing.data, question: '同节点编号的新画布', isLoading: false } }], edges: [] });
      return id;
    }, initial);
    receipt = { requestId: request.requestId, target: request.target, version: 1, outcome: 'accepted', receivedAt: new Date().toISOString() };
    acknowledge(receipt);
    assert.equal(await page.evaluate(({ nodeId, otherId }) => window.__projects.getState().activeId === otherId
      && !window.__store.getState().nodes.find(node => node.id === nodeId).data.promptGuidance, { ...initial, otherId }), true);
    await page.evaluate(async projectId => (await import('/src/store/projects.ts')).switchProject(projectId), initial.projectId);
    await page.waitForFunction(({ nodeId, requestId }) => {
      const node = window.__store.getState().nodes.find(item => item.id === nodeId);
      return node?.data.promptGuidance?.some(record => record.id === requestId);
    }, { nodeId: initial.nodeId, requestId: receipt.requestId });
    assert.equal(queryCount, 0, 'A live canvas accepts its own receipt without replaying the request');
    assert.equal(await field.inputValue(), '等待期间写入的新草稿');
    assert.equal(await queue.getByRole('button', { name: deletePromptLabel }).isEnabled(), true);
    assert.equal(await page.locator('[data-prompt-guidance-turn]').count(), 1);
    assert.match(await page.locator('[data-prompt-guidance-turn]').textContent(), /已发送的引导/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async id => {
      const { showQuestionBubble } = await import('/src/lib/question-presentation.ts');
      showQuestionBubble(id);
      window.__store.setState(state => ({ nodes: state.nodes.map(node => {
        if (node.id !== id) return node;
        const [first] = node.data.promptGuidance;
        const second = { ...first, id: 'next-guide', text: '另一条更长的引导消息' };
        return { ...node, data: { ...node.data, promptGuidance: [first, second] } };
      }) }));
      window.__ui.getState().setPanelOpen(true, id);
    }, initial.nodeId);
    for (const surface of ['.conversation-node', '[data-focus-node-id]']) {
      const messages = page.locator(surface).locator('[data-conversation-user-message]');
      await messages.nth(2).waitFor();
      const boxes = await messages.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
      assert.equal(boxes.length, 3);
      const gap = boxes[1].top - boxes[0].bottom;
      assert.ok(gap > 0 && Math.abs(boxes[2].top - boxes[1].bottom - gap) < .5, surface + ' separates each guidance bubble equally');
      assert.ok(boxes.every(box => Math.abs(box.right - boxes[0].right) < .5), surface + ' aligns guidance with the original question');
      const scale = await messages.first().evaluate(el =>
        el.currentCSSZoom * (el.closest('.react-flow__node') ? window.__rf.getZoom() : 1));
      for (let i = 1; i < boxes.length; i++) {
        const painted = await visualGap(messages.nth(i - 1), messages.nth(i), { scale, minChannelDelta: 5 });
        assertVisualGap(surface + ' guidance bubble ' + i, painted, 8, 1);
      }
    }
    assert.deepEqual(pageErrors, []);
    console.log('PASS guidance receipt after project switch, stable run identity, newer draft retained, aligned and separated guidance bubbles');
  } finally {
    await page.close();
  }
}

function pdfFixture() {
  const content = 'BT /F1 14 Tf 20 70 Td (Queue PDF vault fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let text = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) text += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(text + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function waitFor(predicate, message) {
  for (let count = 0; count < 250; count++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.fail(message);
}
