#!/usr/bin/env node
// Formatting edits are atomic, ratio-aware, spatial, and undoable.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { applyNodeChanges } from '@xyflow/react';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'tdag-geometry-'));
const bundle = join(temporary, 'geometry.mjs');
const stubs = {
  'condense-guard': 'export const condenseGuard = () => false;',
  'ui-store': 'export const toast = () => ""; export const useUiStore = { getState: () => ({}) };',
  'use-models': 'export const getCachedModels = () => null;',
  'agent-runtime': 'export const runtimeOf = () => null;',
  i18n: 'export const t = (key) => key; export const fmt = (text) => text;',
  'context-builder': 'export const referenceBlockContent = () => ""; export const upstreamFingerprint = () => ""; export const buildContext = () => ({messages: []});',
  streaming: 'export const activeAbortControllers = new Map();',
  canonical: 'export const unsubscribeOrphanedSessions = () => {};',
  'stale-judge': 'export const judgeStaleness = () => {};',
  projects: 'export const useProjects = { getState: () => ({ activeId: "test-project" }), subscribe: () => () => {} };',
};
let failures = 0, passes = 0;
function test(label, run) {
  try { run(); passes++; console.log(`PASS ${label}`); }
  catch (error) { failures++; console.error(`FAIL ${label}\n${error.stack}`); }
}

