// Real drags on an isolated canvas. The fixture blocks disk access and model calls.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  const card = id => page.locator(`.react-flow__node[data-id="${id}"]`);
  const port = (id, role, side) => card(id).locator(`[data-connection-role="${role}"][data-connection-side="${side}"]`);
  const reset = async (from, to, mode = 'free') => {
    await page.evaluate(async ([from, to, mode]) => {
      const { buildContentNode } = await window.__importLive('/src/lib/content.ts');
      const { useConnectionLayoutPreferences } = await window.__importLive('/src/lib/connection-layout-preferences.ts');
      useConnectionLayoutPreferences.setState({ settings: { enabled: mode === 'fixed', layout: 'sidebar', showAttachments: true } });
      const make = (id, kind, x) => {
        const topic = kind === 'topic';
        const node = buildContentNode('markdown', { x, y: 200 }, { question: 'SOURCE_' + id });
        node.data.stepKind = topic ? 'markdown' : ['chat', 'agent'].includes(kind) ? undefined : kind;
        node.id = id;
        node.width = topic ? 184 : 380;
        node.height = topic ? 52 : 300;
        node.measured = { width: node.width, height: node.height };
        node.data.layoutDirection = 'horizontal';
        if (topic) node.data.mindMap = { color: '#6458c6' };
        if (kind === 'agent') node.data.executionKind = 'codex';
        if (kind === 'markdown') Object.assign(node.data, {
          question: '# First\nOUTSIDE_SECTION\n# Second\nCHOSEN_PASSAGE\nSECTION_TAIL',
          highlights: [{ id: 'focus', text: 'CHOSEN_PASSAGE' }],
        });
        if (kind === 'file') node.data.attachments = [{ id: 'att-' + id, type: 'text/plain', name: 'notes.txt', content: 'FILE_' + id }];
        return node;
      };
      const nodes = [make('a', from, 120), make('b', to, 875)];
      window.__canvasEditing.getState().reset();
      window.__store.setState({ nodes, edges: [], history: [{ nodes, edges: [] }], historyIndex: 0,
        selectedNodeId: null, selectedNodeIds: [] });
      await window.__rf.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 });
    }, [from, to, mode]);
    await settle();
    await settle();
  };
  const drag = async (origin, destination) => {
    await origin.hover();
    const start = await origin.boundingBox();
    const end = destination ? await destination.boundingBox() : { x: 1420, y: 570, width: 0, height: 0 };
    assert.ok(start && end, 'Expected an output port and a drop target');
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
    await page.mouse.up();
    await settle();
  };
  const edges = () => page.evaluate(async () => {
    const { edgeRelation } = await window.__importLive('/src/lib/graph.ts');
    return window.__store.getState().edges.map(e => ({ ...e, role: edgeRelation(e) }));
  });
  const output = () => port('a', 'source', 'right');
  const input = () => port('b', 'target', 'left');
  const subjectDrag = async (id, destination, action = 'associate') => {
    await page.evaluate(id => window.__store.getState().setSelectedNodeId(id), id);
    await settle();
    await drag(page.locator('[data-topic-action="' + action + '"]'), destination);
  };
  const expectDrag = async (from, to, expected, hit = 'body', mode = 'free') => {
    await reset(from, to, mode);
    const destination = hit === 'port' ? input() : hit === 'body' ? card('b') : hit === 'blank' ? null : card('b').locator(hit);
    if (from === 'topic') await subjectDrag('a', destination);
    else await drag(output(), destination);
    const wires = await edges();
    const name = `${from} to ${to} (${mode}, ${hit})`;
    assert.deepEqual(wires.map(e => e.role), expected ? [expected] : [], name);
    if (expected) {
      assert.equal(wires[0].source, 'a', name);
      assert.equal(wires[0].target, 'b', name);
      const line = page.locator(`[data-graph-edge="${wires[0].id}"][data-edge-purpose="${expected}"] .react-flow__edge-path`);
      assert.ok(await line.evaluate(path => path.getTotalLength() > 0), name + ' must be visible');
    }
  };

  const materials = ['file', 'link', 'markdown'];
  const roles = ['chat', 'agent', 'python', 'notebook-cell', 'cli', ...materials, 'topic'];
  for (const from of roles) {
    for (const to of roles) {
      const forbidden = (from === 'topic' && ['agent', 'chat'].includes(to))
        || (to === 'topic' && ['agent', 'chat'].includes(from));
      const expected = forbidden ? null
        : from === 'topic' || to === 'topic' || materials.includes(to) ? 'association' : 'reference';
      await expectDrag(from, to, expected);
    }
  }
  console.log('PASS all', roles.length ** 2, 'directed pairs including distinct nodes of the same role');
  assert.ok(!(await edges())[0].data.mindMap);
  await subjectDrag('b', card('a'));
  assert.equal((await edges()).length, 1, 'association cannot be duplicated in reverse');
  await reset('topic', 'topic');
  await subjectDrag('b', card('a'), 'reparent');
  const joined = await edges();
  assert.equal(joined.length, 1);
  assert.equal(joined[0].data.mindMap, true);
  assert.equal(joined[0].role, 'bidirectional');
  assert.equal(joined[0].source, 'a');
  assert.equal(joined[0].target, 'b');
  await subjectDrag('a', card('b').locator('.mind-map-topic-label'), 'associate');
  assert.deepEqual(await edges(), joined, 'a branch must not also become an association');
  const reverse = await page.evaluate(async () => {
    const { reparentTopic } = await window.__importLive('/src/lib/mind-map.ts');
    const { topicLinkTargets } = await window.__importLive('/src/lib/mind-map-links.ts');
    const { nodes, edges } = window.__store.getState();
    reparentTopic('a', 'b');
    return topicLinkTargets(nodes, edges, 'a', 'reparent')('b').error;
  });
  assert.equal(reverse, 'childCycle');
  assert.deepEqual(await edges(), joined, 'reverse hierarchy gestures cannot create cycles');
  console.log('PASS ordinary and runnable cards, materials, topics and hierarchy cycles');

  await expectDrag('chat', 'file', 'association', 'port');
  await drag(output(), card('b'));
  assert.equal((await edges()).length, 1, 'card and port drags identify the same connection');
  const change = relation => page.evaluate(relation => {
    const state = window.__store.getState();
    return state.updateSelectedEdges([state.edges[0].id], { relation });
  }, relation);
  const incoming = id => page.evaluate(async id => {
    const { buildIncomingContext } = await window.__importLive('/src/store/context-builder.ts');
    const { nodes, edges } = window.__store.getState();
    return buildIncomingContext(id, nodes, edges).messages.map(m => m.content).join('\n');
  }, id);
  assert.doesNotMatch(await incoming('b'), /SOURCE_a/);
  assert.equal((await change('bidirectional')).error, 'restricted');
  assert.ok((await change('continue')).ok);
  await settle();
  assert.doesNotMatch(await incoming('a'), /FILE_b/);
  assert.match(await incoming('b'), /SOURCE_a/);
  await page.evaluate(() => window.__store.getState().undo());
  assert.equal((await edges())[0].role, 'association');
  console.log('PASS material target ports, one-way context and undo');

  await expectDrag('chat', 'frame', null, '[data-frame-header]');
  assert.equal(await card('b').locator('[data-connection-role]').count(), 0);
  await expectDrag('topic', 'frame', null, '[data-frame-header]');
  await expectDrag('chat', 'file', null, 'body', 'fixed');
  await expectDrag('chat', 'file', 'association', 'port', 'fixed');
  await expectDrag('topic', 'chat', null, 'body', 'fixed');
  await expectDrag('topic', 'chat', null, '[data-node-input-region]', 'fixed');
  await expectDrag('chat', 'topic', null, 'body', 'fixed');
  await expectDrag('chat', 'python', 'reference', 'port', 'fixed');
  assert.ok((await change('continue')).ok);
  assert.equal((await edges())[0].role, 'continue');
  console.log('PASS frames, fixed input restrictions and explicit purpose changes');

  for (const kind of ['chapter', 'highlight']) {
    const mark = () => card('a').locator(`[data-ruler-kind="${kind}"]`).last();
    const key = kind === 'chapter' ? 'chapterHandle' : 'highlightHandle';
    await reset('markdown', 'chat');
    await drag(mark(), card('b'));
    const [legacy] = await edges();
    assert.equal(legacy.role, kind === 'chapter' ? 'reference' : 'continue');
    assert.equal(legacy.sourceHandle, await mark().getAttribute('data-overview-ruler-mark'));
    for (const target of ['topic', 'file']) {
      await reset('markdown', target);
      const handle = await mark().getAttribute('data-overview-ruler-mark');
      await drag(mark(), card('b'));
      await drag(mark(), input());
      const wires = await edges();
      assert.equal(wires.length, 1, 'duplicate range gestures must leave one edge');
      const [wire] = wires;
      assert.equal(wire.role, 'association');
      assert.equal(wire.sourceHandle, handle);
      assert.equal(wire.data[key], handle);
      assert.doesNotMatch(await incoming('b'), /OUTSIDE_SECTION|CHOSEN_PASSAGE|SECTION_TAIL/);
      if (target === 'topic') {
        for (const role of ['reference', 'continue', 'bidirectional']) assert.equal((await change(role)).error, 'restricted');
        continue;
      }
      assert.ok((await change('reference')).ok);
      const text = await incoming('b');
      assert.match(text, /CHOSEN_PASSAGE/);
      assert.doesNotMatch(text, /OUTSIDE_SECTION/);
      assert.equal(text.includes('SECTION_TAIL'), kind === 'chapter');
      for (const role of ['continue', 'bidirectional']) assert.equal((await change(role)).error, 'restricted');
      const { copy, copiedText } = await page.evaluate(async () => {
        const { buildIncomingContext } = await window.__importLive('/src/store/context-builder.ts');
        const state = window.__store.getState();
        state.setEdgeStructural(state.edges[0].id, true);
        state.duplicateSelection(['a', 'b']);
        const { nodes, edges } = window.__store.getState();
        const copy = edges[1];
        const copiedText = buildIncomingContext(copy.target, nodes, edges).messages.map(m => m.content).join('\n');
        state.undo();
        return { copy, copiedText };
      });
      assert.equal((await edges())[0].role, 'reference');
      assert.equal(copy.sourceHandle, copy.data[key]);
      if (kind === 'highlight') assert.notEqual(copy.sourceHandle, handle);
      assert.match(copiedText, /CHOSEN_PASSAGE/);
      await page.evaluate(() => window.__store.setState(s => ({ nodes: s.nodes.map(n => n.id === 'a'
        ? { ...n, data: { ...n.data, highlights: [], question: 'UNRELATED_REPLACEMENT_TEXT' } } : n) })));
      assert.doesNotMatch(await incoming('b'), /UNRELATED_REPLACEMENT_TEXT|CHOSEN_PASSAGE/);
    }
  }
  console.log('PASS chapter and highlight scope through activation, copy, conversion attempts and deleted marks');
});
