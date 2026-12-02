// Exercise the mounted answer renderer and version history without live model calls or disk storage.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture } from './fixtures/node-picker.mjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const first = { title: '开放数据目录', url: 'https://sources.example/catalog' };
const second = { title: 'Updated study', url: 'https://journal.example/study' };
const model = { id: 'fixture', name: 'Fixture', provider: 'fixture', vision: false };
const catalog = { default: model.id, models: [model] };
const text = [
  '这项结论来自两次观察 [1]。另见 [已链接](https://sources.example/catalog)。',
  '普通标号 [2] [3] [9]。行内代码 `[1]`、公式 $a[1]$ 和 [其他 [1]](https://other.example/) 保持原样。',
  '~~~text\n[1]\n~~~',
].join('\n\n');
const screenshots = 'local-tests/web-citations';
await mkdir(screenshots, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const server = await createTestServer({ logLevel: 'error', server: { hmr: false } });
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const executablePath = process.env.CHROME_PATH ?? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(initNodePickerFixture);
  let generations = 0;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/models') return route.fulfill({ json: catalog });
    if (url.pathname === '/api/stream') {
      generations++;
      const frames = [{ text: 'New evidence [1].' }, { sources: [second] }];
      return route.fulfill({ contentType: 'text/event-stream', headers: { 'Access-Control-Allow-Origin': '*' },
        body: frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n' });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], sessions: [], items: [] } });
    if (url.origin !== new URL(origin).origin) return route.fulfill({ contentType: 'text/plain', body: 'Source fixture' });
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__rf && window.__store?.persist.hasHydrated() && window.__projects?.getState().activeId,
    undefined, { timeout: 90000 });
  await page.evaluate(async ({ text, first, catalog }) => {
    const ui = window.__ui.getState();
    ui.setTutorialOpen(false);
    ui.setReleaseNotesOpen(false);
    ui.setCanvasDetail('full');
    ui.setSelectedModel(catalog.default);
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache(catalog);
    const data = { question: 'Question [1]', response: text, responses: ['Older answer [1].', text], responseIndex: 1,
      model: catalog.default, isLoading: false, isEditing: false, isEditingResponse: false, isCollapsed: false,
      tokenCount: 25, highlights: [], attachments: [], detailLevel: 'full',
      references: [first, { title: 'No URL' }, { title: 'Relative path', url: '/local-copy' }] };
    const nodes = [{ id: 'cited', type: 'thought', position: { x: 170, y: 160 }, width: 520, data }];
    window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0 });
    ui.setPanelOpen(false);
  }, { text, first, catalog });

  const canvas = page.locator('.react-flow__node[data-id="cited"] [data-highlight-turn="response"]');
  const panel = page.locator('[data-focus-panel] [data-highlight-turn="response"]');
  const marker = surface => surface.getByRole('link', { name: /^\[1\] / });
  const tip = page.getByRole('tooltip');
  const verifyLinks = async surface => {
    await marker(surface).waitFor();
    assert.equal(await marker(surface).getAttribute('href'), first.url);
    assert.equal(await surface.locator('a').count(), 3, 'Exactly one generated citation and two authored links');
    assert.equal(await surface.getByText('已链接', { exact: true }).getAttribute('data-tooltip'), first.title + '\nsources.example');
    assert.equal(await surface.locator('code a, .katex a, a a').count(), 0);
  };
  await verifyLinks(canvas);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
  });
  // The node resizes while the answer is laid out. Hover the marker once its position settles.
  await marker(canvas).evaluate(link => new Promise(resolve => {
    let lastPosition = '', since = 0;
    function measure(now) {
      const { x, y, width, height } = link.getBoundingClientRect();
      const position = [x, y, width, height].join(',');
      if (position !== lastPosition) { lastPosition = position; since = now; }
      if (now - since >= 500) resolve();
      else requestAnimationFrame(measure);
    }
    requestAnimationFrame(measure);
  }));
  await marker(canvas).hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), first.title + '\nsources.example');
  await page.screenshot({ path: screenshots + '/canvas.png', animations: 'disabled' });
  const clicked = page.waitForEvent('popup');
  await marker(canvas).click();
  const clickedSource = await clicked;
  await clickedSource.waitForURL(first.url);
  await clickedSource.close();
  await page.mouse.move(3, 3);
  await tip.waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    window.__ui.getState().setPanelOpen(true, 'cited');
  });
  await page.setViewportSize({ width: 840, height: 760 });
  await verifyLinks(panel);
  await panel.getByText('已链接', { exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await tip.waitFor();
  assert.equal(await marker(panel).evaluate(el => el === document.activeElement), true);
  assert.equal(await marker(panel).getAttribute('aria-describedby'), await tip.getAttribute('id'));
  assert.equal(await tip.innerText(), first.title + '\nsources.example');
  await page.screenshot({ path: screenshots + '/reader.png', animations: 'disabled' });
  const opened = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  const sourcePage = await opened;
  await sourcePage.waitForURL(first.url);
  await sourcePage.close();
  console.log('PASS canvas hover, reader keyboard preview, and opening the original source');

  const navigate = direction => page.evaluate(dir => window.__store.getState().navigateVersion('cited', dir), direction);
  // A persisted partial API retry can have the previous version's source list.
  await page.evaluate(() => window.__store.setState(state => ({
    nodes: state.nodes.map(node => ({ ...node, data: { ...node.data, response: 'Unfinished [1].' } })),
  })));
  await panel.getByText('Unfinished [1].', { exact: true }).waitFor();
  assert.equal(await marker(panel).count(), 0);
  await navigate('prev');
  await panel.getByText('Older answer [1].', { exact: true }).waitFor();
  assert.equal(await marker(panel).count(), 0, 'Legacy versions cannot borrow the newest source');
  await navigate('next');
  await page.evaluate(() => window.__store.getState().editQuestion('cited', 'What changed?'));
  assert.equal(generations, 1);
  assert.equal(await marker(panel).getAttribute('href'), second.url);
  await navigate('prev');
  assert.equal(await marker(panel).getAttribute('href'), first.url);
  await page.evaluate(() => window.__store.getState().deleteVersion('cited', 2));
  assert.equal(await marker(panel).getAttribute('href'), first.url);
  await navigate('prev');
  await panel.getByText('Older answer [1].', { exact: true }).waitFor();
  assert.equal(await marker(panel).count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS appended, selected, and deleted versions retain their own sources');
} finally {
  await browser?.close();
  await server.close();
}
