// Hold source preparation and local server startup independently. The shell,
// splash, preload, navigation and server readiness requests are the real ones.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';

const desktop = path.resolve('desktop/main.js');
const executablePath = process.env.ELECTRON_PATH || createRequire(desktop)('electron');
const root = await mkdtemp(path.join(tmpdir(), 'thoughtdag startup '));
const entry = path.join(root, 'main.cjs');
let shell;

async function until(check, message) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await shell.evaluate(check)) return;
    await delay(30);
  }
  throw new Error(message);
}

async function launch(name, strict = false) {
  const profile = path.join(root, name);
  shell = await _electron.launch({
    executablePath, args: [entry, '--user-data-dir=' + profile, strict ? '--lang=en' : '--lang=zh',
      ...(strict ? ['--check-source'] : [])],
    env: { ...process.env, THOUGHTDAG_HOME: root, THOUGHTDAG_DISK_STORAGE: '0',
      THOUGHTDAG_ISOLATED_TEST: '1', TEST_DESKTOP: desktop },
  });
  const page = await shell.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(15_000);
  await until(() => !!globalThis.fixture.child, 'Desktop preparation did not start');
  const { shown, url, args } = await shell.evaluate(() => globalThis.fixture.start);
  assert.ok(shown, 'The window must be shown before checking source assets');
  assert.match(url, /\/splash\.html\?/);
  assert.ok(args.includes('--desktop'));
  assert.equal(args.includes('--reuse-ready'), !strict);
  await page.locator('body[data-stage="check"]').waitFor();
  assert.match(await page.getByRole('status').innerText(), strict ? /Checking/ : /检查/);
  return page;
}

try {
  await writeFile(entry, `
    const { app, dialog, utilityProcess } = require('electron');
    const fs = require('node:fs');
    const path = require('node:path');
    const processes = require('node:child_process');
    const fixture = globalThis.fixture = { builds: 0, servers: 0 };
    dialog.showErrorBox = (_, message) => fs.writeFileSync(path.join(__dirname, 'error.txt'), message);
    app.setAsDefaultProtocolClient = () => false;
    app.on('browser-window-created', (_, win) => {
      fixture.window = win;
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      const onShow = () => { fixture.shown = true; win.hide(); };
      win.on('show', onShow);
      if (win.isVisible()) onShow();
    });
    const spawn = processes.spawn;
    processes.spawn = (command, args, options) => {
      if (!args?.[0]?.endsWith('source-build.mjs')) return spawn(command, args, options);
      fixture.builds++;
      fixture.start = { shown: fixture.shown, url: fixture.window?.webContents.getURL(), args };
      if (!options.stdio.includes('ipc')) throw new Error('Missing build progress channel');
      fixture.child = new (require('node:events').EventEmitter)();
      fixture.child.stderr = new (require('node:stream').PassThrough)();
      return fixture.child;
    };
    const fork = utilityProcess.fork.bind(utilityProcess);
    utilityProcess.fork = (file, args, options) => {
      if (!file.endsWith('server.mjs')) return fork(file, args, options);
      fixture.servers++;
      fixture.server = fork(path.join(__dirname, 'server.cjs'), args, options);
      fixture.server.on('message', msg => { if (msg === 'listening') fixture.listening = true; });
      return fixture.server;
    };
    require(process.env.TEST_DESKTOP);
  `);
  await writeFile(path.join(root, 'server.cjs'), `
    const http = require('node:http');
    let ready = false;
    const opened = new Promise(resolve => {
      process.parentPort.on('message', ({ data }) => {
        if (data === 'ready') ready = true;
        if (data === 'open') resolve();
      });
    });
    http.createServer(async (req, res) => {
      if (req.url === '/api/models') return res.writeHead(ready ? 200 : 503).end('{}');
      await opened;
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<main>Fixture canvas</main>');
    }).listen(Number(process.env.PORT), '127.0.0.1', () => process.parentPort.postMessage('listening'));
  `);

  const page = await launch('initial');
  const link = 'thoughtdag://canvas/startup';
  await shell.evaluate(({ app }, url) => {
    app.emit('second-instance', {}, ['electron', url]);
    globalThis.fixture.child.emit('message', { type: 'desktop-build', stage: 'building' });
  }, link);
  await page.locator('body[data-stage="build"]').waitFor();
  assert.match(await page.getByRole('status').innerText(), /构建/);
  await page.getByRole('timer').filter({ hasText: /\d+ 秒/ }).waitFor();
  assert.deepEqual(await shell.evaluate(({ BrowserWindow }) => [BrowserWindow.getAllWindows().length,
    globalThis.fixture.builds, globalThis.fixture.servers]), [1, 1, 0]);
  await shell.evaluate(() => { globalThis.fixture.child.emit('close', 0); });
  await page.locator('body[data-stage="server"]').waitFor();
  assert.match(await page.getByRole('status').innerText(), /本地服务/);
  await until(() => globalThis.fixture.listening, 'Local server did not start');
  // Locator actions auto-wait for the next navigation. Observe the old
  // document while the server deliberately withholds the first response.
  const opening = page.waitForFunction(() => document.body.dataset.stage === 'load');
  await shell.evaluate(() => globalThis.fixture.server.postMessage('ready'));
  await opening;
  await shell.evaluate(() => globalThis.fixture.server.postMessage('open'));
  await page.getByRole('main').filter({ hasText: 'Fixture canvas' }).waitFor();
  assert.equal(await page.evaluate(() => window.desktopNavigation.pending()), link);
  assert.equal(await page.evaluate(() => window.desktopNavigation.pending()), null, 'Consume the link once');
  await page.evaluate(() => window.desktopNavigation.onOpen(url => { window.opened = url; }));
  await shell.evaluate(({ app }, url) => { app.emit('second-instance', {}, [url]); }, link + '-live');
  await page.waitForFunction(url => window.opened === url, link + '-live');
  assert.equal(await shell.evaluate(() => globalThis.fixture.servers), 1);
  await shell.close();
  shell = undefined;

  // A ready build skips the build notification. An early server exit must
  // replace the splash with a useful error before the full readiness timeout.
  const failed = await launch('ready');
  await shell.evaluate(() => { globalThis.fixture.child.emit('close', 0); });
  await failed.locator('body[data-stage="server"]').waitFor();
  await until(() => globalThis.fixture.listening, 'Local server did not start');
  await shell.evaluate(() => { globalThis.fixture.server.kill(); });
  await failed.locator('body[data-type-surface="startup-error"]').waitFor();
  assert.match(await failed.locator('pre').innerText(), /本地服务启动失败.*端口 \d+/);
  await shell.close();
  shell = undefined;

  await launch('update', true);
  const exit = once(shell.process(), 'exit', { signal: AbortSignal.timeout(15_000) });
  await shell.evaluate(() => {
    const child = globalThis.fixture.child;
    setImmediate(() => {
      child.stderr.write('Fixture preparation failed');
      child.emit('close', 1);
    });
  });
  assert.equal((await exit)[0], 1);
  shell = undefined;
  assert.match(await readFile(path.join(root, 'error.txt'), 'utf8'), /Fixture preparation failed/);
  console.log('PASS startup splash before preparation, progress, single window, deep links, server and build errors');
} finally {
  try { await shell?.close(); } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
