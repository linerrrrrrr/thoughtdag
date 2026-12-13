// Exercise the source shell with an isolated profile and a launcher path with spaces.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
const programs = path.join(entry, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const toastActivatorClsid = '{A04B0492-CE46-44DA-9BE8-B5C19027E703}';
let shell;
try {
  await mkdir(programs, { recursive: true });
  await mkdir(path.join(entry, 'profile'));
  await writeFile(path.join(entry, 'package.json'), JSON.stringify({ name: 'thoughtdag-test', main: 'main.cjs' }));
  await writeFile(path.join(entry, 'main.cjs'), `
    const { app, shell } = require('electron');
    const path = require('node:path');
    app.setPath('appData', __dirname);
    app.setPath('userData', path.join(__dirname, 'profile'));
    app.setPath('sessionData', app.getPath('userData'));
    app.setAsDefaultProtocolClient = () => false;
    const setId = app.setAppUserModelId.bind(app);
    app.setAppUserModelId = id => { global.processAppId = id; return setId(id); };
    // Reproduce the blank Start Menu link created by the Windows toast activator.
    global.link = ${JSON.stringify(path.join(programs, 'Electron.lnk'))};
    app.whenReady().then(() => {
      require('node:assert/strict').ok(shell.writeShortcutLink(global.link, 'create', {
        target: process.execPath, cwd: path.dirname(process.execPath), description: 'Electron',
        appUserModelId: global.processAppId, toastActivatorClsid: '${toastActivatorClsid}',
      }));
    });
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
    executablePath, args: [entry],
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
  const shortcut = await shell.evaluate(({ shell }) => shell.readShortcutLink(globalThis.link));
  assert.equal(shortcut.icon, taskbar.details.appIconPath);
  assert.equal(shortcut.iconIndex, 0);
  assert.equal(shortcut.args, `"${entry}"`);
  assert.equal(shortcut.description, identity.productName);
  assert.equal(shortcut.appUserModelId, processAppId);
  assert.equal(shortcut.toastActivatorClsid, toastActivatorClsid);
  assert.equal(shortcut.target, executablePath);
  assert.equal(shortcut.cwd, path.dirname(executablePath));

  const otherRoot = path.join(entry, 'another checkout');
  const sourceApp = { isPackaged: false, getAppPath: () => entry, getPath: () => entry, setAppUserModelId() {} };
  const otherId = configureTaskbar(sourceApp, otherRoot, identity.appId).appId;
  assert.notEqual(otherId, processAppId);
  // Electron.lnk is shared with unrelated development apps. Never take it over.
  for (const change of [{ appUserModelId: otherId }, { target: executablePath }, { toastActivatorClsid: '' },
    { args: '--custom' }, { icon: 'custom.ico' }]) {
    let written = false;
    configureTaskbar.repairSourceShortcut(sourceApp, {
      readShortcutLink: () => ({ ...shortcut, target: process.execPath, args: '', icon: '', ...change }),
      writeShortcutLink: () => { written = true; return true; },
    }, taskbar.details);
    assert.equal(written, false, 'preserve unrelated or customized links');
  }
  let installedId;
  const installed = configureTaskbar({ isPackaged: true, setAppUserModelId(id) { installedId = id; } }, otherRoot, identity.appId);
  assert.equal(installedId, identity.appId);
  assert.equal(installed.appId, installedId);
  assert.equal(installed.appIconPath, path.join(otherRoot, 'dist', 'favicon.ico'));
  assert.equal(installed.relaunchCommand, `"${process.execPath}"`);
  console.log('PASS Windows taskbar identity, Start Menu icon repair, shortcut ownership and relaunch targets');
} finally {
  try { await shell?.close(); } finally {
    await rm(entry, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
