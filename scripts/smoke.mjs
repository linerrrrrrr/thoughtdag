// Persistence smoke test — drives local Chrome against the dev server.
// Use an isolated Vite server by default. The shared runner supplies APP_URL.
// Checks: hydration completes → landing shows on empty store → injected
// node survives a reload (IndexedDB roundtrip) → no console errors.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';

if (!process.env.APP_URL) {
  const { runBrowserChecks } = await import('./fixtures/browser-checks.mjs');
  await runBrowserChecks([['smoke', 'scripts/smoke.mjs']]);
  process.exit(process.exitCode ?? 0);
}

const CHROME = process.env.CHROME_PATH ?? [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
const appUrl = process.env.APP_URL;
const origin = new URL(appUrl).origin;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
// Pin the locale: the app auto-detects navigator.language for i18n, and this
// test asserts against the English landing placeholder.
const ctx = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
const page = await newIsolatedCanvasPage(ctx);
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  // A static site has no host version. Leave non-GET requests to the storage guard.
  if (url.pathname === '/__thoughtdag_storage' && route.request().method() === 'GET') {
    return route.fulfill({ status: 204 });
  }
  if (url.pathname.startsWith('/api/') || url.origin !== origin) {
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  }
  return route.fallback();
});
// Suppress first-run example seeding — this test asserts the EMPTY landing.
await page.addInitScript(() => localStorage.setItem('thoughtdag.seeded', 'yes'));

const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console.error: ' + m.text());
});

console.log('== visit 1: fresh context ==');
await page.goto(appUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const landing1 = await page.getByPlaceholder('What would you like to explore?').count();
console.log('landing visible:', landing1 === 1);

const state1 = await page.evaluate(() => ({
  hydrated: window.__store?.persist?.hasHydrated?.(),
  nodes: window.__store?.getState?.().nodes?.length,
}));
console.log('store state:', JSON.stringify(state1));

// Inject a node directly through the store (no LLM dependency) to test persistence.
await page.evaluate(() => {
  window.__store.getState().setNodes([{
    id: 'smoke-node-1', type: 'thought', position: { x: 0, y: 0 },
    data: {
      question: 'smoke test question', response: 'smoke response', responses: ['smoke response'],
      responseIndex: 0, isCollapsed: false, isEditing: false, isEditingResponse: false,
      isLoading: false, tokenCount: 9, highlights: [], highlightMode: 'tag',
      attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      roleMode: 'inherit'},
  }]);
});
await page.waitForTimeout(2000); // > 1s debounce so the write flushes

console.log('== visit 2: reload (persistence roundtrip) ==');
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const state2 = await page.evaluate(() => ({
  hydrated: window.__store?.persist?.hasHydrated?.(),
  nodes: window.__store?.getState?.().nodes?.length,
  firstQuestion: window.__store?.getState?.().nodes?.[0]?.data?.question,
  historyLen: window.__store?.getState?.().history?.length,
}));
console.log('after reload:', JSON.stringify(state2));
const nodeCard = await page.locator('.thought-node').count();
console.log('node card rendered:', nodeCard);
const landing2 = await page.getByPlaceholder('What would you like to explore?').count();
console.log('landing hidden after restore:', landing2 === 0);

console.log('== errors ==');
console.log(errors.length ? errors.join('\n') : '(none)');

await browser.close();
const pass = errors.length === 0 && state1.hydrated === true && state1.nodes === 0 && landing1 === 1 && landing2 === 0
  && state2.hydrated === true && state2.nodes === 1
  && state2.firstQuestion === 'smoke test question' && nodeCard === 1;
console.log(pass ? 'SMOKE PASS' : 'SMOKE FAIL');
process.exit(pass ? 0 : 1);
