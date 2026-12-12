// Windows evaluation build only. The test uses a disposable Electron profile
// and a real unpacked app. It does not install anything or certify a clean OS.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { digest, readCatalog } from '../runtime/embedded-office.mjs';
import { inspectOfficeDocument } from './fixtures/office-document-fixture.mjs';

assert.equal(process.platform, 'win32', 'This regression requires the Windows evaluation package');
const directory = path.resolve('desktop/out/office-validation/win-unpacked');
const executablePath = path.join(directory, 'ThoughtDAG.exe');
const payload = path.join(directory, 'resources', 'payload');
assert.ok(existsSync(executablePath), 'First build the local Windows evaluation package');
const archive = await readFile(path.join(directory, 'resources', 'app.asar'));
const main = await readFile('desktop/main.js');
assert.ok(archive.includes(main), 'Refuse a stale shell with unverified Windows protocol registration behavior');
assert.match(main.toString(), /dataDirArg && process\.env\.THOUGHTDAG_ISOLATED_TEST === '1'/);
assert.match(main.toString(), /if \(!isolatedTest\) \{\s+if \(process\.defaultApp/);
assert.match(main.toString(), /if \(app\.isPackaged && !isolatedTest[^)]*\) \{\s+setupAutoUpdate\(/);
for (const name of ['.env', '.env.local']) assert.ok(!existsSync(path.join(payload, name)), 'No external settings in test payload');
const catalog = await readCatalog(path.join(payload, 'office'));

const output = path.resolve('local-tests/office-embedded/desktop');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'sandbox-'));
const profile = path.join(root, 'profile');
const home = path.join(root, 'data');
const emptyBin = path.join(root, 'bin');
const temporary = path.join(root, 'tmp');
const system = process.env.SystemRoot;
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32', 'cmd.exe'),
  PATH: emptyBin, TEMP: temporary, TMP: temporary, HOME: root, USERPROFILE: root,
  HOMEDRIVE: path.parse(root).root.slice(0, 2), HOMEPATH: root.slice(2),
  APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
  THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_HOME: home, THOUGHTDAG_ISOLATED_TEST: '1',
  TD_SESSION_ROOTS: '{}',
};
const report = {
  build: 'Windows unpacked evaluation', cleanWindowsVerified: false, installed: false,
  network: 'Chromium DNS blocked except loopback, nonlocal renderer requests intercepted',
  filesInCatalog: catalog.size, launches: [], steps: [], blockedOrigins: [], errors: [], acknowledgements: 0,
};
const savedText = 'LocalCanvasDocument';
const draftText = 'RecoveredCheckpoint';
const normalize = text => text.replace(/\s/g, '');
let shell, page, origin, attachmentId;
function pass(step) {
  report.steps.push(step);
  console.log('PASS', step);
}

async function launch() {
  shell = await _electron.launch({
    executablePath, env, cwd: root, timeout: 60000,
    args: ['--user-data-dir=' + profile, '--lang=en', '--disable-background-networking',
      '--no-proxy-server', '--disable-component-update', '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  });
  const context = shell.context();
  await context.routeWebSocket('**', socket => socket.close());
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
      return route.continue();
    }
    report.blockedOrigins.push(url.origin);
    if (request.frame().url().startsWith('http://127.0.0.1:') && request.frame().parentFrame()) {
      report.errors.push('External editor request to ' + url.origin);
    }
    return route.abort();
  });
  const state = await shell.evaluate(({ app }) => ({
    exe: process.execPath, packaged: app.isPackaged, version: app.getVersion(),
    profile: app.getPath('userData'), session: app.getPath('sessionData'), home: process.env.THOUGHTDAG_HOME,
    path: process.env.PATH, isolation: process.env.THOUGHTDAG_ISOLATED_TEST,
  }));
  assert.equal(state.packaged, true);
  for (const [actual, expected] of [[state.exe, executablePath], [state.profile, profile], [state.session, profile], [state.home, home]]) {
    assert.equal(path.relative(expected, actual), '', 'The launched process must use its own executable and workspace');
  }
  assert.equal(state.path, emptyBin);
  assert.equal(state.isolation, '1');
  page = await shell.firstWindow();
  page.setDefaultTimeout(60000);
  // Electron handles the native beforeunload decision. Playwright's default
  // auto-accept would race the shell's own will-prevent-unload handler.
  page.on('dialog', dialog => { if (dialog.type() !== 'beforeunload') void dialog.dismiss(); });
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response', response => {
    const endpoint = new URL(response.url()).pathname;
    if (!endpoint.startsWith('/api/office/')) return;
    if (response.status() >= 400) report.errors.push(endpoint + ' returned ' + response.status());
    if (endpoint.endsWith('/ack') && response.ok()) report.acknowledgements++;
  });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/\?dv=/, { waitUntil: 'domcontentloaded' });
  const currentOrigin = new URL(page.url()).origin;
  origin ??= currentOrigin;
  assert.equal(currentOrigin, origin, 'IndexedDB requires a stable local application origin across launches');
  await page.locator('[data-toolbar-more]').waitFor();
  report.launches.push({ version: state.version, origin, isolatedProfile: true });
}

async function exitWindow(interrupt = false) {
  const child = shell.process();
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(20000) });
  void exited.catch(() => {});
  const ownWindow = await shell.browserWindow(page);
  // A destroyed renderer drops the pending UI without invoking beforeunload.
  // The actual shell and its utility process still shut down normally.
  await ownWindow.evaluate((win, destroy) => {
    if (destroy) win.destroy();
    else win.close();
  }, interrupt);
  // The canvas autosave can still be pending immediately after the document
  // save. Only the clean-state command is eligible, never a discard action.
  if (!interrupt) {
    const review = page.locator('[data-window-exit]');
    const shown = await Promise.race([exited.then(() => false), review.waitFor().then(() => true, () => false)]);
    if (shown) await review.getByRole('button', { name: 'Close window', exact: true }).click({ timeout: 12000 });
  }
  const [code] = await exited;
  assert.equal(code, 0);
  shell = page = undefined;
}

