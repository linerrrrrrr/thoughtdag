// Run in the isolated Windows Docker lab after the managed service is ready.
// The test never modifies the deployed service's state file or the real profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { clickDocumentAction } from './node-header-actions.mjs';
import JSZip from 'jszip';
import officePaths from '../../runtime/office-paths.cjs';

const format = process.argv[2] || 'docx';
assert.ok(['docx', 'xlsx', 'pptx'].includes(format));
assert.equal(process.platform, 'win32');
const lab = process.env.THOUGHTDAG_OFFICE_LAB;
assert.ok(lab && path.isAbsolute(lab));
const root = await realpath(path.join(lab, 'thoughtdag-live-test'));
const exe = path.join(lab, 'win-unpacked', 'ThoughtDAG.exe');
const archive = await readFile(path.join(lab, 'win-unpacked', 'resources', 'app.asar'));
assert.ok(archive.includes('THOUGHTDAG_ISOLATED_TEST') && archive.includes('native-evaluation'),
  'Expected the unpacked native test build with profile isolation');
const work = await mkdtemp(path.join(root, 'desktop-' + format + '-'));
const home = path.join(work, 'data');
const profile = path.join(work, 'profile');
const state = path.join(archive.includes('THOUGHTDAG_OFFICE_PROFILE')
  ? officePaths.officeServerPaths(profile).managed : path.join(home, 'office-deployment'), 'state.json');
const system = process.env.SystemRoot;
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32', 'cmd.exe'),
  ProgramFiles: process.env.ProgramFiles, PATH: path.join(system, 'System32'),
  HOME: work, USERPROFILE: work, HOMEDRIVE: path.parse(work).root.slice(0, 2), HOMEPATH: work.slice(2),
  TEMP: path.join(work, 'tmp'), TMP: path.join(work, 'tmp'),
  APPDATA: path.join(work, 'roaming'), LOCALAPPDATA: path.join(work, 'local'),
  THOUGHTDAG_HOME: home, THOUGHTDAG_DISK_STORAGE: '0', THOUGHTDAG_ISOLATED_TEST: '1',
  TD_SESSION_ROOTS: '{}', DOCKER_HOST: 'npipe:////./pipe/dockerDesktopLinuxEngine',
  DOCKER_CONFIG: path.join(work, 'docker'),
};
for (const dir of [path.dirname(state), profile, env.APPDATA, env.LOCALAPPDATA, env.TEMP, env.DOCKER_CONFIG]) {
  await mkdir(dir, { recursive: true });
}
const hash = data => createHash('sha256').update(data).digest('hex');
const report = { format, started: new Date().toISOString(), steps: [], files: [], switches: [], failures: [], passed: false };
const markers = ['LabFirst', 'LabServer', 'LabReturn'];
let shell, page, stage = 'launch', originalPath, lastRevision;
async function step(label, run) {
  stage = label;
  console.log('START', label);
  const start = performance.now();
  const result = await run();
  const ms = Math.round(performance.now() - start);
  report.steps.push({ label, ms });
  console.log('PASS', label, ms, 'ms');
  return result;
}

async function disk() {
  const folder = path.join(home, 'Canvas Files');
  const names = (await readdir(folder, { recursive: true })).filter(s => s.toLowerCase().endsWith('.' + format));
  assert.equal(names.length, 1, 'Expected one canonical canvas file');
  const file = await realpath(path.join(folder, names[0]));
  assert.ok(file.startsWith(folder + path.sep));
  originalPath ??= file;
  assert.ok(file === originalPath, 'Switching mode changed the working file path');
  const bytes = await readFile(file);
  return { bytes, revision: hash(bytes) };
}

