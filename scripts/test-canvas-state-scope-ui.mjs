// Check style invalidation, independently of the machine's rendering speed.
import assert from 'node:assert/strict';
import { withInteractionApp } from './fixtures/interaction-app.mjs';

await withInteractionApp(async (page, settle) => {
  await page.evaluate(() => {
    const nodes = Array.from({ length: 12 }, (_, index) => ({
      id: 'scope-' + index, type: 'thought', dragHandle: '.drag-handle',
      position: { x: index % 4 * 360, y: Math.floor(index / 4) * 285 }, width: 340, height: 260,
      data: {
        question: 'Question ' + index, response: 'Answer', responses: ['Answer'], responseIndex: 0,
        isLoading: false, isCollapsed: false, isEditing: false, isEditingResponse: false, tokenCount: 8,
        highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
        roleMode: 'inherit', ...(index === 0 ? { interruptedResponses: [true], questionHeightRatio: .6 } : {}),
      },
    }));
    window.__store.setState({ nodes, edges: [], selectedNodeId: null, selectedNodeIds: [],
      history: [{ nodes, edges: [] }], historyIndex: 0 });
  });
  await page.waitForFunction(() => window.__rf.getNodes().every(node => node.measured?.height));
  await page.evaluate(() => window.__rf.setViewport({ x: 50, y: 95, zoom: 1 }, { duration: 0 }));
  const editor = page.locator('[data-canvas-question-editor]');
  await editor.waitFor();
  // A positive control proves the trace can detect a canvas-wide style change.
  await page.addStyleTag({ content: '.scope-calibration * { outline-offset: 37px !important }' });
  const client = await page.context().newCDPSession(page);
  const marks = new Map(), updates = [];
  client.on('Tracing.dataCollected', ({ value }) => {
    for (const { name, ts, args } of value) {
      if (name.startsWith('scope/')) marks.set(name, ts);
      if (name === 'UpdateLayoutTree') updates.push([ts, args.elementCount ?? args.data?.elementCount ?? args.beginData?.elementCount]);
    }
  });
  // Exercise real transitions before measuring the next local edit. Chromium
  // may retain broad style dependencies even after a drag or portal closes.
  const connect = async () => {
    const card = index => page.locator(`.react-flow__node[data-id="scope-${index}"]`);
    const port = (index, role, side) => card(index).locator(`[data-connection-role="${role}"][data-connection-side="${side}"]`);
    const center = async locator => {
      const box = await locator.boundingBox();
      assert.ok(box);
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    await card(5).hover();
    await page.mouse.move(...await center(port(5, 'source', 'right')));
    await page.mouse.down();
    await page.mouse.move(...await center(card(6)), { steps: 6 });
    await page.locator('body.tdag-connecting').waitFor();
    const target = port(6, 'target', 'left');
    await page.mouse.move(...await center(target), { steps: 6 });
    await page.locator('[data-connection-snapped] .connectingto.valid').waitFor();
    await page.mouse.up();
    await page.locator('[data-connection-snapped], body.tdag-connecting').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.__store.getState().edges.length), 1);
    await page.mouse.move(10, 10);
  };
  const closePortal = async () => {
    await page.evaluate(async () => {
      (await window.__importLive('/src/lib/appearance.ts')).useAppearance.getState().setLighting('dark', { persist: false });
      window.__ui.getState().setShareDialogOpen(true);
    });
    const dialog = page.locator(':root[data-theme="dark"] [data-share-dialog]');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  };
  const samples = [];
  await client.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing' });
  try {
    for (const [state, count, transition] of [
      ['initial', 0], ['single', 1], ['multiple', 2], ['cleared', 0],
      ['after-connection', 0, connect], ['after-dark-dialog', 0, closePortal],
    ]) {
      if (transition) await transition();
      await page.evaluate(count => {
        const store = window.__store.getState();
        store.setSelectedNodeIds(store.nodes.slice(0, count).map(node => node.id));
      }, count);
      await settle();
      assert.equal(await page.locator('.react-flow__node.selected').count(), count);
      assert.equal(await page.locator('[data-selection-resizer]').count(), Number(count > 1));
      const sample = await editor.evaluate((field, state) => {
        const canvas = field.closest('.react-flow');
        const frame = field.closest('[data-editor-frame]');
        const card = field.closest('.react-flow__node');
        const flush = () => field.getBoundingClientRect();
        field.blur();
        flush();
        const measure = (phase, change) => {
          const key = 'scope/' + state + '/' + phase;
          performance.mark(key);
          change();
          flush();
          performance.mark(key + '/end');
        };
        const calibrate = (name, target) => {
          measure(name, () => target.classList.add('scope-calibration'));
          target.classList.remove('scope-calibration');
          flush();
        };
        calibrate('graph', canvas.querySelector('.react-flow__nodes'));
        calibrate('card', card);
        measure('focus', () => field.focus({ preventScroll: true }));
        const focused = field === document.activeElement;
        measure('blur', () => field.blur());
        measure('disable', () => { field.disabled = true; });
        const opacity = Number(getComputedStyle(frame).opacity);
        measure('enable', () => { field.disabled = false; });
        measure('invalid', () => field.setAttribute('aria-invalid', 'true'));
        const error = getComputedStyle(frame).borderColor;
        measure('reset', () => field.removeAttribute('aria-invalid'));
        const toggle = card.querySelector('[data-node-metadata-toggle]');
        const expanded = toggle.getAttribute('aria-expanded');
        measure('expand', () => toggle.setAttribute('aria-expanded', 'true'));
        measure('collapse', () => toggle.setAttribute('aria-expanded', expanded));
        return { state, mounted: canvas.querySelectorAll('.react-flow__node').length,
          focused, dimmed: opacity < Number(getComputedStyle(frame).opacity),
          errorBorder: error !== getComputedStyle(frame).borderColor };
      }, state);
      samples.push(sample);
    }
  } finally {
    const complete = new Promise(resolve => client.once('Tracing.tracingComplete', resolve));
    await client.send('Tracing.end');
    await complete;
    await client.detach();
  }
  for (const sample of samples) {
    const { state, mounted, focused, dimmed, errorBorder } = sample;
    assert.ok(mounted >= 8 && focused && dimmed && errorBorder, JSON.stringify(sample));
    const affected = phase => {
      const key = 'scope/' + state + '/' + phase;
      const start = marks.get(key), end = marks.get(key + '/end');
      assert.ok(start < end, key + ' is missing trace markers');
      const counts = updates.filter(([ts]) => start <= ts && ts < end).map(([, count]) => count);
      assert.ok(counts.length && counts.every(Number.isFinite), key + ' did not record a style update');
      return Math.max(...counts);
    };
    const graph = affected('graph'), card = affected('card');
    const local = Object.fromEntries(['focus', 'blur', 'disable', 'enable', 'invalid', 'reset', 'expand', 'collapse'].map(name => [name, affected(name)]));
    // Compare against the same card in this browser, not a time budget or
    // a fraction of the canvas (which gets more lenient as the graph grows).
    assert.ok(graph > card && card > 0, 'Calibration did not distinguish the card from the graph');
    assert.ok(Math.max(...Object.values(local)) <= card, JSON.stringify({ state, graph, card, local }));
    console.log('PASS local editor styles', state, { graph, card, ...local });
  }
});
