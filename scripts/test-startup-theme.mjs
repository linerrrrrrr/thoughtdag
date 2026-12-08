import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { createBrowserStorage } from '../runtime/browser-storage.cjs';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const cacheKey = 'thoughtdag-startup-lighting';
const colors = { light: [244, 245, 247], dark: [23, 27, 34] };
const home = await mkdtemp(join(tmpdir(), 'thoughtdag-startup-theme-'));
process.env.THOUGHTDAG_HOME = home;
process.env.THOUGHTDAG_DISK_STORAGE = '0';
let server, browser;
try {
  const storage = createBrowserStorage({ dataRoot: home, database: true });
  server = await createTestServer({
    logLevel: 'error', server: { watch: null, hmr: false },
    plugins: [{ name: 'isolated-project-database', enforce: 'pre',
      configureServer(vite) { vite.middlewares.use(storage); } }],
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ colorScheme: 'dark', locale: 'en-US' });
  const session = await page.context().newCDPSession(page);
  page.setDefaultTimeout(60000);
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } }));
  await page.goto(new URL('/favicon.svg', origin).href);
  await page.evaluate(() => {
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.seeded', 'yes');
  });

  async function checkPaint(theme, stage) {
    // Page screenshots normally wait for document fonts, which wait for the
    // deliberately held module. Capture the compositor surface directly.
    const { data } = await session.send('Page.captureScreenshot', { clip: { x: 5, y: 5, width: 1, height: 1, scale: 1 } });
    assert.deepEqual(pngPixels(Buffer.from(data, 'base64')).color(0, 0), colors[theme], stage);
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme, stage);
  }

  async function start(waiting, ready = waiting, whileWaiting) {
    // Hold the entry module, then the storage probe. Both stages can paint
    // independently of a fast local server or an already-warm browser cache.
    let releaseEntry, releaseDatabase;
    const entry = new Promise(resolve => { releaseEntry = resolve; });
    const database = new Promise(resolve => { releaseDatabase = resolve; });
    await page.route('**/src/main.tsx', async route => { await entry; await route.continue(); }, { times: 1 });
    await page.route('**/__thoughtdag_storage', async route => { await database; await route.continue(); }, { times: 1 });
    try {
      await page.goto(origin, { waitUntil: 'commit' });
      await page.locator('#root').waitFor({ state: 'attached' });
      await checkPaint(waiting, 'Initial HTML before the app module loads');
      releaseEntry();
      const heading = page.getByRole('heading', { name: 'Opening local data' });
      await heading.waitFor();
      const offset = await heading.evaluate(element => {
        const { left, right, top, bottom } = element.parentElement.getBoundingClientRect();
        return { x: (left + right - innerWidth) / 2, y: (top + bottom - innerHeight) / 2 };
      });
      assert.ok(Math.abs(offset.x) <= 1 && Math.abs(offset.y) <= 1,
        `The startup card is centered in the viewport (offset: ${offset.x}, ${offset.y})`);
      await checkPaint(waiting, 'Waiting for the database');
      await whileWaiting?.();
    } finally {
      releaseEntry();
      releaseDatabase();
    }
    await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__ui);
    assert.equal(await page.locator('html').getAttribute('data-theme'), ready, 'Appearance after storage opens');
    await page.evaluate(() => {
      window.__ui.getState().setTutorialOpen(false);
      window.__ui.getState().setReleaseNotesOpen(false);
    });
  }

  async function choose(lighting) {
    await openSettingsSection(page, 'general');
    const write = page.waitForResponse(response => {
      const req = response.request();
      if (!req.url().endsWith('/__thoughtdag_storage') || req.method() !== 'POST') return false;
      const body = req.postDataJSON();
      return body.op === 'set' && body.key === 'thoughtdag.lighting';
    });
    await page.locator('[data-appearance-lighting] button').filter({ has: page.locator(`[data-lighting="${lighting}"]`) }).click();
    assert.equal((await write).status(), 200);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), cacheKey), lighting);
  }

  // No saved appearance on a dark OS still opens with the product default.
  // Leave a startup hint in this browser during import and check the real DB.
  await start('light', 'light', () => page.evaluate(key => localStorage.setItem(key, 'dark'), cacheKey));
  const db = new DatabaseSync(join(home, 'thoughtdag.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM records WHERE space = 'settings' AND key IN (?, ?)").get(cacheKey, 'thoughtdag.lighting').n, 0);
  } finally { db.close(); }

  await choose('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await start('dark');
  await page.evaluate(key => localStorage.setItem(key, 'light'), cacheKey);
  await start('light', 'dark');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), cacheKey), 'dark', 'The database refreshes a stale browser hint');

  await choose('system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await start('dark', 'light', async () => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await checkPaint('light', 'System appearance changes while the database is opening');
  });
  await start('light');
  await choose('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await start('light');
  await page.evaluate(async () => {
    const { useAppearance } = await import('/src/lib/appearance.ts');
    useAppearance.getState().setLighting('dark', { persist: false });
  });
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), cacheKey), 'light', 'A transient preview keeps the saved startup preference');
  console.log('PASS startup paint, loading card alignment, and theme hydration for saved light, dark and system themes');
} finally {
  await browser?.close();
  await server?.close();
  await rm(home, { recursive: true, force: true });
}