async function launch() {
  shell = await _electron.launch({
    executablePath: exe, env, cwd: work, timeout: 90000,
    args: ['--user-data-dir=' + profile, '--lang=en', '--disable-background-networking',
      '--no-proxy-server', '--disable-component-update', '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  });
  const info = await shell.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(),
    exe: process.execPath, profile: app.getPath('userData'), session: app.getPath('sessionData'),
    home: process.env.THOUGHTDAG_HOME, isolated: process.env.THOUGHTDAG_ISOLATED_TEST }));
  assert.ok(info.packaged && info.isolated === '1');
  for (const [actual, expected] of [[info.exe, exe], [info.profile, profile], [info.session, profile], [info.home, home]]) {
    assert.ok(!path.relative(expected, actual), 'Unexpected desktop process or profile');
  }
  report.version = info.version;
  await shell.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (['file:', 'data:', 'blob:'].includes(url.protocol) ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) return route.continue();
    return route.abort();
  });
  page = await shell.firstWindow();
  const window = await shell.browserWindow(page);
  await window.evaluate(win => {
    win.webContents.setBackgroundThrottling(false);
    if (win.isMaximized()) win.unmaximize();
    win.setBounds({ x: 0, y: 0, width: 1640, height: 1120 });
  });
  page.setDefaultTimeout(45000);
  page.on('dialog', dialog => { if (dialog.type() !== 'beforeunload') void dialog.dismiss(); });
  page.on('response', response => {
    const endpoint = new URL(response.url()).pathname;
    if (response.status() >= 400 && endpoint.startsWith('/api/office/')) {
      const name = endpoint.split('/').at(-1);
      report.failures.push({ stage, status: response.status(), action: /^[a-z-]{1,16}$/.test(name) ? name : 'other' });
    }
  });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/\?dv=/, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-creation-trigger="document"]').waitFor();
  report.viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  console.log('VIEW', ...report.viewport);
}

async function switchMode(from, to) {
  await page.locator('[data-settings-entry]').click();
  const panel = page.locator('[data-settings-panel]');
  await panel.waitFor();
  const mobile = panel.locator('[data-settings-select]');
  if (await mobile.isVisible()) await mobile.selectOption('office');
  else await panel.locator('[data-settings-section="office"]').click();
  await panel.locator('[data-office-current="' + from + '"]').waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/office/runtime') && r.request().method() === 'POST'),
    panel.locator('[data-office-mode="' + to + '"]:enabled').click(),
  ]);
  const result = await response.json();
  assert.equal(response.status(), 200, 'Switch failed: ' + result.error);
  assert.equal(result.mode, to);
  await panel.locator('[data-office-current="' + to + '"]').waitFor();
  assert.equal(JSON.parse(await readFile(path.join(home, 'office-mode.json'), 'utf8')).mode, to);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal((await disk()).revision, lastRevision);
  report.switches.push({ from, to, unchanged: lastRevision });
}

async function open(mode) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/office/sessions') && r.request().postDataJSON()?.mode === 'edit'),
    page.locator('[data-office-open]').first().click({ timeout: 10000 }),
  ]);
  assert.equal(response.status(), 200);
  const remote = await response.json();
  assert.equal(Boolean(remote.native), mode === 'local');
  assert.ok(mode === 'local' ? remote.embeddedOrigin && !remote.apiUrl : remote.apiUrl && !remote.embeddedOrigin);
  assert.equal(remote.config.document.fileType, format);
  assert.equal(remote.recoveredDraft, false);
  await page.locator('[data-office-ready="true"][data-office-dirty="false"]').first().waitFor({ timeout: 120000 });
  const { revision } = await disk();
  if (lastRevision) assert.equal(revision, lastRevision);
  assert.equal(remote.baseRevision, revision);
  assert.equal(remote.draftRevision, revision);
  lastRevision = revision;
}

