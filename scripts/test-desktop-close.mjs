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
  server = await createTestServer({ cacheDir: 'node_modules/.vite-desktop-close', logLevel: 'warn', server: { hmr: false, watch: null } });
  await server.listen();
  const { buffer } = await createDocxFixture('CLOSE');
  const name = '季度计划.docx';
  const realExit = process.platform === 'darwin' ? quit : close;
  async function openCanvas(profile) {
    const page = await launch(profile);
    page.on('pageerror', error => console.error(error.message));
    await page.context().addInitScript(() => {
      localStorage.setItem('thoughtdag.seeded', 'yes');
      localStorage.setItem('thoughtdag.tutorialDone', '1');
      localStorage.setItem('thoughtdag.lang', 'zh');
    });
    await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [] } }));
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
    await page.evaluate(async () => {
      window.__ui.setState({ tutorialOpen: false, releaseNotesOpen: false, panelOpen: false });
      window.exitState = await import('/src/lib/window-exit.ts');
      window.storageState = await import('/src/lib/persistence.ts');
      window.promptShown = false;
      new MutationObserver(records => {
        if (records.some(record => [...record.addedNodes].some(node => node.matches?.('[data-window-exit]')))) window.promptShown = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    return page;
  }
  // Delay acknowledgement of the real IndexedDB transaction. This keeps
  // the write pending deterministically, even on fast disks.
  async function holdNextWrite(page) {
    await page.evaluate(async () => {
      await window.storageState.flushLocalSaves();
      delete window.releaseWrite;
      const target = 'thoughtdag:project:' + window.__projects.getState().activeId;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (key === target) {
          IDBObjectStore.prototype.put = put;
          this.transaction.addEventListener('complete', event => {
            event.stopImmediatePropagation();
            window.releaseWrite = () => this.transaction.oncomplete(event);
          }, { once: true });
        }
        return put.apply(this, arguments);
      };
    });
  }
  async function expectSilentWait(page, intent) {
    await page.waitForFunction(expected => window.releaseWrite && window.exitState.exitReviewRequested()?.intent === expected,
      intent, { polling: 50, timeout: 8000 });
    assert.equal(await page.evaluate(() => window.storageState.getLocalSaveStatus()), 'saving');
    assert.equal(await page.evaluate(() => window.promptShown), false);
  }
  async function releaseAndExit(page) {
    const exited = waitForExit(shell.process());
    await page.evaluate(() => window.releaseWrite());
    await exited;
    shell = undefined;
  }

  const canvas = await openCanvas('canvas-profile');
  await canvas.evaluate(async () => {
    window.__store.getState().setNodes([{ id: 'note', type: 'thought', position: { x: 230, y: 160 }, width: 460, height: 380,
      dragHandle: '.drag-handle', data: { stepKind: 'markdown', question: '初稿', response: '', responses: [],
        responseIndex: 0, tokenCount: 0, highlights: [], highlightMode: 'off', detailLevel: 'full' } }]);
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 });
  });
  const note = canvas.locator('.react-flow__node[data-id="note"]');
  await note.waitFor();
  await holdNextWrite(canvas);
  await note.click({ position: { x: 110, y: 15 } });
  assert.equal(await canvas.evaluate(() => window.__store.getState().selectedNodeId), 'note');
  await realExit();
  await expectSilentWait(canvas, 'close');
  // A later background edit is still protected while the first save settles.
  await canvas.evaluate(() => {
    const state = window.__store.getState();
    state.setNodes(state.nodes.map(node => ({ ...node, data: { ...node.data, question: '保留最后一次修改' } })));
  });
  await releaseAndExit(canvas);
  const reopened = await openCanvas('canvas-profile');
  assert.equal(await reopened.evaluate(() => window.__store.getState().nodes[0].data.question), '保留最后一次修改');
  console.log('PASS a selection immediately followed by native close waits silently for the save and reopens intact');

  await holdNextWrite(reopened);
  await reopened.evaluate(() => {
    window.__store.getState().setSelectedNodeId('note');
    setTimeout(() => location.reload(), 0);
  });
  await expectSilentWait(reopened, null);
  await reopened.evaluate(() => window.releaseWrite());
  await reopened.waitForFunction(() => window.exitState && !window.exitState.exitReviewRequested());
  assert.equal(await reopened.evaluate(() => window.promptShown), false);
  await rm(receipt);
  await holdNextWrite(reopened);
  await reopened.evaluate(() => {
    window.__store.getState().setSelectedNodeId(null);
    return window.desktop.installUpdate();
  });
  await expectSilentWait(reopened, 'restart');
  assert.equal(existsSync(receipt), false);
  await releaseAndExit(reopened);
  assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), { windows: 0 });
  console.log('PASS a blocked reload never exits the app, and restart waits for saving before installing');

  const hidden = await openCanvas('hidden-profile');
  await hidden.evaluate(() => window.desktop.tray?.({ on: true }));
  await close();
  assert.equal(await visible(), false);
  await holdNextWrite(hidden);
  await hidden.evaluate(() => window.__store.getState().setSelectedNodeId(null));
  await quit();
  await expectSilentWait(hidden, 'close');
  assert.equal(await visible(), false, 'A tray quit must not reveal the window during a normal save');
  await releaseAndExit(hidden);
  console.log('PASS a hidden window finishes saving and exits without resurfacing');

  const retry = await openCanvas('retry-profile');
  await retry.evaluate(async () => {
    await window.storageState.flushLocalSaves();
    const target = 'thoughtdag:project:' + window.__projects.getState().activeId;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === target) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Injected canvas write failure', 'QuotaExceededError');
      }
      return put.apply(this, arguments);
    };
    window.__store.getState().setSelectedNodeId(null);
  });
  await realExit();
  const retryDialog = retry.locator('[data-window-exit]');
  await retryDialog.getByText(/本地数据保存失败/).waitFor();
  const retriedExit = waitForExit(shell.process());
  await retryDialog.getByRole('button', { name: '重试', exact: true }).click();
  await retriedExit;
  shell = undefined;
  console.log('PASS failed write requires a decision and a successful retry continues the original close');

  async function openEditedDocument(profile) {
    const page = await openCanvas(profile);
    await serveOfficeFixture(page, { saved: (await createDocxFixture('VERIFY-SAVED')).buffer });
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
  assert.equal(await review.evaluate(() => window.exitState.exitReviewRequested()), null, 'Returning to the document cancels the exit');
  const savedExit = waitForExit(shell.process());
  await realExit(); await savedExit;
  shell = undefined;
  console.log('PASS native close lists an offscreen DOCX, opens the retained text and succeeds after saving');

  const saveFile = await openEditedDocument('save-and-close-profile');
  await saveFile.locator('[data-window-exit]').getByRole('button', { name: '关闭文件', exact: true }).click();
  await saveFile.locator('[data-office-confirm-save]').waitFor();
  const saveAndExit = waitForExit(shell.process());
  await saveFile.locator('[data-office-confirm-save]').click();
  await saveAndExit;
  shell = undefined;
  const afterSave = await openCanvas('save-and-close-profile');
  assert.match(await afterSave.evaluate(() => window.__store.getState().nodes[0].data.attachments[0].editedText), /VERIFY-SAVED/);
  const afterSaveExit = waitForExit(shell.process());
  await realExit(); await afterSaveExit;
  shell = undefined;
  console.log('PASS saving the final document commits the revised attachment before automatically closing');

  const draft = await openEditedDocument('discard-profile');
  const dialog = draft.locator('[data-window-exit]');
  const discard = dialog.getByRole('button', { name: '放弃更改并关闭', exact: true });
  const closeFile = dialog.getByRole('button', { name: '关闭文件', exact: true });
  assert.equal(await discard.count(), 0, 'Canvas-wide discard must not skip a document review');
  // A background canvas write cannot freeze a separate document review.
  await holdNextWrite(draft);
  const beforeWrite = await closeFile.boundingBox();
  await draft.evaluate(() => {
    window.__store.getState().setSelectedNodeId('close-node');
    window.storageState.flushQueuedCanvasWrites();
  });
  await draft.waitForFunction(() => window.releaseWrite && window.storageState.getLocalSaveStatus() === 'saving');
  assert.ok(await closeFile.isEnabled(), 'Opening a per-file decision must not depend on an unrelated local write');
  assert.equal(await discard.count(), 0);
  assert.deepEqual(await closeFile.boundingBox(), beforeWrite, 'The pending write cannot move a document action under the pointer');
  await closeFile.click();
  const choice = draft.locator('[data-office-close-dialog]');
  await choice.waitFor();
  assert.ok(await choice.locator('[data-office-cancel]').evaluate(el => el === document.activeElement));
  await draft.keyboard.press('Escape');
  await choice.waitFor({ state: 'detached' });
  await dialog.getByText(name, { exact: true }).waitFor();
  assert.equal(await draft.evaluate(async () => (await import('/src/lib/office-document-session.ts')).pendingOfficeSessions()[0].dirty), true);
  assert.equal(await draft.evaluate(() => window.storageState.getLocalSaveStatus()), 'saving');
  assert.equal(await discard.count(), 0);
  await closeFile.hover();
  await draft.evaluate(async () => {
    window.releaseWrite();
    await window.storageState.flushLocalSaves();
  });
  await draft.waitForFunction(() => window.storageState.getLocalSaveStatus() === 'saved');
  assert.deepEqual(await closeFile.boundingBox(), beforeWrite, 'Completing a write must leave the pointer over the same document action');
  await closeFile.click();
  await choice.locator('[data-office-discard]').waitFor();
  const fileClosed = waitForExit(shell.process());
  await choice.locator('[data-office-discard]').click();
  await fileClosed;
  shell = undefined;
  console.log('PASS independent document review during a pending write, Escape protecting the draft and automatic close after the final decision');

  // Only failed canvas writes allow a separate global discard decision.
  const failed = await openEditedDocument('write-failure-profile');
  const failedDialog = failed.locator('[data-window-exit]');
  await failed.evaluate(() => {
    const target = 'thoughtdag:project:' + window.__projects.getState().activeId;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === target) throw new DOMException('Injected canvas write failure', 'QuotaExceededError');
      return put.apply(this, arguments);
    };
    window.__store.getState().setAttachmentData('close-node', 'close-attachment', { name: '待保存.docx' });
  });
  await failedDialog.getByText(/本地数据保存失败/).waitFor();
  await failedDialog.getByRole('button', { name: '关闭文件', exact: true }).click();
  await failed.locator('[data-office-discard]').click();
  const discardFailed = failedDialog.getByRole('button', { name: '放弃更改并关闭', exact: true });
  const confirmFailed = failedDialog.getByText('放弃未保存的更改？', { exact: true });
  await discardFailed.click(); await confirmFailed.waitFor();
  assert.equal(await failed.evaluate(() => document.activeElement.textContent), '取消');
  await failed.keyboard.press('Escape');
  await confirmFailed.waitFor({ state: 'detached' });
  await discardFailed.click(); await confirmFailed.waitFor();
  // A background edit can finish while the person is reviewing the warning.
  await failed.evaluate(async () => {
    window.__store.getState().setAttachmentData('close-node', 'close-attachment', { name: '修订计划.docx' });
    await (await import('/src/lib/persistence.ts')).flushLocalSaves().catch(() => {});
  });
  await discardFailed.click();
  await failedDialog.getByRole('alert').getByText('待保存的内容已变化，请重新查看。', { exact: true }).waitFor();
  // Another guard vetoes the approved attempt. The next close must ask again.
  await discardFailed.click(); await confirmFailed.waitFor();
  await failed.evaluate(() => window.addEventListener('beforeunload', event => {
    window.otherVeto = true;
    event.preventDefault();
  }, { once: true }));
  await discardFailed.click();
  await failed.waitForFunction(() => window.otherVeto);
  await failedDialog.getByRole('button', { name: '留在窗口' }).click();
  await realExit(); await failedDialog.waitFor();
  await discardFailed.click(); await confirmFailed.waitFor();
  const discardedExit = waitForExit(shell.process());
  await discardFailed.click(); await discardedExit;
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
