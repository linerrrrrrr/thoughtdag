// Run the real desktop shell and preload with a private profile. Replace the
// update installer with a receipt and exercise native close and quit events.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { _electron } from 'playwright-core';
import { serveOfficeFixture, editOfficeFixture } from './fixtures/office-ui-transport.mjs';
import { createDocxFixture } from './fixtures/docx-fixture.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const desktop = path.resolve('desktop/main.js');
const executablePath = process.env.ELECTRON_PATH || createRequire(desktop)('electron');
const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag-shell-close-'));
const payload = path.join(root, 'payload');
const main = path.join(root, 'main.cjs');
const receipt = path.join(root, 'install.json');
let shell;
let server;
const waitForExit = process => once(process, 'exit', { signal: AbortSignal.timeout(15_000) });
try {
  await mkdir(path.join(payload, 'dist'), { recursive: true });
  await copyFile(path.resolve('public/favicon.ico'), path.join(payload, 'dist', 'favicon.ico'));
  await symlink(path.resolve('runtime'), path.join(payload, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(payload, 'server.mjs'), `
    import http from 'node:http';
    http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<button id="edit">Edit document</button>');
    }).listen(Number(process.env.PORT), '127.0.0.1');
  `);
  await writeFile(main, `
    const { app, BrowserWindow, dialog } = require('electron');
    const fs = require('node:fs');
    const updater = new (require('node:events').EventEmitter)();
    updater.checkForUpdates = async () => updater.emit('update-downloaded', { version: 'fixture' });
    updater.quitAndInstall = () => {
      if (process.env.TEST_INSTALL_FAIL === '1') {
        updater.emit('error', new Error('Fixture installer is unavailable'));
        return;
      }
      fs.writeFileSync(process.env.TEST_RECEIPT, JSON.stringify({ windows: BrowserWindow.getAllWindows().length }));
      app.quit();
    };
    dialog.showErrorBox = (_title, message) => fs.writeFileSync(process.env.TEST_RECEIPT + '.error', message);
    const updaterPath = require.resolve('electron-updater', { paths: [require('node:path').dirname(process.env.TEST_DESKTOP)] });
    require.cache[updaterPath] = { exports: { autoUpdater: updater } };
    app.setAsDefaultProtocolClient = () => false;
    Object.defineProperty(app, 'isPackaged', { value: true });
    Object.defineProperty(process, 'resourcesPath', { value: process.env.TEST_ROOT });
    require(process.env.TEST_DESKTOP);
  `);
  async function launch(profile, installFails = false) {
    shell = await _electron.launch({ executablePath, args: [main, '--user-data-dir=' + path.join(root, profile)],
      env: { ...process.env, THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_HOME: root,
        TEST_ROOT: root, TEST_DESKTOP: desktop, TEST_RECEIPT: receipt, TEST_INSTALL_FAIL: installFails ? '1' : '0' } });
    const page = await shell.firstWindow();
    // Electron handles the Chromium beforeunload signal in the main process.
    // Playwright's default browser-dialog acceptance would race that decision.
    page.on('dialog', dialog => {
      if (dialog.type() !== 'beforeunload') void dialog.dismiss();
    });
    await page.locator('#edit').click();
    return page;
  }
  async function launchWithGuard(profile) {
    const page = await launch(profile);
    await page.evaluate(() => {
      window.dirty = true;
      window.vetoes = 0;
      window.addEventListener('beforeunload', event => {
        if (!window.dirty) return;
        window.vetoes++;
        event.preventDefault();
      });
    });
    return page;
  }
  const close = () => shell.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  const quit = () => shell.evaluate(({ app }) => { app.quit(); });
  const visible = () => shell.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
  async function expectVeto(page, action) {
    const count = await page.evaluate(() => window.vetoes);
    await action();
    await page.waitForFunction(before => window.vetoes === before + 1, count);
    assert.equal(await visible(), true, 'the retained document is visible after a veto');
  }
  const page = await launchWithGuard('restart-profile');
  await expectVeto(page, process.platform === 'darwin' ? quit : close);
  await page.evaluate(() => window.desktop.tray?.({ on: true }));
  await close();
  assert.equal(await visible(), false, 'ordinary close hides the live document');
  await expectVeto(page, quit);
  await close();
  assert.equal(await visible(), false, 'a vetoed quit restores normal close-to-tray behavior');
  await expectVeto(page, () => page.evaluate(() => window.desktop.closeWindow()));
  await expectVeto(page, () => page.evaluate(() => window.desktop.installUpdate()));
  assert.equal(existsSync(receipt), false, 'no installer starts when the page vetoes');
  await close();
  assert.equal(await visible(), false, 'a vetoed restart restores normal close-to-tray behavior');
  const updated = waitForExit(shell.process());
  await page.evaluate(() => { window.dirty = false; void window.desktop.installUpdate(); });
  await updated;
  assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), { windows: 0 });
  shell = undefined;

  const confirmed = await launchWithGuard('close-profile');
  await confirmed.evaluate(() => window.desktop.tray?.({ on: true }));
  const closed = waitForExit(shell.process());
  await confirmed.evaluate(() => { window.dirty = false; void window.desktop.closeWindow(); });
  await closed;
  shell = undefined;
  console.log('PASS native close veto, hidden quit, close-to-tray reset, confirmed close and guarded update restart');

  const failing = await launch('missing-installer-profile', true);
  const failedExit = waitForExit(shell.process());
  await failing.evaluate(() => { void window.desktop.installUpdate(); });
  await failedExit;
  shell = undefined;
  assert.match(await readFile(receipt + '.error', 'utf8'), /Fixture installer is unavailable/);
  console.log('PASS installation failure after successful close is reported and releases the process');

  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  server = await createTestServer({ logLevel: 'warn', server: { hmr: false, watch: null } });
  await server.listen();
  const { buffer } = await createDocxFixture('CLOSE');
  const name = '季度计划.docx';
  const realExit = process.platform === 'darwin' ? quit : close;
  async function openEditedDocument(profile) {
    const page = await launch(profile);
    await page.context().addInitScript(() => {
      localStorage.setItem('thoughtdag.seeded', 'yes');
      localStorage.setItem('thoughtdag.tutorialDone', '1');
      localStorage.setItem('thoughtdag.lang', 'zh');
    });
    await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [] } }));
    await serveOfficeFixture(page, { saved: (await createDocxFixture('VERIFY-SAVED')).buffer });
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
    await page.evaluate(({ name, content, size }) => {
      const attachment = { id: 'close-attachment', name, content, size, extractedText: 'CLOSE original document',
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
      const node = { id: 'close-node', type: 'thought', position: { x: 100, y: 65 }, width: 620, height: 760,
        dragHandle: '.drag-handle', data: { stepKind: 'file', attachments: [attachment], question: '', response: '', responses: [],
          responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full', isLoading: false, isCollapsed: false } };
      window.__store.setState({ nodes: [node], edges: [], history: [{ nodes: [node], edges: [] }], historyIndex: 0 });
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false); ui.setReaderMode('dock');
      return window.__rf.setViewport({ x: 0, y: 0, zoom: 0.8 });
    }, { name, content: buffer.toString('base64'), size: buffer.length });
    await page.locator('[data-office-open]').waitFor();
    await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 16, zoom: Math.min(0.8, (innerHeight - 40) / 825) }, { duration: 0 }));
    await editOfficeFixture(page, page.locator('.react-flow__node[data-id="close-node"]'), 'VERIFY-SAVED ');
    await page.evaluate(async () => {
      await window.__rf.setViewport({ x: -5000, y: -3000, zoom: 0.8 });
      await (await import('/src/lib/persistence.ts')).flushLocalSaves();
    });
    await realExit();
    await page.locator('[data-window-exit]').getByText(name, { exact: true }).waitFor();
    return page;
  }

  const review = await openEditedDocument('save-profile');
  await review.locator('[data-window-exit]').getByRole('button', { name: '返回文档' }).click();
  const reader = review.locator('[data-reader-docked]');
  await reader.locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
  const input = review.frameLocator('[data-office-frame="close-attachment"] > iframe').getByRole('textbox');
  assert.equal(await input.inputValue(), 'VERIFY-SAVED ');
  await reader.locator('[data-office-save]').click();
  await reader.locator('[data-office-dirty="false"][data-office-saving="false"]').waitFor();
  assert.match(await review.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].editedText), /VERIFY-SAVED/);
  await review.evaluate(async () => { await (await import('/src/lib/persistence.ts')).flushLocalSaves(); });
  const savedExit = waitForExit(shell.process());
  await realExit(); await savedExit;
  shell = undefined;
  console.log('PASS native close lists an offscreen DOCX, opens the retained text and succeeds after saving');

  const draft = await openEditedDocument('discard-profile');
  const dialog = draft.locator('[data-window-exit]');
  const discard = dialog.getByRole('button', { name: '放弃更改并关闭', exact: true });
  const confirm = dialog.getByText('放弃未保存的更改？', { exact: true });
  const closeFile = dialog.getByRole('button', { name: '关闭文件', exact: true });
  assert.equal(await discard.count(), 0, 'Canvas-wide discard must not skip a document review');
  await closeFile.click();
  const choice = draft.locator('[data-office-close-dialog]');
  await choice.waitFor();
  assert.ok(await choice.locator('[data-office-cancel]').evaluate(el => el === document.activeElement));
  await draft.keyboard.press('Escape');
  await choice.waitFor({ state: 'detached' });
  await dialog.getByText(name, { exact: true }).waitFor();
  assert.equal(await draft.evaluate(async () => (await import('/src/lib/office-document-session.ts')).pendingOfficeSessions()[0].dirty), true);
  await closeFile.click();
  await choice.locator('[data-office-discard]').click();
  await dialog.getByRole('button', { name: '关闭窗口', exact: true }).waitFor();
  assert.equal(await draft.evaluate(async () => (await import('/src/lib/office-document-session.ts')).pendingOfficeSessions().length), 0);
  console.log('PASS a document must be reviewed separately, with focus on Cancel and Escape preserving the live draft');

  // Only failed canvas writes allow a separate global discard decision.
  await draft.evaluate(() => {
    const target = 'thoughtdag:project:' + window.__projects.getState().activeId;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === target) throw new DOMException('Injected canvas write failure', 'QuotaExceededError');
      return put.apply(this, arguments);
    };
    window.__store.getState().setAttachmentData('close-node', 'close-attachment', { name: '待保存.docx' });
  });
  await discard.click(); await confirm.waitFor();
  assert.equal(await draft.evaluate(() => document.activeElement.textContent), '取消');
  await draft.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  await discard.click(); await confirm.waitFor();
  // A background edit can finish while the person is reviewing the warning.
  await draft.evaluate(async () => {
    window.__store.getState().setAttachmentData('close-node', 'close-attachment', { name: '修订计划.docx' });
    await (await import('/src/lib/persistence.ts')).flushLocalSaves().catch(() => {});
  });
  await discard.click();
  await dialog.getByRole('alert').getByText('待保存的内容已变化，请重新查看。', { exact: true }).waitFor();
  // Another guard vetoes the approved attempt. The next close must ask again.
  await discard.click(); await confirm.waitFor();
  await draft.evaluate(() => window.addEventListener('beforeunload', event => {
    window.otherVeto = true;
    event.preventDefault();
  }, { once: true }));
  await discard.click();
  await draft.waitForFunction(() => window.otherVeto);
  await dialog.getByRole('button', { name: '留在窗口' }).click();
  await realExit(); await dialog.waitFor();
  await discard.click(); await confirm.waitFor();
  const discardedExit = waitForExit(shell.process());
  await discard.click(); await discardedExit;
  shell = undefined;
  console.log('PASS explicit discard, focused cancellation, new changes and single-use approval after a native veto');
} finally {
  if (shell && shell.process().exitCode === null) {
    const stopped = waitForExit(shell.process());
    await shell.evaluate(({ app }) => app.exit()).catch(() => {});
    await stopped;
  }
  await server?.close();
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('thoughtdag-shell-close-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
