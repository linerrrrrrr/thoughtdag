// Use the real canvas, settings UI and disk host. Keep both folders and the
// sibling that must remain inaccessible in one throwaway test directory.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { prepareManagedRun } from '../runtime/managed-documents.cjs';
import { createTestServer } from './fixtures/vite-test-server.mjs';
import { assertActionGroup, assertControlLayout } from './fixtures/control-layout.mjs';
import { visualGap } from './fixtures/visual-spacing.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'td-folder-node-'));
const extra = path.join(root, '项目资料');
const outside = path.join(root, '范围外.txt');
const output = 'local-tests/folder-node';
process.env.THOUGHTDAG_HOME = path.join(root, 'profile');
process.env.THOUGHTDAG_DISK_STORAGE = '1';
process.env.VITE_API_BASE = '';
let server, browser, page;
try {
  await mkdir(output, { recursive: true });
  await mkdir(path.join(extra, '参考', '附录'), { recursive: true });
  await writeFile(outside, 'untouched');
  await writeFile(path.join(extra, '根文件.txt'), 'from linked folder');
  await writeFile(path.join(extra, '参考', '资料清单.md'), '# Documents');
  server = await createTestServer({ logLevel: 'error', cacheDir: 'node_modules/.vite-folder-node',
    server: { hmr: false, watch: null } });
  await server.listen();
  const url = new URL(server.resolvedUrls.local[0]);
  const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 2260, height: 980 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  page.setDefaultNavigationTimeout(90_000);
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('response', response => {
    if (response.status() >= 400 && response.request().resourceType() === 'script') {
      console.error('Script failed', response.status(), response.url());
    }
  });
  page.on('requestfailed', request => {
    if (request.resourceType() === 'script') console.error('Script failed', request.failure(), request.url());
  });
  page.on('console', message => {
    if (message.type() === 'error' && message.text().startsWith('[thoughtdag] local storage could not be opened:')) {
      errors.push(message.text());
      console.error(message.text());
    }
  });
  await page.route('**/*', route => {
    const request = route.request(), target = new URL(request.url());
    if (target.pathname.startsWith('/api/')) return route.fulfill({ json: { models: [], providers: [] } });
    if (target.origin !== url.origin || (target.pathname !== '/__thoughtdag_storage' &&
      (request.method() !== 'GET' || target.pathname.startsWith('/__thoughtdag_')))) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem('thoughtdag.seeded', 'yes');
    localStorage.setItem('thoughtdag.tutorialDone', '1');
    localStorage.setItem('thoughtdag.lang', 'zh');
    window.desktopAgents = { models: async () => ({ installed: false, models: [] }), onEvent() {} };
  });
  async function ready() {
    await page.waitForFunction(() => document.querySelector('#root > main > section > p[role="alert"]') ||
      window.__store?.persist.hasHydrated() && window.__rf && window.__projects?.getState().activeId,
    undefined, { timeout: 90_000 });
    assert.deepEqual(errors, []);
    await page.evaluate(() => {
      const ui = window.__ui.getState();
      ui.setTutorialOpen(false);
      ui.setReleaseNotesOpen(false);
      ui.setCanvasDetail('full');
    });
    await waitForInitialCamera(page);
  }
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await ready();
  const fixed = await page.evaluate(async () => {
    const { ensureCanvasWorkspace } = await import('/src/lib/canvas-workspace.ts');
    return ensureCanvasWorkspace(window.__projects.getState().activeId);
  });
  assert.ok(fixed.startsWith(root + path.sep), 'The canvas workspace belongs to the isolated host');
  await writeFile(path.join(fixed, '画布笔记.txt'), 'from canvas');
  await mkdir(path.join(fixed, '样例', '子目录'), { recursive: true });
  await writeFile(path.join(fixed, '样例', '子目录', '底稿.txt'), 'draft');
  const settings = page.locator('[data-settings-panel]');
  const added = settings.locator('[data-agent-cwd="extra"]');
  const files = page.locator('[data-canvas-files-panel]');
  const add = files.locator('[data-add-folder-node]');
  const showFiles = async () => {
    if (!await files.isVisible()) await page.locator('[data-canvas-files-entry]:visible').click();
    await files.waitFor();
    assert.equal(await files.count(), 1);
    assert.equal(await page.locator('[data-folder-window]').count(), 0);
  };
  await showFiles();
  await files.locator('[data-tree-path="画布笔记.txt"]').waitFor();
  await files.locator('[data-folder-path="画布笔记.txt"]').waitFor();
  assert.deepEqual(await files.locator('[data-folder-root]').evaluateAll(rows => rows.map(row => row.dataset.folderRoot)), ['canvas']);
  await files.locator('[data-manage-folders]').click();
  await settings.locator('[data-agent-cwd-add]').click();
  await settings.locator('[data-agent-cwd-input]').fill(extra);
  await settings.locator('[data-agent-cwd-submit]').click();
  await added.waitFor();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  await showFiles();
  await files.locator('[data-tree-path="画布笔记.txt"]').waitFor();
  const panelRoots = files.locator('[data-folder-root]');
  await panelRoots.nth(1).waitFor();
  assert.equal(await add.count(), 1);
  const sidebar = files.locator('#canvas-folders');
  const canvasHint = '画布自带目录 · ' + fixed;
  const linkedHint = '已接入目录 · ' + extra;
  assert.doesNotMatch(await sidebar.innerText(), /画布自带目录|已接入目录/);
  assert.equal(await sidebar.locator('.canvas-linked-folders').evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
  await panelRoots.first().locator('.lucide-panels-top-left').waitFor();
  await panelRoots.nth(1).locator('.lucide-folder-symlink').waitFor();
  assert.equal(await panelRoots.first().getAttribute('data-tooltip'), canvasHint);
  assert.equal(await panelRoots.nth(1).getAttribute('data-tooltip'), linkedHint);
  await files.locator('[data-folder-path="画布笔记.txt"]').waitFor();
  const screenshot = (surface, name) => surface.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  await page.mouse.move(1, 1);
  await screenshot(files, 'roots-zh');
  const rootFills = await panelRoots.evaluateAll(rows => rows.map(row => getComputedStyle(row).backgroundColor));
  assert.equal(rootFills[0], rootFills[1]);
  assert.notEqual(rootFills[0], await sidebar.evaluate(el => getComputedStyle(el).backgroundColor));
  assert.notEqual(rootFills[0], await files.locator('[data-tree-path="画布笔记.txt"]').evaluate(el => getComputedStyle(el).backgroundColor));
  const hint = page.locator('.tdag-tooltip');
  for (const [index, text] of [canvasHint, linkedHint].entries()) {
    await panelRoots.nth(index).hover();
    await hint.filter({ hasText: text }).waitFor();
    await page.mouse.move(1, 1);
    await hint.waitFor({ state: 'hidden' });
  }
  await files.getByRole('tree').focus();
  await page.keyboard.press('Tab');
  await hint.filter({ hasText: linkedHint }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await hint.filter({ hasText: canvasHint }).waitFor();
  await files.locator('h2').click();
  console.log('PASS distinct root icons, no visible group headings or divider, and root hints on hover and keyboard focus');
  const heading = files.locator('.canvas-files-heading');
  const manageFolders = heading.locator('[data-manage-folders]');
  const checkHeading = name => assertActionGroup(heading, name, { count: 6, sameRow: true });
  await checkHeading('Canvas file commands and window controls');
  assert.deepEqual(await heading.locator('button').evaluateAll(items => items.map(b => b.ariaLabel)),
    ['收起目录树', '导入文件', '添加文件夹节点', '生成画布 JSON 副本', '管理工作目录', '关闭']);
  assert.deepEqual(await heading.locator('button').evaluateAll(items => items.map(b => b.innerText.trim()).filter(Boolean)),
    ['导入文件', '添加文件夹节点', '生成 JSON 副本']);
  const headingScale = await heading.evaluate(el => el.currentCSSZoom);
  const gapToWindow = await visualGap(heading.getByRole('button', { name: '生成画布 JSON 副本' }), manageFolders,
    { axis: 'x', scale: headingScale });
  const gapInFolders = await visualGap(manageFolders, heading.getByRole('button', { name: '关闭' }), { axis: 'x', scale: headingScale });
  assert.ok(gapToWindow.gap > gapInFolders.gap, 'The last two icon commands are grouped together');
  const addPosition = await add.boundingBox();
  const explorers = page.locator('[data-folder-explorer]');
  const row = (surface, name) => surface.locator('[data-folder-path="' + name + '"]');
  const up = surface => surface.locator('[data-folder-up]');
  const card = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const actions = { selector: '[data-folder-up], [data-folder-command], [data-open-files-panel]',
    required: ['[data-folder-up]', '[data-folder-command="newFolder"]'] };
  const press = key => page.keyboard.press(key);
  const panelList = files.locator('[data-folder-explorer]');
  const panelItem = path => row(panelList, path);
  const pasteFiles = (surface, names, text = '') => surface.evaluate((el, { names, text }) => {
    el.focus();
    const data = new DataTransfer();
    for (const name of names) data.items.add(new File(['pasted ' + name], name, { type: 'text/plain' }));
    if (text) data.setData('text/plain', text);
    return !el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, { names, text });
  async function dropFromDisk(target, name) {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const session = await page.context().newCDPSession(page);
    try {
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await session.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2,
          data: { items: [], files: [path.join(root, name)], dragOperationsMask: 1 } });
      }
    } finally { await session.detach(); }
  }
  const expand = sidebar.locator('[data-tree-depth="expand"]');
  const collapse = sidebar.locator('[data-tree-depth="collapse"]');
  assert.equal(await files.locator('.canvas-files-heading [data-tree-depth]').count(), 0);
  const checkPosition = async () => {
    const area = await sidebar.boundingBox(), button = await collapse.boundingBox();
    const right = area.x + area.width - button.x - button.width;
    const bottom = area.y + area.height - button.y - button.height;
    assert.ok(right >= 0 && right <= 12 && bottom >= 0 && bottom <= 12, 'Controls stay in the bottom right of the tree');
  };
  const rail = sidebar.locator('.canvas-tree-rail');
  const slider = sidebar.getByRole('slider');
  const treeControls = sidebar.locator('.canvas-tree-controls');
  const expandStep = sidebar.locator('[data-tree-step="expand"]');
  const collapseStep = sidebar.locator('[data-tree-step="collapse"]');
  const checkControls = async () => {
    await checkPosition();
    assert.equal((await treeControls.innerText()).trim(), '');
    assert.equal(await treeControls.locator('[aria-haspopup]').count(), 0);
    await assertControlLayout(treeControls, 'The two pairs of direct tree actions stay clickable');
    const scale = await treeControls.evaluate(el => el.currentCSSZoom);
    const betweenGroups = await visualGap(expandStep, expand, { axis: 'x', scale });
    const insidePair = await visualGap(expand, collapse, { axis: 'x', scale });
    assert.ok(betweenGroups.gap > insidePair.gap, 'The stepper and whole-tree actions are visually separated');
    const [minus, track, plus] = await Promise.all([collapseStep, slider, expandStep].map(item => item.boundingBox()));
    assert.ok(minus.x + minus.width <= track.x + 0.5 && track.x + track.width <= plus.x + 0.5);
    assert.ok(track.height >= 32 * scale - 1 && track.width >= 32 * scale - 1);
    assert.ok(await slider.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [.1, .5, .9].every(x => document.elementFromPoint(r.left + x * r.width, r.top + r.height / 2) === el);
    }), 'The slider receives pointer events across the track');
  };
  await checkControls();
  const pointAt = async level => {
    const bounds = await rail.boundingBox();
    const max = Number(await slider.getAttribute('max'));
    await page.mouse.move(bounds.x + level * bounds.width / max, bounds.y + bounds.height / 2);
  };
  const treeItem = path => files.locator('[data-tree-path="' + path + '"]');
  const linkedDir = path => files.locator('[data-linked-path="' + path + '"]');
  async function checkTreeSelection(item) {
    const state = await item.evaluate(el => {
      const row = getComputedStyle(el), mark = getComputedStyle(el, '::before');
      return {
        selected: el.matches('[aria-selected="true"], [aria-current="location"]'),
        fill: row.backgroundColor, height: el.offsetHeight, ink: row.color,
        icon: getComputedStyle(el.querySelector('svg')).color,
        marker: mark.backgroundColor, markerHeight: parseFloat(mark.height), markerWidth: parseFloat(mark.width),
      };
    });
    assert.ok(state.selected);
    assert.equal(state.height, 32);
    assert.equal(state.fill, 'rgba(0, 0, 0, 0)');
    assert.equal(state.icon, state.ink);
    assert.equal(state.marker, state.ink);
    assert.ok(state.markerHeight > 0 && state.markerHeight <= 16 && state.markerWidth > 0 && state.markerWidth <= 3);
  }
  const checkDepth = async depth => {
    for (const [level, entry] of [[1, treeItem('画布笔记.txt')], [1, linkedDir('参考')], [1, linkedDir('根文件.txt')],
      [2, treeItem('样例/子目录')], [2, linkedDir('参考/附录')], [2, linkedDir('参考/资料清单.md')],
      [3, treeItem('样例/子目录/底稿.txt')]]) {
      await entry.waitFor({ state: depth >= level ? 'visible' : 'hidden' });
    }
    assert.ok(await panelItem('画布笔记.txt').isVisible());
  };
  await collapse.click();
  await checkDepth(0);
  assert.equal(await slider.inputValue(), '0');
  for (const [action, label] of [[expand, '全部展开'], [collapse, '全部收起'],
    [expandStep, '展开一层'], [collapseStep, '收起一层'], [slider, '仅显示根目录']]) {
    await action.hover();
    await hint.filter({ hasText: label }).waitFor();
    assert.equal(await page.locator('[data-tree-depth-menu]').count(), 0);
    await checkDepth(0);
  }
  for (const level of [1, 2, 3]) {
    await expandStep.click();
    await checkDepth(level);
    assert.equal(await slider.inputValue(), String(level));
  }
  await slider.hover();
  await hint.filter({ hasText: '显示到第 3 层' }).waitFor();
  await screenshot(files, 'expand-level-zh');
  await pointAt(3);
  await page.mouse.down();
  await pointAt(1);
  assert.equal(await slider.inputValue(), '1');
  await checkDepth(3);
  await press('Escape');
  await page.mouse.up();
  await checkDepth(3);
  assert.equal(await slider.inputValue(), '3');
  await pointAt(3);
  await page.mouse.down();
  await pointAt(1);
  await checkDepth(3);
  await page.mouse.up();
  await checkDepth(1);
  await pointAt(2);
  await page.mouse.down();
  await page.mouse.up();
  await checkDepth(2);
  await collapseStep.click();
  await checkDepth(1);
  await collapseStep.click();
  await checkDepth(0);
  await expand.click();
  await checkDepth(3);
  const inTree = entry => entry.evaluate(el => {
    const rect = el.getBoundingClientRect(), viewport = el.closest('.canvas-linked-tree').getBoundingClientRect();
    return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
  });
  assert.ok(await inTree(linkedDir('参考/资料清单.md')), 'The linked file must be visible, not clipped behind the expanded canvas tree');
  assert.equal(await linkedDir('根文件.txt').getAttribute('aria-expanded'), null);
  assert.equal(await linkedDir('参考/资料清单.md').getAttribute('aria-expanded'), null);
  await slider.focus();
  await press('ArrowLeft');
  await checkDepth(2);
  await press('ArrowRight');
  await checkDepth(3);
  await press('Home');
  await checkDepth(0);
  await press('End');
  await checkDepth(3);
  await collapse.click();
  await checkDepth(0);
  await panelRoots.first().click();
  await treeItem('画布笔记.txt').waitFor();
  assert.equal(await slider.inputValue(), '1');
  console.log('PASS text-free slider, hover hints, drag preview, cancel, keyboard, paired direct actions and depth sync');
  await panelItem('样例').click();
  await treeItem('样例').hover();
  await checkTreeSelection(treeItem('样例'));
  await treeItem('画布笔记.txt').hover();
  await checkTreeSelection(treeItem('样例'));
  assert.equal(await treeItem('画布笔记.txt').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await panelRoots.first().evaluate(el => getComputedStyle(el).backgroundColor), rootFills[0]);
  await screenshot(files, 'tree-selection-zh');
  await panelRoots.nth(1).click();
  await files.locator('[data-linked-path="参考"]').waitFor();
  assert.equal(await files.locator('[data-tree-path="参考"]').count(), 0);
  await panelItem('根文件.txt').waitFor();
  await panelRoots.nth(1).waitFor();
  assert.equal(await panelRoots.count(), 2);
  assert.equal(await panelRoots.nth(1).getAttribute('aria-current'), 'location');
  assert.ok(await up(panelList).isDisabled());
  await assertControlLayout(panelList, 'Panel commands', actions);
  await checkHeading('Linked folder keeps commands in place');
  assert.ok(await heading.getByRole('button', { name: '生成画布 JSON 副本' }).isDisabled());
  assert.deepEqual(await add.boundingBox(), addPosition, 'Switching roots keeps the folder commands in place');
  await screenshot(files, 'linked-panel-zh');
  await panelRoots.nth(1).press('ArrowLeft');
  await files.locator('[data-linked-path="参考"]').waitFor({ state: 'detached' });
  assert.equal(await panelRoots.nth(1).getAttribute('aria-expanded'), 'false');
  await panelRoots.nth(1).press('ArrowRight');
  await files.locator('[data-linked-path="参考"]').waitFor();
  await linkedDir('根文件.txt').click();
  await panelList.locator('[data-folder-path="根文件.txt"][aria-selected="true"]').waitFor();
  await checkTreeSelection(linkedDir('根文件.txt'));
  await panelRoots.nth(1).press('ArrowLeft');
  await files.locator('[data-linked-path="参考"]').waitFor({ state: 'detached' });
  await panelItem('参考').dblclick();
  await panelItem('参考/资料清单.md').waitFor();
  await files.locator('[data-linked-path="参考"][aria-current="location"]').waitFor();
  assert.equal(await panelRoots.nth(1).getAttribute('aria-expanded'), 'true');
  await linkedDir('参考').hover();
  await checkTreeSelection(linkedDir('参考'));
  console.log('PASS root fills stay distinct from transparent selected and hovered rows in both trees');
  await panelItem('参考/资料清单.md').click();
  await checkTreeSelection(linkedDir('参考/资料清单.md'));
  await collapse.click();
  await linkedDir('参考').waitFor({ state: 'hidden' });
  assert.equal(await panelItem('参考/资料清单.md').getAttribute('aria-selected'), 'true');
  await expand.click();
  await linkedDir('参考/附录').waitFor();
  assert.equal(await panelItem('参考/资料清单.md').getAttribute('aria-selected'), 'true');
  await panelRoots.nth(1).click();
  await panelItem('根文件.txt').waitFor();
  await files.locator('[data-linked-path="参考"]').click();
  await panelItem('参考/资料清单.md').waitFor();
  await up(panelList).click();
  await panelItem('根文件.txt').waitFor();
  assert.ok(await up(panelList).isDisabled());
  assert.equal(await panelItem('参考/资料清单.md').count(), 0);
  const menu = page.locator('[data-canvas-file-menu]');
  const properties = page.locator('[data-canvas-file-properties]');
  await panelItem('根文件.txt').click({ button: 'right' });
  await menu.waitFor();
  await press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await files.isVisible());
  await panelItem('根文件.txt').click({ button: 'right' });
  await menu.locator('[data-command="properties"]').click();
  await properties.getByText(path.join(extra, '根文件.txt'), { exact: true }).waitFor();
  await press('Escape');
  await properties.waitFor({ state: 'detached' });
  assert.ok(await files.isVisible());
  assert.ok(await panelList.getByRole('listbox').evaluate(element => element === document.activeElement));
  console.log('PASS clicking the current root returns to it and Escape closes only the file menu or properties');
  await panelItem('参考').dblclick();
  await panelItem('参考/资料清单.md').waitFor();
  await panelList.getByRole('button', { name: '后退' }).click();
  await panelItem('根文件.txt').waitFor();
  await panelList.getByRole('button', { name: '前进' }).click();
  await panelItem('参考/资料清单.md').click();
  await press('Control+c');
  await panelRoots.first().click();
  await panelItem('画布笔记.txt').waitFor();
  assert.ok(await up(panelList).isDisabled());
  assert.ok(await panelList.locator('[data-folder-command="paste"]').isDisabled());
  assert.ok(await panelList.getByRole('button', { name: '后退' }).isDisabled());
  assert.equal(await panelItem('根文件.txt').count(), 0);
  const normal = await files.boundingBox();
  const grip = files.locator('.canvas-files-resize');
  const corner = async () => {
    const box = await files.boundingBox();
    return [box.x + box.width - 6, box.y + box.height - 6];
  };
  await page.mouse.dblclick(...await corner());
  assert.ok((await files.boundingBox()).width > normal.width);
  await checkHeading('Maximized file panel');
  await page.mouse.dblclick(...await corner());
  assert.deepEqual(await files.boundingBox(), normal);
  const [x, y] = await corner();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 80, y - 30, { steps: 5 });
  await page.mouse.up();
  const resized = await files.boundingBox();
  assert.ok(Math.abs(resized.width - normal.width + 80) < 2 && Math.abs(resized.height - normal.height + 30) < 2);
  await grip.press('Enter');
  await grip.press('Space');
  assert.deepEqual(await files.boundingBox(), resized);
  await press('Escape');
  await files.waitFor({ state: 'detached' });
  assert.equal(await explorers.count(), 0);
  console.log('PASS unified panel navigation, isolated clipboard and history, maximize, restore and close');

  async function addRoot(index, expectedFile) {
    await showFiles();
    await panelRoots.nth(index).waitFor();
    if (index) await panelRoots.nth(index).click();
    await add.click();
    const item = row(explorers, expectedFile);
    await item.waitFor();
    return item.evaluate(el => el.closest('.react-flow__node').dataset.id);
  }
  const fixedId = await addRoot(0, '画布笔记.txt');
  const extraId = await addRoot(1, '根文件.txt');
  assert.notEqual(fixedId, extraId);
  const dataFor = id => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id).data, id);
  const extraData = await dataFor(extraId);
  assert.equal((await dataFor(fixedId)).folderRootId, 'canvas');
  assert.ok(extraData.folderRootId && extraData.folderRootId !== 'canvas');
  assert.ok(!JSON.stringify(extraData).includes(path.basename(root)), 'A node saves a reference, not a local absolute path');
  if (await files.isVisible()) await files.getByRole('button', { name: '关闭', exact: true }).click();
  // Leave room for the canvas selection inspector while exercising the controls on the right-hand card.
  async function framePair() {
    await page.evaluate(() => window.__rf.fitView({ maxZoom: .9, padding: .12, duration: 0 }));
    await waitForInitialCamera(page);
  }
  await framePair();
  const canvas = card(fixedId).locator('[data-folder-explorer]');
  const linked = card(extraId).locator('[data-folder-explorer]');
  const paths = surface => surface.locator('[data-folder-path]').evaluateAll(items => items.map(item => item.dataset.folderPath).sort());
  assert.deepEqual(await paths(canvas), ['样例', '画布笔记.txt']);
  assert.deepEqual(await paths(linked), ['参考', '根文件.txt']);
  assert.ok(await up(canvas).isDisabled());
  assert.ok(await up(linked).isDisabled());
  await assertControlLayout(linked, 'Folder commands remain reachable in the canvas', actions);
  await screenshot(page, 'canvas-zh');
  console.log('PASS canvas and linked folders have distinct cards with separate root files');

  for (const id of [fixedId, extraId]) {
    await page.evaluate(id => window.__store.getState().setSelectedNodeId(id), id);
    await card(id).locator('[data-folder-node].node-selected').waitFor();
    assert.equal(await page.locator('[data-node-format-field="width"]').inputValue(), '800');
    assert.equal(await page.locator('[data-node-format-field="height"]').inputValue(), '494.43');
    assert.equal(await page.locator('[data-node-format-lock]').isChecked(), false);
    if (id === fixedId) await screenshot(page, 'folder-size-zh');
  }
  await page.evaluate(() => window.__store.getState().setSelectedNodeId(null));
  await page.locator('[data-node-format-panel]').waitFor({ state: 'detached' });
  console.log('PASS both types of folder node start at 800 × 494.43 with unlocked proportions');

  const edit = linked.locator('[data-folder-edit] input');
  const newFolder = linked.locator('[data-folder-command="newFolder"]');
  const item = name => row(linked, name);
  const read = file => readFile(path.join(extra, file), 'utf8');
  const assertNoCanvasSelection = async () => {
    const selected = await page.evaluate(() => window.__store.getState().selectedNodeIds);
    assert.deepEqual(selected, [], 'File interactions must not select graph nodes');
    assert.equal(await page.locator('.react-flow__node.selected, [data-selection-region-hit]').count(), 0);
  };
  const search = linked.getByPlaceholder('搜索当前文件夹');
  await search.fill('根文');
  assert.deepEqual(await paths(linked), ['根文件.txt']);
  await search.fill('');
  await item('参考').waitFor();
  await newFolder.click();
  await edit.fill('输入法候选');
  for (const key of ['Enter', 'Escape']) {
    await edit.dispatchEvent('keydown', { key, isComposing: true, keyCode: 229 });
    assert.equal(await edit.inputValue(), '输入法候选');
  }
  await press('Escape');
  await edit.waitFor({ state: 'hidden' });
  assert.ok(!existsSync(path.join(extra, '输入法候选')));
  await newFolder.click();
  await edit.fill('待整理');
  await edit.press('Enter');
  await item('待整理').waitFor();
  assert.deepEqual(await readdir(path.join(extra, '待整理')), []);
  await item('根文件.txt').click();
  await press('F2');
  await edit.fill('成果.txt');
  await edit.press('Enter');
  await item('成果.txt').waitFor();
  assert.equal(await read('成果.txt'), 'from linked folder');
  assert.ok(!existsSync(path.join(extra, '根文件.txt')));
  assert.ok(!existsSync(path.join(fixed, '成果.txt')));
  await item('成果.txt').click();
  await press('Control+c');
  await item('参考').dblclick();
  await item('参考/资料清单.md').waitFor();
  assert.deepEqual(await paths(linked), ['参考/资料清单.md', '参考/附录']);
  assert.ok(await up(linked).isEnabled());
  await press('Control+v');
  await item('参考/成果.txt').waitFor();
  assert.equal(await read('参考/成果.txt'), 'from linked folder');
  await item('参考/成果.txt').click();
  await press('Control+x');
  await item('参考/附录').dblclick();
  await linked.getByText('此文件夹为空', { exact: true }).waitFor();
  await press('Control+v');
  await item('参考/附录/成果.txt').waitFor();
  assert.ok(!existsSync(path.join(extra, '参考', '成果.txt')));
  assert.equal(await read('参考/附录/成果.txt'), 'from linked folder');
  await screenshot(card(extraId), 'subfolder-zh');
  await linked.locator('[data-open-files-panel]').click();
  await panelItem('参考/附录/成果.txt').waitFor();
  await files.locator('[data-linked-path="参考/附录"][aria-current]').waitFor();
  await linkedDir('参考/附录/成果.txt').waitFor();
  await collapse.click();
  await linkedDir('参考/附录/成果.txt').waitFor({ state: 'hidden' });
  await expand.click();
  await linkedDir('参考/附录/成果.txt').click();
  await panelList.locator('[data-folder-path="参考/附录/成果.txt"][aria-selected="true"]').waitFor();
  await checkTreeSelection(linkedDir('参考/附录/成果.txt'));
  console.log('PASS linked leaf files appear in the tree and navigate to the matching directory and file');
  assert.equal(await page.locator('[data-folder-window]').count(), 0);
  const panelEdit = panelList.locator('[data-folder-edit] input');
  await panelList.locator('[data-folder-command="newFile"]').click();
  await panelEdit.fill('取消.txt');
  await press('Escape');
  await panelEdit.waitFor({ state: 'detached' });
  assert.ok(await files.isVisible());
  assert.ok(!existsSync(path.join(extra, '参考', '附录', '取消.txt')));
  await panelList.locator('[data-folder-command="newFile"]').click();
  await panelEdit.fill('窗口记录.txt');
  await panelEdit.press('Enter');
  await panelItem('参考/附录/窗口记录.txt').waitFor();
  await linkedDir('参考/附录/窗口记录.txt').waitFor();
  await item('参考/附录/窗口记录.txt').waitFor();
  assert.equal(await read('参考/附录/窗口记录.txt'), '');
  assert.equal(await pasteFiles(panelList.locator('input[type=search]'), ['不应导入.txt']), false);
  await pasteFiles(panelList.getByRole('listbox'), [], outside);
  assert.equal(await pasteFiles(panelList.getByRole('listbox'), ['外部一.txt', '外部二.txt']), true);
  await item('参考/附录/外部二.txt').waitFor();
  assert.equal(await read('参考/附录/外部一.txt'), 'pasted 外部一.txt');
  assert.ok(!existsSync(path.join(extra, '参考', '附录', '不应导入.txt')));
  assert.ok(!existsSync(path.join(extra, '参考', '附录', path.basename(outside))));
  await assert.rejects(page.evaluate(async () => {
    const { importExplorerItems } = await import('/src/lib/explorer-import.ts');
    const large = new File([], 'oversize.bin');
    Object.defineProperty(large, 'size', { value: 192 * 1024 * 1024 + 1 });
    large.arrayBuffer = () => { throw new Error('Unexpected read'); };
    await importExplorerItems(window.__projects.getState().activeId, 'canvas', '', [new File([], 'first.txt'), large]);
  }), /oversize\.bin.*192 MiB/);
  assert.ok(!existsSync(path.join(fixed, 'first.txt')));
  await mkdir(path.join(root, '外部资料', '空目录'), { recursive: true });
  await writeFile(path.join(root, '外部资料', '样本.txt'), 'dragged');
  await dropFromDisk(linkedDir('参考/附录'), '外部资料');
  await item('参考/附录/外部资料').waitFor();
  assert.deepEqual(await readdir(path.join(extra, '参考', '附录', '外部资料', '空目录')), []);
  assert.equal(await read('参考/附录/外部资料/样本.txt'), 'dragged');
  assert.equal(await readFile(path.join(root, '外部资料', '样本.txt'), 'utf8'), 'dragged');
  await panelRoots.first().click();
  await panelItem('样例').waitFor();
  await dropFromDisk(panelItem('样例'), '范围外.txt');
  await panelItem('样例').dblclick();
  await panelItem('样例/范围外.txt').waitFor();
  assert.equal(await readFile(path.join(fixed, '样例', '范围外.txt'), 'utf8'), 'untouched');
  await pasteFiles(panelList.getByRole('listbox'), ['范围外.txt']);
  await panelList.getByRole('alert').filter({ hasText: '同名' }).waitFor();
  assert.equal(await readFile(path.join(fixed, '样例', '范围外.txt'), 'utf8'), 'untouched');
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
  await files.locator('[data-tree-path="样例"]').click();
  await pasteFiles(files.getByRole('tree'), ['树内粘贴.txt']);
  await panelItem('样例/树内粘贴.txt').waitFor();
  assert.equal(await readFile(path.join(fixed, '样例', '树内粘贴.txt'), 'utf8'), 'pasted 树内粘贴.txt');
  console.log('PASS Explorer file pastes, real disk drops into both roots, empty subfolders, no path-text reads or overwrite');
  const exported = await page.evaluate(async privateData => {
    const { buildCanvasHtml } = await import('/src/lib/canvas-html.ts');
    const { nodes, edges } = window.__store.getState();
    const html = await buildCanvasHtml('Folder export', nodes, edges);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return {
      cards: doc.querySelectorAll('[data-folder-node]').length,
      live: doc.querySelectorAll('[data-folder-window], [data-folder-explorer], [data-folder-path]').length,
      leaked: privateData.filter(value => html.includes(value)),
    };
  }, [path.basename(root), extraData.folderRootId, '画布笔记.txt', '成果.txt', '资料清单.md', '窗口记录.txt']);
  assert.deepEqual(exported, { cards: 2, live: 0, leaked: [] });
  console.log('PASS HTML export preserves the cards without directory contents, local paths or folder grants');
  await files.getByRole('button', { name: '关闭', exact: true }).click();
  await pasteFiles(linked.getByRole('listbox'), ['节点粘贴.txt']);
  await item('参考/附录/节点粘贴.txt').waitFor();
  assert.equal(await read('参考/附录/节点粘贴.txt'), 'pasted 节点粘贴.txt');
  console.log('PASS a node opens its current subdirectory in the panel and receives changes from it');
  await up(linked).click();
  await item('参考/资料清单.md').waitFor();
  await up(linked).click();
  await item('成果.txt').waitFor();
  assert.ok(await up(linked).isDisabled());
  assert.deepEqual(await paths(linked), ['参考', '待整理', '成果.txt']);
  console.log('PASS explicit create and rename, nested navigation, copy, move and root boundary');

  const confirm = page.getByRole('alertdialog');
  await item('成果.txt').click();
  await press('Delete');
  await confirm.waitFor();
  assert.match(await confirm.innerText(), /成果\.txt/);
  assert.ok(await confirm.getByRole('button', { name: '删除', exact: true }).evaluate(button => button === document.activeElement));
  await press('Escape');
  await confirm.waitFor({ state: 'hidden' });
  assert.equal(await read('成果.txt'), 'from linked folder');
  const ids = () => page.evaluate(() => window.__store.getState().nodes.map(node => node.id).sort());
  assert.deepEqual(await ids(), [fixedId, extraId].sort());
  await assertNoCanvasSelection();

  await linked.locator('[data-folder-command="newFile"]').click();
  await edit.fill('清单.txt');
  await edit.press('Enter');
  await item('清单.txt').click();
  await item('成果.txt').click({ modifiers: ['Control'] });
  const selectedEntries = linked.locator('[data-folder-path][aria-selected="true"]');
  assert.equal(await selectedEntries.count(), 2);
  assert.ok(await linked.locator('[data-folder-command="rename"]').isDisabled());
  await assertNoCanvasSelection();
  await press('Control+c');
  await item('待整理').dblclick();
  await linked.getByText('此文件夹为空', { exact: true }).waitFor();
  await press('Control+v');
  await item('待整理/成果.txt').waitFor();
  await item('待整理/清单.txt').waitFor();
  assert.equal(await read('待整理/成果.txt'), 'from linked folder');
  assert.equal(await read('待整理/清单.txt'), '');
  await item('待整理/成果.txt').click();
  await item('待整理/清单.txt').click({ modifiers: ['Shift'] });
  assert.equal(await selectedEntries.count(), 2);
  await item('待整理/清单.txt').click();
  assert.equal(await selectedEntries.count(), 1);
  await press('Control+a');
  assert.equal(await selectedEntries.count(), 2);
  await assertNoCanvasSelection();
  await screenshot(card(extraId), 'selection-zh');
  await press('Delete');
  await confirm.waitFor();
  const message = await confirm.innerText();
  assert.match(message, /2\s*项/);
  assert.ok(message.includes('成果.txt') && message.includes('清单.txt'));
  await press('Escape');
  await confirm.waitFor({ state: 'detached' });
  assert.deepEqual((await readdir(path.join(extra, '待整理'))).sort(), ['成果.txt', '清单.txt']);
  await up(linked).click();
  await item('清单.txt').dragTo(item('参考'));
  await item('清单.txt').waitFor({ state: 'detached' });
  assert.equal(await read('参考/清单.txt'), '');
  assert.ok(!existsSync(path.join(extra, '清单.txt')));
  await assertNoCanvasSelection();
  assert.deepEqual(await ids(), [fixedId, extraId].sort());
  console.log('PASS Ctrl and Shift selection, multi-file copy, select-all, cancel deletion and drag to a subfolder');
  await page.evaluate(id => window.__store.getState().setSelectionGeometry([id], { height: 480 }), fixedId);
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushLocalSaves());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await framePair();
  await item('成果.txt').waitFor();
  await row(canvas, '画布笔记.txt').waitFor();
  assert.deepEqual(await ids(), [fixedId, extraId].sort());
  const restoredHeights = await page.evaluate(ids => ids.map(id =>
    window.__store.getState().nodes.find(node => node.id === id).height.toFixed(2)), [fixedId, extraId]);
  assert.deepEqual(restoredHeights, ['480.00', '494.43'], 'Reload keeps both the manually set height and the default height');
  console.log('PASS Delete targets the file, Escape preserves it, and reloading restores both bindings');

  await card(extraId).locator('[data-node-header-delete]').click();
  await confirm.waitFor();
  assert.match(await confirm.innerText(), /磁盘上的文件/);
  await confirm.getByRole('button', { name: '删除', exact: true }).click();
  await card(extraId).waitFor({ state: 'detached' });
  assert.equal(await read('成果.txt'), 'from linked folder');
  await press('Control+z');
  await item('成果.txt').waitFor();
  assert.equal((await dataFor(extraId)).folderRootId, extraData.folderRootId);
  console.log('PASS deleting and undoing a folder node preserves its files and grant');

  await page.evaluate(async id => {
    const graph = window.__store.getState();
    const node = graph.nodes.find(node => node.id === id);
    graph.setSelectionGeometry([id], { width: 360, height: 460, lockAspectRatio: false });
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    const zoom = .85;
    await window.__rf.setViewport({ x: 300 - node.position.x * zoom, y: 160 - node.position.y * zoom, zoom });
  }, extraId);
  await waitForInitialCamera(page);
  assert.ok((await linked.boundingBox()).width <= 310);
  await screenshot(card(extraId), 'narrow-dark-en');
  await assertControlLayout(linked, 'Narrow English folder commands at 85% zoom', actions);
  const fileCommand = args => page.evaluate(args => window.fileTools.execute('canvas_files', args), args);
  await page.evaluate(async ({ extra, id }) => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { nodeNumber } = window.__store.getState().nodes.find(n => n.id === id).data;
    window.fileTools = createCanvasNodeTools(window.__projects.getState().activeId, id, '', [], undefined, undefined,
      { nodeNumber, files: { note: '', targets: [] }, directories: [extra] });
  }, { extra, id: fixedId });
  const roots = (await fileCommand({ action: 'roots' })).entries;
  assert.deepEqual(roots.map(r => r.root), ['canvas', 'r1']);
  const list = path => fileCommand({ action: 'list', root: 'r1', path });
  assert.ok((await list('')).entries.includes('成果.txt'));
  assert.ok((await list('待整理')).entries.includes('清单.txt'));
  const many = Array.from({ length: 28 }, (_, i) => 'item-' + i + '.txt').sort();
  await mkdir(path.join(extra, 'pages'));
  await Promise.all(many.map(name => writeFile(path.join(extra, 'pages', name), 'not in the result')));
  const firstPage = await list('pages');
  assert.equal(firstPage.next, 24);
  const lastPage = await fileCommand({ action: 'list', root: 'r1', path: 'pages', offset: firstPage.next });
  assert.deepEqual([...firstPage.entries, ...lastPage.entries], many);
  assert.equal(lastPage.next, undefined);
  await assert.rejects(fileCommand({ action: 'list', offset: -1 }));
  for (const invalid of ['..', '../', '.thoughtdag', '待整理/../..', outside]) await assert.rejects(list(invalid));
  await assert.rejects(fileCommand({ action: 'list', root: extra }));
  await showFiles();
  await files.locator('[data-manage-folders]').click();
  await added.locator('[data-agent-cwd-remove]').click();
  await confirm.getByRole('button', { name: /Remove|移除/ }).click();
  await added.waitFor({ state: 'detached' });
  await press('Escape');
  await settings.waitFor({ state: 'hidden' });
  await item('成果.txt').waitFor({ state: 'hidden' });
  await card(extraId).waitFor();
  assert.equal(await card(extraId).locator('[data-folder-path]').count(), 0);
  assert.equal(await newFolder.and(page.locator(':enabled')).count(), 0);
  const denied = await page.evaluate(async rootId => {
    const { canvasFiles } = await import('/src/lib/managed-document-file.ts');
    const canvasId = window.__projects.getState().activeId;
    try { await canvasFiles(canvasId, { op: 'treeBrowse', rootId, path: '' }); }
    catch (error) { return error.message; }
  }, extraData.folderRootId);
  assert.match(denied, /does not have access|没有该目录的访问权限/);
  await assert.rejects(list(''));
  assert.deepEqual((await fileCommand({ action: 'roots' })).entries.map(r => r.root), ['canvas']);
  assert.equal(await read('成果.txt'), 'from linked folder');
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
  assert.equal(await readFile(path.join(fixed, '画布笔记.txt'), 'utf8'), 'from canvas');
  assert.deepEqual(errors, []);
  console.log('PASS narrow dark layout and immediate access revocation without deleting files');

  // Pick the same disk file twice and a different file with the same name once.
  const filename = '同名附件.txt';
  const source = path.join(root, filename);
  await writeFile(source, 'shared');
  const owners = [];
  const inputs = [source, source, { name: filename, mimeType: 'text/plain', buffer: Buffer.from('different') }];
  for (const input of inputs) {
    const id = await page.evaluate(async index => {
      const { createQuestionDraft } = await import('/src/lib/question-draft.ts');
      const position = window.__rf.screenToFlowPosition({ x: 150 + index * 650, y: 605 });
      return createQuestionDraft({ position });
    }, owners.length);
    assert.ok(id);
    await card(id).locator('.question-attach-button + input[type=file]').setInputFiles(input);
    await card(id).locator('[data-question-attachment]').getByText(filename, { exact: true }).waitFor();
    owners.push(id);
  }
  async function attachments() {
    await page.waitForFunction(ids => ids.every(id => {
      const file = window.__store.getState().nodes.find(n => n.id === id)?.data.attachments?.[0];
      return file?.treePath && file.nodeFileRevision;
    }), owners);
    return page.evaluate(ids => ids.map(id => {
      const { nodeNumber, attachments } = window.__store.getState().nodes.find(n => n.id === id).data;
      const [{ treePath, name, content }] = attachments;
      return { nodeNumber, treePath, name, content };
    }), owners);
  }
  const saved = await attachments();
  assert.equal(new Set(saved.map(file => file.nodeNumber)).size, owners.length);
  for (const { nodeNumber, name, treePath, content } of saved) {
    assert.ok(Number.isInteger(nodeNumber) && nodeNumber > 0);
    assert.equal(name, filename);
    assert.equal(treePath, 'Attachments/#' + nodeNumber + '/' + filename);
    assert.equal(await readFile(path.join(fixed, treePath), 'utf8'), content);
    assert.deepEqual(await readdir(path.dirname(path.join(fixed, treePath))), [filename]);
  }
  assert.deepEqual(saved.map(file => file.content), ['shared', 'shared', 'different']);
  const edited = 'edited on disk';
  await writeFile(path.join(fixed, saved[0].treePath), edited);
  await page.waitForFunction(({ id, edited }) =>
    window.__store.getState().nodes.find(n => n.id === id)?.data.attachments?.[0]?.content === edited,
  { id: owners[0], edited });
  const expected = [{ ...saved[0], content: edited }, ...saved.slice(1)];
  assert.deepEqual(await attachments(), expected);
  await page.evaluate(async () => (await import('/src/lib/persistence.ts')).flushLocalSaves());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  assert.deepEqual(await attachments(), expected);
  for (const file of expected) assert.equal(await readFile(path.join(fixed, file.treePath), 'utf8'), file.content);
  assert.equal(await readFile(source, 'utf8'), 'shared');
  assert.ok(!(await readdir(fixed)).some(name => name.startsWith('同名附件')));
  assert.deepEqual(errors, []);
  console.log('PASS same-name uploads keep independent per-node paths, contents and edits after reload');

  // Write sample bytes between prepare and publish without a model or shell.
  const scope = await page.evaluate(async () => {
    const { ensureCanvasWorkspace } = await import('/src/lib/canvas-workspace.ts');
    const { diskStorageNamespace } = await import('/src/lib/disk-storage.ts');
    const canvasId = window.__projects.getState().activeId;
    return { canvasId, namespace: diskStorageNamespace(), cwd: await ensureCanvasWorkspace(canvasId, 'agent') };
  });
  const run = await prepareManagedRun(path.join(process.env.THOUGHTDAG_HOME, 'workspaces'), {
    cwd: scope.cwd, additionalDirectories: [], canvasFiles: true, canvasFileScope: { canvasId: scope.canvasId,
      namespace: scope.namespace, nodeNumber: expected[0].nodeNumber },
  });
  const base = 'AI/#' + expected[0].nodeNumber;
  const report = base + '/Deliverables/报告.md';
  assert.ok(run.workspaceInstructions.includes('canvas_files') && !run.workspaceInstructions.includes('AI/'));
  const note = await page.evaluate(async ({ owner, scope, nodeNumber }) => {
    const { createCanvasNodeTools } = await import('/src/lib/agents/canvas-node-tools.ts');
    const { agentFileContext } = await import('/src/lib/agents/node-file-context.ts');
    const files = await agentFileContext(owner, '', new Set(), true, scope.cwd, scope.canvasId);
    window.fileAbort = new AbortController();
    window.fileTools = createCanvasNodeTools(scope.canvasId, owner, '', [], window.fileAbort.signal, undefined,
      { nodeNumber, files, directories: [] });
    return files.note;
  }, { owner: owners[0], scope, nodeNumber: expected[0].nodeNumber });
  assert.ok(note.includes(filename) && !note.includes('Attachments/') && !note.includes('previewPath'));
  const resolved = await fileCommand({ action: 'resolve', nodeNumber: expected[0].nodeNumber });
  assert.equal(resolved.path, '../../Attachments/#' + expected[0].nodeNumber + '/' + filename);
  await assert.rejects(fileCommand({ action: 'resolve', nodeNumber: expected[1].nodeNumber }));
  await assert.rejects(fileCommand({ action: 'resolve', nodeNumber: expected[0].nodeNumber, index: 2 }));
  await assert.rejects(fileCommand({ action: 'publish', name: '报告.md' }));
  for (const [type, bucket, name] of [['deliverable', 'Deliverables', '报告.md'], ['draft', 'Drafts', '提纲.md'], ['script', 'Scripts', '整理.py']]) {
    const args = { action: 'prepare', type, name };
    const prepared = await fileCommand(args);
    assert.equal(prepared.path, '../../' + base + '/' + bucket + '/' + name);
    await writeFile(path.resolve(run.cwd, prepared.path), 'sample', { flag: 'wx' });
    await assert.rejects(fileCommand(args));
    await assert.rejects(fileCommand({ ...args, nodeNumber: expected[1].nodeNumber }));
  }
  for (const invalid of [{ name: '../Drafts/提纲.md' }, { name: '整理.py' }, { name: '报告.md', root: 'r1' }]) {
    await assert.rejects(fileCommand({ action: 'publish', ...invalid }));
  }
  const publish = () => fileCommand({ action: 'publish', name: '报告.md' });
  const [placed, repeated] = await Promise.all([publish(), publish()]);
  assert.ok(placed.nodeNumber > 0);
  assert.deepEqual(placed, repeated);
  assert.deepEqual(await publish(), placed);
  assert.deepEqual(await page.evaluate(path => window.__store.getState().nodes
    .filter(node => node.data.attachments?.some(a => a.treePath === path)).map(n => n.data.nodeNumber), report), [placed.nodeNumber]);
  await page.evaluate(() => window.fileAbort.abort());
  await assert.rejects(fileCommand({ action: 'roots' }));
  // Exercise the real renderer dispatch across all live runtimes. No model
  // requests leave this isolated browser and each reply uses the disk host.
  const turns = await page.evaluate(async ({ owner, unrelated }) => {
    const { agentCallStream, LIVE_RUNTIMES } = await import('/src/lib/agents/agent-runtime.ts');
    const bridge = window.desktopAgents;
    let emit;
    bridge.capabilities = { copilot: true };
    bridge.onEvent = fn => { emit = fn; };
    const ids = { pi: 'pi/test/local', 'claude-code': 'claude/claude-code/test', codex: 'codex/codex/test',
      copilot: 'copilot/copilot_1_00000000-0000-0000-0000-000000000000/test' };
    const result = [];
    for (const runtime of LIVE_RUNTIMES) {
      const runId = crypto.randomUUID();
      const turn = { runtime, replies: {} };
      bridge.run = async req => {
        turn.enabled = req.canvasFiles === true;
        turn.canvasTools = req.canvasTools === true;
        turn.noPaths = !JSON.stringify([req.prompt, req.codexHistory]).includes('Attachments/');
        const command = (id, tool, args) => emit({ runId, event: { type: 'canvas_tool_call', id, tool, arguments: args } });
        command('input', 'canvas_files', { action: 'resolve', nodeNumber: req.canvasFileScope.nodeNumber });
        command('nodes', 'canvas_list_nodes', {});
        // A scoped list of nodes never grants access to their attachments.
        command('unrelated', 'canvas_files', { action: 'resolve', nodeNumber: unrelated });
        return runId;
      };
      bridge.answer = async (id, request, reply) => {
        if (id !== runId) throw new Error('Wrong run');
        turn.replies[request] = reply.success;
        if (Object.keys(turn.replies).length === 3) emit({ runId, event: { type: 'run_end', how: 'end', text: 'ok' } });
        return true;
      };
      await agentCallStream([{ role: 'user', content: 'test' }], () => {}, undefined, undefined, undefined,
        ids[runtime], undefined, owner);
      result.push(turn);
    }
    return result;
  }, { owner: owners[0], unrelated: expected[1].nodeNumber });
  assert.equal(turns.length, 4);
  for (const turn of turns) assert.deepEqual(turn, { runtime: turn.runtime, enabled: true, canvasTools: true,
    noPaths: true, replies: { input: true, nodes: true, unrelated: false } });
  console.log('PASS four agent dispatch paths can list nodes and resolve their input but cannot resolve unrelated attachments');
  await page.evaluate(async () => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
  });
  await showFiles();
  await files.locator('[data-folder-root="canvas"]').waitFor();
  await panelItem('Attachments').waitFor();
  await panelItem('AI').waitFor();
  await screenshot(files, 'workspace-zh');
  await panelItem('Attachments').dblclick();
  for (const owner of expected) await panelItem('Attachments/#' + owner.nodeNumber).waitFor();
  await screenshot(files, 'attachments-zh');
  await up(panelList).click();
  await panelItem('AI').dblclick();
  await panelItem(base).dblclick();
  await panelItem(base + '/Scripts').waitFor();
  await files.locator('[data-tree-path="' + base + '"][aria-selected="true"]').waitFor();
  await screenshot(files, 'agent-zh');
  await panelItem(base + '/Deliverables').dblclick();
  await panelItem(report).waitFor();
  assert.equal(await readFile(path.join(fixed, report), 'utf8'), 'sample');
  assert.deepEqual((await readdir(path.join(fixed, 'Attachments'))).sort(), expected.map(e => '#' + e.nodeNumber).sort());
  console.log('PASS AI workspace, visible output directories and original deliverable binding without a duplicate upload');

  await panelItem(report).click();
  await files.locator('.canvas-files-links button').first().waitFor();
  assert.equal(await files.locator('[data-tree-path="' + report + '"]').getAttribute('aria-selected'), 'true');
  await files.locator('.canvas-files-links button').first().click();
  await page.waitForFunction(number => {
    const id = window.__store.getState().nodes.find(n => n.data.nodeNumber === number)?.id;
    const node = document.querySelector('.react-flow__node[data-id="' + id + '"]')?.getBoundingClientRect();
    const panel = document.querySelector('[data-canvas-files-panel]')?.getBoundingClientRect();
    return node && panel && node.left >= panel.right && node.right <= innerWidth;
  }, placed.nodeNumber);
  await screenshot(page, 'located-zh');
  await files.getByRole('button', { name: '收起目录树' }).click();
  assert.equal(await files.getByRole('tree').count(), 0);
  assert.equal(await collapse.count(), 0);
  assert.ok(await panelItem(report).isVisible());
  await files.getByRole('button', { name: '显示目录树' }).click();
  await files.locator('[data-tree-path="画布笔记.txt"]').click();
  await panelList.locator('[data-folder-path="画布笔记.txt"][aria-selected="true"]').waitFor();
  await mkdir(path.join(fixed, '收集'));
  await writeFile(path.join(fixed, '补充.txt'), 'notes');
  await panelList.getByRole('button', { name: '刷新目录' }).click();
  await panelItem('画布笔记.txt').click();
  await panelItem('补充.txt').click({ modifiers: ['Control'] });
  await press('Control+c');
  await files.locator('[data-tree-path="收集"]').click({ button: 'right' });
  await menu.locator('[data-command="paste"]').click();
  await panelItem('收集/补充.txt').waitFor();
  assert.equal(await readFile(path.join(fixed, '收集', '画布笔记.txt'), 'utf8'), 'from canvas');
  assert.equal(await readFile(path.join(fixed, '收集', '补充.txt'), 'utf8'), 'notes');
  await files.locator('[data-tree-path="收集/补充.txt"]').click();
  await press('Control+x');
  await panelList.locator('[data-folder-path="收集/补充.txt"][data-cut]').waitFor();
  await press('Escape');
  assert.equal(await files.locator('[data-cut]').count(), 0);
  assert.ok(await files.isVisible());
  await collapse.click();
  await treeItem('收集').waitFor({ state: 'hidden' });
  assert.equal(await panelItem('收集/补充.txt').getAttribute('aria-selected'), 'true');
  await files.locator('.canvas-files-selection').getByText('收集/补充.txt', { exact: true }).waitFor();
  await expand.click();
  await treeItem('收集/补充.txt').waitFor();
  assert.equal(await treeItem('收集/补充.txt').getAttribute('aria-selected'), 'true');
  console.log('PASS two-way selection, linked-node actions, hide and restore tree, and cross-pane copy and cut cancellation');
  await page.setViewportSize({ width: 400, height: 720 });
  await page.evaluate(async () => {
    (await import('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await import('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await panelList.getByRole('button', { name: 'Back', exact: true }).waitFor();
  const narrow = await files.boundingBox();
  assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 400 && narrow.y + narrow.height <= 720);
  assert.ok(await files.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await checkTreeSelection(treeItem('收集/补充.txt'));
  await screenshot(files, 'narrow-panel-en');
  await checkHeading('Narrow English heading');
  await files.evaluate(el => { el.style.width = '320px'; });
  await checkHeading('Compact file commands keep their full hit areas');
  await manageFolders.hover();
  await hint.filter({ hasText: 'Manage folders' }).waitFor();
  await page.mouse.move(1, 1);
  await hint.waitFor({ state: 'hidden' });
  await heading.getByRole('button', { name: 'Save canvas JSON copy' }).focus();
  await press('Tab');
  await hint.filter({ hasText: 'Manage folders' }).waitFor();
  await files.evaluate(el => { el.style.removeProperty('width'); });
  await files.getByRole('tree').first().focus();
  await checkControls();
  await slider.hover();
  await hint.filter({ hasText: 'Show through level' }).waitFor();
  await screenshot(files, 'narrow-depth-en');
  await page.mouse.move(1, 1);
  await panelList.locator('[data-folder-up]').click();
  await panelItem('画布笔记.txt').waitFor();
  console.log('PASS narrow English dark panel stays in the viewport and supports navigation');
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('td-folder-node-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
