// Use an isolated Vite --mode test server. Only repository fixtures are read.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import localFiles from '../runtime/local-files.cjs';
import { chromium } from 'playwright-core';

const url = process.env.APP_URL ?? 'http://127.0.0.1:5175';
const storage = await fetch(new URL('/__thoughtdag_storage', url), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.headers.get('content-type')?.includes('application/json')) {
  assert.notEqual((await storage.json()).service, 'thoughtdag-local-storage', 'Run Vite with --mode test.');
}
const dir = 'local-tests/activity-images';
await mkdir(dir, { recursive: true });
const host = localFiles.createLocalFiles();
const files = await Promise.all(['composition', 'forwarding', 'carry'].map(name =>
  host.image(resolve(`website/assets/turn-cost-${name}-zh.png`))));
assert.ok(files.every(item => item?.startsWith('data:image/png;base64,')));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync) });
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 980 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.setDefaultTimeout(12000);
const node = page.locator('.react-flow__node[data-id="view-fixture"]');
const panel = page.locator('[data-focus-panel]');
const reader = page.locator('[data-material-reader]');
const group = scope => scope.locator('[data-activity-images="view"]').first();
const open = async scope => {
  const history = scope.locator('[data-activity-history]');
  if (await history.getAttribute('aria-expanded') !== 'true') await history.click();
  await group(scope).locator('img').nth(2).waitFor();
  await group(scope).scrollIntoViewIfNeeded();
  await group(scope).evaluate(el => Promise.all([...el.querySelectorAll('img')].map(img => img.decode())));
  assert.equal(await group(scope).locator('button[aria-expanded]').textContent(), '已查看 3 张图像');
  assert.equal(await group(scope).locator('img').count(), 3);
  assert.ok(await group(scope).evaluate(el => el.scrollWidth <= el.clientWidth + 1));
};
const patch = async data => page.evaluate(data => window.__store.setState(state => ({
  nodes: state.nodes.map(n => n.id === 'view-fixture' ? { ...n, data: { ...n.data, ...data } } : n),
})), data);
try {
  await page.addInitScript(files => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    window.readImages = [];
    window.desktopLocal = { image: async path => {
      window.readImages.push(path);
      return path === 'D:/项目/构成 %20.png' ? files[0] : path === 'D:/项目/转发.png' ? files[1] : null;
    } };
    window.fixtureImage = files[2];
  }, files);
  await page.route('**/api/**', route => route.fulfill({ json: { models: [], providers: [], items: [] } }));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(async () => {
    const modules = performance.getEntriesByType('resource').map(entry => entry.name);
    window.loadUi = path => import(modules.find(url => new URL(url).pathname === path) ?? path);
    const { useUiStore } = await window.loadUi('/src/lib/ui-store.ts');
    window.ui = useUiStore;
    useUiStore.setState({ tutorialOpen: false, releaseNotesOpen: false, panelWidth: 380 });
    const { threadToTurns } = await import('/src/lib/adapters/codex-appserver.ts');
    const response = '三张图分别展示了单轮成本的构成、转发和累积。';
    const [{ activity }] = threadToTurns({ turns: [{ id: 'turn', items: [
      { id: 'note', type: 'agentMessage', phase: 'commentary', text: '我先核对三张图里的指标和标注。' },
      { id: 'cmd', type: 'commandExecution', command: 'ls charts', exitCode: 0, aggregatedOutput: '3 files' },
      { id: 'one', type: 'imageView', path: '构成 %20.png' },
      { id: 'two', type: 'imageView', path: 'D:\\项目\\转发.png' },
      { id: 'three', type: 'dynamicToolCall', tool: 'view_image', arguments: { path: '累积.png' },
        contentItems: [{ type: 'inputImage', imageUrl: window.fixtureImage }] },
      { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: response },
    ] }] });
    // A pre-upgrade path-only entry should join a current group as well.
    delete activity[2].images;
    window.activity = activity;
    window.__store.getState().setNodes([{ id: 'view-fixture', type: 'thought', width: 620, position: { x: 0, y: 0 }, data: {
      question: '检查这三张图分别展示了什么。', response, responses: [response], responseIndex: 0, responseDurationsMs: [270000],
      agentActivities: [activity], isCollapsed: false, isLoading: false, highlights: [], tokenCount: 0, attachments: [],
      roleMode: 'inherit', fitContentHeight: true, detailLevel: 'full', importSource: { runner: 'codex', sessionId: 'example', itemIds: ['turn'], cwd: 'D:/项目' },
    } }]);
    window.__store.getState().setEdges([]);
    window.__store.getState().setSelectedNodeId('view-fixture');
    useUiStore.getState().setPanelOpen(false);
  });
  await node.waitFor();
  await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 105, zoom: 1 }, { duration: 0 }));
  assert.equal(await node.locator('[data-activity-history]').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await page.evaluate(() => window.readImages), []);
  await open(node);
  assert.deepEqual(await page.evaluate(() => window.readImages), ['D:/项目/构成 %20.png', 'D:/项目/转发.png']);
  await page.mouse.move(5, 5);
  await node.screenshot({ path: dir + '/canvas.png' });
  const heading = group(node).locator('button[aria-expanded]');
  await heading.click();
  assert.equal(await group(node).locator('img').count(), 0);
  await heading.press('Enter');
  await open(node);
  const thumb = group(node).getByRole('button', { name: '放大查看 转发.png' });
  await thumb.click();
  const dialog = page.locator('[data-question-attachment-dialog]');
  await dialog.getByText('转发.png', { exact: true }).waitFor();
  await dialog.locator('img').evaluate(el => el.decode());
  await page.mouse.move(5, 5);
  await dialog.screenshot({ path: dir + '/preview.png' });
  await page.keyboard.press('ArrowRight');
  await dialog.getByText('累积.png', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '上一张图像' }).click();
  await dialog.locator('button').last().click();
  await dialog.locator('[data-actual-size]').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await thumb.evaluate(el => el === document.activeElement));
  console.log('PASS lazy local images, literal path, inline result, disclosure, arrows, actual size and Escape focus');

  await page.evaluate(async () => {
    (await window.loadUi('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    window.ui.getState().setPanelOpen(true, 'view-fixture');
  });
  await open(panel);
  await panel.screenshot({ path: dir + '/details-dark.png' });
  await page.evaluate(() => window.ui.getState().setReaderNodeId('view-fixture', { conversationTurn: 'response' }));
  await open(reader);
  await page.mouse.move(5, 5);
  await reader.screenshot({ path: dir + '/reader-dark.png' });
  await group(reader).locator('button[aria-haspopup]').first().click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await reader.isVisible());
  await reader.locator('[data-material-reader-close]').click();
  await page.evaluate(async () => {
    window.ui.getState().setPanelOpen(false);
    (await window.loadUi('/src/i18n/index.ts')).useI18n.getState().setLang('en');
  });
  await group(node).getByText('Viewed 3 images').waitFor();
  console.log('PASS narrow dark panel, expanded reader, nested Escape and English');

  const activity = await page.evaluate(() => window.activity);
  await patch({ isLoading: true, agentActivity: [...activity.slice(0, -1),
    { id: 'oops', kind: 'tool', sourceType: 'imageView', status: 'failed', text: 'failed.png', startedAt: 1 },
    { id: 'four', kind: 'tool', sourceType: 'imageView', status: 'completed', text: 'missing.png', startedAt: 1 }] });
  await node.getByText('Viewed 3 images').waitFor();
  await node.getByText('Viewed 1 image').waitFor();
  await node.locator('.activity-image-fallback a[data-local-path="D:/项目/missing.png"]').waitFor();
  assert.equal(await node.locator('[data-activity-images]').count(), 2);
  assert.ok(!(await page.evaluate(() => window.readImages)).some(p => p.endsWith('failed.png')));
  await patch({ isLoading: false, agentActivity: null, responseIndex: 1, responses: ['Previous', 'New'], response: 'New',
    agentActivities: [activity, [{ id: 'gen', kind: 'tool', sourceType: 'imageGeneration', status: 'completed',
      startedAt: 1, images: [{ dataUrl: files[0] }] }]] });
  await node.getByText('Generated 1 image').waitFor();
  assert.equal(await node.locator('[data-activity-images="view"]').count(), 0);
  assert.equal(await node.locator('[data-activity-images="generate"] img').count(), 1);
  assert.ok(!(await node.textContent()).includes('base64'));
  console.log('PASS live grouping, failed versus missing files and generated output on a separate version');
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf);
  await page.evaluate(() => window.__rf.setViewport({ x: 90, y: 105, zoom: 1 }, { duration: 0 }));
  const saved = node.locator('[data-activity-images="generate"] img');
  await saved.waitFor();
  assert.equal(await saved.evaluate(img => img.src.length), files[0].length);
  assert.deepEqual(await page.evaluate(() => window.readImages), []);
  console.log('PASS inline generation survives IndexedDB reload without a file host read');

  await patch({ isLoading: true, response: '', agentActivity: [
    { id: 'lookup', kind: 'tool', sourceType: 'webSearch', status: 'completed', startedAt: 1, details: {
      action: { type: 'search', queries: ['chart', 'graph'] },
      results: [{ url: 'https://example.org/page', title: 'Chart' }, { url: 'javascript:void(0)', title: 'Blocked' }] } },
    { id: 'child', kind: 'tool', sourceType: 'collabAgentToolCall', status: 'completed', startedAt: 2, details: {
      tool: 'spawnAgent', agentsStates: { child: { status: 'running', message: 'Reviewing charts' } } } },
    { id: 'read', kind: 'command', command: 'cat note.md', status: 'completed', startedAt: 3, cwd: 'D:/项目',
      details: { commandActions: [{ type: 'read', path: 'note.md' }] } },
  ] });
  const facts = id => node.locator(`[data-activity-id="${id}"] .activity-facts`);
  for (const id of ['lookup', 'child', 'read']) {
    await node.locator(`[data-activity-id="${id}"] button[aria-expanded]`).click();
    await facts(id).waitFor();
  }
  assert.equal(await facts('lookup').locator('a').count(), 1);
  assert.equal(await facts('lookup').locator('a').getAttribute('href'), 'https://example.org/page');
  assert.match(await facts('child').textContent(), /进行中.*Reviewing charts/);
  assert.equal(await facts('read').locator('a').getAttribute('data-local-path'), 'D:/项目/note.md');
  console.log('PASS web sources, child state and file action links');

  // One second of silence, mono 8-bit 8 kHz WAV. Never emit audible output.
  const wav = Buffer.alloc(8044, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(8000, 40);
  await patch({ agentActivity: [{ id: 'media', kind: 'tool', status: 'completed', startedAt: 1,
    audio: ['data:audio/wav;base64,' + wav.toString('base64'), 'https://example.org/private.wav'] }] });
  const clip = node.locator('audio');
  await clip.waitFor();
  assert.equal(await clip.count(), 1);
  assert.ok(await clip.evaluate(el => el.controls && el.paused && el.preload === 'none'));
  await clip.evaluate(async el => { el.muted = true; await el.play(); el.pause(); });
  assert.equal(await clip.evaluate(el => el.duration), 1);
  await node.getByText('音频不可用').waitFor();
  console.log('PASS embedded audio is playable on demand and remote audio is not loaded');
  assert.deepEqual(errors, []);
} catch (error) {
  await page.screenshot({ path: dir + '/failure.png' });
  console.error(errors);
  throw error;
} finally { await browser.close(); }
