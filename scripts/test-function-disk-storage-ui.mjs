import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import storage from '../runtime/browser-storage.cjs';
import database from '../runtime/project-database.cjs';
import { openSettingsSection, clickSettingsBackdrop } from './fixtures/canvas-model-picker.mjs';
import { documentBrowser } from './fixtures/original-file-browser.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const dataRoot = await mkdtemp(path.join(tmpdir(), 'td-function-sqlite-'));
const key = 'thoughtdag.canvasTypography';
const legacy = { bodySize: 18, bodyExponent: 1, summaryExponent: 0 };
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
const readStored = () => JSON.parse(database.readProjectStringSetting(dataRoot, key));
process.env.THOUGHTDAG_DISK_STORAGE = '0';
process.env.THOUGHTDAG_HOME = dataRoot;
let server, closeBrowser, releaseWrite;
try {
  server = await createTestServer({
    define: { __THOUGHTDAG_DISK_STORAGE_REQUIRED__: 'true' },
    logLevel: 'error', server: { hmr: false, watch: null },
    plugins: [{ name: 'test-function-storage', configureServer(vite) {
      vite.middlewares.use(storage.createBrowserStorage({ dataRoot, database: true }));
    } }],
  });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const { context, close } = await documentBrowser(url, { executablePath, viewport: { width: 1440, height: 960 } });
  closeBrowser = close;
  await context.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [] } }));
  await context.addInitScript(({ key, legacy }) => {
    localStorage.setItem('thoughtdag.lang', 'en');
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(legacy));
  }, { key, legacy });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('.landing-document + input[type=file]').setInputFiles({
    name: 'reading.md', mimeType: 'text/markdown', buffer: Buffer.from('A local settings fixture.'),
  });
  await page.waitForFunction(() => window.__store?.getState().nodes.length > 0);
  await page.evaluate(() => window.__ui.setState({ tutorialOpen: false, releaseNotesOpen: false, panelOpen: false }));
  const openBody = async () => {
    await openSettingsSection(page, 'nodes');
    const family = page.locator('[data-rule-family="reading"]');
    if (await family.isVisible()) await family.click();
    const editor = page.locator('[data-function-curve-editor]');
    await editor.waitFor();
    if (!await editor.locator('textarea').isVisible()) await editor.locator('[aria-controls][aria-expanded]').click();
    return editor;
  };
  const editor = await openBody();
  const input = editor.locator('textarea');
  const apply = editor.locator('[data-editor-action=save]');
  assert.deepEqual(readStored(), legacy, 'Opening the editor preserves the original preference record');

  const held = new Promise(resolve => { releaseWrite = resolve; });
  let rejectNext = true;
  await page.route('**/__thoughtdag_storage', async route => {
    const req = route.request();
    const body = req.method() === 'POST' ? req.postDataJSON() : {};
    if (rejectNext && body.op === 'set' && body.space === 'settings' && body.key === key) {
      rejectNext = false;
      await held;
      return route.fulfill({ status: 503, json: { error: 'Test disk outage' } });
    }
    return route.continue();
  });
  await input.fill('17 + z');
  await Promise.all([page.waitForRequest(request => {
    if (!request.url().endsWith('/__thoughtdag_storage') || request.method() !== 'POST') return false;
    const body = request.postDataJSON();
    return body.op === 'set' && body.space === 'settings' && body.key === key;
  }), apply.click()]);
  await input.fill('19 + z');
  assert.ok(await apply.isEnabled());
  assert.deepEqual(readStored(), legacy);
  await page.evaluate(() => window.addEventListener('thoughtdag:storage-error', () => { window.testStorageFailed = true; }, { once: true }));
  releaseWrite();
  await page.waitForFunction(() => window.testStorageFailed);
  assert.ok(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    'Pending settings protect the app exit after a failed write');
  const exit = page.locator('[data-window-exit]');
  const stay = exit.getByRole('button', { name: 'Keep window open' });
  await stay.click();
  await clickSettingsBackdrop(page);
  await openBody();
  assert.equal(await input.inputValue(), '19 + z', 'The unsubmitted edit survives the disk error and dismissal');
  const flush = () => page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushLocalSaves());
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  const retried = page.waitForResponse(response => {
    const request = response.request();
    return response.ok() && request.url().endsWith('/__thoughtdag_storage') && request.method() === 'POST'
      && request.postDataJSON().op === 'set' && request.postDataJSON().key === key;
  });
  await exit.getByRole('button', { name: 'Retry' }).click();
  await retried;
  await exit.waitFor({ state: 'detached' });
  assert.equal(readStored().overrides.body.source.replaceAll(' ', ''), '17+z');
  assert.equal(await input.inputValue(), '19 + z');
  await apply.click();
  await flush();
  await page.reload();
  await openBody();
  assert.match(await input.inputValue(), /19\s*\+\s*z/);
  await editor.getByRole('button', { name: 'Restore default function' }).click();
  await apply.click();
  await flush();
  assert.deepEqual(readStored(), { version: 1, settings: { ...legacy, bodySize: 16 }, overrides: {} });
  assert.deepEqual(errors, []);
  console.log('PASS SQLite migration, in-flight edits, queued failure, exit protection, retry, refresh and whole-function reset');
} finally {
  releaseWrite?.();
  await closeBrowser?.();
  await server?.close();
  await rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
