// Exercise the source shell with an isolated profile and a launcher path with spaces.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

if (process.platform !== 'win32') process.exit(0);
const main = path.resolve('desktop/main.js');
const requireDesktop = createRequire(main);
const identity = requireDesktop('./app-identity.json');
const configureTaskbar = requireDesktop('./windows-taskbar.cjs');
const executablePath = requireDesktop('electron');
const entry = await mkdtemp(path.join(tmpdir(), 'ThoughtDAG taskbar '));
let shell;
try {
  await writeFile(path.join(entry, 'package.json'), JSON.stringify({ name: 'thoughtdag-test', main: 'main.cjs' }));
  await writeFile(path.join(entry, 'main.cjs'), `
    const { app } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    const setId = app.setAppUserModelId.bind(app);
    app.setAppUserModelId = id => { global.processAppId = id; return setId(id); };
    app.on('browser-window-created', (_event, window) => {
      const setDetails = window.setAppDetails.bind(window);
      window.setAppDetails = details => {
        global.taskbar = { details, alreadyVisible: window.isVisible() };
        return setDetails(details);
      };
    });
    require(process.env.TEST_DESKTOP_MAIN);
  `);
  shell = await _electron.launch({
    executablePath, args: [entry, '--user-data-dir=' + path.join(entry, 'profile')],
    env: { ...process.env, THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_HOME: '', TEST_DESKTOP_MAIN: main },
  });
  shell.process().stdout?.on('data', chunk => process.stdout.write(chunk));
  shell.process().stderr?.on('data', chunk => process.stderr.write(chunk));
  await shell.firstWindow({ timeout: 180_000 });
  const { processAppId, taskbar, visible } = await shell.evaluate(({ BrowserWindow }) => ({
    processAppId: globalThis.processAppId, taskbar: globalThis.taskbar, visible: BrowserWindow.getAllWindows()[0].isVisible(),
  }));
  assert.equal(taskbar.alreadyVisible, false, 'bind the taskbar identity before showing the window');
  assert.equal(visible, true, 'the branded startup window is shown');
  assert.equal(taskbar.details.appId, processAppId);
  assert.ok(processAppId.startsWith(identity.appId + '.Source.'));
  assert.equal(taskbar.details.relaunchDisplayName, identity.productName);
  assert.equal(taskbar.details.relaunchCommand, `"${executablePath}" "${entry}"`);
  assert.equal(taskbar.details.appIconPath, path.resolve('public/favicon.ico'));
  assert.equal((await readFile(taskbar.details.appIconPath)).readUInt16LE(2), 1);

  const otherRoot = path.join(entry, 'another checkout');
  const sourceApp = { isPackaged: false, getAppPath: () => entry, setAppUserModelId() {} };
  assert.notEqual(configureTaskbar(sourceApp, otherRoot, identity.appId).appId, processAppId);
  let installedId;
  const installed = configureTaskbar({ isPackaged: true, setAppUserModelId(id) { installedId = id; } }, otherRoot, identity.appId);
  assert.equal(installedId, identity.appId);
  assert.equal(installed.appId, installedId);
  assert.equal(installed.appIconPath, path.join(otherRoot, 'dist', 'favicon.ico'));
  assert.equal(installed.relaunchCommand, `"${process.execPath}"`);
  console.log('PASS Windows taskbar identity, icon, display order and relaunch targets');
} finally {
  try { await shell?.close(); } finally {
    await rm(entry, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
