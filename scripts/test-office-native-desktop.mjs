// Test the unpacked x64 native build in an isolated profile. No installer, update,
// external documents, office configuration, protocol registration or live profile.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { clickDocumentAction } from './fixtures/node-header-actions.mjs';
import JSZip from 'jszip';
import { digest } from '../runtime/embedded-office.mjs';
import { nativeCatalogDigest, readNativeCatalog } from '../runtime/native-office.mjs';

assert.equal(process.platform, 'win32');
const standard = process.argv.includes('--standard');
const variant = standard ? 'native' : 'native-evaluation';
const directory = path.resolve(process.env.THOUGHTDAG_OFFICE_TEST_DIR ||
  (standard ? 'desktop/out/win-unpacked' : 'desktop/out/native-validation/win-unpacked'));
const executablePath = path.join(directory, 'ThoughtDAG.exe');
const payload = path.join(directory, 'resources', 'payload');
const native = path.join(payload, 'native-office');
assert.ok(existsSync(executablePath), 'First build the Windows package for ' + variant);
const archive = await readFile(path.join(directory, 'resources', 'app.asar'));
const main = await readFile('desktop/main.js');
assert.ok(archive.includes(main), 'Refuse a stale shell with unverified Windows protocol registration behavior');
const bridgeFile = 'runtime/status-pages/native-office-bridge.js';
const bridge = digest(await readFile(path.join(payload, bridgeFile)));
assert.equal(bridge, digest(await readFile(bridgeFile)), 'The bridge in the package is out of date');
assert.match(main.toString(), /dataDirArg && process\.env\.THOUGHTDAG_ISOLATED_TEST === '1'/);
assert.match(main.toString(), /if \(!isolatedTest\) \{\s+if \(process\.defaultApp/);
assert.match(main.toString(), /if \(app\.isPackaged && !isolatedTest[^)]*\) \{\s+setupAutoUpdate\(/);
assert.ok(archive.includes('"documentRuntime":"' + variant + '"') || archive.includes('"documentRuntime": "' + variant + '"'),
  'The selected Windows package must use the requested document runtime: ' + variant);
for (const name of ['.env', '.env.local', 'office/catalog.json', 'runtime/status-pages/office-bridge.js']) assert.ok(!existsSync(path.join(payload, name)), 'Unexpected ' + name);
const catalog = await readNativeCatalog(native);
for (const [name, expected] of catalog) assert.equal(digest(await readFile(path.join(native, name))), expected, name);

const output = path.resolve('local-tests/office-native', standard ? 'desktop-standard' : 'desktop');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'isolated-'));
const report = {
  installed: false, cleanWindowsVerified: false, build: 'unpacked Windows x64 ' + variant,
  network: 'Chromium DNS blocked except loopback, external renderer requests intercepted',
  nativeCatalogDigest, filesInCatalog: catalog.size, bridge, executable: digest(await readFile(executablePath)),
  errors: [], blocked: [], launches: [], acknowledgements: 0, timings: {}, files: {},
};
const system = process.env.SystemRoot;
let shell, page;
const timed = async (key, work) => {
  const start = performance.now();
  const result = await work();
  report.timings[key] = Math.round(performance.now() - start);
  console.log('PASS', key, report.timings[key], 'ms');
  return result;
};

async function launch(workspace) {
  const profile = path.join(workspace, 'profile');
  const home = path.join(workspace, 'data');
  const empty = path.join(workspace, 'bin');
  const temporary = path.join(workspace, 'tmp');
  const env = {
    SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32', 'cmd.exe'),
    PATH: empty, TEMP: temporary, TMP: temporary, HOME: workspace, USERPROFILE: workspace,
    HOMEDRIVE: path.parse(workspace).root.slice(0, 2), HOMEPATH: workspace.slice(2),
    APPDATA: path.join(workspace, 'roaming'), LOCALAPPDATA: path.join(workspace, 'local'),
    THOUGHTDAG_HOME: home, THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_ISOLATED_TEST: '1', TD_SESSION_ROOTS: '{}',
  };
  for (const dir of [profile, home, empty, temporary, env.APPDATA, env.LOCALAPPDATA]) await mkdir(dir, { recursive: true });
  shell = await _electron.launch({
    executablePath, env, cwd: workspace, timeout: 60000,
    args: ['--user-data-dir=' + profile, '--lang=en', '--disable-background-networking', '--no-proxy-server',
      '--disable-component-update', '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  });
  const context = shell.context();
  // The standard shell can request a public repository star count. Seed its
  // existing cache so every request outside loopback remains a test failure.
  if (standard) await context.addInitScript(() => {
    if (window.top === window && location.hostname === '127.0.0.1') {
      localStorage.setItem('thoughtdag.githubStars', JSON.stringify({ stars: 0, at: Date.now() }));
    }
  });
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['data:', 'blob:', 'file:'].includes(url.protocol) || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
      return route.continue();
    }
    report.blocked.push(url.origin);
    return route.abort();
  });
  const state = await shell.evaluate(({ app }) => ({
    exe: process.execPath, packaged: app.isPackaged, version: app.getVersion(), electron: process.versions.electron,
    profile: app.getPath('userData'), session: app.getPath('sessionData'), home: process.env.THOUGHTDAG_HOME,
    path: process.env.PATH, isolation: process.env.THOUGHTDAG_ISOLATED_TEST,
  }));
  assert.equal(state.packaged, true);
  for (const [actual, expected] of [[state.exe, executablePath], [state.profile, profile], [state.session, profile], [state.home, home]]) {
    assert.equal(path.relative(expected, actual), '', 'The process must use its own executable and workspace');
  }
  assert.equal(state.path, empty);
  assert.equal(state.isolation, '1');
  page = await shell.firstWindow();
  page.setDefaultTimeout(22000);
  page.on('dialog', dialog => { if (dialog.type() !== 'beforeunload') void dialog.dismiss(); });
  page.on('pageerror', error => { report.errors.push(error.message); console.error(error.message); });
  page.on('response', response => {
    const endpoint = new URL(response.url()).pathname;
    if (endpoint.includes('/fonts_thumbnail') && !response.ok()) report.errors.push('Missing font labels');
    if (!endpoint.startsWith('/api/office/')) return;
    if (response.status() >= 400) report.errors.push(endpoint.split('/').at(-1) + ' returned ' + response.status());
    if (endpoint.endsWith('/ack') && response.ok()) report.acknowledgements++;
  });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/\?dv=/, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-creation-trigger="document"]').waitFor();
  const origin = new URL(page.url()).origin;
  report.launches.push({ version: state.version, electron: state.electron, origin, isolatedProfile: true });
  return { origin, home };
}

