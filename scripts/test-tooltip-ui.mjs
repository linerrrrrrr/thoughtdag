// Explicit short hints must never leak a native or legacy explanatory popup.
// Run against Vite with THOUGHTDAG_DISK_STORAGE=0. Fixtures only use this browser context.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1760, height: 1000 }, locale: 'zh-CN' });
page.setDefaultTimeout(10000);
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:5193';
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/__thoughtdag_storage')) return route.fulfill({ status: 404 });
  if (url.pathname.startsWith('/api/')) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(url.pathname);
    return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
  }
  return url.origin === new URL(appUrl).origin ? route.continue() : route.abort();
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const output = 'local-tests/tooltip-cleanup';
await mkdir(output, { recursive: true });
const tip = page.locator('.tdag-tooltip');
const reset = async () => {
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(1720, 980);
  await page.waitForTimeout(40);
};
const hover = async locator => {
  await reset();
  await locator.hover();
  await page.waitForTimeout(450);
};
const noTip = async message => assert.equal(await tip.count(), 0, message);

try {
  await page.goto(appUrl);
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    const nodes = ['a', 'b'].map((id, i) => ({ id, type: 'thought', width: 440, height: 280,
      position: { x: 180 + i * 450, y: 220 }, data: {
        displayName: `节点 ${id}`, question: `研究问题 ${id}`, response: `回答 ${id}`,
        responses: [`回答 ${id}`], responseIndex: 0, isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 10, highlights: [], attachments: [],
      } }));
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
    window.__rf.setViewport({ x: 0, y: 0, zoom: 1 });
  });
  await page.waitForTimeout(400);
  const startupWrites = [...writes];

  const layout = page.locator('[data-layout-entry]');
  await hover(layout);
  await noTip('a visible toolbar label does not need a duplicate tooltip');
  assert.equal(await layout.getAttribute('title'), null, 'native tooltip is suppressed too');
  assert.ok(await layout.getAttribute('aria-label'), 'the accessible name survives suppression');
  await reset();
  assert.equal(await layout.getAttribute('title'), null, 'native titles stay absent after leaving');
  assert.ok(await layout.getAttribute('data-tooltip'), 'the explicit hint remains available');

  // Verify the real toolbar after its visible labels collapse to icons.
  let compactSeen = false;
  let settingsTipSeen = false;
  for (const width of [1000, 760, 520, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(150);
    const density = await page.locator('[data-canvas-header]').getAttribute('data-toolbar-density');
    if (!compactSeen && ['compact', 'overflow'].includes(density) && await layout.isVisible()) {
      await hover(layout);
      assert.ok((await tip.innerText()).includes('排版'), 'icon-only layout control keeps its name');
      compactSeen = true;
    }
    const settings = page.locator('[data-settings-entry]');
    if (!settingsTipSeen && ['compact', 'overflow'].includes(density) && await settings.isVisible()) {
      await hover(settings);
      assert.ok((await tip.innerText()).includes('设置'), 'icon-only settings control keeps its name');
      settingsTipSeen = true;
    }
  }
  assert.ok(compactSeen, 'responsive icon controls were exercised');
  assert.ok(settingsTipSeen, 'the settings icon was exercised');
  await page.setViewportSize({ width: 1760, height: 1000 });
  await page.waitForTimeout(150);

  const more = page.locator('[data-toolbar-more]');
  await hover(more);
  await noTip('the familiar More icon remains quiet');
  assert.ok(await more.getAttribute('aria-label'));
  const zoom = page.locator('.react-flow__controls-zoomin');
  await hover(zoom);
  await noTip('a plus sign in the zoom rail needs no hover explanation');
  assert.equal(await zoom.getAttribute('aria-label'), '放大');
  assert.equal(await zoom.getAttribute('title'), null);
  await hover(page.locator('.react-flow__controls-fitview'));
  assert.equal(await tip.innerText(), '适配整张画布');
  await hover(page.getByRole('button', { name: '左键平移画布', exact: true }));
  assert.equal(await tip.innerText(), '左键平移画布');

  const usage = page.locator('button[data-node-token-usage]').first();
  const tokenDetails = page.locator('[data-node-token-details]');
  await hover(usage);
  await noTip('token usage does not create a global hover hint');
  assert.equal(await tokenDetails.count(), 0, 'the dedicated details card requires activation');
  for (const attribute of ['title', 'data-tooltip', 'data-tooltip-details']) {
    assert.equal(await usage.getAttribute(attribute), null, `token usage has no ${attribute} hint`);
  }
  assert.match(await usage.innerText(), /tokens/);
  await usage.click();
  await tokenDetails.waitFor();
  await noTip('the dedicated token details do not duplicate a global hint');
  await page.keyboard.press('Escape');
  await tokenDetails.waitFor({ state: 'detached' });
  await reset();

  // Exercise variable-length user content in the actual global tooltip layer.
  await page.evaluate(() => {
    const fixture = document.createElement('div');
    fixture.id = 'tooltip-content-fixture';
    fixture.style.cssText = 'position:fixed;bottom:80px;right:30px;z-index:1000;background:white;padding:10px';
    fixture.innerHTML = '<button id="tooltip-name" data-tooltip="完整内容 Full content" aria-label="完整内容 Full content" data-tooltip-overflow style="width:300px"><span style="display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">完整内容 Full content</span></button>'
      + '<button id="tooltip-both" data-tooltip="模型名称" aria-label="模型名称" data-tooltip-overflow data-tooltip-icon-only style="width:120px"><span style="display:none">模型名称</span><svg width="16" height="16" aria-hidden="true"></svg></button>';
    document.body.append(fixture);
  });
  const name = page.locator('#tooltip-name');
  await hover(name);
  await noTip('fully visible user content is not repeated');
  assert.equal(await name.getAttribute('title'), null);
  await name.evaluate(element => { element.style.width = '60px'; });
  await hover(name);
  assert.equal(await tip.innerText(), '完整内容 Full content', 'clipped descendant content exposes its full text');
  await hover(page.locator('#tooltip-both'));
  assert.equal(await tip.innerText(), '模型名称', 'icon-only and overflow conditions are alternatives');
  await reset();
  await page.keyboard.press('Tab');
  await page.locator('#tooltip-both').focus();
  await tip.waitFor();
  assert.equal(await page.locator('#tooltip-both').getAttribute('aria-describedby'), await tip.getAttribute('id'));
  await page.locator('#tooltip-both').dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.equal(await tip.count(), 1, 'IME composition does not dismiss a hint');
  await page.keyboard.press('Escape');
  await noTip('Escape dismisses a retained short hint');
  await hover(name);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(700);
  await noTip('click and pointer focus do not reopen a hint');
  assert.equal(await name.getAttribute('title'), null, 'clicking never restores a native title');
  await page.evaluate(() => document.querySelector('#tooltip-content-fixture').remove());

  // The new note affordance uses the existing content editor and draft route.
  await page.evaluate(() => window.__store.setState(state => ({ nodes: [...state.nodes, {
    id: 'note', type: 'thought', position: { x: 1080, y: 220 }, width: 380,
    data: { stepKind: 'note', question: '便笺正文', response: '', attachments: [], tokenCount: 4 },
  }] })));
  const editNote = page.locator('[data-note-edit]');
  await editNote.click();
  const note = page.locator('.react-flow__node[data-id="note"]');
  assert.equal(await note.locator('textarea').inputValue(), '便笺正文');
  await page.keyboard.press('Escape');
  await reset();
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }));
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${output}/canvas.png` });

  await reset();
  await more.click();
  assert.equal(await page.locator('[data-toolbar-more-panel] [title]').count(), 0, 'More has no native hints');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.__ui.getState().setCanvasDetail('auto');
    window.__rf.setViewport({ x: 100, y: 100, zoom: .4 });
  });
  const tick = page.locator('[data-timeline-dot]').first();
  await hover(tick);
  await noTip('timeline ticks no longer open a separate preview');
  await tick.click();
  await noTip('timeline click locates its node without an instruction popup');
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), await tick.getAttribute('data-timeline-dot'));
  await page.locator('[data-timeline-overview-btn]').click();
  assert.ok(await page.getByRole('dialog').count(), 'the full timeline remains usable');
  await page.keyboard.press('Escape');
  await reset();
  assert.equal(await page.locator('[title]').count(), 0, 'rendered application controls have no native titles');
  assert.equal(await page.locator('.react-flow__minimap-svg title:not(:empty)').count(), 0, 'minimap title cannot open a native window');
  assert.ok(await page.locator('.react-flow__minimap-svg').getAttribute('aria-label'), 'minimap retains an accessible name');

  assert.deepEqual(writes, startupWrites, 'hover/focus and local edits never invoke remote actions');
  assert.deepEqual(errors, [], 'no browser errors');
  console.log('PASS explicit hints, responsive controls, permanent accessible names, click-only token details, timeline navigation, keyboard dismissal, click safety, and note editing');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
