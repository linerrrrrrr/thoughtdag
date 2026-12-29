import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  const topic = id => page.locator('[data-mindmap-topic][data-node-id="' + id + '"]');
  const title = id => topic(id).locator('.mind-map-topic-label');
  const tool = key => page.locator('[data-topic-action="' + key + '"]');
  const input = page.locator('[data-topic-input]');
  const preview = page.locator('[data-topic-gesture]');
  const center = async target => {
    const b = await target.boundingBox();
    assert.ok(b, String(target));
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const drag = async (from, to, check) => {
    const goal = Array.isArray(to) ? to : await center(to);
    await page.mouse.move(...await center(from));
    await page.mouse.down();
    await page.mouse.move(...goal, { steps: 12 });
    await settle();
    await check?.();
    await page.mouse.up();
    await settle();
  };
  const graph = () => page.evaluate(() => {
    const { nodes, edges } = window.__store.getState();
    return {
      nodes: Object.fromEntries(nodes.map(n => [n.id, { ...n.position, width: n.width }])),
      parents: Object.fromEntries(edges.filter(e => e.data?.mindMap).map(e => [e.target, e.source])),
      links: edges.filter(e => e.data?.isAssociation).map(e => [e.source, e.target]),
      original: edges.find(e => e.id === 'incoming')?.data,
    };
  });
  const seed = async (selected = 'branch', zoom = 1) => {
    await page.mouse.move(130, 134);
    await page.evaluate(async ([selected, zoom]) => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const { useCanvasEditing } = await window.__importLive('/src/lib/canvas-editing.ts');
      useCanvasEditing.getState().setSelectionRegion(null);
      document.activeElement?.blur();
      const nodes = [
        ['root', 214, 424], ['branch', 542, 218], ['child', 910, 218], ['other', 542, 614], ['map', 938, 633],
      ].map(([id, x, y]) => {
        const n = buildContentNode('markdown', { x, y }, { question: id });
        return { ...n, id, selected: selected === id, width: 140, data: { ...n.data,
          layoutDirection: 'horizontal', mindMap: { color: '#7C5CDB', fixedWidth: true } } };
      });
      const edges = [['root', 'branch'], ['branch', 'child'], ['root', 'other']].map(([source, target], i) => ({
        source, target, id: i ? 'to-' + target : 'incoming', type: 'smoothstep', style: { stroke: '#7C5CDB', strokeWidth: 3 },
        data: { mindMap: true, isBidirectional: true, label: i ? undefined : '逐日记录', route: 'orthogonal' },
      }));
      window.__store.setState({ nodes, edges, selectedNodeId: selected, selectedNodeIds: selected ? [selected] : [],
        history: [], historyIndex: -1 });
      window.__store.getState().pushHistory();
      await window.__rf.setViewport({ x: 90, y: 88, zoom });
    }, [selected, zoom]);
    await title('branch').waitFor();
    await settle();
  };
  const undo = async () => { await page.keyboard.press('Control+z'); await settle(); };
  const redo = async () => { await page.keyboard.press('Control+Shift+z'); await settle(); };
  const shot = async name => {
    if (process.env.TOPIC_OUTPUT) await page.screenshot({ path: process.env.TOPIC_OUTPUT + '/gesture-' + name + '.png' });
  };
  try {
    await seed(null);
    await page.waitForFunction(() => window.__rf.getNodes().every(n => n.measured?.height));
    assert.equal(await topic('branch').locator('[data-resize-edge]').count(), 0);
    await seed();
    await tool('associate').waitFor();
    assert.equal(await tool('rename').count(), 0);
    await shot('tools');
    const first = await graph();
    const selectedTopic = topic('branch');
    const size = await selectedTopic.boundingBox();
    for (const side of ['right', 'bottom', 'left', 'top', 'top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      const grip = selectedTopic.locator('[data-resize-edge="' + side + '"]');
      const [gx, gy] = await center(grip);
      const dx = side.includes('left') ? -65 : side.includes('right') ? 65 : 0;
      const dy = side.includes('top') ? -24 : side.includes('bottom') ? 24 : 0;
      await drag(grip, [gx + dx, gy + dy], async () => {
        assert.equal(await page.locator('[data-mindmap-toolbar], [data-topic-gesture], [data-topic-drop]').count(), 0);
        assert.equal(await grip.getAttribute('data-resize-active'), 'true', side);
        assert.deepEqual(await page.locator('[data-resize-edge], [data-alignment-size-label], [data-mindmap-topic] .react-flow__handle')
          .evaluateAll(items => items.filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
            .map(el => el.getAttribute('data-resize-edge') || el.className)), [], side);
        if (side === 'right') await shot('size');
      });
      const changed = await selectedTopic.boundingBox();
      if (dx) assert.ok(changed.width > size.width + 50, side);
      if (dy) assert.ok(changed.height > size.height + 8, side);
      await undo();
      assert.deepEqual(await graph(), first);
      assert.deepEqual(await selectedTopic.boundingBox(), size, side);
    }
    console.log('PASS selection-gated quiet resize on all eight sides and corners, undo');
    await drag(title('branch'), title('other'), async () => {
      assert.equal(await topic('other').getAttribute('data-topic-drop'), 'ready');
      await shot('reparent');
    });
    const moved = await graph();
    assert.equal(moved.parents.branch, 'other');
    assert.equal(moved.parents.child, 'branch');
    assert.deepEqual(moved.nodes, first.nodes);
    assert.deepEqual(moved.original, first.original);
    await undo(); assert.deepEqual(await graph(), first);
    await redo(); assert.deepEqual(await graph(), moved);
    await seed();
    await drag(title('branch'), title('other'), async () => { await page.keyboard.press('Escape'); await settle(); });
    assert.deepEqual(await graph(), first);
    await drag(title('branch'), title('other'), async () => { await page.keyboard.down('Control'); });
    await page.keyboard.up('Control');
    const plain = await graph();
    assert.deepEqual(plain.parents, first.parents);
    assert.notDeepEqual(plain.nodes.branch, first.nodes.branch);
    await seed();
    await page.evaluate(async () => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const card = buildContentNode('file', { x: 468, y: 600 }, { question: 'Cover' });
      window.__store.setState(s => ({ nodes: [...s.nodes, { ...card, id: 'cover', zIndex: 40, width: 280, height: 180 }] }));
    });
    await settle();
    // Topics normally sit above ordinary cards. Simulate a transient raised
    // foreground without changing which single topic owns the drag.
    await page.locator('.react-flow__node[data-id="cover"]').evaluate(el => { el.style.zIndex = '500'; });
    const under = await center(title('other'));
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.react-flow__node')?.dataset.id, under), 'cover');
    await drag(title('branch'), under, async () => {
      assert.equal(await page.locator('[data-topic-drop]').count(), 0);
    });
    assert.deepEqual((await graph()).parents, first.parents);
    console.log('PASS drag reassign, stable locations and labels, cancel, Ctrl move and overlapping foreground card');
    const prompts = [];
    page.on('dialog', async prompt => { prompts.push(prompt.type()); await prompt.dismiss(); });
    const checkDirectJoin = async () => {
      assert.deepEqual(prompts, []);
      assert.equal(await page.locator('[role=dialog]:visible, [role=alertdialog]:visible, dialog[open]').count(), 0);
    };
    await seed('map');
    await tool('reparent').click();
    await page.mouse.move(...await center(title('other')));
    await settle();
    assert.match(await preview.innerText(), /编号|number/);
    await page.mouse.click(...await center(title('other')));
    await settle();
    await checkDirectJoin();
    assert.equal((await graph()).parents.map, 'other');
    await undo(); assert.deepEqual(await graph(), first);
    await seed('map');
    await drag(title('map'), title('branch'));
    await checkDirectJoin();
    assert.equal((await graph()).parents.map, 'branch');
    assert.deepEqual((await graph()).nodes, first.nodes);
    const restoredGraph = () => page.evaluate(async () => {
      const { nodes, edges } = window.__store.getState();
      const { normalizeMindMapLinks, mindMapReferenceBlocks } = await window.__importLive('/src/lib/mind-map-context.ts');
      const restored = normalizeMindMapLinks(nodes, structuredClone(edges));
      const refs = mindMapReferenceBlocks(['root', 'map'], nodes, restored);
      return {
        links: restored.filter(e => e.data.isAssociation && !e.data.mindMap).map(e => [e.source, e.target]),
        roots: refs.map(r => r.id),
        tree: JSON.parse(refs[0].content.split('\n')[1]),
      };
    });
    const merged = await restoredGraph();
    assert.deepEqual(merged.roots, ['root']);
    assert.equal(merged.tree.topics.length, 5);
    assert.equal(merged.tree.relations.length, 4);
    await undo();
    assert.deepEqual(await graph(), first);
    assert.deepEqual((await restoredGraph()).roots, ['root', 'map']);
    await seed('map');
    await tool('reparent').press('Enter');
    await tool('reparent').press('ArrowRight');
    await preview.waitFor();
    await tool('reparent').press('Enter');
    await settle();
    assert.equal((await graph()).parents.map, 'root');
    await checkDirectJoin();
    await undo();
    assert.deepEqual(await graph(), first);
    await seed('root');
    await drag(tool('reparent'), title('map'));
    await checkDirectJoin();
    const joined = await graph();
    assert.deepEqual(joined.parents, { ...first.parents, root: 'map' });
    assert.deepEqual(joined.nodes, first.nodes);
    assert.deepEqual((await restoredGraph()).roots, ['map']);
    await undo();
    assert.deepEqual(await graph(), first);
    console.log('PASS direct join by click, title drop, button drag or keyboard, no confirmation');
    await seed();
    await tool('associate').click();
    await page.mouse.click(...await center(title('other')));
    await settle();
    assert.deepEqual((await graph()).parents, first.parents);
    assert.deepEqual((await graph()).links, [['branch', 'other']]);
    const restored = await restoredGraph();
    assert.deepEqual(restored.links, [['branch', 'other']]);
    assert.equal(restored.tree.relations.length, 3);
    for (const action of ['associate', 'reparent']) {
      await tool(action).click();
      await page.mouse.click(...await center(title('other')));
      assert.equal(await preview.getAttribute('data-topic-hit'), 'blocked');
      await tool(action).click();
      await preview.waitFor({ state: 'detached' });
      assert.deepEqual((await graph()).links, restored.links);
      assert.deepEqual((await graph()).parents, first.parents);
    }
    await undo(); assert.deepEqual(await graph(), first);
    await tool('reparent').click();
    await page.mouse.click(...await center(title('child')));
    await settle();
    assert.deepEqual(await graph(), first);
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached' });
    await drag(tool('associate'), title('other'));
    assert.equal((await graph()).links.length, 1);
    await undo();
    await page.keyboard.down('Shift');
    await drag(title('branch'), title('other'));
    await page.keyboard.up('Shift');
    assert.equal((await graph()).links.length, 1);
    await seed();
    await title('other').click({ modifiers: ['Control'] });
    await page.locator('[data-topic-pair]').click();
    assert.equal((await graph()).links.length, 1);
    console.log('PASS association by click, drag, shortcut and pair. Cycles rejected.');
    await seed();
    const branch = await topic('branch').boundingBox();
    const x = branch.x + branch.width, y = branch.y + branch.height / 2;
    await tool('associate').click();
    await page.mouse.click(x, y);
    await settle();
    assert.equal(await preview.getAttribute('data-topic-hit'), 'start');
    const guide = page.locator('[data-topic-guide] path');
    let last;
    for (let i = 0; i <= 64; i++) {
      const angle = i * Math.PI / 32;
      const to = [x - branch.width / 2 + 205 * Math.cos(angle), y + 146 * Math.sin(angle)];
      // Observe the first frame after the browser dispatches this move.
      // CDP can acknowledge it before the page has received pointermove.
      await guide.evaluate(line => {
        window.__nextTopicFrame = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Missing preview frame')), 3000);
          window.addEventListener('pointermove', () => requestAnimationFrame(() => {
            clearTimeout(timer);
            const matrix = line.getScreenCTM(), length = line.getTotalLength();
            resolve([0, .25, .5, .75, 1].map(f => {
              const p = line.getPointAtLength(f * length).matrixTransform(matrix);
              return [p.x, p.y];
            }));
          }), { capture: true, once: true });
        });
      });
      await page.mouse.move(...to);
      const points = await page.evaluate(() => window.__nextTopicFrame);
      const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      assert.ok(distance(points[0], [x, y]) < 1, 'Preview origin changed at frame ' + i);
      assert.ok(distance(points[4], to) < 1.6, 'Free tip snapped at frame ' + i);
      if (last) {
        const jump = Math.max(...points.map((p, j) => distance(p, last[j])));
        assert.ok(jump <= 2 * distance(points[4], last[4]) + 2, JSON.stringify({ i, jump, last, points }));
      }
      last = points;
    }
    await page.mouse.click(947, 530);
    await input.waitFor();
    const independent = await graph();
    const rootId = independent.links[0][1];
    assert.equal(independent.parents[rootId], undefined);
    assert.deepEqual(independent.links, [['branch', rootId]]);
    await input.press('Escape');
    await undo();
    assert.deepEqual(await graph(), first);
    await seed();
    await page.mouse.move(...await center(tool('child')));
    await page.mouse.down();
    await page.mouse.move(952, 513);
    await page.mouse.up();
    await input.waitFor();
    assert.equal(Object.keys((await graph()).nodes).length, 6);
    await input.press('Escape');
    console.log('PASS 65-frame sweep, stable anchor and free tip, associated independent topic and single-move placement');
    for (const action of ['child', 'sibling']) {
      for (const zoom of [.75, 1, 1.17]) {
        await seed('branch', zoom);
        const goal = [780, 502];
        await drag(tool(action), goal, async () => {
          assert.ok(await preview.isVisible());
          await shot(action);
        });
        await input.waitFor();
        const active = page.locator('[data-topic-selected]');
        const pos = await center(active);
        assert.ok(Math.hypot(pos[0] - goal[0], pos[1] - goal[1]) < 3, JSON.stringify({ action, pos, goal, zoom }));
        const id = await active.getAttribute('data-node-id');
        assert.equal((await graph()).parents[id], action === 'child' ? 'branch' : 'root');
        await input.press('Escape');
        await seed('branch', zoom);
        await drag(tool(action), goal, async () => { await page.keyboard.press('Escape'); await settle(); });
        assert.deepEqual(await graph(), first);
        await drag(tool(action), goal, async () => { await page.mouse.move(...await center(tool(action)), { steps: 4 }); });
        assert.deepEqual(await graph(), first);
      }
      await seed();
      await tool(action).click();
      await input.waitFor();
      const target = await center(input);
      await input.press('Escape');
      await seed();
      await page.keyboard.press(action === 'child' ? 'Tab' : 'Enter');
      await input.waitFor();
      assert.deepEqual(await center(input), target);
      await input.press('Escape');
    }
    console.log('PASS pointer placement and cancellation at three scales, click matches Tab and Enter');
  } catch (error) {
    await shot('failure');
    console.log('Failure state', await graph(), await preview.allTextContents());
    throw error;
  }
});
