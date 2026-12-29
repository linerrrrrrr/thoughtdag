// Verify standalone first paint without a desktop install, OAuth exchange or office engine.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startOfficeAssets } from '../runtime/embedded-office.mjs';
import { expectedTokens } from './check-design-system.mjs';
import { pngPixels } from './fixtures/png-pixels.mjs';
import { assertVisualGap, visualGap } from './fixtures/visual-spacing.mjs';

const source = file => new URL('../' + file, import.meta.url);
const tokens = expectedTokens(...await Promise.all(['src/index.css', 'src/components/ConversationSurface.css']
  .map(file => readFile(source(file), 'utf8'))));
const executablePath = process.env.CHROME_PATH || [chromium.executablePath(),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
let assets;
try {
  assets = await startOfficeAssets('.', null, new Map());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // The native frame is waiting for the engine. Do not open or style a document.
  await page.route('**/web-apps/apps/api/documents/api.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  // Use the actual callback document and its relative URLs. The HTTP callback
  // and one-time code handling are exercised separately by test-status-typography-ui.
  const fixture = (url, file) => page.route(url, route => route.fulfill({ path: fileURLToPath(source('runtime/' + file)) }));
  await fixture('**/oauth/openrouter', 'status-pages/authorized.html');
  await fixture('**/oauth/typography.css', 'status-pages/typography.css');
  await fixture('**/design-system/app-icon.png', 'design-system/app-icon.png');
  await page.addInitScript(() => {
    if (location.protocol === 'file:') window.desktop = { startupLighting: new URL(location.href).searchParams.get('lighting') };
  });
  const pages = [
    ['desktop-startup', 'splash.html', { 'h1': 'ink', p: 'ink-muted', '.bar': 'line' }],
    ['startup-error', 'startup-error.html?port=3100', { pre: 'ink', strong: 'danger' }],
    ['authorization', '/oauth/openrouter', { h2: 'ink', p: 'ink-muted', '.status-icon svg': 'success' }],
    ['native-document', '/office.html', {}],
  ];
  // Both standalone windows render at native scale. The icon images have
  // transparent margins, so their element rectangles are not the anchors.
  const paintedGaps = {
    'desktop-startup': [['.logo', 'h1', 34], ['h1', '.bar', 19], ['.bar', 'p', 20]],
    authorization: [['.status-icon svg', 'h2', 37], ['h2', 'p', 30]],
  };
  for (const [name, file, roles] of pages) {
    for (const width of [960, 320]) {
      await page.setViewportSize({ width, height: 400 });
      let bounds;
      for (const theme of ['light', 'dark']) {
        const desktop = !file.startsWith('/');
        const url = desktop ? source('runtime/status-pages/' + file) : new URL(file, assets.origin);
        if (desktop) url.searchParams.set('lighting', theme);
        await page.emulateMedia({ colorScheme: desktop ? (theme === 'light' ? 'dark' : 'light') : theme });
        assert.ok((await page.goto(url.href)).ok());
        await page.evaluate(() => document.fonts.ready);
        const label = [name, theme, width].join(' ');
        const rgb = role => {
          const hex = tokens.get('colors.' + (theme === 'dark' ? 'dark-' : '') + role);
          assert.match(hex, /^#[\da-f]{6}$/i, label + ' token ' + role);
          return hex.slice(1).match(/../g).map(s => parseInt(s, 16));
        };
        const color = role => 'rgb(' + rgb(role).join(', ') + ')';
        const surface = page.locator('body');
        assert.equal(await surface.getAttribute('data-type-surface'), name);
        assert.equal(await surface.evaluate(el => getComputedStyle(el).backgroundColor), color('surface'), label);
        const pixel = await page.screenshot({ clip: { x: 1, y: 1, width: 1, height: 1 } });
        assert.deepEqual(pngPixels(pixel).color(0, 0), rgb('surface'), label + ' painted background');
        if (process.argv.includes('--screenshots')) {
          await page.screenshot({ path: 'local-tests/visual-hosts/' + [name, theme, width].join('-') + '.png' });
        }
        for (const [selector, role] of Object.entries(roles)) {
          const property = selector === '.bar' ? 'backgroundColor' : selector.endsWith(' svg') ? 'stroke' : 'color';
          const value = await page.locator(selector).evaluate((el, prop) => getComputedStyle(el)[prop], property);
          assert.equal(value, color(role), label + ' ' + selector);
        }
        if (name === 'desktop-startup') {
          assert.equal(await page.locator('.bar').evaluate(el => getComputedStyle(el, '::after').backgroundColor), color('accent'));
          assert.ok(await page.locator('.logo').evaluate(el => el.naturalWidth > 0));
          assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'Reduced motion keeps the startup status still');
        }
        const boxes = await page.evaluate(() => [...document.body.querySelectorAll('h1,h2,p,pre,strong,.logo,.bar,svg,#editor')].map(el => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [x, y, width, height];
        }));
        assert.ok(boxes.length && boxes.every(([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= 400), label);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + ' width');
        for (const [first, next, target] of paintedGaps[name] ?? []) {
          const result = await visualGap(page.locator(first), page.locator(next), { scale: 1 });
          assertVisualGap(label + ' ' + first + ' to ' + next, result, target, 2);
        }
        if (bounds) assert.deepEqual(boxes, bounds, label + ' theme preserves geometry');
        bounds = boxes;
      }
    }
    console.log('PASS', name, 'light/dark tokens, paint and geometry at 960 and 320 px');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await assets?.close();
}
