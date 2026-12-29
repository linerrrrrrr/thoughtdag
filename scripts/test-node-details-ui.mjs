// Independent reading and selection targets, using isolated local fixtures only.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openSettingsSection } from './fixtures/canvas-model-picker.mjs';
import { newIsolatedCanvasPage } from './fixtures/isolated-canvas-page.mjs';
import { clickNodeAction, openNodeAction } from './fixtures/node-header-actions.mjs';

const executablePath = process.env.CHROME_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1760, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce', hasTouch: true });
const page = await newIsolatedCanvasPage(context);
page.setDefaultTimeout(12000);
const errors = [], writes = [], checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.routeWebSocket('**', socket => socket.close());
await page.route('**/api/**', route => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) writes.push(route.request().url());
  return route.fulfill({ json: { models: [], providers: [], sessions: [], topics: [] } });
});
await page.addInitScript(() => {
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');
  localStorage.setItem('thoughtdag.canvasDetail', 'full');
});
const output = 'local-tests/node-details';
await mkdir(output, { recursive: true });
const check = name => { checks.push(name); console.log('PASS', name); };
const node = id => page.locator(`.react-flow__node[data-id="${id}"]`);
const format = page.locator('[data-node-format-panel]');
const reader = page.locator('[data-focus-panel]');
const select = id => node(id).locator('.thought-node-header').click({ position: { x: 150, y: 15 } });
const reading = () => page.evaluate(() => window.__ui.getState().panelNodeId);
const selected = () => page.evaluate(() => window.__store.getState().selectedNodeIds);
const open = id => clickNodeAction(node(id), '[data-node-details]');
const screenshot = name => page.screenshot({ path: `${output}/${name}.png` });
const summaryDraft = async () => {
  if (!await reader.locator('[data-node-summary-input]').count()) await reader.locator('[data-node-metadata-toggle]').click();
  return reader.locator('[data-node-summary-input]');
};
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const assertPanelsFit = async () => {
  await page.waitForTimeout(350);
  const f = await format.boundingBox(), r = await reader.boundingBox(), v = page.viewportSize();
  for (const box of [f, r]) assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= v.width + 1 && box.y + box.height <= v.height + 1, JSON.stringify({ box, v }));
  assert.ok(f.x + f.width <= r.x || f.y + f.height <= r.y, `Panels overlap: ${JSON.stringify({ f, r })}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
};
try {
  await page.goto(process.env.APP_URL ?? 'http://127.0.0.1:5190');
  await page.waitForFunction(() => window.__rf && window.__ui && window.__store?.persist.hasHydrated());
  await page.evaluate(() => {
    window.__ui.getState().setTutorialOpen(false);
    window.__ui.getState().setReleaseNotesOpen(false);
    window.__ui.getState().setPanelOpen(false);
    window.__ui.getState().setCanvasDetail('full');
    const nodes = ['a', 'b', 'c'].map((id, i) => ({ id, type: 'thought', width: 380, height: 300,
      position: { x: i === 1 ? 480 : 80, y: i === 2 ? 540 : 160 }, data: {
        displayName: `节点 ${id.toUpperCase()}`, question: `研究问题 ${id.toUpperCase()}`, response: `回答 ${id.toUpperCase()}`,
        agentActivities: id === 'b' ? [[{ id: 'cmd', kind: 'command', status: 'completed', command: 'echo ready', output: 'ready' }]] : [],
        responses: [`回答 ${id.toUpperCase()}`], responseIndex: 0, isCollapsed: false, isEditing: false, isLoading: false, tokenCount: 10, highlights: [], attachments: [],
      } }));
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null, history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForTimeout(650);
  await page.evaluate(() => window.__rf.setViewport({ x: 0, y: 0, zoom: 0.9 }, { duration: 0 }));
  await node('b').locator('[data-activity-history]').click();
  const command = node('b').locator('[data-activity-id="cmd"] button[aria-expanded]');
  await select('a'); await format.waitFor();
  await format.locator('[data-node-format-field="width"]').fill('395');
  await command.click();
  assert.equal(await command.getAttribute('aria-expanded'), 'false', 'The first outside click must not expand another command');
  assert.equal(await command.evaluate(el => el === document.activeElement), false);
  assert.deepEqual(await selected(), []);
  assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), null);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].width), 395, 'Outside dismissal still saves the previous geometry');
  assert.equal(await page.locator('.react-flow__node.selected, .focus-dim, [data-selection-properties]').count(), 0);
  await command.click();
  assert.equal(await command.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await selected(), []);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].width), 380);
  await select('b');
  await command.click();
  assert.equal(await command.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await selected(), ['b']);
  check('an outside activity click only clears focus, then the command and selected-node controls work normally');

  await page.mouse.dblclick(950, 860);
  assert.deepEqual(await selected(), []);
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.length), 3, 'Clearing on the pane cannot also add a draft');
  await select('b');
  await node('a').locator('.thought-node-header').dblclick({ position: { x: 150, y: 15 } });
  assert.deepEqual(await selected(), ['a']);
  assert.equal(await reading(), null, 'A consumed first click cannot turn the next click into a header double-click');
  check('fast outside clicks neither create a draft nor open the reader');
  await select('a'); await format.waitFor();
  assert.equal(await reader.count(), 0);
  await node('a').locator('.thought-node-header').dblclick({ position: { x: 150, y: 15 } });
  await reader.waitFor(); await assertPanelsFit();
  assert.equal(await reading(), 'a'); assert.deepEqual(await selected(), ['a']);
  await (await summaryDraft()).fill('双击收起后保留的草稿');
  await node('a').locator('.thought-node-header').dblclick({ position: { x: 150, y: 15 } });
  await reader.waitFor({ state: 'detached' });
  assert.equal(await reading(), null); assert.deepEqual(await selected(), ['a']);
  await node('a').locator('.thought-node-header').dblclick({ position: { x: 150, y: 15 } });
  await reader.waitFor();
  assert.equal(await (await summaryDraft()).inputValue(), '双击收起后保留的草稿');
  await (await summaryDraft()).fill('');
  await reader.locator('[data-node-details-close]').click();
  await open('a'); await reader.waitFor();
  check('single click selects; repeated header double-clicks toggle details and retain drafts');

  const menuTrigger = node('a').locator('[data-node-header-menu]');
  const menu = page.locator('[data-node-header-overflow]');
  const detailsButton = menu.locator('[data-node-details="a"]');
  assert.equal(await node('a').locator('[data-node-details]').count(), 0, 'The header has no redundant reading action');
  await menuTrigger.click({ trial: true });
  await node('a').locator('[data-node-header-delete]').click({ trial: true });
  assert.equal(await menuTrigger.locator('svg path').count(), 2, 'List glyph has separate text and bullets');
  await (await summaryDraft()).fill('点击图标收起后保留的草稿');
  await openNodeAction(node('a'), '[data-node-details]');
  assert.equal(await detailsButton.getAttribute('aria-pressed'), 'true');
  assert.equal(await detailsButton.innerText(), '收起详情');
  assert.equal(await menu.locator('[data-ruler]').innerText(), '概览标尺');
  assert.equal(await menu.locator('[data-delete-node]').count(), 0);
  await detailsButton.click();
  await menu.waitFor({ state: 'detached' });
  await reader.waitFor({ state: 'detached' });
  await menuTrigger.click();
  assert.equal(await detailsButton.getAttribute('aria-pressed'), 'false');
  await detailsButton.hover();
  const hint = page.getByRole('tooltip').filter({ hasText: /双击顶栏.*右侧详情页/ });
  await hint.waitFor();
  const [hintBox, menuBox] = await Promise.all([hint.boundingBox(), menu.boundingBox()]);
  assert.ok(hintBox.x + hintBox.width <= menuBox.x || hintBox.x >= menuBox.x + menuBox.width,
    'The details hint sits beside the menu and leaves the ruler command unobscured');
  assert.deepEqual(await selected(), ['a']);
  await detailsButton.click();
  await reader.waitFor();
  assert.equal(await (await summaryDraft()).inputValue(), '点击图标收起后保留的草稿');
  await (await summaryDraft()).fill('');
  await menuTrigger.press('ArrowDown');
  await detailsButton.waitFor();
  assert.ok(await detailsButton.evaluate(button => document.activeElement === button));
  await page.keyboard.press('ArrowDown');
  assert.ok(await menu.locator('[data-ruler]').evaluate(button => document.activeElement === button));
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  await reader.waitFor({ state: 'detached' });
  await menuTrigger.press('Enter');
  await page.keyboard.press('Enter');
  await reader.waitFor();
  assert.equal(await reading(), 'a');
  await page.locator('[data-selection-properties-close]').click();
  await format.waitFor({ state: 'detached' });
  assert.deepEqual(await selected(), ['a']);
  await node('b').locator('[data-node-header-menu]').click();
  assert.equal(await menu.count(), 0, 'Selection dismissal consumes the first click');
  assert.equal(await reading(), 'a');
  assert.deepEqual(await selected(), []);
  await open('b'); assert.equal(await reading(), 'b');
  await open('a'); assert.equal(await reading(), 'a');
  assert.deepEqual(await selected(), []);
  check('the reader stays pinned through deselection and switches on the next explicit click');

  const resize = reader.locator('[data-panel-resize]');
  const assertPlainResizeEdge = async () => {
    assert.equal(await resize.locator(':scope > :visible').count(), 0, 'The details edge has no visible grip');
    assert.equal(await resize.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'The resize area stays transparent');
  };
  await assertPlainResizeEdge();
  await resize.hover(); await page.waitForTimeout(500);
  await assertPlainResizeEdge();
  assert.equal(await resize.evaluate(el => getComputedStyle(el).cursor), 'col-resize');
  assert.equal(await page.getByRole('tooltip').count(), 0, 'resize hover has no tooltip');
  assert.equal(await resize.getAttribute('title'), null);
  await resize.click(); await page.waitForTimeout(500);
  assert.equal(await page.getByRole('tooltip').count(), 0, 'resize click has no tooltip');
  const resizeBox = await resize.boundingBox();
  const initialWidth = await reader.evaluate(element => element.getBoundingClientRect().width);
  await page.mouse.move(resizeBox.x + 4, resizeBox.y + 200);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x - 116, resizeBox.y + 200, { steps: 10 });
  await assertPlainResizeEdge();
  await page.mouse.up();
  assert.ok(await reader.evaluate(element => element.getBoundingClientRect().width) > initialWidth + 100);
  await resize.dblclick();
  assert.equal(await page.evaluate(() => window.__ui.getState().panelWidth), 520);
  check('the plain details edge shows the resize cursor, resizes on drag and resets on double-click');

  await select('b');
  assert.equal(await reading(), 'a'); assert.deepEqual(await selected(), ['b']);
  assert.match(await format.locator('[data-format-node-name]').textContent(), /节点 B/);
  assert.match(await reader.locator('[data-reading-node-name]').textContent(), /节点 A/);
  await format.locator('[data-node-format-field="width"]').fill('450');
  await page.keyboard.press('Escape');
  assert.equal(await reading(), 'a'); assert.equal(await reader.count(), 1);
  assert.equal(await format.locator('[data-node-format-field="width"]').inputValue(), '380');
  await screenshot('read-a-format-b');
  check('formatting B never switches A; Escape cancels only the active geometry edit');

  await reader.locator('[data-node-details-close]').click();
  assert.deepEqual(await selected(), ['b']); assert.equal(await format.count(), 1);
  await open('b');
  assert.equal(await reading(), 'b');
  await (await summaryDraft()).fill('保留在 B 的摘要草稿');
  await select('a'); assert.deepEqual(await selected(), []);
  await select('a'); assert.deepEqual(await selected(), ['a']);
  await format.waitFor();
  assert.equal(await (await summaryDraft()).inputValue(), '保留在 B 的摘要草稿');
  await page.evaluate(() => window.__store.getState().setSelectedNodeIds(['a', 'c']));
  assert.equal(await reading(), 'b'); assert.equal(await format.count(), 1);
  await page.mouse.click(600, 1000);
  assert.deepEqual(await selected(), []); assert.equal(await reading(), 'b');
  await node('a').locator('[data-conversation-answer]').dblclick();
  assert.equal(await reading(), 'b', 'answer double-click does not change the reading target');
  // Opening the reading column can pan part of A's header past the canvas edge.
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 0, zoom: 0.9 }, { duration: 0 }));
  await node('a').locator('.thought-node-header button').first().dblclick();
  assert.equal(await reading(), 'b', 'header controls retain their own actions');
  await page.evaluate(async () => (await import('/src/lib/node-detail.ts')).setNodeDetail('a'));
  await node('a').locator('.thought-node-header').dblclick({ position: { x: 150, y: 15 } });
  assert.equal(await reading(), 'a');
  check('selection and body/control double-clicks keep the reader; header double-click switches its target');

  assert.equal(await reading(), 'a');
  await select('b');
  assert.deepEqual(await selected(), []);
  await select('b');
  await reader.locator('[data-edit-response]').click();
  const responseEditor = reader.locator('[data-conversation-answer] textarea');
  await responseEditor.fill('只修改 A 的回答');
  await reader.getByRole('button', { name: '保存', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__store.getState().nodes.slice(0, 2).map(n => n.data.response)), ['只修改 A 的回答', '回答 B']);
  await open('b'); assert.equal(await (await summaryDraft()).inputValue(), '保留在 B 的摘要草稿');
  check('explicit navigation restores each node draft; editing the reader writes to its own target');

  await reader.locator('[data-node-metadata-toggle]').click();
  await reader.locator('[data-edit-question]').click();
  await reader.locator('[data-conversation-question] textarea').fill('');
  // The 960-unit interface breakpoint projects to 720 CSS pixels at page density .75.
  for (const [width, height] of [[1440, 1000], [960, 900], [720, 900]]) {
    await page.setViewportSize({ width, height }); await settle(); await assertPanelsFit();
  }
  const selectedBeforeCollapse = await selected();
  for (const width of [719, 640, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await reader.waitFor({ state: 'detached' });
    await page.waitForFunction(() => !window.__ui.getState().panelOpen);
    assert.equal(await reading(), null);
    assert.deepEqual(await selected(), selectedBeforeCollapse);
    assert.equal(await format.count(), 1);
    const bounds = await format.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.evaluate(() => window.__ui.getState().setPanelOpen(true, 'b'));
    await page.waitForFunction(() => !window.__ui.getState().panelOpen);
    assert.equal(await reader.count(), 0, 'details cannot occupy an undersized window');
    if (width === 390) await screenshot('narrow-collapsed');
  }
  await page.setViewportSize({ width: 1760, height: 1100 });
  await page.waitForTimeout(350);
  assert.equal(await reader.count(), 0, 'growing the window does not reopen the reader');
  await open('b');
  assert.equal(await (await summaryDraft()).inputValue(), '保留在 B 的摘要草稿');
  await reader.locator('[data-node-metadata-toggle]').click();
  if (!await reader.locator('[data-conversation-question] textarea').count()) await reader.locator('[data-edit-question]').click();
  const questionDraft = reader.locator('[data-conversation-question] textarea');
  assert.equal(await questionDraft.inputValue(), '', 'an emptied question draft survives automatic collapse');
  assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'b').data.question), '研究问题 B');
  await questionDraft.press('Escape');
  assert.equal(await reader.count(), 1);
  check('below 720 screen pixels the reader closes without changing selection, saved content or even empty drafts; widening requires explicit reopen');
  await openSettingsSection(page, 'general');
  await page.locator('[data-menu-language]').getByRole('button', { name: 'English', exact: true }).click();
  await openSettingsSection(page, 'visual');
  await page.locator('[data-appearance-lighting]').getByRole('button', { name: 'Dark', exact: true }).click();
  await page.keyboard.press('Escape');
  // Replacing a tool card does not restore it when the replacement closes.
  assert.equal(await format.count(), 0);
  await page.evaluate(() => window.__canvasEditing.getState().requestProperties());
  await page.evaluate(() => window.__ui.getState().setCanvasDetail('compact'));
  await format.waitFor();
  assert.equal(await format.getByRole('button', { name: 'View details', exact: true }).count(), 0);
  await assertPanelsFit();
  await page.evaluate(() => window.__rf.setViewport({ x: 100, y: 0, zoom: 0.9 }, { duration: 0 }));
  await node('a').locator('[data-node-details]').tap();
  assert.deepEqual(await selected(), []); assert.equal(await reading(), 'b');
  await node('a').locator('[data-node-details]').tap(); assert.equal(await reading(), 'a');
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('a'));
  await screenshot('overview-dark-english');
  await node('a').locator('[data-node-details]').click();
  await reader.waitFor({ state: 'detached' });
  assert.deepEqual(await selected(), ['a']);
  await node('a').locator('[data-node-details]').click();
  await reader.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await reader.count(), 0); assert.deepEqual(await selected(), ['a']);
  check('overview details icon also toggles; Escape closes the reader while keeping format selection');

  await node('a').locator('[data-node-name]').dblclick();
  assert.equal(await reading(), 'a');
  await node('a').locator('[data-node-name]').dblclick();
  await reader.waitFor({ state: 'detached' });
  assert.equal(await reading(), null);
  await page.evaluate(() => window.__store.getState().setSelectedNodeId('b'));
  check('double-clicking the compact node heading also toggles its reader');

  await page.evaluate(() => {
    window.__ui.getState().setCanvasDetail('full');
    window.__store.setState(s => ({
      nodes: s.nodes.map(n => ({ ...n, data: { ...n.data, detailLevel: 'full' } })),
      edges: [{ id: 'ac', source: 'a', target: 'c', type: 'smoothstep' }],
    }));
  });
  const graph = () => page.evaluate(() => ({
    nodes: window.__store.getState().nodes.map(n => n.id), edges: window.__store.getState().edges.map(e => e.id),
  }));
  const original = await graph();
  const trash = node('a').locator('[data-node-header-delete]');
  for (const [zoom, ids, pan] of [[.3, ['b'], false], [1, ['a', 'b'], false], [1, ['a', 'b'], true]]) {
    if (pan) await page.locator('.react-flow__controls-pan').click();
    await page.evaluate(ids => {
      window.__store.getState().setSelectedNodeIds(ids);
      window.__ui.getState().setPanelOpen(true, 'a');
    }, ids);
    await reader.waitFor();
    // Undo restores nodes and starts the canvas's new-node recenter animation.
    await page.waitForTimeout(650);
    await page.evaluate(zoom => window.__rf.setViewport({ x: 300, y: 130, zoom }, { duration: 0 }), zoom);
    await settle();
    await trash.waitFor({ state: 'visible' });
    await page.waitForFunction(zoom => {
      const viewport = document.querySelector('.react-flow__viewport');
      const transform = new DOMMatrix(getComputedStyle(viewport).transform);
      return Math.abs(transform.a - zoom) < .001 && Math.abs(transform.e - 300) < 1 && Math.abs(transform.f - 130) < 1;
    }, zoom);
    const box = await trash.boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (ids.length > 1) {
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x - 40, y + 20, { steps: 4 });
      await page.mouse.move(x, y, { steps: 4 }); await page.mouse.up();
      assert.deepEqual(await graph(), original, 'dragging across the delete action never activates it');
      await page.mouse.click(x, y);
      await settle();
      assert.deepEqual(await graph(), original, 'A covered delete action cannot delete a multi-selected node');
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      await page.evaluate(() => window.__store.getState().setSelectedNodeId('b'));
      await settle();
    }
    await page.mouse.click(x, y);
    const confirmation = page.getByRole('alertdialog');
    assert.deepEqual(await selected(), []);
    assert.equal(await confirmation.count(), 0, 'Dismissing a selection cannot open a delete dialog');
    await page.mouse.click(x, y);
    await confirmation.waitFor();
    assert.deepEqual(await graph(), original, 'The header waits for explicit confirmation');
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
    await node('a').waitFor({ state: 'detached' });
    await reader.waitFor({ state: 'detached' });
    assert.deepEqual(await graph(), { nodes: ['b', 'c'], edges: [] });
    assert.deepEqual(await selected(), []);
    await page.keyboard.press('Control+z');
    await node('a').waitFor();
    assert.deepEqual(await graph(), original);
    if (pan) await page.locator('.react-flow__controls-pan').click();
  }
  check('multi-selection protects header actions; a confirmed header deletion keeps the child and undo restores its connection');
  await open('b');
  await page.locator('[data-project-switcher] .canvas-project-button').click();
  await page.getByRole('button', { name: 'New canvas', exact: true }).click();
  await reader.waitFor({ state: 'detached' });
  check('deleting the read node or switching projects closes only its stale reader');
  assert.deepEqual(writes, []); assert.deepEqual(errors, []);
} catch (error) {
  await screenshot('failure'); throw error;
} finally {
  await writeFile(`${output}/results.json`, JSON.stringify({ checks, errors, writes }, null, 2));
  await browser.close();
}