async function type(index) {
  const frame = page.locator('[data-office-frame] > iframe').first();
  await frame.waitFor();
  await page.waitForTimeout(800);
  const box = await frame.boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + box.width * (format === 'pptx' ? .64 : .48),
    box.y + box.height * (format === 'pptx' ? .54 : .63));
  await page.keyboard.press(format === 'xlsx' ? 'Control+Home' : 'Control+End');
  if (format === 'xlsx') {
    for (let i = 0; i < index; i++) await page.keyboard.press('ArrowRight');
  } else if (index) await page.keyboard.press('Enter');
  await page.keyboard.type(markers[index], { delay: 30 });
  if (format === 'xlsx') await page.keyboard.press('Enter');
  await page.locator('[data-office-dirty="true"]').first().waitFor({ timeout: 15000 });
  assert.equal((await disk()).revision, lastRevision);
  await page.screenshot({ path: path.join(work, 'input-' + index + '.png') });
}

async function save(index, mode) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/ack'), { timeout: 120000 }),
    page.locator('[data-office-save]:enabled').first().click(),
  ]);
  assert.equal(response.status(), 200);
  await page.locator('[data-office-ready="true"][data-office-dirty="false"][data-office-saving="false"]').first().waitFor();
  const { bytes, revision } = await disk();
  assert.notEqual(revision, lastRevision);
  assert.equal((await response.json()).baseRevision, revision);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const parts = { docx: ['word/document.xml'], xlsx: ['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'],
    pptx: ['ppt/slides/slide1.xml'] }[format];
  const xml = (await Promise.all(parts.map(name => zip.file(name)?.async('string'))))
    .join(' ').replace(/<[^>]+>/g, '');
  const expected = markers.slice(0, index + 1);
  for (const marker of expected) assert.ok(xml.toLowerCase().includes(marker.toLowerCase()), 'Missing marker ' + marker);
  report.files.push({ index, mode, before: lastRevision, revision, markers: expected, bytes: bytes.length, crc: true });
  console.log('DISK', mode, lastRevision, '->', revision);
  lastRevision = revision;
}

async function close() {
  await clickDocumentAction(page.locator('.material-file-header').first(), '[data-office-close]');
  await page.locator('[data-office-open]').first().waitFor();
  assert.equal((await disk()).revision, lastRevision);
}

console.log('OUTPUT', path.basename(work));
try {
  await copyFile(path.join(await officePaths.managedDirectory(root), 'state.json'), state, constants.COPYFILE_EXCL);
  await step('launch', launch);
  await step('create-' + format, async () => {
    await page.locator('[data-creation-trigger="document"]').click();
    await page.locator('[data-create-office="' + format + '"]').click();
    await page.locator('[data-office-open]').first().waitFor();
  });
  const modes = ['local', 'server', 'local'];
  for (const [index, mode] of modes.entries()) {
    if (index) await step('switch-' + mode, () => switchMode(modes[index - 1], mode));
    const prefix = index + '-' + mode + '-';
    await step(prefix + 'open', () => open(mode));
    await step(prefix + 'input', () => type(index));
    await step(prefix + 'save', () => save(index, mode));
    await step(prefix + 'close', close);
  }
  assert.deepEqual(report.failures, [], 'No editor or preview request may fail during the round trip');
  report.passed = true;
} catch (error) {
  report.failure = { stage, type: error.name, line: error.stack?.match(/office-live-desktop\.mjs:(\d+)/)?.[1] };
  if (page) await page.screenshot({ path: path.join(work, 'failure.png'), timeout: 8000 }).catch(() => {});
  console.log('DETAIL', error.message.split('\n').slice(0, 5).join(' ').replace(/https?:\/\/\S+/g, '[url]').slice(0, 300));
  console.error('FAIL', JSON.stringify(report.failure), JSON.stringify(report.failures));
  process.exitCode = 1;
} finally {
  try {
    if (shell) {
      const child = shell.process();
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }, 12000);
      try {
        // No interactive user is present to answer an unload guard in this lab.
        await shell.evaluate(({ app }) => app.exit()).catch(() => {});
        await shell.close().catch(() => {});
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    await rm(state, { force: true });
    await writeFile(path.join(work, 'report.json'), JSON.stringify(report, null, 2));
    console.log('RESULT', format, report.passed ? 'PASS' : 'FAIL');
  }
}
