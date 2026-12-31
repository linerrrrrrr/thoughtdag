// A packaged desktop profile keeps the project list in IndexedDB. Exercise
// the real isolated bridge without ever opening the person's Electron profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron } from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'td-folder-preload-'));
const exe = process.env.ELECTRON_PATH ?? createRequire(path.resolve('desktop/package.json'))('electron');
const main = path.join(root, 'main.cjs');
const shared = path.join(root, 'shared'), other = path.join(root, 'other');
let electron;
try {
  await mkdir(shared);
  await mkdir(other);
  await writeFile(path.join(shared, 'sample.txt'), 'original');
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Folder bridge</title>');
  await writeFile(main, `
    const {app, BrowserWindow, ipcMain, session} = require('electron');
    const path = require('node:path');
    app.setPath('userData', path.join(__dirname, 'profile'));
    const {createManagedDocuments} = require(process.env.TEST_HOST);
    const documentFile = createManagedDocuments(path.join(__dirname, 'profile', 'workspaces'));
    ipcMain.on('shell:get-startup-lighting', e => { e.returnValue = 'light'; });
    let win;
    ipcMain.handle('agents:document', (event, request, directories) =>
      event.senderFrame === win.webContents.mainFrame ? documentFile(request, directories) : { treeError: 'denied' });
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((d,cb) => cb({cancel: !d.url.startsWith('file:')}));
      win = new BrowserWindow({show:false, webPreferences: {preload:process.env.TEST_PRELOAD}});
      win.loadFile(path.join(__dirname, 'index.html'));
    });
  `);
  electron = await _electron.launch({ executablePath: exe, args: [main, '--user-data-dir=' + path.join(root, 'profile')],
    env: { ...process.env, TEST_PRELOAD: path.resolve('desktop/preload.js'), TEST_HOST: path.resolve('runtime/managed-documents.cjs') } });
  const page = await electron.firstWindow();
  await page.waitForFunction(() => document.title === 'Folder bridge' && window.desktopAgents);
  const namespace = randomUUID(), canvasId = 'example';
  const run = fields => page.evaluate(({ fields, other }) => window.desktopAgents.managedDocument({
    ...fields, agentDirectories: [other], directories: [other],
  }, [other]), { fields: { canvasId, namespace, ...fields }, other });
  const save = directories => page.evaluate(({ canvasId, namespace, directories }) => new Promise((resolve, reject) => {
    localStorage.setItem('thoughtdag:managed-document-namespace', namespace);
    const open = indexedDB.open('keyval-store');
    open.onupgradeneeded = () => open.result.createObjectStore('keyval');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('keyval', 'readwrite');
      tx.objectStore('keyval').put({ activeId: canvasId, projects: [{ id: canvasId, name: 'Isolated', agentDirectories: directories }] }, 'thoughtdag:projects');
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
  }), { canvasId, namespace, directories });
  const denied = { treeError: 'denied' };
  await save([shared]);
  const { roots } = await run({ op: 'treeRoots' });
  assert.equal(roots.length, 2);
  assert.equal(roots[0].id, 'canvas');
  assert.equal(roots[1].path, shared);
  const browse = { rootId: roots[1].id, op: 'treeBrowse', path: '' };
  assert.deepEqual((await run(browse)).entries.map(e => e.path), ['sample.txt']);
  assert.deepEqual(await run({ ...browse, canvasId: 'missing' }), denied);
  assert.deepEqual(await run({ ...browse, namespace: randomUUID() }), denied);
  await save([]);
  assert.deepEqual(await run(browse), denied);
  assert.equal((await run({ op: 'treeRoots' })).roots.length, 1);
  assert.equal(await readFile(path.join(shared, 'sample.txt'), 'utf8'), 'original');
  console.log('PASS isolated desktop IndexedDB grants, root listing, untrusted path rejection and revocation');
} finally {
  await electron?.close();
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('td-folder-preload-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
