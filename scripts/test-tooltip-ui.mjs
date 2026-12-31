// Check short hints on real controls, with mouse and keyboard input.
// Run against Vite with THOUGHTDAG_DISK_STORAGE=0. Fixtures only use this browser context.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { setInitialCamera } from './fixtures/canvas-camera.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1760, height: 1000 }, locale: 'zh-CN' });
const page = await context.newPage();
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
    if (url.pathname === '/api/models') return route.fulfill({ json: {
      models: [{ id: 'fixture', name: 'Fixture', provider: 'Test', vision: true }], default: 'fixture',
    } });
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
const tabTo = async control => {
  await control.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.ok(await control.evaluate(el => document.activeElement === el));
};
const checkIconName = async control => {
  const name = await control.getAttribute('aria-label');
  assert.ok(name, 'Icon controls have a permanent accessible name');
  await hover(control);
  assert.equal(await tip.innerText(), name, 'An icon shows its action name on hover');
  await reset();
  await tabTo(control);
  await tip.waitFor();
  assert.equal(await tip.innerText(), name, 'The same name is visible on keyboard focus');
  assert.equal(await control.getAttribute('aria-describedby'), null, 'The name is announced only once');
  await page.keyboard.press('Escape');
  await noTip('Escape dismisses the name');
};

