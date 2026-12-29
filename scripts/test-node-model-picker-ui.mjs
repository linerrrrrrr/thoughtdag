// Exercise the node model menu in fixed-height cards without network writes.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { initNodePickerFixture, installNodeAgentCatalog } from './fixtures/node-picker.mjs';

assert.ok(process.env.APP_URL, 'Set APP_URL to an isolated Vite test instance.');
const appUrl = new URL(process.env.APP_URL);
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname) && appUrl.protocol === 'http:' && appUrl.port);
assert.notEqual(appUrl.port, '5174', 'Do not run the fixture on the working application.');
const storage = await fetch(new URL('/__thoughtdag_storage', appUrl), { headers: { 'x-thoughtdag-storage': '1' } });
if (storage.headers.get('content-type')?.includes('application/json')) {
  assert.notEqual((await storage.json()).service, 'thoughtdag-local-storage', 'Use an isolated server with THOUGHTDAG_DISK_STORAGE=0.');
}
const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH to an installed Chromium browser.');
const output = 'local-tests/node-model-picker';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const errors = [], writes = [];
const catalog = { default: 'api-test', models: [
  { id: 'api-test', name: 'API test model', provider: 'Test API', vision: false },
  ...Array.from({ length: 8 }, (_, i) => ({ id: `codex/codex/test-model-${i + 1}`, name: `Codex · test-model-${i + 1}`, provider: '__agent__', vision: false })),
] };
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.pathname.startsWith('/__thoughtdag_')) return route.fulfill({ status: 404 });
  if (url.pathname === '/api/models') return route.fulfill({ json: catalog });
  if (url.pathname.startsWith('/api/') || url.origin !== appUrl.origin) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(url.pathname);
    return route.abort('blockedbyclient');
  }
  return route.continue();
});
await context.addInitScript(initNodePickerFixture);
const id = 'node-model-picker-fixture';
const card = () => page.locator(`.react-flow__node[data-id="${id}"]`);
const picker = () => card().locator('[data-node-execution-picker]');
const trigger = () => picker().locator('[data-model-picker-trigger]');
const panel = () => page.locator('[data-model-picker-panel]');
const nodeData = () => page.evaluate(id => window.__store.getState().nodes.find(node => node.id === id).data, id);
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const setReadingView = (zoom, bodySize, bodyExponent) => page.evaluate(async settings => {
  const { useCanvasTypographyPreferences } = await window.__importLive('/src/lib/canvas-typography-preferences.ts');
  useCanvasTypographyPreferences.getState().setSettings({ bodySize: settings.bodySize, bodyExponent: settings.bodyExponent, summaryExponent: 0 });
  window.__rf.setViewport({ x: 150, y: 120, zoom: settings.zoom }, { duration: 0 });
}, { zoom, bodySize, bodyExponent });
const check = label => console.log(`PASS ${label}`);
const moveAnchorTo = async (anchor, heightFraction) => {
  await settle();
  await anchor.evaluate((button, fraction) => {
    const rect = button.getBoundingClientRect(), view = window.__rf.getViewport();
    const targetY = window.innerHeight * fraction;
    return window.__rf.setViewport({ ...view, y: view.y + targetY - rect.top - rect.height / 2 }, { duration: 0 });
  }, heightFraction);
  await settle();
};
const assertAnchored = async (anchor, expectedSide) => {
  await settle();
  const geometry = await anchor.evaluate(async button => {
    const menu = document.querySelector('[data-model-picker-panel]');
    // The camera, the node's responsive layout, and the portal update on successive paints.
    let previous = '', stable = 0;
    for (let frame = 0; frame < 60 && stable < 3; frame++) {
      await new Promise(requestAnimationFrame);
      const sample = [button, menu].flatMap(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y, width, height];
      }).join(',');
      stable = sample === previous ? stable + 1 : 0;
      previous = sample;
    }
    const item = menu.querySelector('.agent-options-model');
    const canvas = button.closest('.react-flow');
    const bounds = canvas?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
    const reader = canvas && document.querySelector('[data-focus-panel]')?.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return {
      a: rect.toJSON(), p: menu.getBoundingClientRect().toJSON(),
      top: Math.max(bounds.top, 0), bottom: Math.min(bounds.bottom, innerHeight),
      left: Math.max(bounds.left, 0), right: Math.min(bounds.right, reader?.left ?? innerWidth, innerWidth),
      // Measure each control in screen pixels per logical pixel, including all ancestor transforms.
      scale: rect.height / button.offsetHeight, itemScale: item.getBoundingClientRect().height / item.offsetHeight,
      centered: !!menu.querySelector('[data-agent-model-options]'), alignEnd: button.hasAttribute('data-model-picker-trigger'),
      canvasOwner: canvas?.contains(menu) ?? false, onCanvas: !!canvas,
    };
  });
  const { a, p, top, bottom, left, right, scale, itemScale, centered, alignEnd } = geometry;
  const diagnostic = JSON.stringify(geometry);
  assert.equal(geometry.canvasOwner, geometry.onCanvas, 'The canvas menu belongs to the canvas rendering layer.');
  assert.ok(Math.abs(itemScale - scale) < 0.04, `Menu controls and their opener share the same scale: ${diagnostic}`);
  const side = bottom - a.bottom >= a.top - top ? 'below' : 'above';
  if (expectedSide) assert.equal(side, expectedSide);
  const gap = side === 'below' ? p.top - a.bottom : a.top - p.bottom;
  assert.ok(Math.abs(gap - 6 * scale) < 1.5, `Menu opens ${side} its anchor: ${diagnostic}`);
  const inset = 8 * scale;
  assert.ok(p.left >= left + inset - 1.5 && p.top >= top + inset - 1.5
    && p.right <= right - inset + 1.5 && p.bottom <= bottom - inset + 1.5,
    `Menu must stay within the available surface: ${diagnostic}`);
  const preferred = centered ? a.left + (a.width - p.width) / 2 : alignEnd ? a.right - p.width : a.left;
  const expectedLeft = Math.max(left + inset, Math.min(preferred, right - inset - p.width));
  assert.ok(Math.abs(p.left - expectedLeft) < 1.5, `Menu aligns horizontally with its current anchor: ${diagnostic}`);
  return geometry;
};

