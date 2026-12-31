// Real source desktop and Document Server. The isolated test profile only
// receives the test server coordinates via the environment, never a profile copy.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';
import JSZip from 'jszip';
import { clickDocumentAction } from './fixtures/node-header-actions.mjs';

const server = process.env.ONLYOFFICE_TEST_URL;
const secret = process.env.ONLYOFFICE_TEST_JWT_SECRET;
assert.ok(server && secret && process.env.ONLYOFFICE_TEST_CALLBACK_BASE_URL,
  'Set ONLYOFFICE_TEST_URL, ONLYOFFICE_TEST_JWT_SECRET and ONLYOFFICE_TEST_CALLBACK_BASE_URL for the test server.');
const executablePath = createRequire(path.resolve('desktop/package.json'))('electron');
const output = path.resolve(process.env.OFFICE_PANELS_OUTPUT || 'local-tests/office-docx-panels/desktop');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(tmpdir(), 'td-docx-panels-'));
const profile = path.join(root, 'profile');
const home = path.join(root, 'data');
const report = [];
let app, page;

async function panels(editor, label, left, right) {
  const widths = await editor.evaluate(() => ['left', 'right'].map(side =>
    document.getElementById(side + '-menu').getBoundingClientRect().width));
  report.push({ label, widths });
  console.log(label, widths);
  await page.screenshot({ path: path.join(output, label + '.png') });
  assert.deepEqual(widths.map(width => width > 0), [left, right], label);
  for (const [side, shown] of [['left', left], ['right', right]]) {
    const toggle = editor.locator('#slot-chk-' + side + 'menu [role=checkbox]');
    assert.equal(await toggle.getAttribute('aria-checked'), String(shown));
  }
}

async function open() {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/office/sessions') && r.ok() && r.request().postDataJSON().mode === 'edit'),
    page.locator('[data-office-open]').first().click(),
  ]);
  const remote = await response.json();
  assert.equal(remote.config.document.fileType, 'docx');
  assert.equal(remote.embeddedOrigin, undefined);
  await page.locator('[data-office-ready="true"]').first().waitFor();
  const editor = await (await page.locator('[data-office-frame] > iframe').first().elementHandle()).contentFrame();
  await editor.locator('#toolbar .toolbar:not(.folded) .box-controls').waitFor();
  return editor;
}

async function close() {
  await clickDocumentAction(page.locator('.material-file-header').first(), '[data-office-close]');
  await page.locator('[data-office-open]').first().waitFor();
}

async function togglePanel(editor, side) {
  const toggle = editor.locator('#slot-chk-' + side + 'menu');
  if (!await toggle.isVisible()) await editor.locator('#toolbar .more-box:visible').click();
  await toggle.click();
  if (await editor.locator('.dropdown-menu:visible').count()) await page.keyboard.press('Escape');
}

try {
  const env = {
    ...process.env, THOUGHTDAG_HOME: home, THOUGHTDAG_DISK_STORAGE: '1',
    THOUGHTDAG_ISOLATED_TEST: '1', THOUGHTDAG_NATIVE_OFFICE: '0', TD_SESSION_ROOTS: '{}',
    ONLYOFFICE_URL: server, ONLYOFFICE_INTERNAL_URL: process.env.ONLYOFFICE_TEST_INTERNAL_URL || server,
    ONLYOFFICE_CALLBACK_BASE_URL: process.env.ONLYOFFICE_TEST_CALLBACK_BASE_URL,
    ONLYOFFICE_CALLBACK_HOST: process.env.ONLYOFFICE_TEST_CALLBACK_HOST || '127.0.0.1',
    ONLYOFFICE_CALLBACK_PORT: process.env.ONLYOFFICE_TEST_CALLBACK_PORT || '3002',
    ONLYOFFICE_JWT_SECRET: secret,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath, env, args: [
    path.resolve('desktop'), '--user-data-dir=' + profile, '--lang=zh', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ] });
  await app.context().addInitScript(() => {
    if (window.top !== window || location.hostname !== '127.0.0.1') return;
    localStorage.setItem('thoughtdag.githubStars', JSON.stringify({ stars: 0, at: Date.now() }));
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.whatsNewSeen', new URLSearchParams(location.search).get('dv'));
  });
  page = await app.firstWindow();
  // Electron owns beforeunload. Letting Playwright accept it races the shell.
  page.on('dialog', dialog => { if (dialog.type() !== 'beforeunload') void dialog.dismiss(); });
  page.setDefaultTimeout(20000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/\?dv=/, { timeout: 180000 });
  await page.locator('[data-creation-trigger="document"]').click();
  await page.locator('[data-create-office="docx"]').click();
  const first = await open();
  const preferences = editor => editor.evaluate(() => ['left', 'right'].map(side =>
    localStorage.getItem('de-hidden-' + side + 'menu')));
  await panels(first, 'initial', false, false);
  assert.deepEqual(await preferences(first), [null, null]);
  await first.locator('#view').click();
  await togglePanel(first, 'left');
  await panels(first, 'left', true, false);
  await togglePanel(first, 'right');
  await panels(first, 'both', true, true);
  await togglePanel(first, 'left');
  await panels(first, 'right', false, true);
  await togglePanel(first, 'left');
  await page.locator('[data-office-read]').first().click();
  await page.locator('[data-office-open]').first().click();
  await page.locator('.react-flow__node [data-office-ready="true"]').waitFor();
  await panels(first, 'resumed', true, true);
  await page.locator('[data-document-reader-open]').first().click();
  await page.locator('[data-reader-body] [data-office-ready="true"]').waitFor();
  await panels(first, 'reader', true, true);
  await page.locator('[data-material-reader-close]').first().click();
  await page.locator('.react-flow__node [data-office-ready="true"]').waitFor();
  await panels(first, 'returned', true, true);
  assert.equal(await page.locator('[data-office-dirty="true"]').count(), 0);
  assert.deepEqual(await preferences(first), ['0', '0']);
  await close();
  const second = await open();
  assert.notEqual(second, first);
  await panels(second, 'reopened', false, false);
  assert.deepEqual(await preferences(second), ['0', '0']);
  await second.locator('#id_viewer_overlay').click({ position: { x: 200, y: 135 } });
  await page.keyboard.type('PanelTest');
  await page.locator('[data-office-ready="true"][data-office-dirty="true"]').waitFor();
  await page.locator('[data-office-save]').first().click();
  await page.locator('[data-office-ready="true"][data-office-dirty="false"]').waitFor({ timeout: 45000 });
  await panels(second, 'saved', false, false);
  const folder = path.join(home, 'Canvas Files');
  const docs = (await readdir(folder, { recursive: true })).filter(name => name.endsWith('.docx'));
  assert.equal(docs.length, 1);
  const file = await realpath(path.join(folder, docs[0]));
  assert.ok(file.startsWith(home + path.sep));
  const docx = await JSZip.loadAsync(await readFile(file), { checkCRC32: true });
  assert.match(await docx.file('word/document.xml').async('string'), /PanelTest/i);
  await close();
  console.log('PASS DOCX panels on real desktop, including manual control, reopening and saving');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'error.png') }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(output, 'checks.json'), JSON.stringify(report, null, 2));
  await app?.close();
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.equal(await realpath(root), root);
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