try {
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated(), undefined, { timeout: 60000 });
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    const nodes = ['a', 'b'].map((id, i) => ({ id, type: 'thought', width: 440, height: 280,
      position: { x: 180 + i * 450, y: 220 }, data: {
        displayName: `节点 ${id}`, question: `研究问题 ${id}`, response: `回答 ${id}`,
        responses: [`回答 ${id}`], responseIndex: 0, isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 10, highlights: [], attachments: [],
      } }));
    const answer = '[项目说明](https://example.org/guide "项目说明") 和 [参考资料](https://example.org/source "研究资料 · 第三章")';
    nodes[0].data.response = answer;
    nodes[0].data.responses = [answer];
    const image = document.createElement('canvas');
    image.height = 75;
    image.getContext('2d').fillRect(0, 0, image.width, image.height);
    window.desktopLocal = { image: async () => image.toDataURL(), open: async () => ({ ok: true }) };
    nodes[1].height = 460;
    nodes[1].data.response = '![示意图](C:/work/diagram.png)';
    nodes[1].data.responses = [nodes[1].data.response];
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null,
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForFunction(() => window.__rf.getNodes().filter(n => n.measured?.height).length === 2);
  await setInitialCamera(page, { x: 0, y: 0, zoom: 1 });
  const startupWrites = [...writes];

  const layout = page.locator('[data-layout-entry]');
  await hover(layout);
  await noTip('a visible toolbar label does not need a duplicate tooltip');
  assert.equal(await layout.getAttribute('title'), null, 'native tooltip is suppressed too');
  assert.ok(await layout.getAttribute('aria-label'), 'the accessible name survives suppression');
  await reset();
  assert.equal(await layout.getAttribute('title'), null, 'native titles stay absent after leaving');

  // The result row, not just its inner text, owns the complete title.
  const resultTitle = '研究问题 · ' + '这一段标题需要在搜索结果中截断'.repeat(4);
  await page.evaluate(title => window.__store.setState(state => ({
    nodes: state.nodes.map(node => node.id === 'b' ? { ...node, data: { ...node.data, displayName: title } } : node),
  })), resultTitle);
  await page.locator('[data-search-entry]').click();
  await page.locator('[data-search-input]').fill('研究问题');
  const shortHit = page.locator('[data-search-result="a"] button');
  const longHit = page.locator('[data-search-result="b"] button');
  await hover(shortHit);
  await noTip('A short search title and its match count stay quiet');
  await hover(longHit);
  assert.equal(await tip.innerText(), resultTitle);
  await reset();
  await tabTo(longHit);
  await tip.waitFor();
  assert.equal(await tip.innerText(), resultTitle);
  await page.keyboard.press('Escape');
  await page.locator('[data-search-input]').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.__store.setState(state => ({
    nodes: state.nodes.map(node => node.id === 'b' ? { ...node, data: { ...node.data, displayName: '节点 b' } } : node),
  })));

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

  // Opening a modal moves focus from the opener to its first control.
  const settings = page.locator('[data-settings-entry]');
  const closeSettings = page.locator('[data-settings-panel] .settings-close');
  await settings.click();
  await closeSettings.waitFor();
  await page.waitForTimeout(450);
  assert.ok(await closeSettings.evaluate(el => el === document.activeElement));
  await noTip('Automatic focus on the settings close button is silent');
  await closeSettings.hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), '关闭');
  await page.mouse.move(960, 220);
  await tip.waitFor({ state: 'detached' });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await tip.waitFor();
  assert.equal(await tip.innerText(), '关闭');
  await page.mouse.move(980, 240);
  await tip.waitFor({ state: 'detached' });
  assert.ok(await closeSettings.evaluate(el => el === document.activeElement));
  await closeSettings.blur();
  await closeSettings.focus();
  await page.waitForTimeout(80);
  await noTip('A previous Tab must not authorize a later automatic focus hint');
  await page.keyboard.press('Escape');
  await closeSettings.waitFor({ state: 'detached' });
  await noTip('Closing the modal does not open another hint');

  const more = page.locator('[data-toolbar-more]');
  await checkIconName(more);
  const zoom = page.locator('.react-flow__controls-zoomin');
  await checkIconName(zoom);
  await checkIconName(page.locator('.react-flow__controls-zoomout'));
  assert.equal(await zoom.getAttribute('title'), null);
  await hover(page.locator('.react-flow__controls-fitview'));
  assert.equal(await tip.innerText(), '适配整张画布');
  await hover(page.getByRole('button', { name: '左键平移画布', exact: true }));
  assert.equal(await tip.innerText(), '左键平移画布');

  const link = page.getByRole('link', { name: '项目说明', exact: true });
  await hover(link);
  await noTip('a fully visible Markdown link does not echo its own title');
  assert.equal(await link.getAttribute('title'), null);
  const source = page.getByRole('link', { name: '参考资料', exact: true });
  await hover(source);
  assert.equal(await tip.innerText(), '研究资料 · 第三章', 'a distinct authored title remains available');
  const sourceTipBounds = await tip.boundingBox();
  await page.mouse.move(sourceTipBounds.x + sourceTipBounds.width / 2, sourceTipBounds.y + sourceTipBounds.height / 2, { steps: 12 });
  await page.waitForTimeout(450);
  assert.equal(await tip.innerText(), '研究资料 · 第三章', 'The source description stays open as the pointer crosses into it');
  await reset();
  await noTip('Leaving both the source and the tooltip dismisses the description');
  await tabTo(source);
  await tip.waitFor();
  assert.equal(await source.getAttribute('aria-describedby'), await tip.getAttribute('id'), 'The supplemental source description is available from the link');
  await page.keyboard.press('Escape');
  assert.equal(await source.getAttribute('aria-describedby'), null);

  // Let Chromium restore focus as it does when returning from an external file viewer.
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  const pathLink = page.locator('a[data-local-path="C:/work/diagram.png"]');
  const image = pathLink.locator('img');
  const home = await page.evaluate(() => window.__rf.getViewport());
  await hover(image);
  assert.equal(await tip.innerText(), 'C:/work/diagram.png');
  await image.click();
  // The attachment image is a pointer focus target inside the keyboard link.
  assert.ok(await image.evaluate(el => document.activeElement === el), 'Clicking the image focuses the attachment');
  const viewer = await context.newPage();
  await viewer.bringToFront();
  assert.equal(await page.evaluate(() => document.hasFocus()), false);
  await page.bringToFront();
  await viewer.close();
  await page.waitForFunction(() => document.hasFocus());
  assert.ok(await image.evaluate(el => document.activeElement === el), 'The viewer restores the same image focus');
  await noTip('Restoring window focus must not reopen the link hint');
  // The pane also matches :hover while the pointer is over a nested answer.
  const blank = { x: 1440, y: 410 };
  await page.mouse.move(blank.x, blank.y, { steps: 5 });
  assert.ok(await page.locator('.react-flow__pane').evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, blank),
    'The actual wheel target must be empty canvas');
  await page.mouse.wheel(0, 180);
  await page.mouse.move(1450, 430, { steps: 5 });
  await page.waitForFunction(y => window.__rf.getViewport().y !== y, home.y);
  await page.waitForTimeout(450);
  await noTip('Moving on blank canvas and panning after returning leaves no stale path');
  assert.ok(await image.evaluate(el => document.activeElement === el), 'Canvas panning preserves the restored focus');
  await tabTo(pathLink);
  await tip.waitFor();
  assert.equal(await tip.innerText(), 'C:/work/diagram.png');
  await image.hover();
  await tip.waitFor();
  await page.mouse.move(1440, 410);
  await tip.waitFor({ state: 'detached' });
  assert.ok(await pathLink.evaluate(el => document.activeElement === el), 'Leaving a focused link preserves focus');
  assert.equal(await pathLink.getAttribute('aria-describedby'), null);

  // A small camera move keeps the trigger under the pointer without a native scroll or mouseout.
  await image.hover();
  await tip.waitFor();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -30);
  await page.keyboard.up('Control');
  await page.waitForFunction(zoom => window.__rf.getViewport().zoom !== zoom, home.zoom);
  await tip.waitFor({ state: 'detached' });
  assert.ok(await image.evaluate(el => el.matches(':hover')));
  await reset();
  await image.hover();
  await page.evaluate(() => {
    const view = window.__rf.getViewport();
    return window.__rf.setViewport({ ...view, x: view.x + 8 });
  });
  await page.waitForTimeout(450);
  assert.ok(await image.evaluate(el => el.matches(':hover')));
  await noTip('Moving the canvas cancels a pending hover timer');
  await hover(more);
  await tip.waitFor();
  await page.evaluate(view => window.__rf.setViewport(view), home);
  await page.waitForTimeout(100);
  assert.equal(await tip.innerText(), await more.getAttribute('aria-label'), 'A fixed toolbar hint stays with its control');
  await session.detach();
  console.log('PASS returning from a viewer, hovering a focused link, wheel pan, zoom and pending hints');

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
    fixture.innerHTML = '<span id="saved-description" hidden>查看详细内容</span>'
      + '<button id="tooltip-name" aria-describedby="saved-description" data-tooltip="完整内容 Full content" aria-label="切换材料 · 完整内容 Full content" data-tooltip-overflow style="width:300px"><span style="display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">完整内容 Full content</span></button>'
      + '<button id="tooltip-both" data-tooltip="模型名称" aria-label="选择模型：模型名称" data-tooltip-overflow data-tooltip-icon-only style="width:120px"><span style="display:none">模型名称</span><svg width="16" height="16" aria-hidden="true"></svg></button>';
    document.body.append(fixture);
  });
  const name = page.locator('#tooltip-name');
  await name.evaluate(button => {
    const hidden = document.createElement('span');
    hidden.className = 'sr-only';
    hidden.textContent = '仅供辅助技术读取的附加说明';
    button.append(hidden);
  });
  await hover(name);
  await noTip('fully visible user content is not repeated');
  assert.equal(await name.getAttribute('title'), null);
  await name.evaluate(element => { element.style.width = '60px'; });
  await hover(name);
  assert.equal(await tip.innerText(), '完整内容 Full content', 'clipped descendant content exposes its full text');
  assert.equal(await name.getAttribute('aria-describedby'), 'saved-description', 'A clipped name preserves other accessible descriptions');
  await hover(page.locator('#tooltip-both'));
  assert.equal(await tip.innerText(), '选择模型：模型名称', 'a collapsed command identifies its action as well as the current value');
  assert.ok(await tip.evaluate(el => el.offsetWidth < 340), 'Short hints keep their natural width');
  await reset();
  await tabTo(page.locator('#tooltip-both'));
  await tip.waitFor();
  assert.equal(await page.locator('#tooltip-both').getAttribute('aria-describedby'), null);
  await page.locator('#tooltip-both').dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.equal(await tip.count(), 1, 'IME composition does not dismiss a hint');
  await page.keyboard.press('Escape');
  await noTip('Escape dismisses a retained short hint');
  await hover(name);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(700);
  await noTip('click and pointer focus do not reopen a hint');
  await page.mouse.move(1440, 410);
  await name.hover();
  await tip.waitFor();
  await page.mouse.move(1440, 410);
  await tip.waitFor({ state: 'detached' });
  assert.ok(await name.evaluate(el => el === document.activeElement), 'Pointer focus does not pin a clipped name');
  assert.equal(await name.getAttribute('title'), null, 'clicking never restores a native title');

  // Moving an anchor must not change the wrapping of the same hint.
  const caption = '根据所选资料和对话记录生成草稿，采用后就能逐项勾选。';
  await name.evaluate((button, text) => {
    button.dataset.tooltip = text;
    button.firstElementChild.textContent = text;
    Object.assign(button.style, { position: 'fixed', right: '50%', bottom: '0' });
  }, caption);
  await hover(name);
  const center = await tip.boundingBox();
  await reset();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await name.evaluate(button => { button.style.right = '0'; });
  // Reduced motion still transitions the fixture's right offset for a frame.
  await page.waitForFunction(() => Math.abs(document.querySelector('#tooltip-name').getBoundingClientRect().right - innerWidth) < 1);
  await tabTo(name);
  await tip.waitFor();
  const edge = await tip.boundingBox();
  const scale = await page.evaluate(() => Number(getComputedStyle(document.body).zoom));
  const inset = 12 * scale;
  assert.equal(await tip.innerText(), caption);
  assert.ok(Math.abs(center.width - 340 * scale) < 1);
  assert.ok(Math.abs(edge.width - center.width) < 1 && Math.abs(edge.height - center.height) < 1,
    'A right-edge hint keeps the width and line breaks of a centered hint');
  assert.ok(Math.abs(page.viewportSize().width - edge.x - edge.width - inset) < 1);
  assert.ok(edge.y + edge.height < (await name.boundingBox()).y, 'A long hint flips above the bottom control');
  await page.mouse.move(edge.x + 4, edge.y + edge.height / 2);
  assert.equal(await tip.count(), 1, 'The hover area follows the shifted hint on its first frame');

  await name.evaluate(button => { Object.assign(button.style, { left: '0', right: 'auto' }); });
  await hover(name);
  const left = await tip.boundingBox();
  assert.ok(Math.abs(left.x - inset) < 1 && left.width === center.width && left.height === center.height);

  await page.setViewportSize({ width: 240, height: 700 });
  const path = 'C:/work/' + 'longfilename'.repeat(8) + '.pdf';
  await name.evaluate((button, text) => {
    button.dataset.tooltip = text;
    button.firstElementChild.textContent = text;
  }, path);
  await hover(name);
  const narrow = await tip.boundingBox();
  assert.equal(await tip.innerText(), path);
  assert.ok(Math.abs(narrow.x - inset) < 1 && Math.abs(240 - narrow.x - narrow.width - inset) < 1,
    'Only the viewport limits a long hint on narrow screens');
  assert.ok(await tip.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const longPath = 'C:/work/' + '资料文件夹/'.repeat(240) + 'end.pdf';
  await name.evaluate((button, text) => {
    button.dataset.tooltip = text;
    button.firstElementChild.textContent = text;
  }, longPath);
  await hover(name);
  const tall = await tip.boundingBox();
  assert.ok(tall.y >= inset - 1 && tall.y + tall.height <= (await name.boundingBox()).y);
  assert.equal(await tip.innerText(), longPath);
  assert.ok(await tip.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
  await page.mouse.move(tall.x + tall.width / 2, tall.y + tall.height / 2);
  await page.mouse.wheel(0, 5000);
  await page.waitForFunction(() => {
    const el = document.querySelector('.tdag-tooltip');
    return el && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  await page.keyboard.press('Escape');
  await noTip('A scrollable path can still be dismissed');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1760, height: 1000 });
  await page.evaluate(() => {
    const fixture = document.querySelector('#tooltip-content-fixture');
    fixture.style.cssText = 'position:fixed;top:120px;left:40px;display:grid;gap:16px;width:320px;background:white;z-index:100';
    fixture.innerHTML = '<button id="row" style="display:flex" data-tooltip="短标题" data-tooltip-overflow>'
      + '<span>短标题</span><span class="truncate" style="width:10px">另一个状态</span></button>'
      + '<button id="padded" class="truncate" style="width:max-content;padding-inline:22px" data-tooltip="课程讲义" data-tooltip-overflow>课程讲义</button>'
      + '<div style="width:80px;overflow:hidden"><button id="outer-clip" data-tooltip="外层裁切的名称" data-tooltip-overflow style="white-space:nowrap">外层裁切的名称</button></div>'
      + '<div id="scroll-owner" style="overflow:auto;height:56px"><button id="scroll-trigger" data-tooltip="锚点说明">锚点</button><div style="height:160px"></div></div>'
      + '<button id="multi" aria-describedby="inline extra" data-tooltip="完整说明">操作</button>'
      + '<span id="inline">完整说明</span><span id="extra">已有附加说明</span>'
      + '<button id="sr" data-tooltip="画布设置">画布设置<span class="sr-only">切换</span></button>';
  });
  await hover(page.locator('#row'));
  await noTip('An unrelated clipped status cannot repeat a fully visible name');
  const padded = page.locator('#padded');
  await padded.evaluate(el => { el.style.width = (el.offsetWidth - 8) + 'px'; });
  await hover(padded);
  assert.equal(await tip.innerText(), '课程讲义', 'Ellipsis clips the caption inside its padding');
  await hover(page.locator('#outer-clip'));
  assert.equal(await tip.innerText(), '外层裁切的名称');
  const scroll = async y => page.locator('#scroll-owner').evaluate((el, value) => new Promise(resolve => {
    el.addEventListener('scroll', () => requestAnimationFrame(() => resolve()), { once: true });
    el.scrollTop = value;
  }), y);
  await scroll(8);
  assert.equal(await tip.innerText(), '外层裁切的名称', 'Scrolling an unrelated region preserves the hint');
  await scroll(0);
  await hover(page.locator('#scroll-trigger'));
  assert.equal(await tip.innerText(), '锚点说明');
  await scroll(5);
  await tip.waitFor({ state: 'detached' });
  await hover(page.locator('#sr'));
  await noTip('A screen reader suffix is not a difference in the visible label');
  const multi = page.locator('#multi');
  await hover(multi);
  await noTip('A visible matching note stays silent even with additional descriptions');
  await reset();
  await page.locator('#inline').evaluate(el => { el.hidden = true; });
  await tabTo(multi);
  await tip.waitFor();
  assert.equal(await tip.innerText(), '完整说明');
  assert.equal(await multi.getAttribute('aria-describedby'), 'inline extra');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelector('#tooltip-content-fixture').remove());

  // The note surface remains keyboard-editable without a header action.
  await page.evaluate(() => window.__store.setState(state => ({ nodes: [...state.nodes, {
    id: 'note', type: 'thought', position: { x: 1080, y: 220 }, width: 380,
    data: { stepKind: 'markdown', question: 'Markdown 节点正文', response: '', attachments: [], tokenCount: 4 },
  }] })));
  const note = page.locator('.react-flow__node[data-id="note"]');
  await note.locator('[data-markdown-edit-surface]').press('Enter');
  assert.equal(await note.locator('textarea').inputValue(), 'Markdown 节点正文');
  await page.keyboard.press('Escape');
  await reset();
  await setInitialCamera(page, { x: 0, y: 0, zoom: 1 });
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
  const timeline = page.locator('[data-timeline-overview-dialog]');
  const closeTimeline = timeline.getByRole('button', { name: /^关闭/ });
  await closeTimeline.waitFor();
  await page.waitForTimeout(450);
  await noTip('Automatic focus is silent in the timeline modal too');
  await closeTimeline.hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), await closeTimeline.getAttribute('aria-label'), 'An icon-only close action identifies the surface');
  await closeTimeline.click();
  await timeline.waitFor({ state: 'detached' });
  await reset();
  assert.equal(await page.locator('[title]').count(), 0, 'rendered application controls have no native titles');
  assert.equal(await page.locator('.react-flow__minimap-svg title:not(:empty)').count(), 0, 'minimap title cannot open a native window');
  assert.ok(await page.locator('.react-flow__minimap-svg').getAttribute('aria-label'), 'minimap retains an accessible name');

  // The reader exposes replacement before activation, including a batch with one fresh image.
  await page.evaluate(async () => {
    const { buildExampleGraph } = await import('/src/lib/example-graph.ts');
    const pdf = buildExampleGraph('zh').nodes.find(n => n.id === 'ex-brief');
    const png = document.createElement('canvas').toDataURL().split(',')[1];
    const images = { ...pdf, id: 'image-batch', data: { ...pdf.data, attachments: ['first', 'second'].map(id => ({
      id, name: id + '.png', type: 'image/png', size: 1, content: png,
    })) } };
    window.__store.setState({ nodes: [pdf, images], edges: [], selectedNodeId: null, selectedNodeIds: [] });
    const ui = window.__ui.getState();
    ui.setPanelOpen(false);
    ui.setReaderMode('dock');
    ui.setReaderWidth(380);
    ui.setReaderNodeId(images.id);
  });
  const readerHeading = page.locator('[data-reader-heading]');
  const readImages = readerHeading.locator('[data-image-recognize]');
  assert.equal(await readImages.innerText(), '识读图片');
  await hover(readImages);
  assert.doesNotMatch(await tip.innerText(), /替换|覆盖/, 'A first extraction has no replacement warning');
  await reset();
  await page.evaluate(() => window.__store.getState().setAttachmentData('image-batch', 'first', { extractedText: '已校对的文本' }));
  await readerHeading.getByRole('button', { name: '识读并替换已有提取文本', exact: true }).waitFor();
  assert.ok(await readImages.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.closest('header').getBoundingClientRect().right),
    'The replacement action fits inside the narrow reader header');
  await page.evaluate(() => window.__ui.getState().setReaderNodeId('ex-brief'));
  const bodyTab = readerHeading.getByRole('button', { name: '正文', exact: true });
  await bodyTab.waitFor();
  const pdfMore = readerHeading.locator('[data-document-more]');
  const pdfMenu = page.locator('[data-document-actions-menu]');
  assert.equal(await readerHeading.locator('[data-document-original]').count(), 0);
  await pdfMore.click();
  await pdfMenu.getByRole('menuitem', { name: '下载已保存的文件', exact: true }).waitFor();
  assert.equal(await pdfMenu.locator('[data-pdf-recognize], [data-reader-copy-body]').count(), 0,
    'The original view offers the saved file without body-only commands');
  await page.keyboard.press('Escape');
  await pdfMenu.waitFor({ state: 'detached' });
  assert.ok(await pdfMore.evaluate(el => el === document.activeElement));
  await bodyTab.click();
  assert.equal(await readerHeading.locator('[data-pdf-recognize]').count(), 0);
  await pdfMore.click();
  const replaceText = pdfMenu.getByRole('menuitem', { name: '重新识别并替换正文', exact: true });
  await replaceText.waitFor();
  assert.ok(await replaceText.evaluate(el => getComputedStyle(el).cursor === 'pointer' && el.scrollWidth <= el.clientWidth));
  await replaceText.click();
  const recognition = page.getByRole('alertdialog');
  await recognition.waitFor();
  assert.match(await recognition.innerText(), /重新识别 2 页.*替换现有正文/);
  assert.ok(await recognition.getByRole('button', { name: '取消' }).evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await recognition.waitFor({ state: 'detached' });
  assert.equal(await pdfMenu.count(), 0);
  // The narrow header only shows the alternative view, hiding the pressed button.
  const currentView = readerHeading.locator('.reader-heading-views button[aria-pressed="true"]');
  assert.equal(await currentView.textContent(), '正文');
  const changeBody = patch => page.evaluate(data => {
    const store = window.__store.getState();
    const pdf = store.nodes.find(node => node.id === 'ex-brief').data.attachments[0];
    store.setAttachmentData('ex-brief', pdf.id, data);
  }, patch);
  await changeBody({ extractedText: '<!-- tdag-page:1 -->', editedText: undefined });
  await pdfMore.click();
  const firstRecognition = pdfMenu.getByRole('menuitem', { name: '识别为 Markdown', exact: true });
  await firstRecognition.waitFor();
  assert.equal(await pdfMenu.locator('[data-reader-copy-body]').count(), 0, 'Page markers alone cannot be copied');
  await firstRecognition.click();
  await recognition.waitFor();
  assert.match(await recognition.innerText(), /识别 2 页并生成正文/);
  await recognition.getByRole('button', { name: '取消' }).click();
  await changeBody({ editedText: '已校对的正文' });
  await pdfMore.click();
  await replaceText.waitFor();
  await page.keyboard.press('Escape');
  await pdfMenu.waitFor({ state: 'detached' });
  assert.equal(await currentView.textContent(), '正文');
  assert.ok(await readerHeading.getByRole('button', { name: '原版', exact: true }).isVisible());
  const longFilename = '访谈纪要与参考材料'.repeat(8) + '.pdf';
  await page.evaluate(filename => {
    window.desktopAgents = { ...window.desktopAgents, managedDocument: async ({ op }) => op === 'treeList'
      ? { root: '/workspace', version: '1', bindings: [], entries: [
        { path: '笔记', folder: true }, { path: '笔记/简报.pdf', folder: false }, { path: '笔记/' + filename, folder: false },
      ] } : null };
    window.__ui.getState().setReaderNodeId(null);
  }, longFilename);
  await page.locator('[data-canvas-files-entry]').click();
  await page.locator('[data-tree-path="笔记"]').click();
  const shortFile = page.locator('[data-tree-path="笔记/简报.pdf"]');
  await hover(shortFile);
  await noTip('A nested filename that fits stays quiet');
  await shortFile.click();
  await page.locator('.canvas-files-selection').getByText('笔记/简报.pdf', { exact: true }).waitFor();
  await hover(page.locator('[data-tree-path="笔记/' + longFilename + '"]'));
  assert.equal(await tip.innerText(), longFilename, 'A clipped tree label reveals the filename without repeating its folder');
  assert.deepEqual(writes, startupWrites, 'hover/focus and local edits never invoke remote actions');
  assert.deepEqual(errors, [], 'no browser errors');
  console.log('PASS icon names, hoverable descriptions, keyboard dismissal, responsive controls, token details, timeline, reader actions, file tree names and safe editing');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(screenshotError => console.warn(screenshotError.message));
  throw error;
} finally {
  await browser.close();
}
