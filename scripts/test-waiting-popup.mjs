// Exercise real native focus, tray, popup and preload behavior. Synthetic turns
// send replies to a receipt in this temporary profile, never to a live agent.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const desktop = path.resolve('desktop/main.js');
const executablePath = process.env.ELECTRON_PATH || createRequire(desktop)('electron');
const root = await mkdtemp(path.join(tmpdir(), 'td-waiting-'));
const output = path.resolve('local-tests/waiting-popup');
const errors = [];
let shell, server;

async function until(check, reason) {
  const end = Date.now() + 15_000;
  do {
    const result = await check();
    if (result) return result;
    await delay(60);
  } while (Date.now() < end);
  throw new Error(reason + ' ' + errors.join('\n'));
}

try {
  process.env.THOUGHTDAG_DISK_STORAGE = '0';
  server = await createTestServer({ logLevel: 'warn', server: { hmr: false, watch: null } });
  await server.listen();
  const payload = path.join(root, 'payload');
  await mkdir(output, { recursive: true });
  await mkdir(path.join(payload, 'dist'), { recursive: true });
  await copyFile('public/favicon.ico', path.join(payload, 'dist/favicon.ico'));
  await symlink(path.resolve('runtime'), path.join(payload, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(payload, 'server.mjs'), `
    import http from 'node:http';
    http.createServer((req, res) => res.end('Waiting test')).listen(Number(process.env.PORT), '127.0.0.1');
  `);
  const entry = path.join(root, 'main.cjs');
  await writeFile(entry, `
    const { app } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    Object.defineProperty(app, 'isPackaged', { value: true });
    Object.defineProperty(process, 'resourcesPath', { value: process.env.TEST_ROOT });
    require(process.env.TEST_DESKTOP);
  `);
  shell = await _electron.launch({
    executablePath, args: [entry, '--user-data-dir=' + path.join(root, 'profile')],
    env: { ...process.env, THOUGHTDAG_ISOLATED_TEST: '1', THOUGHTDAG_HOME: root, TEST_DESKTOP: desktop, TEST_ROOT: root },
  });
  shell.on('window', win => win.on('pageerror', error => errors.push(error.message)));
  const page = await shell.firstWindow();
  // The native shell handles beforeunload. Do not race it with auto-accept.
  page.on('dialog', dialog => {
    if (dialog.type() !== 'beforeunload') void dialog.dismiss();
  });
  await page.getByText('Waiting test').waitFor();
  await shell.evaluate(({ BrowserWindow, ipcMain }) => {
    globalThis.owner = BrowserWindow.getAllWindows()[0];
    globalThis.answers = [];
    ipcMain.removeHandler('agents:answer');
    ipcMain.handle('agents:answer', (_e, ...args) => { globalThis.answers.push(args); return true; });
    globalThis.reminder = () => BrowserWindow.getAllWindows().find(w => w !== globalThis.owner && w !== globalThis.other);
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
  });
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [] } }));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId);
  await page.evaluate(async () => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setPanelOpen(false);
    const nodes = ['a', 'b'].map((id, i) => ({ id, type: 'thought', position: { x: 40 + i * 480, y: 75 }, width: 430,
      data: { question: 'Check fixture ' + id, response: '', responses: [], responseIndex: 0,
        highlightMode: 'tag', highlights: [], attachments: [], isLoading: true, isCollapsed: false, tokenCount: 0 } }));
    window.__store.setState({ nodes, edges: [] });
    window.notify = (await import('/src/lib/agents/waiting.ts')).notifyWaiting;
  });
  const send = (kind, id, fields = {}, nodeId = 'a') => page.evaluate(({ kind, id, fields, nodeId }) => {
    const request = { kind, id, toolName: 'pi', name: 'Fixture', query: 'Private question', askedAt: new Date().toISOString(),
      channel: { runId: nodeId }, ...fields };
    window.__store.setState(s => ({ nodes: s.nodes.map(n => n.id !== nodeId ? n : { ...n, data: { ...n.data,
      pendingApprovals: [...(n.data.pendingApprovals ?? []), request] } }) }));
    window.notify(request, nodeId);
    window.notify(request, nodeId);
  }, { kind, id, fields, nodeId });
  const active = () => shell.evaluate(() => globalThis.owner.isFocused());
  const answers = () => shell.evaluate(() => globalThis.answers);
  const gone = () => until(() => shell.evaluate(() => !globalThis.reminder()), 'Popup still alive');
  async function closingAction(win, action) {
    // The renderer can be destroyed between keydown and keyup or mouseup
    // and the browser's action receipt. Check its actual native lifecycle.
    try { await action; } catch (error) {
      if (!win.isClosed() || !/Target page, context or browser has been closed/.test(error.message)) throw error;
    }
    await gone();
  }
  const popup = async () => {
    await until(() => shell.evaluate(() => globalThis.reminder()?.isVisible()), 'Popup did not appear');
    const view = await until(async () => {
      for (const win of shell.windows()) {
        if (win !== page && await win.evaluate(() => !!window.waitingPopup).catch(() => false)) return win;
      }
    }, 'No isolated popup page');
    view.setDefaultTimeout(6000);
    await view.locator('[data-waiting-review]').waitFor();
    assert.equal(await view.evaluate(() => !window.desktop && !window.desktopAgents && !window.__store), true);
    assert.equal(await shell.evaluate(() => globalThis.reminder().isAlwaysOnTop()), true);
    return view;
  };
  const review = async win => {
    await win.locator('[data-waiting-review]').click();
    await win.locator('[data-approval-card]').waitFor();
    await until(() => win.evaluate(() => document.querySelector('[data-waiting-popup]').clientHeight > 100), 'Prompt not resized');
  };
  const capture = (win, name) => win.screenshot({ path: path.join(output, name + '.png') });

  await shell.evaluate(() => globalThis.owner.focus());
  await until(active, 'Main window not focused');
  await send('confirm', 'q1', { toolName: 'codex', name: 'command needs approval', rule: 'codex:test' });
  await page.locator('[data-approval-card="q1"]').first().waitFor();
  await gone();
  await shell.evaluate(async ({ BrowserWindow }) => {
    globalThis.other = new BrowserWindow({ width: 460, height: 320 });
    await globalThis.other.loadURL('about:blank');
    globalThis.other.focus();
  });
  let win = await popup();
  assert.equal(await shell.evaluate(() => globalThis.other.isFocused()), true, 'Do not interrupt typing');
  assert.doesNotMatch(await win.locator('body').innerText(), /Private question/);
  await capture(win, 'approval');
  await review(win);
  await win.locator('[data-approval-options]').click();
  await capture(win, 'scope');
  await win.keyboard.press('Escape');
  assert.equal(await win.locator('[data-approval-options]').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await answers(), []);
  await send('select', 'q1', { options: ['One', 'Two'] }, 'b');
  await win.getByText('2 项待处理').waitFor();
  await capture(win, 'review');
  await win.locator('[data-approval-allow]').click();
  win = await popup();
  await review(win);
  await closingAction(win, win.locator('[data-question-option="Two"]').click());
  assert.deepEqual(await answers(), [['a', 'q1', { confirmed: true }], ['b', 'q1', { value: 'Two' }]]);
  assert.equal(await active(), false);
  console.log('PASS foreground, inactive notification, nested Escape, same-id parallel requests and explicit answers');

  await shell.evaluate(() => { globalThis.owner.focus(); globalThis.owner.minimize(); });
  await until(() => shell.evaluate(() => globalThis.owner.isMinimized()), 'Minimize failed');
  await send('editor', 'text');
  win = await popup();
  await review(win);
  const input = win.locator('[data-question-input]');
  await input.fill('draft');
  await input.press('Enter');
  await closingAction(win, input.press('Escape'));
  assert.equal(await shell.evaluate(() => globalThis.owner.isMinimized()), true);
  assert.equal((await answers()).length, 2);
  assert.equal(await page.locator('[data-approval-card="text"] textarea').first().inputValue(), 'draft\n');
  console.log('PASS minimized, multiline draft and Escape without submission');

  await shell.evaluate(() => { globalThis.owner.restore(); globalThis.owner.focus(); });
  await until(active, 'Failed to restore');
  await page.evaluate(async () => {
    window.__ui.getState().setPanelOpen(true, 'a');
    await window.desktop.tray?.({ on: true });
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await page.locator('[data-focus-tab="materials"]').click();
  await shell.evaluate(() => globalThis.owner.close());
  await until(() => shell.evaluate(() => !globalThis.owner.isVisible()), 'Did not hide');
  await send('input', 'input', { prefill: 'prefilled' });
  win = await popup();
  await review(win);
  await win.locator('textarea').fill('');
  await closingAction(win, win.locator('[data-waiting-open]').click());
  await until(active, 'Open did not restore the tray window');
  const field = page.locator('[data-focus-panel] [data-approval-card="input"] textarea');
  await field.waitFor();
  assert.equal(await field.inputValue(), '');
  assert.equal(await page.locator('[data-focus-tab="conversation"]').getAttribute('aria-selected'), 'true');
  assert.equal((await answers()).length, 2);
  console.log('PASS tray activation restores the conversation tab and empty draft');

  await shell.evaluate(() => globalThis.other.focus());
  await send('form', 'form', { questions: [
    { id: 'pick', question: 'Which direction?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
    { id: 'notes', question: 'Add details', options: [] },
    { id: 'secret', question: 'Private field', secret: true, options: [] },
  ] });
  win = await popup();
  await review(win);
  await win.locator('[data-question-option="B"]').click();
  await win.locator('[data-question-own="notes"]').fill('Details');
  await win.locator('[data-question-own="secret"]').fill('local value');
  assert.equal(await win.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await win.locator('html').getAttribute('lang'), 'en');
  await capture(win, 'form');
  assert.equal(await page.locator('[data-focus-panel] [data-question-own="secret"]').inputValue(), '');
  await closingAction(win, win.locator('[data-question-submit]').click());
  assert.deepEqual((await answers())[2], ['a', 'form', { answers: [
    { id: 'pick', selected: ['B'] }, { id: 'notes', selected: [], custom: 'Details' },
    { id: 'secret', selected: [], custom: 'local value' },
  ] }]);
  await send('confirm', 'short', { toolName: 'codex', query: '', rule: 'codex:short' });
  win = await popup();
  await review(win);
  const options = win.locator('[data-approval-options]');
  const measure = () => win.evaluate(() => {
    const popup = document.querySelector('[data-waiting-popup]');
    const header = popup.querySelector('header').getBoundingClientRect();
    const button = popup.querySelector('[data-approval-options]').getBoundingClientRect();
    const menu = document.querySelector('[data-approval-menu]')?.getBoundingClientRect();
    return { fits: popup.scrollHeight <= popup.clientHeight + 1,
      inset: innerHeight - button.bottom, clear: !!menu && menu.top >= header.bottom && menu.bottom <= button.top };
  });
  await until(async () => (await measure()).fits, 'Short reminder failed to settle');
  const before = await measure();
  await options.click();
  await until(async () => {
    const state = await measure();
    return state.fits && state.clear;
  }, 'Scope menu must stay open and clear of the reminder header and trigger');
  assert.ok(Math.abs((await measure()).inset - before.inset) <= 1, 'Native resize must preserve the bottom-anchored trigger');
  for (const button of await win.locator('[data-approval-menu] button').all()) await button.click({ trial: true });
  await win.locator('[data-waiting-dismiss]').click({ trial: true });
  assert.equal((await answers()).length, 3);
  await capture(win, 'short');
  await closingAction(win, win.locator('[data-waiting-dismiss]').click());
  await send('form', 'long', { questions: Array.from({ length: 12 }, (_, i) => ({
    id: 'q' + i, question: 'Question ' + i, options: [{ label: 'Long choice ' + 'abcdefgh'.repeat(12) }],
  })) });
  win = await popup();
  await review(win);
  await win.locator('[data-question-skip]').scrollIntoViewIfNeeded();
  await capture(win, 'long');
  const layout = await win.locator('[data-waiting-popup]').evaluate(el => ({
    fits: el.scrollWidth <= el.clientWidth + 1, scrollable: el.scrollHeight > el.clientHeight, close: el.querySelector('header').getBoundingClientRect().top,
  }));
  assert.ok(layout.fits && layout.scrollable && Math.abs(layout.close) < 1, JSON.stringify(layout));
  await closingAction(win, win.locator('[data-waiting-dismiss]').click());
  await send('confirm', 'withdrawn');
  win = await popup();
  await page.evaluate(async () => {
    window.__store.setState({ nodes: [] });
    await (await import('/src/lib/persistence.ts')).flushLocalSaves();
  });
  await gone();
  assert.equal((await answers()).length, 3);
  assert.deepEqual(errors, []);
  console.log('PASS background arrival, form, private field, withdrawn request and popup cleanup');
} finally {
  await shell?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await shell?.close().catch(() => {});
  await server?.close();
  if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('td-waiting-')) throw new Error('Unexpected test directory');
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
