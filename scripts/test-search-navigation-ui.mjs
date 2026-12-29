import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

await withInteractionApp(async (page, settle) => {
  await page.evaluate(() => {
    const nodes = Array.from({ length: 55 }, (_, i) => ({
      id: 'case' + i, type: 'thought', position: { x: (i % 8) * 560, y: Math.floor(i / 8) * 400 }, height: 270, width: 470,
      data: { displayName: '记录 ' + i, question: '同一片水岸 river ' + i, response: '水位', responses: ['水位'],
        responseIndex: 0, isCollapsed: false, highlights: [], highlightMode: 'off', tokenCount: 0, attachments: [] },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null });
  });
  await waitForInitialCamera(page);
  const input = page.locator('[data-search-input]');
  const panel = page.locator('[data-canvas-search]');
  const selected = () => page.evaluate(() => window.__store.getState().selectedNodeId);
  const camera = () => page.evaluate(() => window.__rf.getViewport());
  const entry = page.locator('[data-search-entry]');
  const check = async id => {
    const state = await input.evaluate(el => {
      const list = document.getElementById(el.getAttribute('aria-controls'));
      const all = list?.querySelectorAll('[role="option"][aria-selected="true"]');
      const active = all?.[0];
      const row = active?.getBoundingClientRect(), container = list?.getBoundingClientRect();
      return { focused: el === document.activeElement, selected: all?.length, node: active?.closest('[data-search-result]').dataset.searchResult,
        linked: el.getAttribute('aria-expanded') === 'true' && el.getAttribute('aria-activedescendant') === active?.id,
        visible: row?.top >= container?.top - 1 && row?.bottom <= container?.bottom + 1
          && active?.contains(document.elementFromPoint(row.left + row.width / 2, row.top + row.height / 2)) };
    });
    assert.deepEqual(state, { focused: true, selected: 1, node: id, linked: true, visible: true });
  };
  await entry.click();
  // Keep changing graph snapshots, as a stream or drag does. Waiting for a
  // pause in these updates would leave the canvas bright indefinitely.
  await page.evaluate(() => {
    window.movingGraph = setInterval(() => window.__store.setState(state => ({ nodes: state.nodes.slice() })), 25);
  });
  try {
    await input.fill('同一片水岸');
    await check('case0');
    await page.waitForFunction(() => window.__ui.getState().searchHitIds?.size === 55, undefined, { timeout: 4000 });
  } finally {
    await page.evaluate(() => clearInterval(window.movingGraph));
  }
  assert.equal(await panel.getByRole('option').count(), 50);
  const before = await camera();
  for (let i = 0; i < 52; i++) {
    await page.keyboard.press('ArrowDown');
    if (i === 11 || i === 48 || i === 51) await check('case' + Math.min(i + 1, 49));
  }
  assert.deepEqual(await camera(), before, 'Scrolling options does not pan the canvas');
  const priorSize = page.viewportSize();
  await page.setViewportSize({ width: 840, height: 344 });
  await settle();
  await check('case49');
  await page.setViewportSize(priorSize);
  await settle();
  await check('case49');
  assert.equal(await selected(), null);
  await input.evaluate(el => {
    for (const key of ['ArrowUp', 'Enter', 'Escape']) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true }));
    }
  });
  await check('case49');
  assert.equal(await selected(), null);
  await page.keyboard.press('Enter');
  assert.equal(await selected(), 'case49', 'Enter only locates one of the rendered options');
  const firstFrame = await camera();
  await waitForInitialCamera(page);
  assert.deepEqual(await camera(), firstFrame, 'Reduced motion completes a fixed-size camera move immediately');

  await input.fill('river 3');
  await page.keyboard.press('Enter');
  assert.equal(await selected(), 'case3', 'A rapid Enter cannot apply the previous query');
  await check('case3');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const stops = panel.locator('[role="option"][tabindex="0"]');
  assert.equal(await stops.count(), 1);
  assert.ok(await stops.evaluate(el => el.matches(':focus-visible') && el.parentElement.dataset.searchResult === 'case3'));
  await page.keyboard.press('ArrowDown');
  assert.ok(await stops.evaluate(el => el.matches(':focus-visible') && el.parentElement.dataset.searchResult === 'case30'));
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await check('case3');
  await page.keyboard.press('ArrowDown');
  await check('case30');
  await page.evaluate(() => {
    const nodes = window.__store.getState().nodes.slice();
    [nodes[30], nodes[32]] = [nodes[32], nodes[30]];
    window.__store.setState({ nodes });
  });
  await check('case30');
  await page.evaluate(() => window.__store.setState(state => ({ nodes: state.nodes.filter(n => n.id !== 'case30') })));
  await check('case3');
  await input.fill('没有对应记录');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await selected(), 'case3');
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  assert.equal(await input.getAttribute('aria-controls'), null);
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await page.waitForFunction(() => window.__ui.getState().searchHitIds?.size === 0);
  await input.fill('river 4');
  const hit = panel.locator('[data-search-result="case40"] button');
  await hit.hover();
  await check('case40');
  await hit.click();
  assert.equal(await selected(), 'case40');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await settle();
  assert.equal(await page.evaluate(() => window.__ui.getState().searchHitIds), null);
  console.log('PASS 55 search hits, active identity, keyboard cap, local scroll, IME, fresh query, pointer, reduced motion, dismissal');
});
