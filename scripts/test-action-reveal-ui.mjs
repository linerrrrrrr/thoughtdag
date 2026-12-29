import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { waitForInitialCamera } from './fixtures/canvas-camera.mjs';

for (const hasTouch of [false, true]) {
  await withInteractionApp(async (page, settle) => {
    const mode = hasTouch ? 'touch' : 'mouse';
    const opacity = targets => targets.evaluateAll(list => list.map(el => Number(getComputedStyle(el).opacity)));
    const rects = targets => targets.evaluateAll(list => list.map(el => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    }));
    const reachable = button => button.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    await page.evaluate(() => {
      const attachments = ['北岸.txt', '南岸.txt'].map((name, index) => ({
        name, id: 'file' + index, size: 5, type: 'text/plain', content: 'River',
      }));
      const nodes = ['a', 'b'].map((id, index) => ({
        id, type: 'thought', position: { x: 760 * index, y: 45 }, width: 540, height: 440,
        data: { question: '河岸记录', response: '河水涨了一尺。', responses: ['河水涨了一尺。'],
          responseIndex: 0, tokenCount: 10, highlights: [], highlightMode: 'off',
          attachments: index ? [] : attachments, excludedAttachmentIds: [], includedAttachmentIds: [] },
      }));
      window.__store.setState({ nodes, edges: [], selectedNodeIds: [], selectedNodeId: null });
      window.__ui.getState().setPanelOpen(true, 'a');
    });
    const panel = page.locator('[data-focus-panel]');
    await panel.locator('[data-focus-tab="materials"]').click();
    const actions = panel.getByRole('button', { name: '移除附件', exact: true });
    await actions.last().waitFor();
    await waitForInitialCamera(page);
    await page.mouse.move(2, 2);
    const initial = await rects(actions);
    assert.equal(initial.length, 2);
    assert.deepEqual(await opacity(actions), hasTouch ? [1, 1] : [0, 0], mode + ' initial visibility');
    assert.ok(await reachable(actions.first()) && await reachable(actions.last()), mode + ' stable hit targets');
    if (!hasTouch) {
      const open = panel.locator('[data-action-scope] [data-attachment-open]:visible');
      assert.equal(await open.count(), 2);
      await open.first().hover();
      assert.deepEqual(await opacity(actions), [1, 0], 'Only the hovered row may reveal its remove action');
      await open.last().hover();
      assert.deepEqual(await opacity(actions), [0, 1]);
      await page.mouse.move(2, 2);
      await open.first().focus();
      await page.keyboard.press('Tab');
      assert.ok(await actions.first().evaluate(el => el.matches(':focus-visible')));
      assert.deepEqual(await opacity(actions), [1, 0], 'Keyboard focus paints the local action');
      await page.keyboard.press('Tab');
      assert.deepEqual(await opacity(actions), [0, 1]);
    }
    assert.deepEqual(await rects(actions), initial, 'Revealing actions cannot resize or move either row');
    await panel.locator('[data-node-details-close]').click();
    await page.evaluate(() => window.__ui.getState().setTimelineOverviewOpen(true));
    const list = page.locator('[data-timeline-overview]');
    const locate = list.locator('[data-reveal-action]');
    await locate.last().waitFor();
    await page.mouse.move(2, 2);
    await settle();
    if (hasTouch) {
      assert.deepEqual(await opacity(locate), [1, 1]);
      assert.ok(await reachable(locate.last()));
      await locate.last().tap();
    } else {
      await list.locator('[data-entry="b"]').hover();
      assert.deepEqual(await opacity(locate), [0, 1]);
      await locate.last().click();
    }
    await list.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__store.getState().selectedNodeId), 'b');
    assert.equal(await page.evaluate(() => window.__store.getState().nodes[0].data.attachments.length), 2);
    console.log('PASS', mode, 'row-local actions, stable geometry, keyboard focus, visible touch actions and timeline activation');
  }, undefined, { hasTouch });
}