async function checkDocx(bytes, expected) {
  const { text } = await inspectOfficeDocument(bytes);
  assert.equal(normalize(text), expected, 'Inspect the actual saved word/document.xml');
}

async function readCanvasFile() {
  const collection = path.join(home, 'Canvas Files');
  const paths = (await readdir(collection, { recursive: true })).filter(name => /\.docx$/i.test(name));
  assert.equal(paths.length, 1, 'Expected one managed DOCX in the isolated canvas');
  const file = await realpath(path.join(collection, paths[0]));
  assert.ok(file.startsWith(home + path.sep));
  return readFile(file);
}

async function openDocument({ expectedRevision, recovered = false } = {}) {
  const doc = page.locator('[data-office-document]').first();
  await doc.waitFor();
  attachmentId ??= await doc.getAttribute('data-office-document');
  assert.ok(attachmentId);
  assert.equal(await doc.getAttribute('data-office-document'), attachmentId);
  if (expectedRevision) {
    const preview = doc.locator('[data-office-preview-revision="' + expectedRevision + '"] .tdag-textlayer').first();
    await preview.waitFor();
    assert.ok(normalize(await preview.textContent()).includes(savedText), 'Reading projection contains saved text');
  }
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/office/sessions' && r.ok() && r.request().postDataJSON().mode === 'edit'),
    doc.locator('[data-office-open]').click(),
  ]);
  const session = await response.json();
  assert.match(session.embeddedOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(session.embeddedOrigin, origin);
  assert.equal(session.apiUrl, '');
  assert.equal(session.recoveredDraft, recovered);
  if (expectedRevision) assert.equal(session.baseRevision, expectedRevision);
  await page.locator('[data-office-ready="true"]').first().waitFor();
  assert.equal(await doc.getAttribute('data-office-dirty'), String(recovered));
  const frame = page.frameLocator('[data-office-frame] > iframe').frameLocator('iframe').first();
  const canvas = frame.locator('#id_viewer');
  await canvas.waitFor();
  return { canvas, session };
}

async function typeAtEnd(canvas, text) {
  const area = await canvas.boundingBox();
  assert.ok(area);
  await page.mouse.click(area.x + area.width / 2, area.y + Math.min(200, area.height / 2));
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
  await page.locator('[data-office-dirty="true"]').first().waitFor();
}

async function save(expected, artifact) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/ack') && r.ok()),
    page.locator('[data-office-save]:enabled').first().click(),
  ]);
  await page.locator('[data-office-ready="true"][data-office-dirty="false"]').first().waitFor();
  const saved = await readCanvasFile();
  const revision = digest(saved);
  assert.equal((await response.json()).baseRevision, revision);
  await checkDocx(saved, expected);
  await writeFile(path.join(output, artifact), saved);
  return revision;
}

try {
  await Promise.all([profile, home, emptyBin, temporary, env.APPDATA, env.LOCALAPPDATA].map(dir => mkdir(dir)));
  await launch();
  await page.locator('[data-toolbar-more]').click();
  await page.locator('[data-menu-create-docx]').click();
  const first = await openDocument();
  const original = await readCanvasFile();
  assert.equal(digest(original), first.session.baseRevision);
  await checkDocx(original, '');
  pass('New blank DOCX opened in the packaged local editor');
  await typeAtEnd(first.canvas, savedText);
  const expectedRevision = await save(savedText, 'saved.docx');
  await exitWindow();
  pass('Explicit save, managed file digest and clean window exit');

  await launch();
  const second = await openDocument({ expectedRevision });
  await page.screenshot({ path: path.join(output, 'reopened.png') });
  pass('Same attachment and saved text reopened after process restart');
  const [written] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/draft') && r.ok()),
    typeAtEnd(second.canvas, ' ' + draftText),
  ]);
  const { id, draftRevision } = await written.json();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.match(draftRevision, /^[0-9a-f]{64}$/);
  const checkpoint = await readFile(path.join(home, 'office-sessions', id, draftRevision + '.docx'));
  assert.equal(digest(checkpoint), draftRevision);
  await checkDocx(checkpoint, savedText + draftText);
  assert.equal(digest(await readCanvasFile()), expectedRevision);
  assert.equal(report.acknowledgements, 1);
  await exitWindow(true);
  pass('Renderer destroyed after durable draft, without a second attachment commit');

  await launch();
  const third = await openDocument({ expectedRevision, recovered: true });
  assert.equal(third.session.draftRevision, draftRevision);
  await page.screenshot({ path: path.join(output, 'recovery.png') });
  await save(savedText + draftText, 'recovered.docx');
  assert.equal(report.acknowledgements, 2);
  await exitWindow();
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.blockedOrigins, []);
  pass('Recovered draft explicitly committed and verified in the managed DOCX');
} catch (error) {
  report.failure = error.message;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 4000 }).catch(() => {});
    console.error(await page.locator('[data-office-document]').first().innerText({ timeout: 1000 }).catch(() => 'Editor not mounted'));
  }
  throw error;
} finally {
  if (shell) {
    await shell.evaluate(({ app }) => app.exit(1)).catch(() => {});
    await shell.close().catch(() => {});
  }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  // Never clean a user-supplied directory. Delete only this mkdtemp child.
  assert.equal(path.dirname(root), output);
  assert.equal(await realpath(root), root);
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
