// Regression coverage for the available canvas width, rather than viewport breakpoints.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertSettingsModal, openModelConnection } from './fixtures/canvas-model-picker.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1716, height: 1000 }, locale: 'zh-CN' });
page.setDefaultTimeout(10000);
const output = 'local-tests/toolbar-responsive';
const uiScale = 0.75;
const inset = 16 * uiScale;
await mkdir(output, { recursive: true });
const errors = [], writes = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/__thoughtdag_*', route => route.fulfill({ status: 404 }));
await page.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
});
const item = name => page.locator(`[data-${name}]`);
// Measure adjacent hit areas so invisible wrappers and group boundaries count too.
const toolbarRows = () => page.locator('[data-canvas-header] .canvas-toolbar-main').evaluateAll(bars =>
  bars.map(bar => [...bar.querySelectorAll('.canvas-toolbar-button, [data-model-picker-trigger]')]
    .filter(button => !button.closest('.canvas-tool-panel') && button.getClientRects().length)
    .map(button => {
      const { x, right, height } = button.getBoundingClientRect();
      return { x, right, height };
    })));
const checkSpacing = async (width, density) => {
  const rows = await toolbarRows();
  const gap = density === 'minimal' && width < 368 * uiScale ? 2 : 4;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(row.length >= 3);
    for (const [i, box] of row.entries()) {
      assert.ok(Math.abs(box.height - 32 * uiScale) < 0.5);
      if (i) assert.ok(Math.abs(box.x - row[i - 1].right - gap * uiScale) < 0.5,
        `${width}/${density} expected ${gap}px between controls ${i} and ${i + 1}: ${JSON.stringify(row)}`);
    }
  }
};
const geometry = () => page.evaluate(() => {
  const rect = selector => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, height: r.height, width: r.width };
  };
  return { header: rect('[data-canvas-header]'), left: rect('[data-project-switcher]'), right: rect('[data-top-toolbar]'),
    density: document.querySelector('[data-canvas-header]').dataset.toolbarDensity,
    overflow: document.documentElement.scrollWidth > innerWidth };
});
const fits = async label => {
  const g = await geometry();
  const detail = `${label}: ${JSON.stringify(g)}`;
  assert.ok(Math.abs(g.left.y - g.right.y) < 1, detail);
  assert.ok(Math.abs(g.left.height - g.right.height) < 1, detail);
  assert.ok(g.left.right + 7 <= g.right.x, detail);
  assert.ok(g.right.right <= g.header.right + 1, detail);
  assert.equal(g.overflow, false, detail);
  return g;
};
const openDetail = async () => {
  if (await item('canvas-detail-trigger').isVisible()) await item('canvas-detail-trigger').click();
  else { await item('toolbar-more').click(); await item('menu-detail').click(); }
  await item('canvas-detail-panel').waitFor();
};
const rightDock = async name => {
  const panel = await item(name).boundingBox();
  const { header, right } = await geometry();
  assert.ok(Math.abs(panel.x + panel.width - right.right) <= 1, `${name} aligns with right toolbar`);
  assert.ok(Math.abs(panel.y - header.bottom - inset) <= 1, `${name} opens below toolbar`);
  assert.ok(panel.x >= inset && panel.x + panel.width <= page.viewportSize().width - inset + 1, `${name} fits the viewport`);
};
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5193');
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(async () => {
    // Vite may append HMR timestamps; reuse the module that owns the mounted stores.
    window.__importLive = path => import([...performance.getEntriesByType('resource')].reverse()
      .find(entry => new URL(entry.name).pathname === path)?.name ?? path);
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    const nodes = ['a', 'b'].map((id, i) => ({ id, type: 'thought', width: 380, height: 280,
      position: { x: 100 + i * 430, y: 200 }, data: {
        displayName: `节点 ${id}`, question: `研究问题 ${id}`, response: `回答 ${id}`,
        responses: [`回答 ${id}`], responseIndex: 0, isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 10, highlights: [], attachments: [],
      } }));
    nodes.push({ id: 'frame', type: 'frame', position: { x: 80, y: 600 }, width: 600, height: 200,
      data: { stepKind: 'frame', question: '研究区域', response: '', responses: [] } });
    const edges = [{ id: 'ab', source: 'a', target: 'b', type: 'thought', data: {} }];
    window.__store.setState({ nodes, edges, selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges }], historyIndex: 0 });
    // Persist the fixture name in the catalog so focus and deferred index
    // updates cannot resize the toolbar mid-measurement.
    const { useProjects, renameProject } = await window.__importLive('/src/store/projects.ts');
    await renameProject(useProjects.getState().activeId, 'Long research canvas / 很长的研究项目名称，用于验证省略显示');
  });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-layout-quick], [data-canvas-layout-entry]').count(), 0);
  assert.equal(await item('top-toolbar').locator('[data-layout-entry]').count(), 1);
  await item('canvas-header').screenshot({ path: `${output}/toolbar-wide.png` });
  assert.match(await page.locator('.canvas-project-button').getAttribute('data-tooltip'), /Long research canvas/);
  const beforeDiagnostics = await toolbarRows();
  await item('toolbar-more').click();
  await item('menu-diagnose').click();
  await item('diagnostics-panel').waitFor();
  assert.match(await page.locator('.canvas-project-button').getAttribute('data-tooltip'), /Long research canvas/);
  assert.deepEqual(await toolbarRows(), beforeDiagnostics, 'diagnostics must not occupy a toolbar slot');
  await page.keyboard.press('Escape');
  await item('diagnostics-panel').waitFor({ state: 'hidden' });
  const densities = new Set();
  for (const lang of ['zh', 'en']) {
    await page.evaluate(async lang => (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang), lang);
    const searchName = lang === 'zh' ? '搜索画布' : 'Search this canvas';
    const apple = await page.evaluate(() => /^(Mac|iPhone|iPad|iPod)/i.test(navigator.platform));
    const searchKeys = apple ? '⌘F' : 'Ctrl+F';
    assert.equal(await item('search-entry').getAttribute('aria-label'), searchName);
    assert.equal(await item('search-entry').getAttribute('aria-keyshortcuts'), apple ? 'Meta+F' : 'Control+F');
    assert.equal(await item('search-entry').getAttribute('data-tooltip'), lang === 'zh' ? `${searchName}（${searchKeys}）` : `${searchName} (${searchKeys})`);
    for (const panelWidth of [0, 520, 900]) {
      await page.evaluate(width => {
        window.__ui.setState({ panelOpen: width > 0, panelNodeId: width ? 'a' : null, panelWidth: width || 520 });
      }, panelWidth);
      for (const width of [1760, 1440, 1200, 1024, 960, 959, 760, 520, 390, 320, 240]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.waitForTimeout(280);
        const g = await fits(`${lang}, viewport ${width}, reader ${panelWidth}`);
        await checkSpacing(width, g.density);
        assert.equal(await item('settings-entry').isVisible(), true);
        densities.add(g.density);
        if (lang === 'zh' && panelWidth === 0 && [1760, 390].includes(width)) {
          await item('toolbar-more').click();
          assert.equal(await item('menu-quick-layout').count(), 0);
          assert.equal(await item('layout-entry').isVisible(), true);
          assert.equal(await item('toolbar-more-panel').locator('[data-layout-entry]').count(), 0);
          await rightDock('toolbar-more-panel');
          await page.screenshot({ path: `${output}/menu-${width}.png` });
          await page.keyboard.press('Escape');
        }
        if (lang === 'zh' && panelWidth === 520 && [1440, 1024, 390].includes(width)) {
          await page.screenshot({ path: `${output}/reader-${width}.png` });
        }
      }
    }
  }
  assert.deepEqual([...densities].sort(), ['compact', 'full', 'minimal', 'overflow']);
  console.log('PASS 66 width/language/reader combinations preserve both toolbar rows, control heights and gaps');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.__ui.setState({ panelOpen: true, panelNodeId: 'a', panelWidth: 520 }));
  await page.waitForTimeout(300);
  const before = await geometry();
  const reader = await item('focus-panel').boundingBox();
  await page.mouse.move(reader.x + 2, reader.y + 200);
  await page.mouse.down();
  await page.mouse.move(500, reader.y + 200, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.ok((await geometry()).header.width < before.header.width - 100);
  await fits('dragged reader');
  console.log('PASS dragging the reader changes density without wrapping');

  await page.evaluate(() => window.__store.getState().setSelectedNodeId('a'));
  await item('node-format-panel').waitFor();
  const row = await geometry();
  await item('search-entry').click();
  await item('search-input').fill('研究');
  await page.waitForTimeout(200);
  const search = await item('canvas-search').boundingBox();
  assert.equal(await page.locator('.canvas-tool-panel:visible').count(), 1);
  assert.equal(await item('node-format-panel').count(), 0);
  assert.ok(search.y >= row.header.bottom + 8);
  await rightDock('canvas-search');
  assert.deepEqual((await geometry()).header, row.header);
  await page.keyboard.press('Escape');
  await item('canvas-search').waitFor({ state: 'hidden' });
  assert.equal(await item('node-format-panel').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds), ['a']);
  assert.equal(await item('focus-panel').isVisible(), true);
  console.log('PASS search opens independently and Escape preserves the reader');

  await item('settings-entry').click();
  const modal = await assertSettingsModal(page);
  const modalBox = await modal.boundingBox();
  const readerBox = await item('focus-panel').boundingBox();
  assert.ok(modalBox.x + modalBox.width > readerBox.x, 'Settings cover the reading panel');
  assert.ok(await modal.evaluate((el, reader) => {
    const box = el.getBoundingClientRect();
    const x = (Math.max(box.left, reader.x) + Math.min(box.right, reader.x + reader.width)) / 2;
    return el.contains(document.elementFromPoint(x, box.top + box.height / 2));
  }, readerBox), 'The reading panel stays behind Settings');
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'detached' });
  assert.equal(await item('focus-panel').isVisible(), true);

  await page.setViewportSize({ width: 390, height: 1000 });
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__store.getState().setSelectedNodeIds(['a', 'b']));
  assert.equal(await item('selection-target-control').count(), 0, 'node selection without a marquee does not expose object-type controls');
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds.sort()), ['a', 'b']);
  await item('toolbar-more').click();
  assert.deepEqual(await page.evaluate(() => window.__store.getState().selectedNodeIds.sort()), ['a', 'b']);
  await page.keyboard.press('Escape');
  await openDetail();
  await rightDock('canvas-detail-panel');
  await page.keyboard.press('Escape');
  assert.equal(await item('toolbar-more').evaluate(el => el === document.activeElement), true);
  await item('toolbar-more').click();
  await item('menu-frames').click();
  await item('frame-nav-panel').waitFor();
  await rightDock('frame-nav-panel');
  await page.keyboard.press('Escape');
  assert.equal(await item('toolbar-more').evaluate(el => el === document.activeElement), true);
  console.log('PASS ordinary selection keeps the toolbar unchanged; overflow tools restore keyboard focus');

  await page.setViewportSize({ width: 1760, height: 1000 });
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  await page.waitForTimeout(300);
  await openDetail();
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.waitForTimeout(300);
  assert.equal(await item('canvas-detail-panel').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await item('toolbar-more').evaluate(el => el === document.activeElement), true);
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    window.desktopAgents = { workspace: async () => 'E:/toolbar-test', capabilities: { nativePicker: false },
      canvasWorkspace: async id => `E:/toolbar-test/${id}/external`,
      models: async runtime => runtime === 'codex'
        ? { installed: true, models: [{ provider: 'test', id: 'model', name: 'A long agent model name' }], default: 'test/model' }
        : { installed: false, models: [], default: null } };
    const id = 'codex/test/model';
    (await window.__importLive('/src/lib/use-models.ts')).setModelsCache({ models: [{ id, name: 'A long agent model name', provider: '__agent__', vision: false }], default: id });
    window.__ui.setState({ selectedModel: id, panelOpen: true, panelNodeId: 'a', panelWidth: 900 });
    window.__ui.getState().setCondenseRun({ status: 'building', current: 1, total: 12 });
    window.__store.setState(state => ({ staleIds: ['a'], nodes: state.nodes.map(node => node.id === 'b'
      ? { ...node, data: { ...node.data, isLoading: true, pendingApprovals: [{ id: 'test', name: 'Review', askedAt: Date.now(), answered: false }] } } : node) }));
  });
  await page.waitForTimeout(400);
  assert.equal(await item('canvas-header').locator('[data-connection-entry]').count(), 0);
  assert.equal(await item('canvas-header').locator('[data-agent-cwd], [data-agent-permission-chip]').count(), 0);
  await page.setViewportSize({ width: 1760, height: 1000 });
  await page.evaluate(() => window.__ui.getState().setPanelOpen(false));
  await page.waitForTimeout(300);
  await openModelConnection(page, 'canvas');
  await item('agent-connection-settings').waitFor();
  await assertSettingsModal(page);
  await item('agent-cwd-path').waitFor();
  const canvasDirectory = await item('agent-cwd-path').evaluate(el => el.dataset.tooltip ?? el.textContent);
  assert.match(canvasDirectory, /^E:\/toolbar-test\/.+\/external$/);
  await page.screenshot({ path: `${output}/agent-directory-wide.png` });
  await item('agent-permission-chip').click();
  await item('agent-permission-menu').waitFor();
  assert.equal(await item('agent-connection-page').isVisible(), true);
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${output}/agent-permission-en-dark.png` });
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('light');
  });
  for (const width of [1760, 960, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(300);
    await fits(`agent controls and transient statuses at ${width}`);
  }
  const labels = await page.evaluate(async () => {
    const { t } = await window.__importLive('/src/i18n/index.ts');
    return { agent: t('connection.agent'), api: t('connection.api') };
  });
  await page.keyboard.press('Escape');
  await item('settings-panel').waitFor({ state: 'detached' });
  await item('toolbar-more').click();
  for (const name of Object.values(labels)) {
    assert.equal(await item('toolbar-more-panel').getByRole('button', { name, exact: true }).count(), 0);
  }
  await page.keyboard.press('Escape');
  await openModelConnection(page, 'canvas');
  await item('agent-cwd-add').click();
  await item('agent-cwd-input').waitFor();
  await assertSettingsModal(page);
  assert.equal(await item('agent-cwd-path').evaluate(el => el.dataset.tooltip ?? el.textContent), canvasDirectory);
  await page.screenshot({ path: `${output}/agent-directory-narrow.png` });
  await page.keyboard.press('Escape');
  assert.equal(await item('agent-cwd-add').evaluate(el => el === document.activeElement), true);
  assert.equal(await item('agent-connection-page').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await item('settings-entry').evaluate(el => el === document.activeElement), true);
  await openModelConnection(page, 'canvas');
  await item('agent-permission-chip').click();
  await item('agent-permission-menu').waitFor();
  await assertSettingsModal(page);
  await page.keyboard.press('Escape');
  assert.equal(await item('agent-permission-chip').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  assert.equal(await item('settings-entry').evaluate(el => el === document.activeElement), true);
  await openModelConnection(page, 'canvas');
  await item('agent-cwd-add').click();
  await item('agent-cwd-input').waitFor();
  assert.equal(await item('agent-cwd-path').evaluate(el => el.dataset.tooltip ?? el.textContent), canvasDirectory);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await openModelConnection(page, 'api');
  assert.equal(await page.locator('[data-connection-page="apis"]').isVisible(), true);
  await assertSettingsModal(page);
  assert.equal(await item('agent-connection-settings').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await item('settings-entry').evaluate(element => element === document.activeElement), true);
  console.log('PASS narrow layouts reach both connections from Settings and return focus to its toolbar button');
  const viewerHash = await page.evaluate(async () => {
    const { buildViewerLink } = await window.__importLive('/src/lib/viewer.ts');
    const { nodes, edges } = window.__store.getState();
    return new URL(await buildViewerLink(nodes, edges)).hash;
  });
  await page.goto(`${process.env.APP_URL ?? 'http://127.0.0.1:5193'}/?test-viewer=1${viewerHash}`);
  await item('viewer-badge').waitFor();
  await page.waitForTimeout(300);
  const viewer = await page.evaluate(() => {
    const header = document.querySelector('[data-canvas-header]').getBoundingClientRect();
    const toolbar = document.querySelector('[data-top-toolbar]').getBoundingClientRect();
    return { left: toolbar.left, right: toolbar.right, availableRight: header.right, height: toolbar.height };
  });
  assert.ok(viewer.left >= inset && viewer.right <= viewer.availableRight + 1 && Math.abs(viewer.height - 50 * uiScale) <= 1, JSON.stringify(viewer));
  console.log('PASS read-only toolbar also fits narrow windows');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log('PASS resizing preserves the open tool; no runtime errors or implicit API writes');
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