try {
  await page.goto(appUrl.href, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__store?.persist.hasHydrated() && window.__rf && window.__ui);
  await page.evaluate(installNodeAgentCatalog, catalog.models);
  await page.evaluate(async ({ id, catalog }) => {
    const { setModelsCache, recheckAgents } = await window.__importLive('/src/lib/use-models.ts');
    setModelsCache(catalog);
    await recheckAgents();
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('zh');
    const ui = window.__ui.getState();
    ui.setSelectedModel('api-test'); ui.setTutorialOpen(false); ui.setReleaseNotesOpen(false); ui.setPanelOpen(false);
    window.__store.getState().setNodes([{ id, type: 'thought', width: 560, height: 300, position: { x: 0, y: 0 }, data: {
      executionKind: 'codex', question: '', response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: true, questionEditor: 'canvas', isEditingResponse: false, isLoading: false,
      tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
    } }]);
    window.__store.getState().setEdges([]);
    window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 });
  }, { id, catalog });
  await trigger().waitFor();
  const defaultPicker = page.locator('[data-project-switcher] [data-model-picker-trigger]');
  const iconShape = locator => locator.locator('svg').first().innerHTML();
  assert.equal(await iconShape(trigger()), await iconShape(defaultPicker), 'Local and default model selectors share the model icon.');
  await defaultPicker.click();
  for (const [kind, source] of [['api', 'Chat'], ['codex', 'Agent']]) {
    const option = picker().locator(`[data-node-execution-option="${kind}"]`);
    const sourceRow = panel().locator(`[data-default-mode="${source}"]`);
    assert.equal(await iconShape(option), await iconShape(sourceRow), `The compact ${kind} selector matches its catalog source.`);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 }));
  await card().locator('[data-canvas-question-editor]').fill('Unsent draft');
  await trigger().click();
  const last = panel().getByRole('button', { name: 'test-model-8', exact: true });
  const geometry = await page.evaluate(() => {
    const menu = document.querySelector('[data-model-picker-panel]');
    const item = [...menu.querySelectorAll('button')].find(button => button.textContent.trim() === 'test-model-8');
    const node = document.querySelector('[data-thought-resized]');
    const itemRect = item.getBoundingClientRect(), nodeRect = node.getBoundingClientRect(), menuRect = menu.getBoundingClientRect();
    return { x: itemRect.left + itemRect.width / 2, y: itemRect.top + itemRect.height / 2,
      itemBottom: itemRect.bottom, nodeBottom: nodeRect.bottom, menuBottom: menuRect.bottom };
  });
  assert.ok(geometry.itemBottom > geometry.nodeBottom, `Fixture must exercise the clipped area: ${JSON.stringify(geometry)}`);
  await page.screenshot({ path: `${output}/node-light-zh.png`, animations: 'disabled' });
  await page.mouse.click(geometry.x, geometry.y);
  assert.equal((await nodeData()).model, 'codex/codex/test-model-8');
  assert.equal((await nodeData()).isEditing, true, 'Clicking a menu item must stay inside the active question editor.');
  assert.equal(await card().locator('[data-canvas-question-editor]').inputValue(), 'Unsent draft');
  check('A fixed-height node exposes and selects the last model beyond its boundary.');

  await trigger().click();
  await page.keyboard.press('Escape');
  assert.equal(await panel().count(), 0);
  assert.equal((await nodeData()).isEditing, true);
  assert.equal(await card().locator('[data-canvas-question-editor]').inputValue(), 'Unsent draft');
  assert.equal(await trigger().evaluate(el => el === document.activeElement), true);
  check('Escape closes only the menu, restores its trigger and preserves the draft.');

  await page.mouse.click(1000, 800);
  assert.equal((await nodeData()).isEditing, false);
  await trigger().click();
  await panel().waitFor({ state: 'visible' });
  await settle();
  assert.equal(await trigger().getAttribute('aria-expanded'), 'true');
  assert.equal(await card().locator('[data-canvas-question-editor]').inputValue(), 'Unsent draft');
  await page.keyboard.press('Escape');
  check('A menu opened from an idle composer stays open without losing the draft.');

  await page.mouse.click(1000, 800);
  assert.equal((await nodeData()).isEditing, false);
  await trigger().click();
  const baseline = await assertAnchored(trigger());
  for (const [zoom, bodySize, bodyExponent] of [[0.5, 16, 1], [1.6, 16, 1], [0.5, 20, 0.5]]) {
    await setReadingView(zoom, bodySize, bodyExponent);
    const current = await assertAnchored(trigger());
    const expected = bodySize / 16 * Math.min(zoom, 1) ** bodyExponent;
    assert.ok(Math.abs(current.itemScale - expected) < 0.04, `Model rows use the node's configured reading curve at ${zoom}×.`);
    assert.ok(Math.abs(current.p.width - baseline.p.width * expected) < 2, 'The full panel follows the same scale as its rows.');
    assert.equal(await card().locator('[data-canvas-question-editor]').inputValue(), 'Unsent draft');
  }
  await page.evaluate(async () => (await window.__importLive('/src/lib/canvas-typography-preferences.ts')).useCanvasTypographyPreferences.getState().reset());
  check('The open node menu and draft survive zooming across the detail threshold and live changes to the reading curve.');
  await page.evaluate(() => window.__rf.setViewport({ x: 200, y: 210, zoom: 0.8 }, { duration: 0 }));
  await page.waitForFunction(() => {
    const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform);
    return Math.abs(matrix.a - 0.8) < 0.001 && Math.abs(matrix.e - 200) < 0.1 && Math.abs(matrix.f - 210) < 0.1;
  });
  await assertAnchored(trigger());
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate(async () => {
    (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark');
    (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang('en');
    const anchor = document.querySelector('[data-node-execution-picker] [data-model-picker-trigger]').getBoundingClientRect();
    const view = window.__rf.getViewport();
    window.__rf.setViewport({ ...view, x: view.x + 894 - anchor.right, y: view.y + 680 - anchor.bottom }, { duration: 0 });
  });
  await page.waitForFunction(() => {
    const anchor = document.querySelector('[data-node-execution-picker] [data-model-picker-trigger]').getBoundingClientRect();
    return Math.abs(anchor.right - 894) < 2 && Math.abs(anchor.bottom - 680) < 2;
  });
  const edge = await assertAnchored(trigger());
  assert.ok(edge.p.y + edge.p.height < edge.a.y, 'A menu near the bottom should open upwards.');
  await page.screenshot({ path: `${output}/node-edge-dark-en.png`, animations: 'disabled' });
  check('The menu follows a zoomed and moved node and flips at the viewport edge.');

  const longCatalog = { ...catalog, models: [catalog.models[0], ...Array.from({ length: 24 }, (_, i) => ({
    id: `codex/codex/test-model-${i + 1}`, name: `Codex · test-model-${i + 1}`, provider: '__agent__', vision: false,
    ...(i === 23 ? { efforts: ['low', 'high'], defaultEffort: 'low', supportsFast: true } : {}),
  }))] };
  await page.evaluate(installNodeAgentCatalog, longCatalog.models);
  await page.evaluate(async () => (await window.__importLive('/src/lib/use-models.ts')).recheckAgents());
  const list = panel().locator('[data-agent-model-list]');
  const lastLong = panel().getByRole('button', { name: 'test-model-24', exact: true });
  await lastLong.waitFor({ state: 'attached' });
  await assertAnchored(trigger(), 'above');
  assert.equal(await list.evaluate(el => el.scrollHeight > el.clientHeight), true);
  const menuBox = await list.boundingBox();
  const zoomBefore = await page.evaluate(() => window.__rf.getViewport().zoom);
  await page.mouse.move(menuBox.x + menuBox.width / 2, menuBox.y + menuBox.height / 2);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(150);
  assert.ok(await list.evaluate(el => el.scrollTop) > 0, 'Wheel should scroll the catalog.');
  assert.equal(await page.evaluate(() => window.__rf.getViewport().zoom), zoomBefore);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 }));
  for (const [fraction, side] of [[0.35, 'below'], [0.65, 'above']]) {
    for (const lane of ['api', 'codex']) {
      const opener = picker().locator(`[data-node-execution-option="${lane}"]`);
      await moveAnchorTo(opener, fraction);
      await opener.click();
      const source = panel().locator(`[data-draft-source-list="${lane}"] [data-draft-model-source]`);
      await source.waitFor();
      await assertAnchored(opener, side);
      await source.click();
      await panel().locator('[data-draft-model-list]').waitFor();
      assert.equal(await panel().locator('[data-agent-model-options]').count(), lane === 'codex' ? 1 : 0);
      await assertAnchored(trigger(), side);
      if (side === 'above') await page.keyboard.press('Escape');
      else await panel().locator('[data-draft-source-back]').click();
      await source.waitFor();
      await assertAnchored(opener, side);
      await page.keyboard.press('Escape');
      assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    }
  }
  await moveAnchorTo(trigger(), 0.5);
  await trigger().click();
  const centered = await trigger().boundingBox();
  assert.equal(centered.y + centered.height / 2, page.viewportSize().height / 2, 'The direct opener is exactly centered.');
  await assertAnchored(trigger(), 'below');
  await page.keyboard.press('Escape');
  check('API and Agent source lists, model lists and parameters stay on the side with more room through forward and back navigation.');
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 }));
  const agentSourceTrigger = picker().locator('[data-node-execution-option="codex"]');
  await agentSourceTrigger.click();
  await panel().locator('[data-draft-model-source]').click();
  const { p: nodeOptions } = await assertAnchored(trigger());
  await lastLong.scrollIntoViewIfNeeded();
  const previousEffort = await page.evaluate(() => window.__ui.getState().agentEffortDefaults);
  await lastLong.click();
  assert.equal((await nodeData()).model, 'codex/codex/test-model-24');
  assert.equal((await nodeData()).isEditing, false, 'Picking a model on an idle draft keeps its question editor idle.');
  await panel().getByRole('slider').press('End');
  await panel().locator('[data-agent-fast]').click();
  assert.deepEqual((await nodeData()).agentOptions, { effort: 'high', fast: true });
  assert.equal(await iconShape(trigger()), await iconShape(defaultPicker), 'Fast mode preserves the model icon.');
  assert.equal(await trigger().locator('.lucide-zap').isVisible(), true, 'Fast mode has its own indicator.');
  await settle();
  assert.equal((await panel().boundingBox()).x, nodeOptions.x, 'Editing model options keeps the panel fixed within the node.');
  await panel().getByRole('button', { name: 'High', exact: true }).dblclick();
  assert.equal(await panel().count(), 0, 'Confirming the current effort also closes a picker opened from the source list.');
  assert.equal(await agentSourceTrigger.evaluate(el => el === document.activeElement), true);
  assert.deepEqual((await nodeData()).agentOptions, { effort: 'high', fast: true });
  await trigger().click();
  await setReadingView(.35, 20, .5);
  const zoomedOptions = await assertAnchored(trigger());
  assert.ok(zoomedOptions.centered);
  await page.keyboard.press('Escape');
  assert.equal(await panel().count(), 0);
  await card().locator('[data-node-detail-level]:not([data-node-detail-level="full"])').waitFor();
  assert.equal(await card().evaluate(el => el.contains(document.activeElement)), true,
    'When the composer folds after Escape, focus returns to the same node.');
  await setReadingView(1, 16, 1);
  assert.deepEqual(await page.evaluate(() => window.__ui.getState().agentEffortDefaults), previousEffort);
  assert.equal(await card().locator('[data-canvas-question-editor]').inputValue(), 'Unsent draft');
  check('Long lists scroll independently and a node model selection preserves the default thinking effort.');

  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.evaluate(id => {
    window.__ui.getState().setPanelOpen(true, id);
    window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 });
  }, id);
  const reader = page.locator('[data-focus-panel]');
  await reader.waitFor();
  await trigger().click();
  await trigger().evaluate(button => {
    const view = window.__rf.getViewport(), rect = button.getBoundingClientRect();
    const edge = document.querySelector('[data-focus-panel]').getBoundingClientRect().left;
    window.__rf.setViewport({ ...view, x: view.x + edge - 20 - rect.right }, { duration: 0 });
  });
  const besideReader = await assertAnchored(trigger());
  assert.ok(Math.abs(besideReader.p.right - besideReader.right + 8 * besideReader.scale) < 1.5,
    'The node menu shifts at the reading panel edge.');
  await page.evaluate(() => {
    const view = window.__rf.getViewport();
    window.__rf.setViewport({ ...view, x: view.x + 800 }, { duration: 0 });
  });
  await panel().waitFor({ state: 'detached' });
  check('A node menu stays within the uncovered canvas beside the reader and dismisses when its anchor leaves.');
  await page.evaluate(id => {
    window.__store.setState(state => ({ nodes: state.nodes.map(node => node.id === id
      ? { ...node, data: { ...node.data, isEditing: true, questionEditor: 'panel' } } : node), selectedNodeId: id, selectedNodeIds: [id] }));
    window.__ui.getState().setPanelOpen(true, id);
    window.__rf.setViewport({ x: 100, y: 150, zoom: 1 }, { duration: 0 });
  }, id);
  const readerTrigger = reader.locator('[data-node-execution-picker] [data-model-picker-trigger]');
  await readerTrigger.click();
  assert.equal(await panel().getByRole('slider').getAttribute('aria-valuetext'), 'High');
  await panel().getByRole('button', { name: 'Low', exact: true }).dblclick();
  assert.equal(await panel().count(), 0);
  assert.equal(await readerTrigger.evaluate(el => el === document.activeElement), true);
  assert.deepEqual((await nodeData()).agentOptions, { effort: 'low', fast: true });
  await readerTrigger.click();
  const { p: readerOptions } = await assertAnchored(readerTrigger);
  await page.evaluate(() => window.__rf.setViewport({ x: -140, y: 75, zoom: 0.5 }, { duration: 0 }));
  const readerAtHalf = await assertAnchored(readerTrigger);
  assert.equal(readerAtHalf.p.width, readerOptions.width, 'The reader menu retains interface density while the canvas zooms.');
  assert.equal(await panel().getByRole('slider').getAttribute('aria-valuetext'), 'Low');
  assert.equal(await panel().getByRole('switch').getAttribute('aria-checked'), 'true');
  await panel().getByRole('button', { name: 'test-model-1', exact: true }).click();
  await settle();
  assert.equal((await panel().boundingBox()).x, readerOptions.x, 'Changing the model keeps the reader panel in place.');
  assert.equal((await nodeData()).agentOptions, undefined);
  assert.equal(await panel().locator('[data-agent-fast]').count(), 0);
  assert.equal((await nodeData()).model, 'codex/codex/test-model-1');
  assert.equal(await reader.locator('[data-conversation-question] textarea').inputValue(), 'Unsent draft');
  await page.mouse.click(750, 850);
  assert.equal(await panel().count(), 0);
  assert.equal(await reader.locator('[data-conversation-question] textarea').inputValue(), 'Unsent draft');
  await readerTrigger.click();
  await panel().waitFor({ state: 'visible' });
  await settle();
  assert.equal(await readerTrigger.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  check('The reader menu selects a model and outside dismissal preserves the shared draft.');

  const piModels = [
    { id: 'pi/second/shared', name: 'Shared' },
    { id: 'pi/first/shared', name: 'Shared', sourceDefault: true },
    { id: 'pi/second/later', name: 'Model (second) Edition' },
  ];
  const refreshPi = async models => {
    await page.evaluate(installNodeAgentCatalog, models);
    await page.evaluate(async () => (await window.__importLive('/src/lib/use-models.ts')).recheckAgents());
  };
  await refreshPi(piModels);
  assert.deepEqual(await page.evaluate(async () => (await window.__importLive('/src/lib/use-models.ts'))
    .getCachedModels().models.filter(model => model.sourceDefault && model.id.startsWith('pi/')).map(model => model.id)),
    ['pi/first/shared']);
  await defaultPicker.click();
  await panel().locator('[data-mode-edit="Agent"]').click();
  const settings = page.locator('[data-settings-panel]');
  await settings.locator('[data-field="agent-tool"]').click();
  await settings.locator('[data-tool="pi"]').click();
  await settings.locator('[data-field="agent-source"]').click();
  assert.deepEqual(await settings.locator('[data-connection-option]').evaluateAll(rows => rows.map(row => row.dataset.connectionOption)),
    ['local:pi:second','local:pi:first']);
  await settings.locator('[data-connection-option="local:pi:first"]').click();
  await settings.locator('[data-default-model-settings] .connection-mode button').last().click();
  await settings.locator('[data-default-save]').click();
  assert.equal(await page.evaluate(() => window.__ui.getState().selectedModel), 'pi/first/shared');
  await page.keyboard.press('Escape');
  assert.match(await defaultPicker.innerText(), /Agent.*shared/i);
  assert.doesNotMatch(await defaultPicker.innerText(), /first/);

  await reader.locator('[data-node-execution-option="codex"]').click();
  await panel().locator('[data-connection-id="local:pi:second"]').click();
  assert.equal(await panel().locator('[data-draft-model-option="pi/second/later"] span').first().innerText(), 'Model (second) Edition');
  assert.equal(await panel().locator('[data-draft-model-option="pi/first/shared"]').count(), 0);
  await panel().getByRole('button', { name: 'Shared (second)', exact: true }).click();
  assert.equal((await nodeData()).model, 'pi/second/shared');
  assert.match(await readerTrigger.innerText(), /^shared$/i);
  assert.equal(await page.evaluate(async () => (await window.__importLive('/src/lib/use-models.ts')).describeModel('pi/second/shared')),
    'Pi · Shared (second)');

  await refreshPi(piModels.filter(model => model.id.startsWith('pi/second/')));
  await readerTrigger.click();
  assert.equal(await panel().locator('[data-runtime-vendor]').count(), 0);
  await panel().getByRole('button', { name: 'Shared', exact: true }).click();
  assert.equal((await nodeData()).model, 'pi/second/shared');
  assert.match(await readerTrigger.innerText(), /^Shared$/i);
  check('Pi groups providers in discovery order, preserves selected model routes and keeps single-provider labels compact.');

  await refreshPi(piModels.map(model => ({ ...model, efforts: ['off', 'low', 'high'], defaultEffort: 'low' })));
  await page.evaluate(() => window.__ui.getState().setAgentEffortDefault('pi', 'off', 'second'));
  await readerTrigger.click();
  await panel().getByRole('slider').waitFor();
  assert.equal(await panel().getByRole('slider').inputValue(), '0');
  await panel().getByRole('slider').press('End');
  assert.equal((await nodeData()).agentOptions.effort, 'high');
  assert.equal(await page.evaluate(() => window.__ui.getState().agentEffortDefaults.pi.sources.second), 'off');
  await panel().locator('[data-agent-effort-reset]').click();
  assert.equal(await panel().getByRole('slider').inputValue(), '0');
  await page.keyboard.press('Escape');
  check('A Pi turn can override its source level and reset without changing the source preference.');

  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
