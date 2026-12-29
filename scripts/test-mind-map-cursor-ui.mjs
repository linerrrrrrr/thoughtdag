import assert from 'node:assert/strict';
import { expectCursor } from './fixtures/cursor.mjs';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  const topic = page.locator('[data-mindmap-topic][data-node-id="branch"]');
  const toolbar = page.locator('[data-mindmap-toolbar]');
  const fold = toolbar.locator('[data-topic-action="fold"]');
  const child = page.locator('[data-mindmap-topic][data-node-id="child"]');
  const center = locator => locator.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  const move = ({ x, y }, steps = 1) => page.mouse.move(x, y, { steps });
  async function hit(locator, p, expected, label) {
    const actual = await locator.evaluate((owner, { x, y }) => {
      const el = document.elementFromPoint(x, y);
      return [getComputedStyle(owner).visibility, owner.contains(el), el && getComputedStyle(el).cursor];
    }, p);
    assert.deepEqual(actual, ['visible', true, expected], label);
  }
  await page.evaluate(async () => {
    const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
    const template = buildContentNode('markdown', { x: 0, y: 0 }, { question: '分支主题' });
    window.seedTopics = ({ side, zoom, selected, arrangement, draggable }) => {
      document.activeElement?.blur();
      const sign = side === 'right' ? 1 : -1;
      const wire = arrangement === 'wire';
      const color = '#7C5CDB';
      const nodes = ['parent', 'branch', 'child'].map((id, index) => ({
        ...template, id, width: 150, draggable, selected: id === 'branch' && selected,
        position: { x: sign * [-310, 0, wire ? 310 : -270][index], y: index === 2 && !wire ? 145 : 0 },
        data: { ...template.data, layoutDirection: 'horizontal', mindMap: {
          color, side, folded: id === 'branch' && arrangement === 'folded',
        } },
      }));
      const edges = nodes.slice(1).map(({ id }, i) => ({
        id: 'to-' + id, type: 'smoothstep', source: nodes[i].id, target: id,
        data: { mindMap: true, isBidirectional: true }, style: { stroke: color, strokeWidth: 3 },
      }));
      window.__store.setState({ nodes, edges, selectedNodeId: selected ? 'branch' : null, selectedNodeIds: selected ? ['branch'] : [] });
      return window.__rf.setViewport({ x: 825 - 75 * zoom, y: 480 - 18 * zoom, zoom }, { duration: 0 });
    };
  });
  async function seed(side, zoom, selected, arrangement, draggable = true) {
    await page.mouse.move(130, 170);
    await page.evaluate(options => window.seedTopics(options), { side, zoom, selected, arrangement, draggable });
    await topic.waitFor();
    await settle();
    assert.equal(await page.evaluate(() => window.__rf.getZoom()), zoom);
    assert.equal(await topic.getAttribute('data-topic-selected') === 'true', selected);
  }
  // Let the initial fit of the first non-empty graph finish before fixing the camera.
  await page.evaluate(() => window.seedTopics({ side: 'right', zoom: 1, arrangement: 'wire' }));
  await topic.waitFor();
  await page.waitForFunction(() => window.__rf.getNodes().every(n => n.measured?.height));
  await settle();
  const wire = page.locator('.react-flow__edge[data-id="to-child"]');
  const hitsCanvas = point => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('.react-flow__pane'), point);
  for (const side of ['left', 'right']) for (const zoom of [1, 2, 3.25]) {
    for (const arrangement of ['blank', 'wire', 'folded']) for (const selected of [false, true]) {
      await seed(side, zoom, selected, arrangement);
      const label = [side, zoom, arrangement, selected ? 'selected' : 'hover'].join(' ');
      const middle = await center(topic);
      await move(middle);
      await expectCursor(topic, 'draggable');
      await hit(topic, middle, 'grab', label);
      assert.equal(await topic.locator(':scope > button').count(), 0, label);
      assert.equal(await toolbar.isVisible(), selected, label);
      if (selected) assert.equal(await fold.getAttribute('aria-pressed'), String(arrangement === 'folded'), label);
      const port = topic.locator('[data-connection-role="source"][data-connection-side="' + side + '"]');
      const point = await center(port);
      await move(point);
      assert.equal(await port.evaluate(el => getComputedStyle(el).pointerEvents), 'none', label);
      assert.equal(await port.evaluate(el => getComputedStyle(el).visibility), 'hidden', label);
      const boundary = topic.locator('[data-resize-edge="' + side + '"]');
      if (selected) {
        const at = await center(boundary);
        await move(at);
        await hit(boundary, at, 'ew-resize', label + ' contour');
        assert.equal(await boundary.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
      } else assert.equal(await boundary.count(), 0);

      // The wire and empty canvas own the space just beyond the topic.
      const beyond = { x: point.x + (side === 'right' ? 1 : -1) * 27 * zoom, y: point.y };
      await move(beyond, 5);
      if (arrangement === 'wire') await hit(wire, beyond, 'pointer', label + ' wire');
      else assert.ok(await hitsCanvas(beyond), label + ' beside topic');
      const bottom = await center(topic.locator('[data-connection-role="source"][data-connection-side="bottom"]'));
      assert.ok(await hitsCanvas({ x: bottom.x, y: bottom.y + 20 * zoom }), label + ' below topic');
    }
  }
  await seed('right', 1, false, 'wire');
  const origin = await center(topic);
  await move(origin);
  await page.mouse.down();
  await move({ x: origin.x + 50, y: origin.y + 30 }, 8);
  await settle();
  await hit(topic, await center(topic), 'grabbing', 'moving a branch');
  await page.mouse.up();
  await settle();
  await expectCursor(topic, 'draggable');
  await seed('right', 1, true, 'wire');
  const add = toolbar.locator('[data-topic-action="child"]');
  for (const control of [add, fold]) {
    await control.hover();
    await hit(control, await center(control), 'pointer', 'topic toolbar');
  }
  for (const folded of [true, false]) {
    await fold.click();
    await child.waitFor({ state: folded ? 'hidden' : 'visible' });
    assert.equal(await fold.getAttribute('aria-pressed'), String(folded));
    assert.equal(await topic.locator(':scope > button').count(), 0);
  }
  await topic.click();
  const beforePan = await page.evaluate(() => window.__rf.getViewport());
  await page.keyboard.down('Space');
  await settle();
  await page.mouse.move(390, 680);
  await page.mouse.down();
  await page.mouse.move(430, 700, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await settle();
  assert.notEqual(await page.evaluate(() => window.__rf.getViewport().x), beforePan.x);
  assert.equal(await fold.getAttribute('aria-pressed'), 'false', 'Space-drag only pans the canvas');
  const ports = topic.locator('[data-connection-role="source"]');
  assert.equal(await ports.count(), 4);
  for (const port of await ports.all()) {
    await move(await center(port));
    assert.equal(await port.evaluate(el => getComputedStyle(el).visibility), 'hidden');
    const side = await port.getAttribute('data-connection-side');
    const edge = topic.locator('[data-resize-edge="' + side + '"]');
    await hit(edge, await center(edge), ['left', 'right'].includes(side) ? 'ew-resize' : 'ns-resize', 'resize ' + side);
  }
  await topic.dblclick();
  const input = topic.locator('[data-topic-input]');
  await input.hover();
  await hit(input, await center(input), 'text', 'rename');
  await input.fill('Topic');
  await input.press('End');
  await input.press('Space');
  assert.equal(await input.inputValue(), 'Topic ');
  assert.ok(await child.isVisible(), 'Editing a title cannot fold its children');
  await page.keyboard.press('Escape');
  await seed('left', 1, false, 'blank', false);
  await expectCursor(topic, 'neutral');
  await topic.hover();
  assert.equal(await toolbar.count(), 0);
  console.log('PASS mind map perimeter, toolbar, fold/expand, quiet resize, editing and locked topic');
}, undefined, { init: () => localStorage.setItem('thoughtdag.lighting', 'dark') });
