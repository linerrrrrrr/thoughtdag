// Exercise Chromium's reload confirmation with two live, edited DOCX files.
// Run with the staged Windows editor and converter.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createOfficeDocumentFixture, inspectOfficeDocument, readCommittedOfficeDocument } from './fixtures/office-document-fixture.mjs';
import { createOfficeTestServer } from './fixtures/office-test-server.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
const output = 'local-tests/window-close';
const server = await createOfficeTestServer({ cacheDir: 'node_modules/.vite-window-exit', output });
let browser, page;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1280, height: 850 } });
  page = await context.newPage();
  page.setDefaultTimeout(45000);
  const errors = [], writes = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('response', response => { if (response.status() >= 400) console.error(response.status(), response.url()); });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === server.assetOrigin) return route.continue();
    if (url.origin !== server.origin) return route.abort();
    if (url.pathname === '/__thoughtdag_storage') return route.fulfill({ status: 404 });
    if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/office/')) return route.continue();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    localStorage.setItem('thoughtdag.lighting', 'light');
  });
  await page.goto(server.origin);
  await page.waitForFunction(() => window.__ui && window.__projects?.getState().activeId && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setReaderMode('full');
    window.__exitTestPage = true;
  });
  const exit = page.locator('[data-window-exit]');
  const editor = page.locator('[data-reader-body] [data-office-document="review-attachment"]');
  const frame = page.locator('[data-office-frame="review-attachment"]:visible > iframe');
  const name = 'Review notes.docx';
  async function importAndEdit(canvas, token) {
    const buffer = await createOfficeDocumentFixture(token);
    const id = await page.evaluate(async ({ canvas, name, content, size }) => {
      const { importNativeCanvas } = await import('/src/lib/export.ts');
      const node = { id: 'review-node', type: 'thought', position: { x: 60, y: 65 }, width: 540, height: 640,
        data: { stepKind: 'file', displayName: 'Review notes', question: '', response: '', responses: [], responseIndex: 0,
          detailLevel: 'full', tokenCount: 0, highlights: [], highlightMode: 'off',
          attachments: [{ id: 'review-attachment', name, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            content, size, extractedText: 'Notes for review' }] } };
      const result = await importNativeCanvas(new File([], 'review.json'), { quiet: true }, { name: canvas, nodes: [node], edges: [] });
      if (result !== 'imported') throw new Error('Canvas import failed');
      window.__ui.getState().setReaderNodeId(node.id, { attachmentId: node.data.attachments[0].id, editDocument: true });
      return window.__projects.getState().activeId;
    }, { canvas, name, content: buffer.toString('base64'), size: buffer.length });
    await editor.and(page.locator('[data-office-ready="true"]')).waitFor();
    const handle = await frame.elementHandle();
    const box = await frame.boundingBox();
    await page.mouse.click(box.x + box.width * .46, box.y + box.height * .58);
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ' + token + '-UNSAVED', { delay: 20 });
    await editor.and(page.locator('[data-office-dirty="true"]')).waitFor();
    await page.locator('[data-material-reader-close]').click();
    await editor.waitFor({ state: 'detached' });
    return { id, handle };
  }
  async function requestReload() {
    const nativePrompt = page.waitForEvent('dialog');
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    const dialog = await nativePrompt;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    await exit.waitFor();
    assert.equal(await page.evaluate(() => window.__exitTestPage), true, 'Staying on the page keeps this editing session');
  }

  // Reject only this canvas's write. Project metadata and all other IndexedDB operations remain available.
  await page.mouse.click(800, 600);
  const changedText = 'Canvas change recovered after a failed write';
  await page.evaluate(async value => {
    const { flushLocalSaves } = await import('/src/lib/persistence.ts');
    await flushLocalSaves();
    const target = 'thoughtdag:project:' + window.__projects.getState().activeId;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (record, key) {
      if (key === target) throw new DOMException('Injected canvas write failure', 'QuotaExceededError');
      return put.apply(this, arguments);
    };
    window.restoreCanvasWrites = () => { IDBObjectStore.prototype.put = put; };
    window.__store.getState().setNodes([{ id: 'retry-note', type: 'thought', position: { x: 100, y: 100 },
      data: { stepKind: 'markdown', question: value, response: '', responses: [], responseIndex: 0, tokenCount: 0,
        highlights: [], highlightMode: 'off', detailLevel: 'full' } }]);
  }, changedText);
  await page.waitForFunction(async () => (await import('/src/lib/persistence.ts')).getLocalSaveStatus() === 'failed');
  await requestReload();
  await exit.getByText(/本地数据保存失败/).waitFor();
  await page.screenshot({ path: output + '/browser-zh-write-failed.png' });
  await page.evaluate(() => window.restoreCanvasWrites());
  await exit.getByRole('button', { name: '重试', exact: true }).click();
  await exit.waitFor({ state: 'detached' });
  await page.waitForFunction(async () => (await import('/src/lib/persistence.ts')).getLocalSaveStatus() === 'saved');
  assert.equal(await page.evaluate(() => window.__exitTestPage), true, 'Successful retry respects the browser choice to stay');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__store?.persist.hasHydrated());
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(node => node.id === 'retry-note')?.data.question), changedText);
  await page.evaluate(() => { window.__exitTestPage = true; });
  console.log('PASS a failed canvas write blocks native reload, names the failure and persists the edited note after an explicit retry');

  const alpha = await importAndEdit('Research canvas', 'ALPHA');
  const beta = await importAndEdit('Revision canvas', 'BETA');
  assert.notEqual(alpha.id, beta.id);
  await page.locator('[data-settings-entry]').click();
  await page.locator('[data-settings-panel]').waitFor();
  await requestReload();
  assert.equal(await exit.getByText(name, { exact: true }).count(), 2);
  await exit.getByRole('button', { name: '留在窗口' }).waitFor();
  assert.equal(await exit.evaluate(el => el.contains(document.activeElement)), true);
  await page.screenshot({ path: output + '/browser-zh-settings.png' });
  await page.keyboard.press('Escape');
  await exit.waitFor({ state: 'detached' });
  await page.locator('[data-settings-panel]').waitFor();
  assert.equal(await page.evaluate(() => window.__projects.getState().activeId), beta.id);
  console.log('PASS native reload cancellation names both canvases, and Escape returns to the existing settings dialog');

  await page.setViewportSize({ width: 375, height: 720 });
  await page.evaluate(async () => (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en'));
  await requestReload();
  const row = canvas => exit.getByRole('listitem').filter({ hasText: canvas });
  const review = canvas => row(canvas).getByRole('button', { name: 'Return to document' });
  const dialogFits = await exit.getByRole('alertdialog').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
  });
  assert.ok(dialogFits, 'The dialog and its actions fit a narrow viewport');
  await page.screenshot({ path: output + '/browser-en-narrow.png' });
  const download = row('Research canvas').getByRole('button', { name: 'Export draft of ' + name });
  await download.hover();
  const hint = page.getByRole('tooltip');
  await hint.waitFor({ timeout: 3000 });
  assert.equal(await hint.innerText(), 'Download file');
  assert.ok(await hint.evaluate(el => {
    const rect = el.getBoundingClientRect();
    // Probe the painted stack without permanently changing pointer behavior.
    el.style.pointerEvents = 'auto';
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    el.style.removeProperty('pointer-events');
    return top === el;
  }), 'The draft action hint is visible above the exit dialog');
  await review('Research canvas').click();
  await exit.waitFor({ state: 'detached' });
  await page.locator('[data-settings-panel]').waitFor({ state: 'detached' });
  await editor.and(page.locator('[data-office-ready="true"][data-office-dirty="true"]')).waitFor();
  assert.equal(await page.evaluate(() => window.__projects.getState().activeId), alpha.id);
  assert.ok(await frame.evaluate((el, expected) => el === expected, alpha.handle));
  await page.locator('[data-reader-heading] [data-office-save]').click();
  await editor.and(page.locator('[data-office-dirty="false"][data-office-saving="false"]')).waitFor();
  const saved = await readCommittedOfficeDocument(page, { nodeId: 'review-node', attachmentId: 'review-attachment' });
  assert.match((await inspectOfficeDocument(saved)).text, /ALPHA-UNSAVED/);
  await requestReload();
  assert.equal(await exit.getByText(name, { exact: true }).count(), 1);
  await review('Revision canvas').click();
  await exit.waitFor({ state: 'detached' });
  await editor.and(page.locator('[data-office-ready="true"][data-office-dirty="true"]')).waitFor();
  assert.equal(await page.evaluate(() => window.__projects.getState().activeId), beta.id);
  assert.ok(await frame.evaluate((el, expected) => el === expected, beta.handle));
  console.log('PASS the narrow English dialog reopens the correct live attachment and saving it removes only its row');

  await page.locator('[data-material-reader-close]').click();
  await page.evaluate(() => window.__store.getState().deleteNode('review-node'));
  await page.waitForFunction(() => !window.__store.getState().nodes.some(node => node.id === 'review-node'));
  await requestReload();
  assert.equal(await exit.getByRole('button', { name: 'Return to document' }).count(), 0);
  await exit.getByText(/You can still export the draft/).waitFor();
  const downloaded = page.waitForEvent('download');
  await exit.getByRole('button', { name: 'Export draft of ' + name }).click();
  const doc = await downloaded;
  assert.equal(doc.suggestedFilename(), name);
  assert.match((await inspectOfficeDocument(await readFile(await doc.path()))).text, /BETA-UNSAVED/);
  await page.screenshot({ path: output + '/browser-en-export.png' });
  console.log('PASS a removed attachment remains exportable with the exact unsaved DOCX text');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  await page?.screenshot({ path: output + '/browser-failure.png', timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
