// Verify file sharing and legacy local viewing without contacting the public site.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer } from './fixtures/vite-test-server.mjs';

const output = resolve('local-tests/file-sharing');
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser');
await mkdir(output, { recursive: true });
process.env.THOUGHTDAG_DISK_STORAGE = '0';
const vite = await createTestServer({ server: { open: false, hmr: false, watch: null }, logLevel: 'error' });
let browser;
try {
  await vite.listen();
  const local = vite.resolvedUrls.local[0];
  const localOrigin = new URL(local).origin;
  const remoteOrigin = 'https://viewer.example.invalid';
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', acceptDownloads: true });
  await context.route('**/*', async route => {
    const request = new URL(route.request().url());
    if (request.origin === remoteOrigin) {
      if (request.pathname.startsWith('/api/')) return route.abort();
      const response = await route.fetch({ url: new URL(request.pathname + request.search, local).href });
      return route.fulfill({ response });
    }
    if (request.origin !== localOrigin || request.pathname.startsWith('/api/')) return route.abort();
    return route.continue();
  });
  await context.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
  });

  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(local, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf, undefined, { timeout: 120000 });
  const hash = await page.evaluate(async () => {
    const { useUiStore } = await import('/src/lib/ui-store.ts');
    const { buildViewerLink } = await import('/src/lib/viewer.ts');
    useUiStore.getState().setTutorialOpen(false);
    useUiStore.getState().setReleaseNotesOpen(false);
    const node = { id: 'file-sharing-test', type: 'thought', position: { x: 0, y: 0 }, width: 520, height: 280,
      data: { question: '用于验证的示例问题', response: '用于验证的示例回答', responses: ['用于验证的示例回答'], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false, tokenCount: 0,
        highlights: [], highlightMode: 'off', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [] } };
    const related = { ...node, id: 'related-note', position: { x: 620, y: 0 }, data: { ...node.data, question: '相关的另一项讨论' } };
    const nodes = [node, related];
    const edges = [{ id: 'association', source: related.id, target: node.id, type: 'smoothstep', data: { isAssociation: true } }];
    window.__store.getState().setNodes(nodes);
    window.__store.getState().setEdges(edges);
    return new URL(await buildViewerLink(nodes, edges)).hash;
  });
  await page.locator('[data-toolbar-more]').click();
  await page.locator('[data-share-canvas]').click();
  const dialog = page.locator('[data-share-dialog]');
  await dialog.waitFor();
  assert.equal(await dialog.locator('[data-share-copy], [data-share-link], input[readonly]').count(), 0);
  assert.match(await dialog.locator('[data-share-fullfile]').innerText(), /\.json/i);
  assert.equal(await dialog.locator('[data-share-thought-map]').count(), 1);
  assert.equal(await dialog.locator('input[type=checkbox]').isChecked(), true);
  await page.screenshot({ path: resolve(output, 'share-dialog.png') });
  const [download] = await Promise.all([
    page.waitForEvent('download'), dialog.locator('[data-share-fullfile]').click(),
  ]);
  const payload = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(payload.sharedReadonly, true);
  assert.equal(payload.nodes[0].data.question, '用于验证的示例问题');
  assert.equal(payload.edges[0].data.isAssociation, true);
  await dialog.locator('[data-share-thought-map]').click();
  await page.locator('[data-artwork-preview="full"] [stroke-dasharray="0.5 3"]').waitFor({ state: 'attached' });
  const mapDialog = page.locator('[data-thought-map] [role="dialog"]');
  const fullPreview = mapDialog.locator('[data-artwork-preview="full"]');
  let desktopPng;
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await fullPreview.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const preview = document.querySelector('[data-artwork-preview="full"]');
      if (!preview) return false;
      const art = preview.querySelector('[data-tmap-art]').getBoundingClientRect();
      const frame = preview.parentElement.getBoundingClientRect();
      return Math.abs(art.width - frame.width) < 1 && Math.abs(art.height - frame.height) < 1;
    });
    const geometry = await fullPreview.evaluate(preview => {
      const dialog = preview.closest('[role="dialog"]');
      const art = preview.querySelector('[data-tmap-art]');
      const frame = preview.parentElement.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      return { scroll: dialog.scrollWidth, available: dialog.clientWidth, frameWidth: frame.width,
        contained: frame.left >= bounds.left && frame.right <= bounds.right,
        source: [art.offsetWidth, art.offsetHeight] };
    });
    assert.ok(geometry.scroll <= geometry.available + 1 && geometry.contained, JSON.stringify({ width, ...geometry }));
    assert.deepEqual(geometry.source, [460, 575]);
    if (width === 1440) assert.equal(geometry.frameWidth, 414);
    if (width === 390) continue;
    const [pngDownload] = await Promise.all([page.waitForEvent('download'), mapDialog.locator('[data-tmap-download]').click()]);
    const png = await readFile(await pngDownload.path());
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 1500]);
    if (desktopPng) assert.ok(png.equals(desktopPng), 'Resizing the preview preserves the exported PNG pixels');
    else desktopPng = png;
    await mapDialog.locator('[data-tmap-share-step]').waitFor();
    assert.ok(await mapDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Caption and sharing controls fit');
    if (width === 320) {
      await page.setViewportSize({ width: 280, height: 844 });
      const captionColumn = mapDialog.locator('[data-tmap-caption]');
      assert.ok(await captionColumn.evaluate(el => {
        const body = el.closest('[data-tmap-share-step]').getBoundingClientRect();
        const field = el.getBoundingClientRect();
        return field.left >= body.left && field.right <= body.right + 1;
      }), 'The caption fits the remaining content width in compact dialogs');
    }
    await mapDialog.locator('[data-tmap-back]').click();
  }
  console.log('PASS fitted thought-map previews at 1440, 390 and 320px export the same 1200 × 1500 PNG');
  await page.keyboard.press('Escape');
  await page.locator('[data-thought-map]').waitFor({ state: 'hidden' });

  await page.evaluate(async () => {
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-toolbar-more]').click();
  await page.locator('[data-share-canvas]').click();
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('dialog', { name: 'Share canvas' }).count(), 1);
  assert.equal(await dialog.locator('input[readonly]').count(), 0);
  assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth), true);
  await page.screenshot({ path: resolve(output, 'share-dialog-narrow-dark.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(async () => (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh'));

  // Opening a link must not import or consume the editor's legacy credentials.
  const priorJudge = JSON.stringify({ provider: 'custom', customKey: 'viewer-fixture-only' });
  await page.evaluate(saved => {
    localStorage.setItem('thoughtdag.judge', saved);
    localStorage.setItem('thoughtdag.anysearchKey', 'viewer-fixture-search');
  }, priorJudge);
  const localViewer = await context.newPage();
  await localViewer.goto(`${local}${hash}`);
  await localViewer.locator('[data-viewer-badge]').waitFor();
  await localViewer.getByText('用于验证的示例问题').first().waitFor();
  assert.equal(await localViewer.evaluate(() => window.__store.getState().edges[0].data.isAssociation), true);
  assert.equal(await localViewer.locator('[data-share-canvas]').count(), 0);
  assert.equal(await localViewer.evaluate(() => localStorage.getItem('thoughtdag.judge')), priorJudge);
  const guest = await localViewer.evaluate(() => {
    const ui = window.__ui;
    const before = ui.getState();
    before.setJudge({ provider: 'custom', customKey: 'rejected' });
    before.setAnysearchKey('rejected');
    return { initial: [before.judge.provider, before.judge.customKey, before.anysearchKey],
      after: [ui.getState().judge.provider, ui.getState().judge.customKey, ui.getState().anysearchKey],
      stored: [localStorage.getItem('thoughtdag.judge'), localStorage.getItem('thoughtdag.anysearchKey')] };
  });
  assert.deepEqual(guest, { initial: ['off', '', ''], after: ['off', '', ''], stored: [priorJudge, 'viewer-fixture-search'] });
  console.log('PASS a read-only link neither loads nor modifies local judge and search credentials');
  console.log('PASS file exports retain their read-only mark and legacy local viewer still opens');

  // Route a synthetic remote origin to the same local Vite source. This checks
  // the public-origin behavior without deploying or sending the sample data.
  const remoteViewer = await context.newPage();
  await remoteViewer.goto(`${remoteOrigin}/${hash}`);
  await remoteViewer.getByText('线上只读链接已停用').waitFor();
  assert.equal(await remoteViewer.locator('[data-viewer-badge], .react-flow__node').count(), 0);
  assert.equal(await remoteViewer.getByText('用于验证的示例问题').count(), 0);
  assert.equal(await remoteViewer.evaluate(async () => {
    try { await (await import('/src/lib/viewer.ts')).buildViewerLink([], []); return true; }
    catch { return false; }
  }), false);
  await remoteViewer.screenshot({ path: resolve(output, 'remote-unavailable.png') });
  console.log('PASS remote read-only URLs neither render their data nor generate new links');
  await context.close();
} finally {
  await browser?.close();
  await vite.close();
}
