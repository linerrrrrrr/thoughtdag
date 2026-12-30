import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { assertControlLayout } from './fixtures/control-layout.mjs';

await withInteractionApp(async (page, settle) => {
  const edge = page.locator('[data-graph-edge="ab"] .react-flow__edge-interaction');
  const node = page.locator('.react-flow__node[data-id="a"]');
  const edgeMenu = page.locator('[data-edge-context-menu]');
  const nodeMenu = page.locator('[data-node-context-menu]');
  const enter = key => page.keyboard.press(key);
  const context = (target, point) => target.evaluate((element, point) => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...point }));
  }, point);

  await page.evaluate(() => {
    const nodes = ['a', 'b'].map((id, i) => ({
      id, type: 'thought', position: { x: 120 + i * 780, y: 280 }, dragHandle: '.drag-handle', width: 420, height: 260,
      data: { question: id, displayName: id, response: 'Text', responses: ['Text'], responseIndex: 0,
        isCollapsed: false, isLoading: false, highlights: [], attachments: [], tokenCount: 4, roleMode: 'inherit' },
    }));
    const edges = [{ id: 'ab', source: 'a', target: 'b', sourceHandle: 'continue', targetHandle: 'top',
      type: 'smoothstep', data: { label: '', route: 'curve' } }];
    window.__store.setState({ nodes, edges, selectedNodeId: null, selectedNodeIds: [], history: [{ nodes, edges }], historyIndex: 0 });
  });
  await edge.waitFor({ state: 'attached' });
  await page.evaluate(() => window.__rf.setViewport({ x: 40, y: 40, zoom: 0.85 }, { duration: 0 }));
  await settle();

  const check = async (menu, label, point) => {
    await menu.waitFor();
    await settle();
    const info = await menu.evaluate(async el => {
      const { uiScale } = await window.__importLive('/src/lib/ui-scale.ts');
      const scale = uiScale(), rect = el.getBoundingClientRect();
      return {
        margins: [rect.left, rect.top, innerWidth - rect.right, innerHeight - rect.bottom],
        scale, overflow: el.scrollWidth - el.clientWidth,
      };
    });
    const { margins, scale, overflow } = info;
    assert.ok(margins.every(v => v >= 8 * scale - 1) && overflow <= 1, label + ' ' + JSON.stringify(info));
    if (point) {
      const dx = margins[point.clientX ? 2 : 0] - 8 * scale;
      const dy = margins[point.clientY ? 3 : 1] - 8 * scale;
      assert.ok(Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5, label + ' anchored on both axes ' + JSON.stringify(info));
    }
  };

  const focused = async target => {
    await settle();
    assert.ok(await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      return document.activeElement === el && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Keyboard focus must stay on a visible action');
  };

  // Use a physical hit first. Exact viewport corners below drive the same React Flow event.
  const [x, y] = await edge.evaluate(path => {
    const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return [point.x, point.y];
  });
  await page.mouse.click(x, y, { button: 'right' });
  await check(edgeMenu, 'edge');
  const items = edgeMenu.getByRole('menuitem');
  assert.equal(await items.count(), 2);
  await focused(items.first());
  for (const [key, index] of [['End', 1], ['ArrowDown', 0], ['ArrowUp', 1], ['Home', 0]]) {
    await enter(key);
    await focused(items.nth(index));
  }
  await enter('Enter');
  await page.locator('[data-selection-properties] [data-edge-label]').waitFor();
  await edgeMenu.waitFor({ state: 'hidden' });
  await page.locator('[data-selection-properties-close]').click();
  await context(edge, { clientX: x, clientY: y });
  await check(edgeMenu, 'delete');
  await assertControlLayout(edgeMenu, 'delete', { selector: 'button' });
  await items.last().click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  await enter('Escape');
  await confirm.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.__store.getState().edges.map(e => e.id)), ['ab']);
  console.log('PASS physical edge hit, keyboard navigation, properties and cancelled deletion');

  for (const [lang, theme, zoom] of [['zh', 'light', 1], ['en', 'dark', 1.5], ['en', 'light', 0.75]]) {
    const width = 570, height = 384;
    await page.setViewportSize({ width, height });
    await page.evaluate(async ({ lang, theme, zoom }) => {
      (await window.__importLive('/src/i18n/index.ts')).useI18n.getState().setLang(lang);
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting(theme);
      const { browserZoom } = await window.__importLive('/src/lib/ui-scale.ts');
      document.documentElement.style.setProperty('--app-zoom', String(zoom));
      browserZoom.setState(zoom);
      window.dispatchEvent(new Event('resize'));
      window.__rf.setViewport({ x: 0, y: 0, zoom: 0.35 }, { duration: 0 });
    }, { lang, theme, zoom });
    await settle();
    const scenario = [lang, theme, zoom].join(' ');
    for (const clientX of [0, width - 1]) for (const clientY of [0, height - 1]) {
      const point = { clientX, clientY };
      await context(edge, point);
      await check(edgeMenu, scenario, point);
      await assertControlLayout(edgeMenu, scenario, { selector: 'button', required: ['[role="menuitem"]'] });
      await enter('Escape');
      await edgeMenu.waitFor({ state: 'hidden' });
    }
    await context(node, { clientX: width - 2, clientY: height - 2 });
    await check(nodeMenu, scenario);
    assert.equal(await nodeMenu.getAttribute('role'), 'group');
    assert.equal(await nodeMenu.getAttribute('aria-label'), lang === 'zh' ? '节点操作' : 'Node actions');
    const choices = nodeMenu.locator('button:enabled');
    for (const [key, choice] of [['ArrowUp', choices.last()], ['ArrowDown', choices.first()],
      ['End', choices.last()], ['Home', choices.first()]]) {
      await page.keyboard.press(key);
      await settle();
      await focused(choice);
    }
    await page.setViewportSize({ width: 334, height: 258 });
    await check(nodeMenu, 'resize ' + scenario);
    const rename = nodeMenu.locator('[data-rename-node]');
    await rename.click();
    const field = nodeMenu.locator('[data-node-rename]');
    await field.fill('discard');
    await check(nodeMenu, 'form ' + scenario);
    await focused(field);
    await page.keyboard.press('Home');
    await focused(field);
    assert.equal(await field.evaluate(input => input.selectionStart), 0, 'Editing owns caret navigation');
    await assertControlLayout(nodeMenu, 'rename ' + scenario, { selector: 'button, input', singleRow: 'button' });
    await enter('Escape');
    await check(nodeMenu, 'return ' + scenario);
    await focused(rename);
    assert.equal(await page.evaluate(() => window.__store.getState().nodes.find(n => n.id === 'a').data.displayName), 'a');
    await enter('Escape');
    await nodeMenu.waitFor({ state: 'hidden' });
    console.log('PASS four corners, reflow, nested Escape and focus', scenario);
  }

  // Keyboard context-menu events can change owners without an intervening pointer dismissal.
  await page.setViewportSize({ width: 1650, height: 1020 });
  await page.evaluate(() => {
    const s = window.__store.getState();
    s.setNodes(s.nodes.map(n => ({ ...n, data: n.id === 'b'
      ? { ...n.data, stepKind: 'markdown', detailLevel: 'full' }
      : { ...n.data, detailLevel: 'summary' } })));
    return window.__rf.setViewport({ x: 40, y: 40, zoom: .85 }, { duration: 0 });
  });
  const note = page.locator('.react-flow__node[data-id="b"]');
  await note.locator('[data-side-chat-available]').waitFor();
  await node.locator('[data-node-detail-level="summary"]').waitFor();
  const newChat = nodeMenu.locator('[data-new-chat]');
  await context(note, { clientX: 960, clientY: 330 });
  await newChat.waitFor();
  await context(node, { clientX: 205, clientY: 330 });
  await nodeMenu.locator('[data-node-detail-controls="a"]').waitFor();
  assert.equal(await newChat.count(), 0, 'A summary must not inherit the previous node’s chat action');
  await enter('Escape');
  await nodeMenu.waitFor({ state: 'hidden' });
  console.log('PASS switching from a full note to a summary clears the chat action in the open menu');
});