async function exit(interrupt = false) {
  const child = shell.process();
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(20000) });
  void exited.catch(() => {});
  const ownWindow = await shell.browserWindow(page);
  await ownWindow.evaluate((win, destroy) => {
    if (destroy) win.destroy();
    else win.close();
  }, interrupt);
  if (!interrupt) {
    const review = page.locator('[data-window-exit]');
    const shown = await Promise.race([exited.then(() => false), review.waitFor().then(() => true, () => false)]);
    assert.equal(shown, false, 'A saved file must close without a second prompt');
  }
  assert.equal((await exited)[0], 0);
  shell = page = undefined;
}

async function managed(home, format) {
  const collection = path.join(home, 'Canvas Files');
  const names = (await readdir(collection, { recursive: true })).filter(name => name.toLowerCase().endsWith('.' + format));
  assert.equal(names.length, 1);
  const file = await realpath(path.join(collection, names[0]));
  assert.ok(file.startsWith(home + path.sep));
  return readFile(file);
}

async function inspect(bytes, format, text) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const name = { docx: 'word/document.xml', xlsx: 'xl/sharedStrings.xml', pptx: 'ppt/slides/slide1.xml' }[format];
  const xml = await zip.file(name).async('string');
  assert.ok(xml.toLowerCase().includes(text.toLowerCase()), 'Missing real input in ' + name);
}