try {
  await build({
    stdin: { contents: `
      export * from './lib/node-geometry';
      export { resizeEdges } from './lib/resize-controls';
      export { contentHeightKey, registerNodeContentHeightMeasure, measureConversationContentHeight, withInitialQuestionHeight } from './lib/node-content-height';
      import { create } from 'zustand';
      import { persist } from 'zustand/middleware';
      import { createNodeSlice } from './store/slices/nodes';
      import { createHistorySlice } from './store/slices/history';
      import { createNodeMeasurements } from './store/node-measurements';
      export { onlyObservedDimensions, editedNodesChanged } from './store/node-measurements';
      const slices = (...args) => ({ ...createNodeSlice(...args), ...createHistorySlice(...args), events: [], logEvent: () => {} });
      export const makeStore = storage => create((set, get, api) => {
        const state = (...args) => ({ ...slices(...args), ...createNodeMeasurements(set) });
        return (storage ? persist(state, { name: 'geometry', storage, skipHydration: true }) : state)(set, get, api);
      });
    `, resolveDir: join(root, 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env.VITE_API_BASE': '""', 'import.meta.env.DEV': 'false' },
    plugins: [{ name: 'unrelated-runtime-stubs', setup(builder) {
      builder.onResolve({ filter: /(condense-guard|ui-store|use-models|agent-runtime|i18n|context-builder|streaming|stale-judge|projects)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    } }],
  });
  const { applySelectionGeometry: apply, createResizeGesture, effectiveNodeGeometry, nextRatioOrientation, nodeMaximumHeight, resizeSelectionBy,
    resizeFromEdge, restoreResizeGeometry, resizeEdges, newQuestionWidth, withInitialQuestionHeight, registerNodeContentHeightMeasure,
    measureConversationContentHeight, contentHeightKey, repeatsNodeMeasurements, onlyObservedDimensions, editedNodesChanged, makeStore } = await import(pathToFileURL(bundle).href);
  const node = (id, width = 600, height = 300, data = {}, x = 0, y = 0) => ({ id, type: 'thought', position: { x, y }, width, height, data: {
    question: id, response: 'answer', responses: ['answer'], responseIndex: 0,
    isCollapsed: false, isLoading: false, isEditing: false, isEditingResponse: false,
    attachments: [], highlights: [], tokenCount: 0, ...data,
  } });
  const sizes = nodes => nodes.map(({ width, height }) => [width, height]);

  test('folds respect zoom and explicit detail locks without moving descendants or overwriting fit', () => {
    for (const tier of ['work', 'map', 'glyph']) for (const detailLevel of [undefined, 'summary', 'compact', 'full']) {
      for (const isCollapsed of [false, true]) for (const stepKind of [undefined, 'todo']) {
        const store = makeStore();
        const source = node('a', 600, 500, { isCollapsed, detailLevel, stepKind, fitContentHeight: true,
          heightBeforeFit: { height: 420, lockAspectRatio: true }, overviewResizeHeight: 115 });
        source.height = undefined;
        source.measured = { width: 600, height: 843.75 };
        const child = node('b', 480, 240, {}, 240, 950);
        const nodes = [source, child], edges = [{ id: 'ab', source: 'a', target: 'b', data: {} }];
        store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
        const auto = !detailLevel && tier === 'work';
        const initial = auto ? isCollapsed : detailLevel !== 'full';
        const toggle = store.getState().toggleCollapse;
        toggle('a', { tier, collapsed: initial });
        assert.equal(store.getState().nodes, nodes, 'Dismissing a temporary editor never reverses its new state');
        toggle('a', { tier });
        const [next, other] = store.getState().nodes;
        const change = auto ? { isCollapsed: !initial } : { detailLevel: initial ? 'full' : 'summary' };
        assert.deepEqual(next, { ...source, data: { ...source.data, ...change } });
        assert.equal(other, child);
        assert.equal(store.getState().historyIndex, 1);
        const reading = ({ data }) => [data.isCollapsed, data.detailLevel, data.fitContentHeight, data.heightBeforeFit, data.overviewResizeHeight];
        store.getState().undo();
        assert.deepEqual(reading(store.getState().nodes[0]), reading(source));
        store.getState().redo();
        assert.deepEqual(reading(store.getState().nodes[0]), reading(next));
      }
    }
  });
  test('folding while streaming restores the reading state and retains the latest answer after settlement', () => {
    const store = makeStore();
    const nodes = [node('a', 600, 380, { isLoading: true })], edges = [];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().toggleCollapse('a');
    const stream = store.getState().nodes[0];
    store.setState({ nodes: [{ ...stream, data: { ...stream.data, response: 'new text' } }] });
    store.getState().undo();
    assert.equal(store.getState().nodes[0].data.isCollapsed, false);
    assert.equal(store.getState().nodes[0].data.response, 'new text');
    store.getState().redo();
    const live = store.getState().nodes[0];
    assert.equal(live.data.isCollapsed, true);
    store.setState({ nodes: [{ ...live, data: { ...live.data, isLoading: false, response: 'done', responses: ['done'] } }] });
    store.getState().settleNode('a');
    store.getState().undo();
    assert.equal(store.getState().nodes[0].data.isCollapsed, false);
    assert.equal(store.getState().nodes[0].data.response, 'done');
    store.getState().redo();
    assert.equal(store.getState().nodes[0].data.isCollapsed, true);
  });
  test('nodes without a body toggle and pending approvals ignore collapse commands', () => {
    const store = makeStore();
    const nodes = [node('approval', 500, 300, { isLoading: true, pendingApprovals: [{ id: 'pending' }] }),
      ...['frame', 'python', 'file', 'link', 'markdown'].map(stepKind => node(stepKind, 500, 300, { stepKind }))];
    store.setState({ nodes, edges: [] });
    for (const n of nodes) store.getState().toggleCollapse(n.id);
    assert.equal(store.getState().nodes, nodes);
    assert.equal(store.getState().historyIndex, 0);
  });

  test('topics resize their insets without inheriting material heights', () => {
    const topic = { ...node('topic', 160, 120, { stepKind: 'markdown', mindMap: { color: '#123456' } }),
      height: undefined, measured: { width: 160, height: 43 } };
    const card = node('card', 560, 240, { stepKind: 'markdown' });
    const [tall, other] = apply([topic, card], ['topic', 'card'], { height: 100 });
    assert.equal(tall.height, undefined);
    assert.equal(tall.data.mindMap.paddingY, 12);
    assert.equal(effectiveNodeGeometry(tall).height, 55);
    assert.equal(other.height, 120);
    const [short] = apply([topic], ['topic'], { height: 1 });
    assert.equal(short.data.mindMap.paddingY, 3);
    assert.equal(effectiveNodeGeometry(short).height, 37);
    const gesture = createResizeGesture([topic], 'top-left', new Set(['topic']));
    const [next] = gesture.advance([topic], 10, 4);
    assert.equal(next.width, 150);
    assert.equal(next.data.mindMap.paddingY, 4);
    assert.deepEqual(next.position, { x: 10, y: 4 });
    assert.equal(next.data.overviewResizeHeight, undefined);
    assert.deepEqual(gesture.advance([topic], -10, -4), [topic]);
    const bottom = createResizeGesture([topic], 'bottom');
    const live = new Map([[topic.id, topic]]);
    let state = bottom.initial;
    for (let i = 1; i <= 18; i++) {
      state = bottom.project(state, live, 0, 2, { x: 0, y: 2 });
      assert.equal(state.get(topic.id).height, 43 + 2 * Math.min(i, 6));
      assert.equal(state.get(topic.id).node.data.mindMap.paddingY, Math.min(6 + i, 12));
    }
    state = bottom.project(state, live, 0, -2, { x: 0, y: -2 });
    assert.equal(state.get(topic.id).node.data.mindMap.paddingY, 11);
  });

  test('topic pages resize from corners, preserve manual height across width changes and return to fit', () => {
    const topic = { ...node('topic', 360, 250, { stepKind: 'markdown',
      mindMap: { color: '#123456', body: 'A long note', paddingY: 7 } }), height: undefined,
      measured: { width: 360, height: 250 } };
    const [pinned] = apply([topic], ['topic'], { height: 250 });
    assert.equal(pinned.data.mindMap.canvasHeight, 250, 'Entering the natural height explicitly pins it');
    const drag = createResizeGesture([topic], 'bottom');
    const raised = drag.advance([topic], 0, 30);
    assert.equal(drag.advance(raised, 0, -30)[0].data.mindMap.canvasHeight, undefined);
    const [smaller] = createResizeGesture([topic], 'top-left').advance([topic], 65, 100);
    assert.equal(smaller.width, 295);
    assert.equal(smaller.height, undefined);
    assert.equal(smaller.data.mindMap.paddingY, 7);
    assert.equal(smaller.data.mindMap.canvasHeight, 150);
    assert.deepEqual(smaller.position, { x: 65, y: 100 });
    const [wide] = apply([smaller], ['topic'], { width: 700 });
    assert.equal(wide.data.mindMap.canvasHeight, 150);
    const [tall] = apply([wide], ['topic'], { height: 800 });
    assert.equal(tall.data.mindMap.canvasHeight, 800);
    const [auto] = apply([tall], ['topic'], { autoHeight: true });
    assert.equal(auto.width, 700);
    assert.equal(auto.data.mindMap.canvasHeight, undefined);
    assert.equal(auto.data.mindMap.body, 'A long note');
  });

  test('repeated content limits do not schedule another persisted write', () => {
    const writes = [];
    const store = makeStore({ setItem: (_name, value) => writes.push(value.state.nodes[0].height) });
    const original = [node('measured', 600, 800)];
    store.setState({ nodes: original, history: [{ nodes: original, edges: [] }], historyIndex: 0 });
    const normalize = store.getState().normalizeNodeContentHeight;
    normalize('measured', 500);
    normalize('measured', 500);
    normalize('measured', 700);
    normalize('removed', 500);
    assert.deepEqual(writes, [800, 500]);
    assert.equal(store.getState().history[0].nodes[0].height, 500);
  });

  test('one frame of content limits writes once and updates only matching active undo geometry', () => {
    const writes = [];
    const store = makeStore({ setItem: (_name, value) => writes.push(sizes(value.state.nodes)) });
    const original = [node('near', 600, 800), node('far', 600, 720), node('edited', 600, 630)];
    const live = [original[0], original[1], node('edited', 600, 630, { response: 'new answer' })];
    const earlier = { nodes: original, edges: [] };
    store.setState({ nodes: live, history: [earlier, { nodes: original, edges: [] }], historyIndex: 1 });
    const limits = new Map([['near', 500], ['far', () => 450], ['edited', 350],
      ['removed', () => assert.fail('A removed card cannot be measured')]]);
    store.getState().normalizeNodeContentHeights(limits);
    store.getState().normalizeNodeContentHeights(limits);
    const { nodes, history, historyIndex } = store.getState();
    assert.deepEqual(writes, [sizes(live), [[600, 500], [600, 450], [600, 350]]]);
    assert.equal(history.length, 2);
    assert.equal(historyIndex, 1);
    assert.equal(history[0], earlier);
    assert.equal(history[1].nodes[0], nodes[0]);
    assert.equal(history[1].nodes[1], nodes[1]);
    assert.equal(history[1].nodes[2], original[2]);
  });

  test('only repeated dimension reports can bypass a graph update', () => {
    const nodes = [{ ...node('measured'), measured: { width: 600, height: 480 } }];
    const report = { id: 'measured', type: 'dimensions', dimensions: nodes[0].measured };
    const repeated = changes => repeatsNodeMeasurements(changes, nodes, applyNodeChanges(changes, nodes));
    assert.equal(repeated([report]), true);
    assert.equal(repeated([{ ...report, dimensions: { width: 600.5, height: 480 } }]), false);
    assert.equal(repeated([{ ...report, setAttributes: 'height' }]), false);
    assert.equal(repeated([{ ...report, resizing: true }]), false);
    assert.equal(repeated([report, { id: 'measured', type: 'position', position: { x: 5, y: 0 } }]), false);
  });

  test('normalization reads layout only if a saved size or the active undo size can shrink', () => {
    const store = makeStore();
    const natural = { ...node('observed'), height: undefined };
    const kept = { ...natural, height: 510, data: { ...natural.data,
      contentHeightIntent: { height: 510, content: contentHeightKey(natural.data) } } };
    let reads = 0;
    const normalize = (current, snapshot) => {
      store.setState({ nodes: [current], history: [{ nodes: [snapshot], edges: [] }], historyIndex: 0 });
      store.getState().normalizeNodeContentHeight(current.id, () => { reads++; return 375; });
    };
    normalize(natural, natural);
    normalize(kept, kept);
    assert.equal(reads, 0);
    const legacy = { ...natural, style: { height: '620px' } };
    normalize(natural, legacy);
    assert.equal(reads, 1);
    assert.equal(store.getState().history[0].nodes[0].height, 375);
    const edited = { ...kept, data: { ...kept.data, response: 'new answer' } };
    normalize(edited, edited);
    assert.equal(reads, 2);
    assert.equal(store.getState().nodes[0].height, 375);
  });

  test('observed dimensions notify geometry consumers without dirtying a graph or swallowing the next edit', () => {
    const writes = [];
    const edits = [];
    const store = makeStore({ setItem: (_key, value) => writes.push(value.state.nodes) });
    store.subscribe((state, previous) => edits.push(editedNodesChanged(state, previous)));
    const nodes = [node('observed')];
    store.getState().setNodes(nodes);
    const report = { type: 'dimensions', id: nodes[0].id, dimensions: { width: 605, height: 420 } };
    assert.equal(onlyObservedDimensions([report]), true);
    const measured = applyNodeChanges([report], nodes);
    store.getState().setMeasuredNodes(measured);
    assert.deepEqual(edits, [true, false]);
    assert.deepEqual(writes, [nodes]);
    assert.deepEqual(store.getState().nodes[0].measured, report.dimensions);
    for (const change of [{ ...report, setAttributes: 'width' }, { ...report, resizing: false }, { type: 'position', id: 'observed' }]) {
      assert.equal(onlyObservedDimensions([report, change]), false);
    }
    const mixed = [report, { ...report, setAttributes: 'width' }];
    const resized = applyNodeChanges(mixed, measured);
    assert.equal(onlyObservedDimensions(mixed), false);
    store.getState().setNodes(resized);
    assert.deepEqual(edits, [true, false, true]);
    assert.deepEqual(writes, [nodes, resized]);
    assert.equal(resized[0].width, 605);
    const observedAgain = applyNodeChanges([{ ...report, dimensions: { width: 605, height: 481 } }], resized);
    store.getState().setMeasuredNodes(observedAgain);
    assert.deepEqual(writes, [nodes, resized]);
    assert.equal(store.getState().nodes[0].measured.height, 481);
  });

  test('independent questions start at 800 and follow-ups match the source without clamping', () => {
    assert.equal(newQuestionWidth(), 800);
    assert.equal(newQuestionWidth(node('wide', 1300)), 1300);
    assert.equal(newQuestionWidth(node('narrow', 250.5, 300, { stepKind: 'file' })), 250.5);
  });
  test('Chat and Agent use the unlocked landscape golden preset through the first answer and fit/restore', () => {
    for (const executionKind of ['api', 'codex']) {
      const fresh = withInitialQuestionHeight(node('ask', newQuestionWidth(), undefined,
        { executionKind, question: '', response: '', responses: [], responseIndex: -1 }));
      assert.deepEqual([fresh.width, fresh.height.toFixed(2)], [800, '494.43']);
      assert.ok(!fresh.data.lockAspectRatio);
      assert.equal(nextRatioOrientation([fresh], 'goldenRatio'), 'portrait');
      const answered = { ...fresh, data: { ...fresh.data, question: 'Q', response: 'A', responses: ['A'], responseIndex: 0 } };
      const store = makeStore();
      store.setState({ nodes: [answered], edges: [] });
      store.getState().normalizeNodeContentHeight('ask', 240);
      assert.equal(store.getState().nodes[0].height, fresh.height);
      const fit = { heightPreset: 'toggleFit' };
      const fitted = apply([answered], ['ask'], fit);
      assert.equal(fitted[0].height, undefined);
      assert.equal(apply(fitted, ['ask'], fit)[0].height, fresh.height);
      const [edited] = apply([answered], ['ask'], { height: 320 });
      assert.equal(edited.height, 320);
      assert.equal(edited.data.contentHeightIntent.content, contentHeightKey(answered.data));
      store.getState().duplicateNode('ask');
      assert.equal(store.getState().nodes.at(-1).height, fresh.height);
    }
  });
  test('a follow-up applies the golden ratio at the inherited width, respecting the conversation minimum', () => {
    const wide = withInitialQuestionHeight(node('a', newQuestionWidth(node('parent', 700))));
    assert.deepEqual([wide.width, wide.height.toFixed(2)], [700, '432.62']);
    const narrow = withInitialQuestionHeight(node('b', newQuestionWidth(node('file', 250.5, 300, { stepKind: 'file' }))));
    assert.deepEqual(sizes([narrow]), [[250.5, 240]]);
  });
  test('follow-ups resolve legacy saved, style, or measured widths in working canvas units', () => {
    const saved = { ...node('saved', 810), style: { width: '710px' }, measured: { width: 470 } };
    const style = { ...saved, width: undefined };
    const measured = { ...style, style: undefined };
    assert.equal(newQuestionWidth(saved), 810);
    assert.equal(newQuestionWidth(style), 710);
    assert.equal(newQuestionWidth(measured), 470);
    assert.equal(newQuestionWidth({ ...measured, width: NaN, style: { width: 'auto' }, measured: { width: 0 } }), 520);
  });

  test('left-edge drags follow reversals immediately and keep the right edges fixed', () => {
    const cards = [node('a', 600, 300, { stepKind: 'markdown' }, -40), node('b', 800, 400, { stepKind: 'file' }, 700)];
    const drag = createResizeGesture(cards, 'left');
    let current = cards;
    for (const [dx, expected] of [
      [-600, [1200, 1400]], [1, [1199, 1399]], [1000, [199, 399]],
      [250, [1, 149]], [-10, [11, 159]],
    ]) {
      current = drag.advance(current, dx, 0);
      assert.deepEqual(current.map(n => n.width), expected);
      assert.deepEqual(current.map(n => n.position.x + n.width), cards.map(n => n.position.x + n.width));
    }
    assert.equal(drag.advance(current, 0, 0), current);
    assert.equal(drag.advance(current, NaN, 1), current);
    assert.equal(drag.advance(current, Infinity, 0), current);
    assert.equal(drag.advance(current, 1, 0, { x: NaN, y: 0 }), current);
    assert.equal(drag.advance(current, 0, -120), current);
    assert.equal(createResizeGesture([], 'right').advance(current, 10, 0), current);
  });

  test('mixed full and reduced cards keep each opposite corner while the reduced height reaches its minimum', () => {
    const full = node('full', 400, 300, {stepKind: 'markdown'}, 30, 40);
    const reduced = { ...node('small', 800, 600, {stepKind: 'markdown'}, 500, 100), measured: { width: 800, height: 60 } };
    const cards = [full, reduced];
    const drag = createResizeGesture(cards, 'top-right', new Set(['small']));
    let current = drag.advance(cards, 300, 70);
    assert.deepEqual([current[0].width, current[0].height, current[0].position.y], [700, 230, 110]);
    assert.deepEqual([current[1].width, current[1].data.overviewResizeHeight, current[1].position.y, current[1].height], [1100, 32, 128, 600]);
    current = drag.advance(current, -10, -6);
    assert.deepEqual([current[0].width, current[0].height, current[0].position.y], [690, 236, 104]);
    assert.deepEqual([current[1].width, current[1].data.overviewResizeHeight, current[1].position.y, current[1].height], [1090, 38, 122, 600]);
  });

  test('wide and narrow saved documents resize in both directions in full and reduced views', () => {
    for (const overview of [false, true]) {
      for (const lockAspectRatio of [false, true]) {
        const cards = [node('wide', 1200, 600, { stepKind: 'file', lockAspectRatio }),
          node('narrow', 240, 240, { stepKind: 'link', lockAspectRatio })];
        const drag = createResizeGesture(cards, 'right', overview ? new Set(['wide', 'narrow']) : undefined);
        let current = drag.advance(cards, 32, 0);
        assert.deepEqual(current.map(n => n.width), [1232, 272]);
        current = drag.advance(current, -64, 0);
        assert.deepEqual(current.map(n => n.width), [1168, 208]);
        assert.deepEqual(current.map(n => n.data.overviewResizeHeight ?? n.height), lockAspectRatio ? [584, 208] : [600, 240]);
      }
    }
  });

  test('a conversation with an inherited narrow width can grow without jumping to its manual minimum', () => {
    const cards = [node('small', 250, 300)], drag = createResizeGesture(cards, 'left');
    assert.equal(drag.advance(cards, 10, 0), cards);
    const current = drag.advance(cards, -5, 0);
    assert.equal(current[0].width, 255);
    assert.equal(drag.advance(current, 6, 0), current);
  });

  test('cancel restores presence of geometry fields and keeps independent edits and current measurements', () => {
    const original = node('a');
    delete original.height;
    original.data.overviewResizeHeight = undefined;
    const live = {...original, height: 300, width: 880, measured: {width: 880, height: 72}, position: {x: 5, y: 7},
      data: {...original.data, response: 'new', fitContentHeight: undefined, overviewResizeHeight: 72, keepOverviewHeight: true}};
    const restored = restoreResizeGeometry(live, original);
    assert.deepEqual(restored, {...original, measured: live.measured, data: {...original.data, response: 'new'}});
    assert.equal(restoreResizeGeometry(restored, original), restored);
  });
  test('a locked document keeps fractional widths and scales down to the active view’s minimum height', () => {
    const cards = [node('odd', 369, 243, {stepKind: 'markdown', lockAspectRatio: true})];
    for (const overview of [undefined, new Set(['odd'])]) {
      const drag = createResizeGesture(cards, 'right', overview);
      const wider = drag.advance(cards, 990.25, 0);
      assert.equal(wider[0].width, 1359.25);
      const minimum = drag.advance(wider, -1350, 0);
      const height = overview ? 32 : 120;
      assert.equal(minimum[0].data.overviewResizeHeight ?? minimum[0].height, height);
      assert.ok(Math.abs(minimum[0].width - 369 * height / 243) < 1e-9);
      assert.equal(drag.advance(minimum, -.01, 0), minimum);
    }
  });

  test('a locked corner follows changes of driving axis and direction', () => {
    const cards = [node('note', 800, 400, { stepKind: 'markdown', lockAspectRatio: true })];
    const drag = createResizeGesture(cards, 'bottom-right');
    const taller = drag.advance(cards, 0, 100);
    assert.deepEqual(sizes(taller), [[1000, 500]]);
    const shorter = drag.advance(taller, 0, -20);
    assert.deepEqual(sizes(shorter), [[960, 480]]);
    const narrower = drag.advance(shorter, -60, 0);
    assert.deepEqual(sizes(narrower), [[900, 450]]);
    const fresh = createResizeGesture(narrower, 'bottom');
    assert.deepEqual(sizes(fresh.advance(narrower, 0, -1)), [[898, 449]]);
  });

  test('fractional steps round-trip to natural fields while preserving fresh content and ignoring remeasurement', () => {
    const start = { ...node('natural', 600, 300, {fitContentHeight: true}, -50, 40), width: undefined, height: undefined, measured: {width: 520, height: 411.75} };
    const cards = [start], drag = createResizeGesture(cards, 'top-left');
    let current = cards;
    for (let i = 0; i < 5; i++) current = drag.advance(current, -0.3, -0.1);
    assert.ok(Math.abs(current[0].height - 412.25) < 1e-9);
    current = [{ ...current[0], measured: {width: 221, height: 99}, data: { ...current[0].data, response: 'Live answer' } }];
    current = drag.advance(current, 1.5, 0.5);
    assert.deepEqual([current[0].width, current[0].height, current[0].position], [undefined, undefined, start.position]);
    assert.equal(current[0].data.response, 'Live answer');
    assert.equal(current[0].data.fitContentHeight, true);
    assert.equal(current[0].data.contentHeightIntent, undefined);
  });

  test('locked corners follow each card’s unquantized dominant axis across opposing steps and reversals', () => {
    const cards = [node('wide', 800, 240, {stepKind: 'markdown', lockAspectRatio: true}),
      node('tall', 400, 400, {stepKind: 'markdown', lockAspectRatio: true})];
    const drag = createResizeGesture(cards, 'bottom-right');
    const direction = {x: 20, y: -10};
    let current = drag.advance(cards, 1, 0, direction);
    assert.equal(current[0], cards[0]);
    assert.deepEqual(sizes(current), [[800, 240], [401, 401]]);
    current = drag.advance(current, 0, -1, direction);
    assert.equal(current[0].height, 239);
    assert.deepEqual(sizes(current).at(1), [401, 401]);
    current = drag.advance(current, 200, -1, {x: 300, y: -1});
    assert.ok(Math.abs(current[0].height - 299) < 1e-9);
    assert.deepEqual(sizes(current).at(1), [601, 601]);
    current = drag.advance(current, -7, 0, {x: -10, y: 0});
    assert.ok(Math.abs(current[0].height - 296.9) < 1e-9);
    assert.deepEqual(sizes(current).at(1), [594, 594]);
    current = drag.advance(current, -130, 0);
    const intendedWidth = 800 * 239 / 240 + 200 - 7 - 130;
    assert.ok(Math.abs(current[0].width - intendedWidth) < 1e-9);
    assert.ok(Math.abs(current[0].height - intendedWidth * 240 / 800) < 1e-9);
    assert.ok(Math.abs(current[1].width - 464) < 1e-9);
    assert.ok(Math.abs(current[1].height - 464) < 1e-9);
  });

  test('all eight handles resize in pointer coordinates and keep the opposite edge fixed', () => {
    const original = node('a', 600, 400, {}, 100, 50);
    const untouched = node('b');
    const expected = {
      left: [130, 50, 570, 400], right: [100, 50, 630, 400],
      top: [100, 25, 600, 425], bottom: [100, 50, 600, 375],
      'top-left': [130, 25, 570, 425], 'top-right': [100, 25, 630, 425],
      'bottom-left': [130, 50, 570, 375], 'bottom-right': [100, 50, 630, 375],
    };
    assert.deepEqual(new Set(resizeEdges), new Set(Object.keys(expected)));
    for (const edge of resizeEdges) {
      const state = [original, untouched], resized = resizeFromEdge(state, [original], edge, 30, -25);
      const { position, width, height } = resized[0];
      assert.deepEqual([position.x, position.y, width, height], expected[edge], edge);
      if (position.x === original.position.x && position.y === original.position.y) assert.equal(position, original.position);
      assert.equal(resized[1], untouched);
      assert.equal(resizeFromEdge(resized, [original], edge, 30, -25), resized, 'Repeating a pointer position has no side effects');
      assert.equal(resizeFromEdge(state, [original], edge, NaN, -25), state);
    }
  });
  test('group corner drags keep each original anchor with mixed aspect locks', () => {
    const cards = [node('a', 600, 300, { stepKind: 'markdown' }, 50, -30),
      node('b', 800, 400, { stepKind: 'markdown', lockAspectRatio: true }, 700, -80)];
    const resized = resizeFromEdge(cards, cards, 'top-left', -400, -50);
    assert.deepEqual(sizes(resized), [[1000, 350], [1200, 600]]);
    for (const [index, card] of resized.entries()) {
      const original = cards[index];
      assert.equal(card.position.x + card.width, original.position.x + original.width);
      assert.equal(card.position.y + card.height, original.position.y + original.height);
    }
    assert.deepEqual(sizes(resizeFromEdge(resized, cards, 'top-left', -500, -50)), [[1100, 350], [1300, 650]]);
    const upper = resizeFromEdge(cards, cards, 'top', 80, -20);
    assert.deepEqual(sizes(upper), [[600, 320], [840, 420]]);
    assert.deepEqual(upper.map(card => card.position), [{ x: 50, y: -50 }, { x: 700, y: -100 }]);
  });
  test('dragging back restores natural dimensions and position after live measurements or content updates', () => {
    const original = { ...node('a', 600, 300, { fitContentHeight: true }, -75, 40), width: undefined, height: undefined,
      measured: { width: 520, height: 460 } };
    const [resized] = resizeFromEdge([original], [original], 'top-left', 20, 30);
    assert.deepEqual([resized.width, resized.height, resized.position], [500, 430, { x: -55, y: 70 }]);
    const live = { ...resized, measured: { width: 500, height: 430 }, data: { ...resized.data, response: 'Updated while dragging' } };
    const [restored] = resizeFromEdge([live], [original], 'top-left', 0, 0);
    assert.deepEqual([restored.width, restored.height, restored.position], [undefined, undefined, original.position]);
    assert.equal(restored.data.fitContentHeight, true);
    assert.equal(restored.data.contentHeightIntent, original.data.contentHeightIntent);
    assert.equal(restored.data.response, live.data.response);
  });

  test('full-content height sums actual question and answer content without ratio blank space', () => {
    const style = { width: '600px' };
    const content = height => ({ get offsetHeight() { return height * Math.ceil(600 / parseFloat(style.width)); }, get scrollHeight() { return this.offsetHeight; } });
    const questionContent = content(60), answerContent = content(140);
    const question = { style: { flexGrow: '0.9' }, querySelector: () => questionContent };
    const answer = { querySelector: () => answerContent };
    const split = { offsetHeight: 600, querySelector: selector => selector.includes('question') ? question : selector.includes('answer') ? answer : { offsetHeight: 12 } };
    const root = { isConnected: true, dataset: { nodeDetailLevel: 'full' }, style,
      hasAttribute(name) { return name === 'data-short-reading' && 'shortReading' in this.dataset; },
      get offsetWidth() { return parseFloat(style.width); }, offsetHeight: 800,
      querySelector: selector => selector.includes('split=') ? split : null };
    assert.equal(measureConversationContentHeight(root), 413);
    question.style.flexGrow = '0.05';
    assert.equal(measureConversationContentHeight(root), 413);
    assert.equal(measureConversationContentHeight(root, 300), 613);
    assert.equal(style.width, '600px');
    root.dataset.shortReading = '';
    style.height = '348px';
    assert.equal(measureConversationContentHeight(root, 300), 613);
    assert.equal(style.height, '348px');
    assert.equal(style.width, '600px');
    assert.equal('measureContentHeight' in root.dataset, false);
    split.offsetHeight = 0;
    assert.equal(measureConversationContentHeight(root), undefined, 'A transient unlaid-out split cannot define a content ceiling');
    assert.equal(style.height, '348px');
    assert.equal('measureContentHeight' in root.dataset, false);
    split.offsetHeight = 600;
    root.dataset.nodeDetailLevel = 'summary';
    assert.equal(measureConversationContentHeight(root), undefined);
  });
  test('mixed-detail edge resizing uses each visible height and keeps the reduced card’s full-card settings', () => {
    const reduced = { ...node('r', 600, 460, { lockAspectRatio: true, fitContentHeight: true }, 20, 100),
      measured: { width: 600, height: 100 } };
    const full = node('f', 600, 450, {}, 800, 120);
    const original = [reduced, full], overview = new Set(['r']);
    const next = resizeFromEdge(original, original, 'top', 0, -20, overview);
    assert.deepEqual(next.map(n => [n.width, n.height, n.data.overviewResizeHeight, n.position.y]),
      [[720, 460, 120, 80], [600, 470, undefined, 100]]);
    assert.equal(next[0].data.fitContentHeight, true);
    const returned = resizeFromEdge(next, original, 'top', 0, 0, overview);
    assert.deepEqual(returned.map(n => [n.width, n.height, n.data.overviewResizeHeight, n.position.y]),
      [[600, 460, undefined, 100], [600, 450, undefined, 120]]);
    const narrowed = resizeFromEdge(original, original, 'left', 30, 0, overview);
    assert.deepEqual([narrowed[0].width, narrowed[0].data.overviewResizeHeight, narrowed[0].position], [570, 95, { x: 50, y: 100 }]);
    const unlocked = [{ ...reduced, data: { ...reduced.data, lockAspectRatio: false } }];
    assert.equal(resizeFromEdge(unlocked, unlocked, 'right', 30, 0, overview)[0].data.overviewResizeHeight, undefined);
    assert.equal(resizeFromEdge(unlocked, unlocked, 'bottom', 0, -500, overview)[0].data.overviewResizeHeight, 32);
  });
  test('reduced card height and its anchor survive undo and redo while its answer streams', () => {
    const original = { ...node('a', 600, 500, { isLoading: true, lockAspectRatio: true }, -20, 55),
      measured: { width: 600, height: 100 } };
    const store = makeStore(), nodes = [original], edges = [];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    const resized = resizeFromEdge(nodes, nodes, 'top', 0, -30, new Set(['a']));
    store.setState({ nodes: resized }); store.getState().pushHistory();
    store.setState({ nodes: resized.map(n => ({ ...n, data: { ...n.data, response: 'new answer chunk' } })) });
    store.getState().undo();
    const [undone] = store.getState().nodes;
    assert.deepEqual([undone.width, undone.height, undone.position.y, undone.data.overviewResizeHeight], [600, 500, 55, undefined]);
    assert.equal(undone.data.response, 'new answer chunk');
    store.getState().redo();
    const [redone] = store.getState().nodes;
    assert.deepEqual([redone.width, redone.height, redone.position.y, redone.data.overviewResizeHeight], [780, 500, 25, 130]);
    assert.equal(redone.data.response, 'new answer chunk');
  });
  test('numeric width and height use the stored card size over compact preview measurements', () => {
    const n = { ...node('a'), measured: { width: 520, height: 90 } };
    assert.deepEqual(effectiveNodeGeometry(n), { width: 600, height: 300 });
    assert.deepEqual(effectiveNodeGeometry({ ...n, width: undefined, height: undefined }), { width: 520, height: 90 });
  });
  test('legacy style dimensions define the card until automatic height is restored', () => {
    const legacy = { ...node('a'), width: undefined, height: undefined,
      style: { width: '640px', height: '380px' }, measured: { width: 520, height: 90 } };
    assert.deepEqual(effectiveNodeGeometry(legacy), { width: 640, height: 380 });
    const automatic = apply([legacy], ['a'], { autoHeight: true })[0];
    assert.equal(automatic.height, undefined);
    assert.equal(automatic.style.height, undefined);
    assert.equal(automatic.style.width, '640px');
  });
  test('unlocked size edits preserve untouched dimensions and positions', () => {
    const nodes = [node('a', 600, 300, {}, 85, -40), node('b')];
    const next = apply(nodes, ['a'], { width: 720 });
    assert.deepEqual(sizes(next), [[720, 300], [600, 300]]);
    assert.equal(next[0].position, nodes[0].position);
    assert.equal(next[1], nodes[1]);
  });
  test('width edits preserve automatic height while explicit height edits fix it', () => {
    const automatic = { ...node('a'), height: undefined, measured: { width: 600, height: 480 } };
    const wider = apply([automatic], ['a'], { width: 720 })[0];
    assert.equal(wider.height, undefined);
    assert.equal(wider.width, 720);
    assert.equal(wider.data.keepOverviewHeight, undefined);
    const dragged = resizeSelectionBy([automatic], [automatic], 80, undefined)[0];
    assert.equal(dragged.height, undefined);
    assert.equal(dragged.width, 680);
    assert.equal(dragged.data.keepOverviewHeight, undefined);
    assert.equal(apply([automatic], ['a'], { height: 480 })[0].height, 480);
  });
  test('restoring auto height clears the fixed size and ratio without moving or rewriting content', () => {
    const original = node('a', 650, 420, { keepOverviewHeight: true, lockAspectRatio: true }, 90, -25);
    const restored = apply([original], ['a'], { autoHeight: true })[0];
    assert.equal(restored.width, original.width);
    assert.equal(restored.height, undefined);
    assert.equal(restored.data.keepOverviewHeight, undefined);
    assert.equal(restored.data.lockAspectRatio, false);
    assert.equal(restored.position, original.position);
    assert.equal(restored.data.response, original.data.response);
    assert.equal(restored.data.attachments, original.data.attachments);
    const repeat = [restored];
    assert.equal(apply(repeat, ['a'], { autoHeight: true }), repeat);
    const resized = apply([original], ['a'], { width: 400, autoHeight: true })[0];
    assert.equal(resized.width, 400);
    assert.equal(resized.height, undefined);
  });
  test('automatic height restores eligible cards in a mixed selection but leaves frame geometry intact', () => {
    const nodes = [node('a'), node('m', 520, 500, { stepKind: 'markdown' }),
      node('f', 1200, 900, { stepKind: 'frame', lockAspectRatio: true })];
    const next = apply(nodes, ['a', 'm', 'f'], { autoHeight: true });
    assert.equal(next[0].height, undefined);
    assert.equal(next[1].height, undefined);
    assert.equal(next[2], nodes[2]);
    assert.deepEqual(next.map(n => n.position), nodes.map(n => n.position));
  });
  test('content-fit height releases legacy dimensions, follows width and ends with a manual height or ratio lock', () => {
    const legacy = { ...node('a', 640, 420, { lockAspectRatio: true, keepOverviewHeight: true,
      contentHeightIntent: { content: 'old', height: 900 } }, 20, 40), style: { height: '420px', width: 640 } };
    const fitted = apply([legacy], ['a'], { fitContentHeight: true })[0];
    assert.equal(fitted.data.fitContentHeight, true);
    assert.equal(fitted.height, undefined);
    assert.equal(fitted.style.height, undefined);
    assert.equal(fitted.style.width, 640);
    assert.equal(fitted.width, legacy.width);
    assert.equal(fitted.position, legacy.position);
    assert.equal(fitted.data.lockAspectRatio, false);
    assert.equal(fitted.data.keepOverviewHeight, undefined);
    assert.equal(fitted.data.contentHeightIntent, undefined);
    const measured = { ...fitted, measured: { width: 640, height: 720 } };
    const nodes = [measured];
    assert.equal(apply(nodes, ['a'], { fitContentHeight: true }), nodes);
    const wider = resizeSelectionBy(nodes, nodes, 120, undefined)[0];
    assert.equal(wider.width, 760);
    assert.equal(wider.height, undefined);
    assert.equal(wider.data.fitContentHeight, true);
    const shorter = resizeSelectionBy(nodes, nodes, undefined, -80)[0];
    assert.equal(shorter.height, 640);
    assert.equal(shorter.data.fitContentHeight, undefined);
    const locked = apply(nodes, ['a'], { lockAspectRatio: true })[0];
    assert.equal(locked.data.fitContentHeight, undefined);
    assert.equal(locked.height, 720);
    assert.equal(apply([{ ...fitted, measured: { width: 640, height: 174 } }], ['a'], { lockAspectRatio: true })[0].height, 240);
    assert.equal(locked.data.lockAspectRatio, true);
    assert.equal(apply(nodes, ['a'], { autoHeight: true })[0].data.fitContentHeight, undefined);
  });
  for (const [heightPreset, expectedRatio] of [['goldenRatio', (1 + Math.sqrt(5)) / 2], ['pairedGoldenRatio', Math.sqrt(5) - 1]]) {
    for (const orientation of ['portrait', 'landscape']) test(`${heightPreset} ${orientation} uses each saved width, respects minimum heights and leaves frames alone`, () => {
      const nodes = [node('a', 800, 300, { lockAspectRatio: true }), node('b', 600, 380, { stepKind: 'python' }),
        node('m', 60, 250, { stepKind: 'markdown' }), node('f', 800, 600, { stepKind: 'frame' })];
      const ids = nodes.map(n => n.id);
      const preset = { heightPreset, orientation };
      const next = apply(nodes, ids, preset);
      assert.deepEqual(next.map(n => n.width), nodes.map(n => n.width));
      assert.deepEqual(next.map(n => n.position), nodes.map(n => n.position));
      assert.equal(next[0].data.lockAspectRatio, true);
      for (const n of next.slice(0, 2)) {
        const ratio = orientation === 'portrait' ? n.height / n.width : n.width / n.height;
        assert.ok(Math.abs(ratio - expectedRatio) < 1e-10);
      }
      assert.equal(next[2].height, 120);
      assert.equal(next[3], nodes[3]);
      assert.equal(apply(next, ids, preset), next);
      const resized = apply(next, ['a'], { width: 680 });
      assert.equal(resized[0].height, next[0].height * .85);
    });
    test(`${heightPreset} toggles the selection as a group using fixed sizes, including rounded and minimum heights`, () => {
      const nodes = [node('a', 700, Number((700 / expectedRatio).toFixed(2))), node('b', 360, 320)];
      const ids = nodes.map(n => n.id);
      const direction = selection => nextRatioOrientation(selection, heightPreset);
      assert.equal(direction([nodes[0]]), 'portrait');
      assert.equal(direction(nodes), 'landscape');
      const wide = apply(nodes, ids, { heightPreset, orientation: direction(nodes) });
      assert.equal(direction(wide), 'portrait');
      const tall = apply(wide, ids, { heightPreset, orientation: direction(wide) });
      assert.equal(direction(tall), 'landscape');
      assert.deepEqual(sizes(apply(tall, ids, { heightPreset, orientation: direction(tall) })), sizes(wide));
      const auto = { ...wide[0], height: undefined, measured: { height: wide[0].height } };
      assert.equal(direction([auto]), 'landscape');
      assert.equal(direction(apply(wide, ids, { heightPreset: 'toggleFit' })), 'landscape');
    });
  }
  test('mixed fits retain individual return heights, automatic sizing and live content across serialization', () => {
    const toggle = { heightPreset: 'toggleFit' };
    const first = { ...node('a', 620, 345, { lockAspectRatio: true, keepOverviewHeight: true,
      contentHeightIntent: { content: 'saved', height: 345 } }), style: { height: '345px', width: 620 } };
    const auto = { ...node('auto'), height: undefined, measured: { width: 600, height: 450 } };
    const frame = node('f', 900, 900, { stepKind: 'frame' });
    const ids = ['a', 'auto', 'f'];
    const partial = apply([first, auto, frame], ['a'], toggle);
    const fitted = apply(partial, ids, toggle);
    assert.equal(fitted[0], partial[0]);
    assert.equal(fitted[2], frame);
    assert.equal(fitted[1].data.fitContentHeight, true);
    const wider = apply(JSON.parse(JSON.stringify(fitted)), ['a'], { width: 740, y: 70 });
    wider[0].data.response = 'new text';
    const restored = apply(wider, ids, toggle);
    assert.equal(restored[0].height, first.height);
    assert.equal(restored[0].width, 740);
    assert.equal(restored[0].position.y, 70);
    assert.deepEqual(restored[0].style, first.style);
    assert.equal(restored[0].data.response, 'new text');
    assert.equal(restored[0].data.lockAspectRatio, true);
    assert.equal(restored[0].data.keepOverviewHeight, true);
    assert.deepEqual(restored[0].data.contentHeightIntent, first.data.contentHeightIntent);
    assert.equal(restored[1].height, undefined);
    assert.equal(restored[1].data.fitContentHeight, undefined);
    assert.equal(restored[1].data.heightBeforeFit, undefined);
    const legacy = { ...auto, data: { ...auto.data, fitContentHeight: true } };
    assert.equal(apply([legacy], ['auto'], toggle)[0].data.fitContentHeight, undefined);
  });
  test('manual edits clear the return height and a cancelled drag preserves it', () => {
    const toggle = { heightPreset: 'toggleFit' };
    const fitted = apply([node('a', 600, 320)], ['a'], toggle);
    const measured = [{ ...fitted[0], measured: { height: 800 } }];
    const shorter = resizeSelectionBy(measured, measured, undefined, -100);
    assert.equal(shorter[0].data.heightBeforeFit, undefined);
    assert.equal(apply(apply(shorter, ['a'], toggle), ['a'], toggle)[0].height, 700);
    const cancelled = restoreResizeGeometry(shorter[0], measured[0]);
    assert.equal(apply([cancelled], ['a'], toggle)[0].height, 320);
    for (const patch of [{ height: 400 }, { lockAspectRatio: true }, { heightPreset: 'goldenRatio', orientation: 'portrait' }]) {
      const fixed = apply(measured, ['a'], patch)[0];
      assert.equal(fixed.data.fitContentHeight, undefined);
      assert.equal(fixed.data.heightBeforeFit, undefined);
    }
  });
  test('fitting a streaming node is undoable while its latest answer remains live', () => {
    const store = makeStore(), edges = [];
    const nodes = [node('a', 520, 350, { isLoading: true, lockAspectRatio: true })];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a'], { fitContentHeight: true });
    const fitted = store.getState().nodes[0];
    store.setState({ nodes: [{ ...fitted, data: { ...fitted.data, response: 'new text' } }] });
    store.getState().undo();
    const restored = store.getState().nodes[0];
    assert.equal(restored.height, 350);
    assert.equal(restored.data.lockAspectRatio, true);
    assert.equal(restored.data.fitContentHeight, undefined);
    assert.equal(restored.data.response, 'new text');
    store.getState().redo();
    assert.equal(store.getState().nodes[0].height, undefined);
    assert.equal(store.getState().nodes[0].data.fitContentHeight, true);
    assert.equal(store.getState().nodes[0].data.response, 'new text');
    store.getState().setSelectionGeometry(['a'], { heightPreset: 'toggleFit' });
    assert.equal(store.getState().nodes[0].height, 350);
    assert.equal(store.getState().nodes[0].data.response, 'new text');
    store.getState().undo();
    assert.equal(store.getState().nodes[0].data.heightBeforeFit.height, 350);
    store.getState().redo();
    assert.equal(store.getState().nodes[0].data.heightBeforeFit, undefined);
    const automatic = [{ ...nodes[0], height: undefined, data: { ...nodes[0].data, lockAspectRatio: false } }];
    store.setState({ nodes: automatic, history: [{ nodes: automatic, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a'], { fitContentHeight: true });
    assert.equal(store.getState().historyIndex, 1, 'The mode itself is an edit on an already automatic card');
    store.getState().undo();
    assert.equal(store.getState().nodes[0].data.fitContentHeight, undefined);
  });
  test('retired metadata does not expand single-node formatting or positioning', () => {
    const nodes = [node('a', 600, 300, { canvasGroupId: 'g' }, 85, -40),
      node('b', 600, 300, { canvasGroupId: 'g' }, 800, 400)];
    const next = apply(nodes, ['a'], { width: 720, height: 360, x: 100, y: 50 });
    assert.deepEqual(sizes(next), [[720, 360], [600, 300]]);
    assert.deepEqual(next[0].position, { x: 100, y: 50 });
    assert.equal(next[1], nodes[1]);
    assert.equal(next[0].data.canvasGroupId, 'g');
    assert.deepEqual(sizes(apply(nodes, ['a', 'b'], { width: 720 })), [[720, 300], [720, 300]]);
  });
  test('frame movement ignores retired metadata shared by inside and outside cards', () => {
    const nodes = [node('f', 1200, 1000, { stepKind: 'frame', frameCarry: true }),
      node('a', 400, 300, { canvasGroupId: 'g' }, 100, 100),
      node('b', 400, 300, { canvasGroupId: 'g' }, 1500, 100)];
    const next = apply(nodes, ['f'], { x: 50, y: -20 });
    assert.deepEqual(next[0].position, { x: 50, y: -20 });
    assert.deepEqual(next[1].position, { x: 150, y: 80 });
    assert.equal(next[2], nodes[2]);
    assert.equal(next[1].data.canvasGroupId, 'g');
    const resized = apply(nodes, ['f'], { width: 1300, height: 900 });
    assert.equal(resized[1], nodes[1]);
    assert.equal(resized[2], nodes[2]);
  });
  test('locked width and height edits preserve each original ratio', () => {
    const nodes = [node('a', 600, 300, { lockAspectRatio: true }), node('b', 600, 450, { lockAspectRatio: true })];
    assert.deepEqual(sizes(apply(nodes, ['a', 'b'], { width: 800 })), [[800, 400], [800, 600]]);
    assert.deepEqual(sizes(apply(nodes, ['a', 'b'], { height: 600 })), [[1200, 600], [800, 600]]);
  });
  test('mixed lock states apply the same requested axis without forcing a common ratio', () => {
    const nodes = [node('a', 600, 300, { lockAspectRatio: true }), node('b')];
    assert.deepEqual(sizes(apply(nodes, ['a', 'b'], { width: 900 })), [[900, 450], [900, 300]]);
  });
  test('proportional minimum clamping does not distort a locked card', () => {
    const nodes = [node('a', 600, 300, { lockAspectRatio: true })];
    assert.deepEqual(sizes(apply(nodes, ['a'], { width: 100 })), [[480, 240]]);
    assert.deepEqual(sizes(apply(nodes, ['a'], { height: 50 })), [[480, 240]]);
  });
  test('material size inputs accept positive widths and keep the minimum height and aspect lock', () => {
    for (const stepKind of ['file', 'markdown', 'link']) {
      const nodes = [node('a', 600, 300, { stepKind })];
      assert.deepEqual(sizes(apply(nodes, ['a'], { width: 0.5, height: 1 })), [[0.5, 120]]);
      assert.deepEqual(sizes(apply(nodes, ['a'], { width: 1536.5, lockAspectRatio: true })), [[1536.5, 768.25]]);
      assert.deepEqual(sizes(apply(nodes, ['a'], { height: 900, lockAspectRatio: true })), [[1800, 900]]);
      assert.deepEqual(sizes(apply(nodes, ['a'], { width: 100, lockAspectRatio: true })), [[240, 120]]);
    }
  });
  test('a shared resize keeps the separate minimum sizes for conversations and frames', () => {
    const nodes = [node('document', 600, 300, { stepKind: 'file' }), node('question'), node('frame', 600, 300, { stepKind: 'frame' })];
    assert.deepEqual(sizes(resizeSelectionBy(nodes, nodes, -500, -220)), [[100, 120], [360, 240], [280, 180]]);
  });
  const withHeightLimits = (limits, run) => {
    const unregister = Object.entries(limits).map(([id, height]) => registerNodeContentHeightMeasure(id, typeof height === 'function' ? height : () => height));
    try { run(); } finally { unregister.forEach(remove => remove()); }
  };
  test('measured conversation content caps explicit heights and gesture deltas', () => withHeightLimits({ a: 500 }, () => {
    const nodes = [node('a')];
    assert.equal(nodeMaximumHeight(nodes[0]), 500);
    assert.equal(apply(nodes, ['a'], { height: 900 })[0].height, 500);
    assert.equal(resizeSelectionBy(nodes, nodes, undefined, 600)[0].height, 500);
    assert.equal(nodes[0].height, 300);
  }));
  test('height edits at the content cap are no-ops across formatting and gestures', () => withHeightLimits({ a: 500 }, () => {
    const nodes = [node('a', 600, 500)];
    assert.equal(apply(nodes, ['a'], { height: 900 }), nodes);
    assert.equal(resizeSelectionBy(nodes, nodes, undefined, 1), nodes);
    assert.equal(resizeSelectionBy(nodes, nodes, undefined, 100), nodes);
  }));
  test('incremental resizes release the content limit on reversal and follow changes in available height', () => {
    let limit = 500;
    withHeightLimits({ a: () => limit, b: 580 }, () => {
      const cards = [node('a', 600, 450), node('b', 600, 500)];
      const drag = createResizeGesture(cards, 'bottom');
      let current = drag.advance(cards, 0, 100);
      assert.deepEqual(sizes(current), [[600, 500], [600, 580]]);
      assert.equal(drag.advance(current, 0, 50), current);
      current = drag.advance(current, 0, -10);
      assert.deepEqual(sizes(current), [[600, 490], [600, 570]]);
      limit = 540;
      current = drag.advance(current, 0, 20);
      assert.deepEqual(sizes(current), [[600, 510], [600, 580]]);
      current = drag.advance(current, 0, 2000);
      assert.deepEqual(sizes(current), [[600, 540], [600, 580]]);
      limit = 300;
      current = drag.advance(current, 0, -1);
      assert.deepEqual(sizes(current), [[600, 300], [600, 579]]);
    });
  });
  test('a fresh streamed answer replaces the old height intent during the gesture', () => {
    let limit = 700;
    withHeightLimits({ a: () => limit }, () => {
      const [original] = apply([node('a')], ['a'], {height: 510});
      const drag = createResizeGesture([original], 'bottom');
      limit = 380;
      const fresh = [{...original, data: {...original.data, response: 'new answer'}}];
      const capped = drag.advance(fresh, 0, 5);
      assert.equal(capped[0].height, 380);
      assert.equal(capped[0].data.response, 'new answer');
      assert.notEqual(capped[0].data.contentHeightIntent.content, original.data.contentHeightIntent.content);
      assert.equal(drag.advance(capped, 0, -1)[0].height, 379);
    });
  });
  test('repeating locked outward steps at a width-dependent content boundary produces no further changes', () => {
    withHeightLimits({ a: width => Math.max(240, 878.75 - (width ?? 600) * .41) }, () => {
      const cards = [node('a', 600, 300, {lockAspectRatio: true})], drag = createResizeGesture(cards, 'right');
      const capped = drag.advance(cards, 1200, 0);
      for (const outward of [6, 2, .03, .7, 40]) assert.equal(drag.advance(capped, outward, 0), capped);
      const reversed = drag.advance(capped, -3, 0);
      assert.ok(Math.abs(reversed[0].width - (capped[0].width - 3)) < 1e-9);
      assert.equal(reversed[0].width / reversed[0].height, 2);
    });
  });
  test('saved oversized cards tighten to content height on either resize direction', () => withHeightLimits({ a: 500 }, () => {
    const nodes = [node('a', 600, 800)];
    assert.equal(apply(nodes, ['a'], { height: 799 })[0].height, 500);
    assert.equal(apply(nodes, ['a'], { height: 400 })[0].height, 400);
    assert.equal(apply(nodes, ['a'], { height: 900 })[0].height, 500);
    assert.equal(resizeSelectionBy(nodes, nodes, undefined, -10)[0].height, 500);
    assert.equal(resizeSelectionBy(nodes, nodes, undefined, 10)[0].height, 500);
    assert.equal(apply(nodes, ['a'], { width: 700 })[0].height, 500);
  }));
  test('single-axis drags restore their original geometry and flags after reaching a limit', () => withHeightLimits({ a: 500 }, () => {
    const original = [node('a', 600, 800), node('b', 600, 300, { stepKind: 'markdown', lockAspectRatio: true })];
    for (const [dx, dy, expected] of [[500, undefined, [[1100, 500], [1100, 550]]],
      [undefined, -700, [[600, 240], [240, 120]]]]) {
      const changed = resizeSelectionBy(original, original, dx, dy);
      assert.deepEqual(sizes(changed), expected);
      const returned = resizeSelectionBy(changed, original, dx === undefined ? undefined : 0, dy === undefined ? undefined : 0);
      assert.deepEqual(sizes(returned), sizes(original));
      for (const [index, card] of returned.entries()) {
        assert.equal(card.position, original[index].position);
        assert.equal(card.data.lockAspectRatio, original[index].data.lockAspectRatio);
        assert.equal(card.data.keepOverviewHeight, original[index].data.keepOverviewHeight);
        assert.equal(card.data.contentHeightIntent, original[index].data.contentHeightIntent);
      }
    }
  }));
  test('a chosen height survives view collapse and is released when the actual answer changes', () => {
    let measured = 700;
    withHeightLimits({ a: () => measured }, () => {
      const original = node('a', 600, 300);
      const chosen = apply([original], ['a'], { height: 650 })[0];
      measured = 350;
      assert.equal(nodeMaximumHeight(chosen), 650);
      assert.equal(apply([chosen], ['a'], { width: 700 })[0].height, 650);
      const store = makeStore(), edges = [], nodes = [chosen];
      store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
      store.getState().normalizeNodeContentHeight('a', 350);
      assert.equal(store.getState().nodes[0].height, 650);
      const revised = { ...chosen, data: { ...chosen.data, response: 'A shorter answer.' } };
      store.setState({ nodes: [revised], history: [{ nodes: [revised], edges }], historyIndex: 0 });
      store.getState().normalizeNodeContentHeight('a', 350);
      assert.equal(store.getState().nodes[0].height, 350);
      const automatic = apply([chosen], ['a'], { autoHeight: true })[0];
      assert.equal(automatic.height, undefined);
      assert.equal(automatic.data.contentHeightIntent, undefined);
    });
  });
  test('batch height edits respect each measured content cap without moving nodes', () => withHeightLimits({ a: 500, b: 420 }, () => {
    const nodes = [node('a', 600, 300, {}, 40, 50), node('b', 600, 300, {}, 750, 80)];
    const next = apply(nodes, ['a', 'b'], { height: 900 });
    assert.deepEqual(sizes(next), [[600, 500], [600, 420]]);
    assert.deepEqual(next.map(n => n.position), nodes.map(n => n.position));
    assert.deepEqual(sizes(resizeSelectionBy(nodes, nodes, undefined, 600)), sizes(next));
  }));
  test('unmeasured cards and frames remain free while loaded materials stop at their own content', () => {
    const unmeasured = [node('a')];
    assert.equal(nodeMaximumHeight(unmeasured[0]), Infinity);
    assert.equal(apply(unmeasured, ['a'], { height: 9000 })[0].height, 9000);
    withHeightLimits({ a: undefined, m: 500, f: 500 }, () => {
      assert.equal(nodeMaximumHeight(unmeasured[0]), Infinity);
      const nodes = [node('m', 600, 300, { stepKind: 'markdown' }), node('f', 600, 300, { stepKind: 'frame' })];
      assert.equal(nodeMaximumHeight(nodes[0]), 500);
      assert.equal(nodeMaximumHeight(nodes[1]), Infinity);
      assert.deepEqual(sizes(apply(nodes, ['m', 'f'], { height: 9000 })), [[600, 500], [600, 9000]]);
    });
  });
  test('material caps apply to proposed widths, opposite edges and mixed selections', () => {
    const nodes = ['file', 'link', 'markdown'].map((stepKind, index) =>
      node(stepKind, 600, 300, { stepKind }, index * 700, 70));
    const release = nodes.map((n, i) => registerNodeContentHeightMeasure(n.id,
      width => width === 800 ? 250 : 400 + i * 50));
    try {
      const expanded = resizeFromEdge(nodes, nodes, 'top', 0, -500);
      assert.deepEqual(sizes(expanded), [[600, 400], [600, 450], [600, 500]]);
      assert.ok(expanded.every(n => n.position.y + n.height === 370));
      const wider = apply(nodes, nodes.map(n => n.id), { width: 800 });
      assert.deepEqual(sizes(wider), [[800, 250], [800, 250], [800, 250]]);
      assert.equal(apply(nodes, ['file'], { x: 30 })[0].height, 300);
    } finally { release.forEach(fn => fn()); }
  });
  test('continued overshoot keeps the last preview until the pointer reverses', () => withHeightLimits({ a: 500 }, () => {
    const card = node('a', 600, 300, { stepKind: 'file' });
    const gesture = createResizeGesture([card], 'bottom');
    const live = new Map([[card.id, card]]);
    const advance = (from, y) => gesture.project(from, live, 0, y, { x: 0, y });
    const atEnd = advance(gesture.initial, 400);
    assert.equal(atEnd.get('a').height, 500);
    assert.equal(advance(atEnd, 100), atEnd);
    assert.equal(advance(atEnd, -1).get('a').height, 499);
  }));
  test('outward drag preserves a fitted card at a fractional end and reverses immediately', () => withHeightLimits({ a: 500 }, () => {
    const card = { ...node('a', 600, 300, { stepKind: 'file', fitContentHeight: true }),
      height: undefined, measured: { width: 600, height: 499.74 } };
    const gesture = createResizeGesture([card], 'bottom');
    const nodes = [card];
    assert.equal(gesture.advance(nodes, 0, 400), nodes);
    const [shorter] = gesture.advance(nodes, 0, -1);
    assert.equal(shorter.height, 498.74);
    assert.equal(shorter.data.fitContentHeight, undefined);
  }));
  test('measured limits preserve the conversation minimum height', () => withHeightLimits({ a: 120 }, () => {
    const nodes = [node('a')];
    assert.equal(nodeMaximumHeight(nodes[0]), 240);
    assert.equal(apply(nodes, ['a'], { height: 1 })[0].height, 240);
  }));
  test('content height caps preserve aspect ratio for either edited axis', () => withHeightLimits({ a: 400, b: 500 }, () => {
    const nodes = [node('a', 600, 300, { lockAspectRatio: true })];
    assert.deepEqual(sizes(apply(nodes, ['a'], { width: 1200 })), [[800, 400]]);
    assert.deepEqual(sizes(apply(nodes, ['a'], { height: 900 })), [[800, 400]]);
    assert.deepEqual(sizes(resizeSelectionBy(nodes, nodes, 600, undefined)), [[800, 400]]);
    const legacy = [node('b', 600, 800, { lockAspectRatio: true })];
    assert.deepEqual(sizes(apply(legacy, ['b'], { height: 790 })), [[375, 500]]);
    assert.deepEqual(sizes(apply(legacy, ['b'], { width: 900 })), [[375, 500]]);
  }));
  test('an extreme saved ratio cannot keep height above the content cap', () => withHeightLimits({ a: 500 }, () => {
    const nodes = [node('a', 360, 800, { lockAspectRatio: true })];
    const corrected = apply(nodes, ['a'], { height: 790 })[0];
    assert.deepEqual([corrected.width, corrected.height], [360, 500]);
    assert.equal(corrected.data.lockAspectRatio, true);
    assert.deepEqual(sizes(apply([corrected], ['a'], { height: 400 })), [[360, 500]]);
  }));
  test('simultaneous width and height edits cap using the requested width reflow', () => withHeightLimits({ a: width => Math.max(240, 900 - (width ?? 600) * 0.5) }, () => {
    const nodes = [node('a')];
    assert.deepEqual(sizes(apply(nodes, ['a'], { width: 900, height: 900 })), [[900, 450]]);
    assert.deepEqual(sizes(resizeSelectionBy(nodes, nodes, 300, 600)), [[900, 450]]);
  }));
  test('locked resizing finds the reflow boundary while preserving each original ratio', () => withHeightLimits({ a: width => Math.max(240, 900 - (width ?? 600) * 0.5) }, () => {
    const nodes = [node('a', 600, 300, { lockAspectRatio: true })];
    for (const patch of [{ width: 1200 }, { height: 900 }, { width: 1200, height: 900 }]) {
      const resized = apply(nodes, ['a'], patch)[0];
      assert.equal(resized.width / resized.height, 2);
      assert.ok(Math.abs(resized.height - 450) < 0.25, `height ${resized.height}`);
    }
    const legacy = [node('a', 600, 800, { lockAspectRatio: true })];
    for (const patch of [{ width: 900 }, { height: 790 }]) {
      const corrected = apply(legacy, ['a'], patch)[0];
      assert.ok(Math.abs(corrected.width / corrected.height - 0.75) < 1e-12);
      assert.ok(Math.abs(corrected.height - 900 / 1.375) < 0.25);
    }
  }));
  test('content-capped store height edits remain single undo steps with no step at the cap', () => withHeightLimits({ a: 500 }, () => {
    const store = makeStore();
    const nodes = [node('a', 600, 500)];
    const edges = [];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a'], { height: 900 });
    assert.equal(store.getState().nodes, nodes);
    assert.equal(store.getState().historyIndex, 0);
    store.getState().setSelectionGeometry(['a'], { height: 400 });
    assert.equal(store.getState().historyIndex, 1);
    assert.equal(store.getState().nodes[0].height, 400);
    store.getState().undo();
    assert.equal(store.getState().nodes[0].height, 500);
    store.getState().redo();
    assert.equal(store.getState().nodes[0].height, 400);
  }));
  test('changing only the ratio flag leaves all geometry untouched', () => {
    const nodes = [node('a'), node('b', 700, 450)];
    const next = apply(nodes, ['a', 'b'], { lockAspectRatio: true });
    assert.deepEqual(sizes(next), sizes(nodes));
    assert.ok(next.every(n => n.data.lockAspectRatio));
    assert.ok(next.every((n, i) => n.position === nodes[i].position));
  });
  test('invalid numeric edits are atomic no-ops', () => {
    for (const nodes of [[node('a')], [node('a', 180, 300, { stepKind: 'file' })]]) {
      for (const patch of [{ width: NaN }, { width: Infinity }, { width: 0 }, { width: -1 }, { height: Infinity }, { height: -1 }, { x: Infinity, width: 700 }]) {
        assert.equal(apply(nodes, ['a'], patch), nodes);
      }
    }
  });
  test('repeating a committed value and empty selections create no changes', () => {
    const nodes = [node('a')];
    assert.equal(apply(nodes, ['a'], { width: 600, height: 300, x: 0, lockAspectRatio: false }), nodes);
    assert.equal(apply(nodes, [], { width: 900 }), nodes);
    assert.equal(apply(nodes, ['missing'], { width: 900 }), nodes);
  });
  test('multi-selection ignores coordinates while applying common dimensions', () => {
    const nodes = [node('a', 600, 300, {}, 10, 20), node('b', 600, 300, {}, 700, 800)];
    const next = apply(nodes, ['a', 'b'], { x: 45, y: 55, width: 700, height: 400 });
    assert.deepEqual(next.map(n => n.position), nodes.map(n => n.position));
    assert.deepEqual(sizes(next), [[700, 400], [700, 400]]);
  });
  test('batch size edits ignore retired metadata and preserve positions', () => {
    const nodes = [node('a', 600, 300, { canvasGroupId: 'g' }, 10, 20), node('b', 600, 300, { canvasGroupId: 'g' }, 700, 800)];
    const next = apply(nodes, ['a', 'b'], { width: 700, x: 500 });
    assert.deepEqual(next.map(n => n.position), nodes.map(n => n.position));
    assert.deepEqual(sizes(next), [[700, 300], [700, 300]]);
    assert.ok(next.every(n => n.data.canvasGroupId === 'g'));
  });
  test('single coordinates permit zero and negative canvas positions', () => {
    const next = apply([node('a', 600, 300, {}, 40, 80)], ['a'], { x: 0, y: -120 });
    assert.deepEqual(next[0].position, { x: 0, y: -120 });
  });
  test('moving a carrying frame translates its members once and preserves their sizes', () => {
    const nodes = [node('f', 1000, 800, { stepKind: 'frame', frameCarry: true }), node('a', 600, 300, {}, 50, 80), node('b', 600, 300, {}, 2000, 0)];
    const next = apply(nodes, ['f'], { x: -100, y: 200 });
    assert.deepEqual(next.map(n => n.position), [{ x: -100, y: 200 }, { x: -50, y: 280 }, { x: 2000, y: 0 }]);
    assert.deepEqual(sizes(next), sizes(nodes));
  });
  test('resizing frames and positioning unlinked frames leave their contents alone', () => {
    const nodes = [node('f', 1000, 800, { stepKind: 'frame', frameCarry: false }), node('a', 600, 300, {}, 50, 80)];
    assert.equal(apply(nodes, ['f'], { x: 500 })[1], nodes[1]);
    nodes[0].data.frameCarry = true;
    assert.equal(apply(nodes, ['f'], { width: 1200, height: 900 })[1], nodes[1]);
  });
  test('a multi-field store commit is one undo step and restores ratio and sizes on redo', () => {
    const store = makeStore();
    const nodes = [node('a'), node('b', 240, 160, { stepKind: 'file' }, 0, 700)];
    const edges = [{ id: 'a-b', source: 'a', target: 'b', data: {} }];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a', 'b'], { width: 900, lockAspectRatio: true });
    assert.equal(store.getState().historyIndex, 1);
    assert.equal(store.getState().edges, edges);
    assert.deepEqual(sizes(store.getState().nodes), [[900, 450], [900, 600]]);
    store.getState().undo();
    assert.deepEqual(sizes(store.getState().nodes), sizes(nodes));
    assert.ok(store.getState().nodes.every(n => !n.data.lockAspectRatio));
    store.getState().redo();
    assert.deepEqual(sizes(store.getState().nodes), [[900, 450], [900, 600]]);
    assert.ok(store.getState().nodes.every(n => n.data.lockAspectRatio));
    store.getState().setSelectionGeometry(['a', 'b'], { width: 900 });
    assert.equal(store.getState().historyIndex, 1);
  });
  test('restoring automatic heights and releasing their ratios is one reversible store edit', () => {
    const store = makeStore();
    const nodes = [node('a', 600, 420, { lockAspectRatio: true, keepOverviewHeight: true }), node('b', 520, 350)];
    const edges = [{ id: 'a-b', source: 'a', target: 'b', data: {} }];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a', 'b'], { autoHeight: true });
    assert.equal(store.getState().historyIndex, 1);
    assert.ok(store.getState().nodes.every(n => n.height === undefined));
    assert.equal(store.getState().edges, edges);
    store.getState().undo();
    assert.deepEqual(sizes(store.getState().nodes), sizes(nodes));
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, true);
    assert.equal(store.getState().nodes[0].data.keepOverviewHeight, true);
    store.getState().redo();
    assert.ok(store.getState().nodes.every(n => n.height === undefined));
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, false);
    assert.equal(store.getState().nodes[0].data.keepOverviewHeight, undefined);
    store.getState().setSelectionGeometry(['a', 'b'], { autoHeight: true });
    assert.equal(store.getState().historyIndex, 1);
  });
  test('committing pending fields before enabling ratio lock is one edit without resizing the other axis', () => {
    const store = makeStore();
    const nodes = [node('a', 600, 300)];
    const edges = [];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a'], [{ width: 800 }, { lockAspectRatio: true }]);
    assert.deepEqual(sizes(store.getState().nodes), [[800, 300]]);
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, true);
    assert.equal(store.getState().historyIndex, 1);
    store.getState().undo();
    assert.deepEqual(sizes(store.getState().nodes), [[600, 300]]);
    assert.equal(!!store.getState().nodes[0].data.lockAspectRatio, false);
    store.getState().redo();
    assert.deepEqual(sizes(store.getState().nodes), [[800, 300]]);
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, true);
  });
  test('committing pending fields before disabling ratio lock preserves the previous ratio in one edit', () => {
    const store = makeStore();
    const nodes = [node('a', 600, 300, { lockAspectRatio: true })];
    const edges = [];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    store.getState().setSelectionGeometry(['a'], [{ width: 800 }, { lockAspectRatio: false }]);
    assert.deepEqual(sizes(store.getState().nodes), [[800, 400]]);
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, false);
    assert.equal(store.getState().historyIndex, 1);
    store.getState().undo();
    assert.deepEqual(sizes(store.getState().nodes), [[600, 300]]);
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, true);
    store.getState().redo();
    assert.deepEqual(sizes(store.getState().nodes), [[800, 400]]);
    assert.equal(store.getState().nodes[0].data.lockAspectRatio, false);
  });
} finally {
  rmSync(bundle, { force: true });
  rmdirSync(temporary);
}
console.log(`${passes} passed, ${failures} failed`);
if (failures) process.exitCode = 1;
