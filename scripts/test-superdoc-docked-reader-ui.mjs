// Focused regression: a docked reader must not take a native DOCX out of its canvas node.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createSuperdocFixture } from './fixtures/superdoc-fixture.mjs';

const output = 'local-tests/superdoc/docked-reader';
await mkdir(output, { recursive: true });
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const sources = await Promise.all(['ALPHA', 'BRAVO'].map(createSuperdocFixture));
const nodes = sources.map((source, index) => ({
  id: `dock-node-${index + 1}`, type: 'thought', position: { x: 40 + index * 610, y: 80 }, width: 580, height: 830, dragHandle: '.drag-handle',
  data: { stepKind: 'file', question: '', response: '', responses: [], responseIndex: 0, tokenCount: 0,
    highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false,
    attachments: [{ id: `dock-att-${index + 1}`, name: `${index ? 'BRAVO' : 'ALPHA'}.docx`,
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: source.buffer.length,
      content: source.buffer.toString('base64'), extractedText: `${index ? 'BRAVO' : 'ALPHA'} original document` }],
  },
}));
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN', reducedMotion: 'reduce' });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const checks = [], errors = [], writes = [];
const check = message => { checks.push(message); console.log('PASS', message); };
async function checkEditingViewport(surface) {
  const chrome = await surface.locator('.docx-view-host').evaluate(host => {
    const css = getComputedStyle(host);
    return [host.matches(':focus-within'), css.borderWidth, css.outlineStyle, css.boxShadow];
  });
  assert.deepEqual(chrome, [true, '0px', 'none', 'none'], 'The active native document has no viewport frame');
}
page.on('pageerror', error => errors.push(error.message));
await context.routeWebSocket('**', socket => socket.close());
await context.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await context.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes'); localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.lang', 'zh'); localStorage.setItem('thoughtdag.lighting', 'light');
});
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5194', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated());
  await page.evaluate(nodes => {
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('dock'); ui.setCanvasDetail('full');
  }, nodes);
  await page.locator('[data-docx-preview]').nth(1).waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 0, zoom: 0.85 }, { duration: 0 }));
  for (let index = 1; index <= 2; index++) {
    const card = page.locator(`[data-superdoc-editor="dock-att-${index}"]`);
    await card.locator('[data-docx-preview]').click();
    await card.locator('.superdoc-text-run').first().waitFor();
  }
  await page.evaluate(() => {
    window.__dockSessions = [1, 2].map(index => document.querySelector(`[data-superdoc-scroll="dock-att-${index}"]`).__docxSession);
    window.__dockInstances = window.__dockSessions.map(session => session.instance);
  });
  await page.locator('[data-document-open="dock-att-1"]').click();
  await page.locator('[data-reader-docked] [data-superdoc-scroll="dock-att-1"]').waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 0, zoom: 0.85 }, { duration: 0 }));
  check('Explicitly opening document A docks the same native editor beside the canvas');

  for (const surface of ['.react-flow__node[data-id="dock-node-1"]', '[data-reader-docked]']) {
    const resume = page.locator(surface).getByRole('button', { name: '在此继续编辑' });
    const gap = await resume.evaluate(button => {
      const view = button.closest('[data-superdoc-editor]').querySelector('.docx-view-host').getBoundingClientRect();
      const state = button.getBoundingClientRect();
      return Math.max(...['top', 'right', 'bottom', 'left'].map(edge => Math.abs(view[edge] - state[edge])));
    });
    assert.ok(gap < 1, `Resume action should fill the document viewport in ${surface}, offset ${gap}px`);
    await resume.click();
    await page.locator(surface).locator('[data-superdoc-scroll="dock-att-1"]').waitFor();
  }
  check('Resuming in the node and reader covers the full document viewport in both locations');

  const nodeB = page.locator('.react-flow__node[data-id="dock-node-2"]');
  await nodeB.locator('.material-header .material-label').click();
  await page.waitForFunction(() => window.__store.getState().selectedNodeId === 'dock-node-2');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'dock-node-1');
  assert.equal(await page.locator('[data-reader-docked] [data-superdoc-scroll="dock-att-1"]').count(), 1);
  assert.equal(await nodeB.locator('[data-superdoc-scroll="dock-att-2"]').count(), 1);
  assert.equal(await page.locator('[data-reader-docked] [data-superdoc-scroll="dock-att-2"]').count(), 0);
  assert.ok(await page.evaluate(() => window.__dockSessions.every((session, index) => session.instance === window.__dockInstances[index])));
  check('Clicking document B node header selects B while A stays docked and B stays editable inside its node');

  await nodeB.locator('[data-superdoc-scroll]').click({ position: { x: 180, y: 160 } });
  await page.evaluate(() => window.__dockSessions[1].instance.focus({ preventScroll: true }));
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('CANVAS-EDIT ', { delay: 25 });
  await page.waitForFunction(() => window.__dockSessions[1].element.innerText.includes('CANVAS-EDIT'));
  await checkEditingViewport(nodeB);
  assert.equal(await page.evaluate(() => window.__ui.getState().readerNodeId), 'dock-node-1');
  assert.equal(await nodeB.locator('[data-superdoc-scroll="dock-att-2"]').count(), 1);
  assert.ok(await page.evaluate(() => !window.__dockSessions[0].element.innerText.includes('CANVAS-EDIT')));
  await page.screenshot({ path: `${output}/canvas-edit-with-docked-reader.png` });
  check('Real keyboard input edits B in the canvas without moving either editor or changing A');

  await nodeB.locator('[data-document-open="dock-att-2"]').click();
  await page.locator('[data-reader-docked] [data-superdoc-scroll="dock-att-2"]').waitFor();
  assert.ok(await page.evaluate(() => window.__dockSessions[1].instance === window.__dockInstances[1]
    && window.__dockSessions[1].element.innerText.includes('CANVAS-EDIT')));
  check('B enters the reader only after its explicit open action, preserving the same edited instance');

  const dockedB = page.locator('[data-reader-docked] [data-superdoc-scroll="dock-att-2"]');
  await page.evaluate(() => window.__dockSessions[1].instance.focus({ preventScroll: true }));
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('DRAFT[]');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.__dockSessions[1].element.innerText.includes('DRAFT[]'));
  await checkEditingViewport(page.locator('[data-reader-docked]'));
  await page.evaluate(() => {
    window.__ui.getState().setReaderWidth(1108);
    return window.__rf.setViewport({ x: -5000, y: 0, zoom: 0.85 }, { duration: 0 });
  });
  await nodeB.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.__ui.getState().setReaderWidth(550);
    return window.__rf.setViewport({ x: 20, y: 0, zoom: 0.85 }, { duration: 0 });
  });
  await nodeB.locator('[data-superdoc-ready="true"]').waitFor();
  assert.equal(await dockedB.count(), 1, 'Remounting a canvas card must leave the live document in its reader');
  await page.keyboard.type('HERE');
  await page.waitForFunction(() => window.__dockSessions[1].element.innerText.includes('DRAFT[HERE]'));
  assert.ok(await page.evaluate(() => window.__dockSessions[1].dirty && window.__dockSessions[1].instance === window.__dockInstances[1]));
  check('Resizing the reader and bringing its card back into view preserve the unsaved document and the insertion point');

  const cardFreeze = nodeB.locator('[data-document-freeze]');
  const reader = page.locator('[data-reader-docked]');
  const readerFreeze = reader.locator('[data-document-freeze]');
  const confirm = page.getByRole('alertdialog');
  await readerFreeze.click();
  await confirm.getByRole('button', { name: '继续编辑' }).waitFor();
  assert.equal(await confirm.getByRole('button', { name: '继续编辑' }).evaluate(button => button === document.activeElement), true);
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  await readerFreeze.click();
  await confirm.waitFor();
  await page.mouse.click(20, 20);
  await confirm.waitFor({ state: 'detached' });
  assert.equal(await readerFreeze.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.__dockSessions[1].dirty), true);
  check('Escape and an outside click keep the reader, editor and pending changes');

  await page.evaluate(() => {
    const instance = window.__dockSessions[1].instance;
    const original = instance.export;
    instance.export = async () => { instance.export = original; throw new Error('Test save failure'); };
  });
  const closeProperties = page.locator('[data-selection-properties-close]');
  if (await closeProperties.isVisible()) await closeProperties.click();
  await cardFreeze.click();
  await confirm.getByRole('button', { name: '保存并冻结' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-document-freeze="dock-att-2"]').disabled
    && !window.__dockSessions[1].saving);
  assert.equal(await readerFreeze.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.__dockSessions[1].dirty), true);
  await page.locator('[data-toaster]').getByText('无法保存此文档。修改已保留，请重试。').waitFor();
  await page.locator('[data-toaster] button').last().click();
  check('A failed save leaves the shared draft available for retry');

  await readerFreeze.click();
  await confirm.getByRole('button', { name: '保存并冻结' }).click();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const surface of [reader, nodeB]) {
    await surface.locator('[data-document-freeze="dock-att-2"][aria-pressed="true"]').waitFor();
    const preview = surface.locator('[data-docx-preview][aria-busy="false"]');
    // The draft was typed at Ctrl+Home. A virtualized preview can open at a
    // later reading anchor, so navigate to the first paragraph before copying.
    await preview.evaluate(view => { view.scrollTop = 0; });
    await preview.getByText(/DRAFT\[HERE\]/).first().waitFor();
    await preview.click({ position: { x: 30, y: 30 } });
    await preview.evaluate(el => {
      const text = 'DRAFT[HERE]';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const at = node.textContent.indexOf(text);
        if (at < 0) continue;
        const range = new Range();
        range.setStart(node, at); range.setEnd(node, at + text.length);
        const selection = window.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        return;
      }
      throw new Error('Saved edit missing from preview');
    });
    await page.keyboard.press('Control+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'DRAFT[HERE]');
    assert.equal(await surface.locator('[data-superdoc-scroll]').count(), 0);
  }
  await page.waitForFunction(() => !window.__dockSessions[1].instance);
  assert.equal(await page.locator('[data-document-card="dock-att-1"] [data-document-freeze]').getAttribute('aria-pressed'), 'false');
  await page.screenshot({ path: `${output}/frozen-canvas-and-reader.png` });
  await page.evaluate(async () => {
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    window.__ui.getState().setReaderWidth(420);
  });
  const header = reader.locator('[data-reader-heading]');
  assert.equal(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'Narrow reader header fits both name and switch');
  await page.screenshot({ path: `${output}/frozen-narrow-dark.png` });
  check('Both surfaces show the saved edit, clicks keep the lightweight reader open and the other file stays independent');

  await page.evaluate(async () => { await (await import('/src/lib/persistence.ts')).flushPendingWrites(); });
  await page.reload();
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('dock-node-2', { attachmentId: 'dock-att-2' }));
  await reader.locator('[data-document-freeze][aria-pressed="true"]').waitFor();
  const reopenedPreview = reader.locator('[data-docx-preview][aria-busy="false"]');
  await reopenedPreview.evaluate(view => { view.scrollTop = 0; });
  await reopenedPreview.getByText(/DRAFT\[HERE\]/).first().waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 20, y: 0, zoom: 0.85 }, { duration: 0 }));
  const headerB = await nodeB.locator('.material-header .material-label').boundingBox();
  const beforeX = await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'dock-node-2').position.x);
  await page.mouse.move(headerB.x + headerB.width / 2, headerB.y + headerB.height / 2);
  await page.mouse.down();
  await page.mouse.move(headerB.x + headerB.width / 2 + 55, headerB.y + headerB.height / 2 + 12, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(x => window.__store.getState().nodes.find(n => n.id === 'dock-node-2').position.x > x + 30, beforeX);
  await nodeB.hover();
  const port = await nodeB.locator('[data-connection-role="source"][data-connection-side="bottom"]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    // On a selected card the inner half of the port wires, and the outer half resizes.
    const y = rect.top + rect.height / 2 - 6;
    if (document.elementFromPoint(x, y) !== el) throw new Error('The document output port is unreachable');
    return { x, y };
  });
  await page.mouse.move(port.x, port.y);
  await page.mouse.down();
  await page.mouse.move(port.x, port.y + 100, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__store.getState().edges.some(edge => edge.source === 'dock-node-2'));
  assert.equal(await cardFreeze.getAttribute('aria-pressed'), 'true');
  check('A frozen document can move and start a downstream connection without opening its editor');
  await readerFreeze.click();
  await reader.locator('[data-superdoc-scroll] .superdoc-text-run').first().waitFor();
  await page.waitForFunction(() => document.querySelector('[data-reader-docked] [data-superdoc-scroll]')?.innerText.includes('DRAFT[HERE]'));
  check('Reopening retains the frozen reading mode and thawing restores the saved native revision');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  await writeFile(`${output}/result.json`, JSON.stringify({ checks, errors, writes }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  await writeFile(`${output}/failure.json`, JSON.stringify({ error: error.stack, checks, errors, writes }, null, 2));
  throw error;
} finally {
  await browser.close();
}