async function open(format, recovered = false) {
  const doc = page.locator('[data-office-document]').first();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/office/sessions') && r.ok() && r.request().postDataJSON().mode === 'edit'),
    doc.locator('[data-office-open]').click(),
  ]);
  const remote = await response.json();
  assert.equal(remote.native, true);
  assert.equal(await page.locator('[data-superdoc-editor], [data-docx-toolbar]').count(), 0);
  assert.equal(remote.config.document.fileType, format);
  assert.match(remote.embeddedOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(remote.embeddedOrigin, new URL(page.url()).origin);
  assert.equal(remote.apiUrl, '');
  assert.equal(remote.recoveredDraft, recovered);
  await page.locator('[data-office-ready="true"]').first().waitFor();
  assert.equal(await doc.getAttribute('data-office-dirty'), String(recovered));
  return remote;
}

async function type(format, value) {
  const iframe = page.locator('[data-office-frame] > iframe').first();
  await iframe.waitFor();
  const rect = await iframe.boundingBox();
  assert.ok(rect);
  await page.mouse.click(rect.x + rect.width * (format === 'pptx' ? 0.64 : 0.48), rect.y + rect.height * 0.63);
  await page.keyboard.press(format === 'xlsx' ? 'Control+Home' : 'Control+End');
  await page.keyboard.type(value, { delay: 18 });
  if (format === 'xlsx') await page.keyboard.press('Enter');
  await page.locator('[data-office-dirty="true"]').first().waitFor({ timeout: 5000 });
}

async function save(home, format, text, name = 'saved') {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/ack') && r.ok()),
    page.locator('[data-office-save]:enabled').first().click(),
  ]);
  await page.locator('[data-office-ready="true"][data-office-dirty="false"]').first().waitFor();
  const bytes = await managed(home, format);
  const revision = digest(bytes);
  assert.equal((await response.json()).baseRevision, revision);
  await inspect(bytes, format, text);
  await writeFile(path.join(output, name + '.' + format), bytes);
  return revision;
}

async function close() {
  await clickDocumentAction(page.locator('.material-file-header').first(), '[data-office-close]');
  await page.locator('[data-office-open]').first().waitFor();
}

try {
  for (const format of ['docx', 'xlsx', 'pptx']) {
    const work = path.join(root, format);
    const { home, origin } = await timed('launch-' + format, () => launch(work));
    await page.locator('[data-creation-trigger="document"]').click();
    await page.locator('[data-create-office="' + format + '"]').click();
    const first = await timed('open-' + format, () => open(format));
    assert.equal(digest(await managed(home, format)), first.baseRevision);
    const text = 'CanvasNative';
    await timed('input-' + format, () => type(format, text));
    await page.screenshot({ path: path.join(output, format + '.png') });
    const saved = await timed('save-' + format, () => save(home, format, text));
    report.files[format] = { source: first.baseRevision, saved };
    await close();
    await exit();

    const restarted = await timed('restart-' + format, () => launch(work));
    assert.equal(restarted.origin, origin);
    const second = await timed('reopen-' + format, () => open(format));
    assert.equal(second.baseRevision, saved);
    await timed('recover-' + format, async () => {
      const [written] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/draft') && r.ok()),
        type(format, 'Checkpoint'),
      ]);
      const { id, draftRevision } = await written.json();
      assert.match(id, /^[0-9a-f]{32}$/);
      assert.match(draftRevision, /^[0-9a-f]{64}$/);
      const checkpoint = await readFile(path.join(home, 'office-sessions', id, draftRevision + '.' + format));
      assert.equal(digest(checkpoint), draftRevision);
      await inspect(checkpoint, format, 'Checkpoint');
      assert.equal(digest(await managed(home, format)), saved);
      await exit(true);
      assert.equal((await launch(work)).origin, origin);
      const recovered = await open(format, true);
      assert.equal(recovered.draftRevision, draftRevision);
      report.files[format].checkpoint = draftRevision;
      report.files[format].recovered = await save(home, format, 'Checkpoint', 'recovered');
    });
    await close();
    await exit();
  }
  assert.equal(report.acknowledgements, 6);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.blocked, []);
  report.passed = true;
  console.log('PASS packaged native editors and managed files');
} catch (error) {
  report.failure = error.message;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 4000 }).catch(() => {});
  throw error;
} finally {
  if (shell) {
    await shell.evaluate(({ app }) => app.exit(1)).catch(() => {});
    await shell.close().catch(() => {});
  }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(path.dirname(root), output);
  assert.equal(await realpath(root), root);
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
