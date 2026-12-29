import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './node-picker.mjs';

/** Isolated browser, synthetic data only. Allow only static files from the
 * local Vite server. Never call the user's models or disk backend. */
export async function withInteractionApp(test, onApi, { init, officeAssetOrigin, ...pageOptions } = {}) {
  const origin = new URL(process.env.APP_URL ?? 'http://127.0.0.1:5173').origin;
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1650, height: 1020 }, locale: 'zh-CN',
      reducedMotion: 'reduce', serviceWorkers: 'block', ...pageOptions });
    page.setDefaultTimeout(10000);
    const errors = [], writes = [];
    await page.routeWebSocket('**', ws => ws.close());
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
      if (url.pathname.startsWith('/api/')) {
        if (onApi && await onApi(route, url.pathname)) return;
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(url.pathname);
        return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [], items: [] } });
      }
      return (url.origin === origin || url.origin === officeAssetOrigin) && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(initNodePickerFixture);
    if (init) await page.addInitScript(init);
    const response = await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
    assert.ok(response?.ok(), 'Expected the local Vite test entry');
    await page.waitForFunction(() => window.__ui && window.__rf && window.__store?.persist.hasHydrated()
      && window.__projects?.getState().activeId && !window.__projects.getState().switching, undefined, { timeout: 60000 });
    await page.evaluate(() => {
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setCanvasDetail('full');
      ui.setPanelOpen(false);
    });
    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await test(page, settle);
    assert.deepEqual(errors, [], 'Uncaught browser errors');
    assert.deepEqual(writes, [], 'Unexpected API calls');
  } finally {
    await browser.close();
  }
}
