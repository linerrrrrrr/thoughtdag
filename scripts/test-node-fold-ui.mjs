// Exercise the real header, overflow menu and canvas shortcuts on a linked pair.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  const node = page.locator('.react-flow__node[data-id="source"]');
  const card = node.locator('[data-node-detail-level]').first();
  const fold = node.locator('[data-node-header-fold]');
  const metadata = node.locator('[data-node-metadata-toggle]');
  const summary = node.locator('[data-node-summary-input]');
  const seed = async ({ global = 'auto', zoom = 1, width = 520, data } = {}) => {
    await page.evaluate(({ global, width, data }) => {
      document.activeElement?.blur();
      window.__ui.getState().setCanvasDetail(global);
      const base = { type: 'thought', dragHandle: '.drag-handle', width, height: 340 };
      const text = '已经收到的正文。'.repeat(48);
      const turn = { question: '保留所有内容', response: text, responses: [text], responseIndex: 0,
        displaySummary: '原摘要', isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: 0, highlights: [], highlightMode: 'tag', attachments: [], includedAttachmentIds: [], excludedAttachmentIds: [] };
      const nodes = [
        { ...base, id: 'source', selected: true, position: { x: 0, y: 0 }, data: { ...turn, ...data } },
        { ...base, id: 'child', position: { x: 625, y: 72 }, data: { ...turn, layoutDirection: 'horizontal' } },
      ];
      const edges = [{ id: 'wire', source: 'source', target: 'child', type: 'smoothstep', data: {} }];
      window.__store.setState({ nodes, edges, selectedNodeId: 'source', selectedNodeIds: ['source'],
        history: [{ nodes, edges }], historyIndex: 0 });
    }, { global, width, data });
    await node.waitFor();
    await page.waitForFunction(() => window.__rf.getNodes().every(n => n.measured?.height));
    await settle();
    await page.evaluate(zoom => window.__rf.setViewport({ x: 225, y: 225, zoom }, { duration: 0 }), zoom);
    await settle();
  };
  const read = () => page.evaluate(() => {
    const { nodes: [source, child], historyIndex } = window.__store.getState();
    return { collapsed: source.data.isCollapsed, lock: source.data.detailLevel, historyIndex,
      position: source.position, child: child.position, height: source.height, camera: window.__rf.getViewport() };
  });
  const expect = async (detail, historyIndex, lock, collapsed = false) => {
    await settle();
    const { camera, ...state } = await read();
    assert.deepEqual(state, { collapsed, lock, historyIndex, position: { x: 0, y: 0 }, child: { x: 625, y: 72 }, height: 340 });
    assert.equal(await card.getAttribute('data-node-detail-level'), detail);
    if (detail !== 'compact') assert.equal(await fold.getAttribute('aria-expanded'), String(detail === 'full'));
    assert.deepEqual([camera.x, camera.y], [225, 225]);
  };
  const space = async () => {
    await node.focus();
    await page.keyboard.press('Space');
  };

  await seed();
  await fold.click();
  await expect('summary', 1, undefined, true);
  await space();
  await expect('full', 2);
  // Leave modifier shortcuts on the canvas. On a focused wrapper they can change selection.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Shift+Space');
  await page.keyboard.press('Control+Space');
  await expect('full', 2);
  await node.focus();
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await expect('full', 2);
  await page.keyboard.up('Space');
  await expect('summary', 3, undefined, true);
  await fold.press('Space');
  await expect('full', 4);
  await node.focus();
  await page.keyboard.down('Space');
  await settle();
  await page.mouse.move(125, 685);
  await page.mouse.down();
  await page.mouse.move(165, 705, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await settle();
  const pan = await read();
  assert.notEqual(pan.camera.x, 225);
  assert.equal(pan.historyIndex, 4);
  assert.equal(pan.collapsed, false);
  console.log('PASS header and Space share the automatic fold, key repeat and panning never toggle it twice');

  await seed({ global: 'full', data: { isCollapsed: true } });
  await space();
  await expect('summary', 1, 'summary', true);
  await fold.click();
  await expect('full', 2, 'full', true);
  await seed({ global: 'summary', data: { detailLevel: 'full', stepKind: 'todo' } });
  await space();
  await expect('summary', 1, 'summary');
  await fold.click();
  await expect('full', 2, 'full');
  for (const zoom of [.65, .25]) {
    await seed({ zoom });
    await expect(zoom === .25 ? 'compact' : 'summary', 0);
    await space();
    await expect('full', 1, 'full');
    await page.evaluate(() => window.__store.getState().undo());
    await expect(zoom === .25 ? 'compact' : 'summary', 0);
  }
  console.log('PASS explicit detail, inherited preferences and both overview tiers preserve the linked card');

  await seed({ width: 204, global: 'full' });
  await node.locator('[data-node-header-menu]').click();
  await page.locator('[data-node-header-overflow]').getByRole('button', { name: '收起问答正文' }).click();
  await expect('summary', 1, 'summary');
  await space();
  await expect('full', 2, 'full');
  console.log('PASS narrow overflow menu and shortcut operate on the same visible state');

  for (const data of [{ detailLevel: 'summary' }, { isCollapsed: true }]) {
    await seed({ data });
    await metadata.click();
    await summary.fill('保留草稿');
    await fold.click();
    await expect('summary', 0, data.detailLevel, !!data.isCollapsed);
    await metadata.click();
    assert.equal(await summary.inputValue(), '保留草稿');
    await page.keyboard.press('Escape');
  }
  await seed();
  await metadata.click();
  await summary.fill('');
  await fold.click();
  await expect('summary', 1, undefined, true);
  await metadata.click();
  assert.equal(await summary.inputValue(), '');
  await page.keyboard.press('Escape');
  console.log('PASS closing temporary editing on a summary retains the draft without reversing the fold');

  await seed({ global: 'summary', data: { isLoading: true, pendingApprovals: [{ id: 'prompt', name: 'Question',
    toolName: 'question', kind: 'input', query: '输入文字', askedAt: '2026-12-21T16:33:00+08:00' }] } });
  const input = node.locator('[data-approval-card] textarea');
  await input.fill('待确认');
  assert.ok(await fold.isDisabled());
  await space();
  await expect('full', 0);
  assert.equal(await input.inputValue(), '待确认');
  console.log('PASS an unanswered approval stays visible without applying an invisible lock');
});
