#!/usr/bin/env node
// Selection, copying, frame creation and history remain independent of retired metadata.
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'tdag-selection-operations-'));
const bundle = join(temporary, 'selection-operations.mjs');
const stubs = {
  'condense-guard': 'export const condenseGuard = () => false;',
  'ui-store': 'export const toast = () => ""; export const useUiStore = { getState: () => ({}) };',
  'use-models': 'export const getCachedModels = () => null;',
  'agent-runtime': 'export const runtimeOf = () => null;',
  i18n: 'export const t = (key) => key; export const fmt = (text) => text;',
  'context-builder': 'export const referenceBlockContent = () => ""; export const upstreamFingerprint = () => ""; export const buildContext = () => ({messages: []}); export const buildIncomingContext = () => ({messages: [], images: []});',
  streaming: 'export const activeAbortControllers = new Map();',
  canonical: 'export const unsubscribeOrphanedSessions = () => {};',
  'stale-judge': 'export const judgeStaleness = () => {};',
  projects: 'export const useProjects = { getState: () => ({ activeId: "test-project" }), subscribe: () => () => {} };',
};
let failures = 0;
async function test(label, run) {
  try { await run(); console.log(`PASS ${label}`); }
  catch (error) { failures++; console.error(`FAIL ${label}\n${error.stack}`); }
}

try {
  await build({
    stdin: { contents: `
      export * from './lib/frames';
      export { insertionSelectionKey } from './lib/canvas-selection';
      export { overviewRulerMarks } from './lib/overview-ruler';
      export { splitLegacyFileNodes } from './lib/single-file-nodes';
      import { create } from 'zustand';
      import { createNodeSlice } from './store/slices/nodes';
      import { createHistorySlice } from './store/slices/history';
      export const makeStore = () => create((...args) => ({ ...createNodeSlice(...args), ...createHistorySlice(...args), events: [], logEvent: () => {} }));
    `, resolveDir: join(root, 'src'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env.VITE_API_BASE': '""', 'import.meta.env.DEV': 'false' },
    plugins: [{ name: 'unrelated-runtime-stubs', setup(builder) {
      builder.onResolve({ filter: /(condense-guard|ui-store|use-models|agent-runtime|i18n|context-builder|streaming|stale-judge|projects)$/ }, (args) => ({ path: args.path.split('/').pop(), namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }));
    } }],
  });
  const { makeStore, frameMembers, resolveCarriedNodeIds, nodeRect, overviewRulerMarks, splitLegacyFileNodes, insertionSelectionKey } = await import(pathToFileURL(bundle).href);
  const node = (id, x = 0, y = 0) => ({ id, type: 'thought', position: { x, y }, width: 200, height: 100, data: {
    question: id, response: 'answer', responses: ['answer'], responseIndex: 0,
    isCollapsed: false, isLoading: false, isEditing: false, isEditingResponse: false,
    attachments: [], highlights: [], tokenCount: 0,
  } });
  const start = (legacy = false) => {
    const store = makeStore();
    const nodes = [node('a'), node('b', 300, 200), node('c', 700, 400), node('d', 1000, 600)]
      .map((n, index) => legacy && index < 2 ? { ...n, data: { ...n.data, canvasGroupId: 'retired', previousCanvasGroupId: 'older' } } : n);
    const edges = [{ id: 'a-b', source: 'a', target: 'b', data: {} }];
    store.setState({ nodes, edges, history: [{ nodes, edges }], historyIndex: 0 });
    return store;
  };

  await test('retired grouping actions are absent from the store', () => {
    const state = start().getState();
    for (const name of ['groupSelection', 'ungroupSelection', 'regroupSelection']) assert.equal(name in state, false);
  });
  await test('selection stays exact even when old metadata links saved nodes', () => {
    const store = start(true), state = () => store.getState();
    state().setSelectedNodeId('b');
    assert.deepEqual(state().selectedNodeIds, ['b']);
    assert.deepEqual(state().nodes.filter(n => n.selected).map(n => n.id), ['b']);
    state().setSelectedNodeIds(['a', 'c']);
    assert.deepEqual(state().selectedNodeIds, ['a', 'c']);
    state().setSelectedNodeIds([]);
    assert.ok(state().nodes.every(n => !n.selected));
    assert.equal(state().historyIndex, 0, 'Selecting objects does not record geometry history');
  });
  await test('reselecting the only active card is silent but still repairs stale outlines and IDs', () => {
    const store = start(), state = () => store.getState();
    state().setSelectedNodeId('b');
    const selected = state();
    let changes = 0;
    const stop = store.subscribe(() => { changes++; });
    state().setSelectedNodeId('b');
    stop();
    assert.equal(changes, 0);
    assert.equal(state(), selected);
    store.setState({ nodes: state().nodes.map(n => ({ ...n, selected: n.id === 'a' })) });
    state().setSelectedNodeId('b');
    assert.deepEqual(state().nodes.filter(n => n.selected).map(n => n.id), ['b']);
    store.setState({ selectedNodeIds: ['a'] });
    state().setSelectedNodeId('b');
    assert.deepEqual(state().selectedNodeIds, ['b']);
    state().setSelectedNodeIds(['a', 'b']);
    state().setSelectedNodeId('b');
    assert.deepEqual(state().selectedNodeIds, ['b']);
    store.setState({ nodes: state().nodes.filter(n => n.id !== 'b') });
    state().setSelectedNodeId('b');
    assert.equal(state().selectedNodeId, null);
    assert.deepEqual(state().selectedNodeIds, []);
    assert.equal(state().historyIndex, 0);
  });
  await test('selection normalizes missing and duplicate IDs without expanding old metadata', () => {
    const store = start(true);
    store.getState().setSelectedNodeIds(['b', 'b', 'missing']);
    assert.deepEqual(store.getState().selectedNodeIds, ['b']);
    assert.deepEqual(store.getState().nodes.filter(n => n.selected).map(n => n.id), ['b']);
    store.getState().setSelectedNodeId('missing');
    assert.deepEqual(store.getState().selectedNodeIds, []);
  });
  await test('inserting a card replaces node, frame and wire picks in a single update', () => {
    const store = start(), state = store.getState;
    state().insertNode(node('unpicked'));
    assert.deepEqual(state().selectedNodeIds, []);
    assert.equal(state().selectedNodeId, null);
    const frame = state().createFrameFromSelection(['a']);
    for (const picks of [[], [frame], ['b', frame]]) {
      state().setSelectedNodeIds(picks);
      state().setEdges(state().edges.map(edge => ({ ...edge, selected: true })));
      const before = state(), id = 'added-' + picks.length;
      const changes = [];
      const stop = store.subscribe(s => changes.push(s));
      state().insertNode(node(id));
      stop();
      assert.equal(changes.length, 1);
      assert.deepEqual(state().selectedNodeIds, [id]);
      assert.equal(state().selectedNodeId, id);
      assert.deepEqual(state().nodes.filter(n => n.selected).map(n => n.id), [id]);
      assert.ok(state().edges.every(e => !e.selected));
      assert.ok(before.edges[0].selected);
      assert.equal(state().nodes[3], before.nodes[3]);
    }
  });
  await test('a delayed insertion follows only its original selection and a background insertion leaves it alone', () => {
    const state = start().getState;
    state().setSelectedNodeId('a');
    const initialSelection = insertionSelectionKey(state());
    state().setSelectedNodeId('b');
    state().insertNode(node('late'), { initialSelection });
    state().insertNode(node('background'), { initialSelection: null });
    assert.deepEqual(state().selectedNodeIds, ['b']);
    state().insertNode(node('ready'), { initialSelection: insertionSelectionKey(state()) });
    assert.deepEqual(state().selectedNodeIds, ['ready']);
  });
  await test('selection copies retain internal edges, omit retired metadata and undo atomically', () => {
    const store = start(true), state = () => store.getState();
    const original = state().nodes;
    state().setEdges(state().edges.map(edge => ({ ...edge, selected: true })));
    state().duplicateSelection(['a', 'b']);
    const copies = state().nodes.slice(4);
    assert.equal(copies.length, 2);
    assert.ok(copies.every(n => !Object.hasOwn(n.data, 'canvasGroupId') && !Object.hasOwn(n.data, 'previousCanvasGroupId')));
    assert.equal(state().nodes[0], original[0]); assert.equal(state().nodes[1], original[1]);
    assert.equal(state().edges.length, 2);
    assert.ok(state().edges.every(edge => !edge.selected));
    assert.equal(state().edges[1].source, copies[0].id); assert.equal(state().edges[1].target, copies[1].id);
    assert.deepEqual(state().selectedNodeIds, copies.map(n => n.id));
    assert.equal(copies[1].position.x - copies[0].position.x, 300);
    assert.equal(copies[1].position.y - copies[0].position.y, 200);
    state().undo(); assert.equal(state().nodes.length, 4);
    state().redo(); assert.equal(state().nodes.length, 6);
  });
  await test('single and partial copies discard retired metadata without changing originals', () => {
    const store = start(true), state = () => store.getState();
    state().duplicateSelection(['a']);
    assert.equal(state().nodes.length, 5);
    assert.equal(state().edges.length, 1, 'A selection copy has no boundary wire to the original graph');
    assert.equal(state().nodes.at(-1).data.canvasGroupId, undefined);
    assert.equal(state().nodes.at(-1).data.previousCanvasGroupId, undefined);
    state().duplicateNode('b');
    const copy = state().nodes.at(-1);
    assert.deepEqual(state().selectedNodeIds, [copy.id]);
    assert.deepEqual(state().nodes.filter(n => n.selected).map(n => n.id), [copy.id]);
    assert.equal(copy.width, state().nodes.find(node => node.id === 'b').width);
    assert.equal(copy.data.canvasGroupId, undefined); assert.equal(copy.data.previousCanvasGroupId, undefined);
    assert.equal(state().edges.at(-1).target, copy.id, 'A single node duplicate retains its original parent relationship');
    assert.equal(state().nodes[0].data.canvasGroupId, 'retired');
    assert.equal(state().nodes[1].data.previousCanvasGroupId, 'older');
  });
  await test('copies retain widths recorded on older canvases', () => {
    const store = start();
    const originals = [
      { ...node('styled'), width: undefined, style: { width: '490px' }, measured: { width: 410 } },
      { ...node('measured'), width: undefined, measured: { width: 625 } },
      { ...node('wide'), width: 1200 },
    ];
    store.setState({ nodes: originals, edges: [] });
    for (const original of originals) store.getState().duplicateNode(original.id);
    assert.deepEqual(store.getState().nodes.slice(3).map(n => n.width), [490, 625, 1200]);
  });
  await test('version changes revalidate each mark against its own side of the active turn', () => {
    for (const action of ['editResponse', 'navigateVersion', 'deleteVersion']) {
      const store = start();
      const turn = node('turn');
      const questions = ['Old question', 'Next answer'];
      const responses = ['Old answer', 'Old question'];
      turn.data = { ...turn.data, question: questions[0], response: responses[0], questions, responses,
        highlights: [{ id: 'question', source: 'question', text: 'Old question' },
          { id: 'answer', text: 'Old answer' }, { id: 'attachment', attachmentId: 'file', text: 'File passage' }] };
      store.setState({ nodes: [turn], edges: [] });
      if (action === 'editResponse') store.getState().editResponse('turn', responses[1]);
      else if (action === 'navigateVersion') store.getState().navigateVersion('turn', 'next');
      else store.getState().deleteVersion('turn', 0);
      const kept = store.getState().nodes[0].data.highlights.map(mark => mark.id);
      assert.deepEqual(kept, action === 'editResponse' ? ['question', 'attachment'] : ['attachment'], action);
    }
  });
  await test('ruler connections keep distinct origins through duplicate gestures, history and selection copying', () => {
    const store = start(), state = () => store.getState();
    const source = state().nodes[0];
    store.setState({ nodes: [{ ...source, data: { ...source.data, stepKind: 'file',
      highlights: [{ id: 'alpha', text: 'alpha', attachmentId: 'file' }, { id: 'beta', text: 'beta', attachmentId: 'file' }],
      attachments: [{ id: 'file', name: 'file.txt', type: 'text/plain', content: 'alpha and beta' }],
    } }, ...state().nodes.slice(1)] });
    const marks = overviewRulerMarks(state().nodes[0].data);
    assert.equal(marks.length, 2);
    for (const mark of marks) {
      state().addCrossLink('a', 'b', mark.id);
      state().addCrossLink('a', 'b', mark.id);
    }
    assert.equal(state().edges.length, 3, 'The general wire coexists with both marks');
    assert.deepEqual(state().edges.slice(1).map(edge => edge.sourceHandle), marks.map(mark => mark.id));
    state().undo(); assert.equal(state().edges.length, 2);
    state().redo(); assert.equal(state().edges.length, 3);
    state().duplicateSelection(['a', 'b']);
    const copy = state().nodes.at(-2);
    const copyMarks = overviewRulerMarks(copy.data);
    assert.equal(copyMarks.length, 2);
    assert.notDeepEqual(copyMarks.map(mark => mark.id), marks.map(mark => mark.id));
    assert.deepEqual(state().edges.filter(edge => edge.source === copy.id).slice(1).map(edge => edge.sourceHandle), copyMarks.map(mark => mark.id));
    assert.equal(new Set(state().edges.map(edge => edge.id)).size, 6);
  });
  await test('splitting a multi-file import keeps each wire on its file and retains all material inputs', () => {
    const file = node('old'), target = node('target');
    file.data = { ...file.data, stepKind: 'file', highlights: [{ id: 'mark', text: 'second', attachmentId: 'f2' }],
      attachments: ['first', 'second second', 'third'].map((content, i) => ({ id: `f${i + 1}`, name: `f${i}.txt`, type: 'text/plain', content })) };
    const imported = overviewRulerMarks(file.data).map((mark, i) => ({ id: `wire${i}`, source: 'old', target: 'target', sourceHandle: mark.id }));
    const graph = splitLegacyFileNodes({ nodes: [file, target], edges: imported });
    const files = graph.nodes.filter(n => n.data.stepKind === 'file');
    assert.deepEqual(files.map(n => graph.edges.filter(e => e.source === n.id).length), [1, 2, 1]);
    const handles = overviewRulerMarks(files[1].data).map(mark => mark.id);
    assert.deepEqual(imported.map(edge => graph.edges.find(e => e.id === edge.id)?.sourceHandle), handles);
    assert.equal(new Set(graph.edges.map(edge => edge.id)).size, 4);
  });
  await test('chapter links stay scoped to their Markdown attachment after split and copy', () => {
    const source = node('file'), target = node('target');
    source.data = { ...source.data, stepKind: 'file', attachments: [
      { id: 'extra', name: 'notes.txt', type: 'text/plain', content: 'Other material' },
      { id: 'main', name: 'notes.md', type: 'text/markdown', content: '# First\nBody\n\n# Second\nMore' },
    ] };
    const chapter = overviewRulerMarks(source.data).find(mark => mark.text === 'Second').id;
    const store = makeStore(), state = () => store.getState();
    store.setState({ nodes: [source, target], edges: [] });
    state().addCrossLink(source.id, target.id, chapter);
    state().addCrossLink(source.id, target.id, chapter);
    assert.equal(state().edges.length, 1);
    assert.equal(state().edges[0].data.isCrossLink, true);
    assert.equal(state().edges[0].data.chapterHandle, chapter);
    const graph = splitLegacyFileNodes({ nodes: state().nodes, edges: state().edges });
    assert.equal(graph.edges.length, 1);
    const owner = graph.nodes.find(node => node.data.attachments[0]?.id === 'main');
    assert.equal(graph.edges[0].source, owner.id);
    store.setState(graph);
    state().duplicateSelection([owner.id, target.id]);
    const copy = state().nodes.find(node => node.selected && node.data.stepKind === 'file');
    const copyHandle = overviewRulerMarks(copy.data).find(mark => mark.text === 'Second').id;
    const wire = state().edges.find(edge => edge.source === copy.id);
    assert.notEqual(copyHandle, chapter);
    assert.equal(wire.sourceHandle, copyHandle);
    assert.equal(wire.data.chapterHandle, copyHandle);
  });
  await test('legacy metadata does not block whole-canvas or selection layout and undo', async () => {
    for (const arrange of [state => state.relayout(), state => state.alignSelection(['a', 'b', 'c'])]) {
      const store = start(true); const state = () => store.getState();
      const before = state();
      await arrange(state());
      assert.notDeepEqual(state().nodes.map(n => n.position), before.nodes.map(n => n.position));
      assert.deepEqual(state().nodes.map(n => n.data.canvasGroupId), before.nodes.map(n => n.data.canvasGroupId));
      assert.equal(state().historyIndex, before.historyIndex + 1);
      state().undo();
      assert.deepEqual(state().nodes.map(n => n.position), before.nodes.map(n => n.position));
    }
  });
  await test('legacy selection layout ignores missing or duplicate IDs without recording history', async () => {
    const store = start(); const before = store.getState();
    for (const ids of [['missing-a', 'missing-b'], ['a', 'missing-b'], ['a', 'a']]) {
      await store.getState().alignSelection(ids);
      assert.equal(store.getState().nodes, before.nodes);
      assert.equal(store.getState().history, before.history);
      assert.equal(store.getState().historyIndex, before.historyIndex);
    }
  });
  await test('focusing and selecting imported nodes remain exact', () => {
    const store = start(true); const state = () => store.getState();
    state().setSelectedNodeId('b', { focus: true });
    assert.equal(state().selectedNodeId, 'b');
    assert.deepEqual(state().selectedNodeIds, ['b']);
    assert.deepEqual(state().nodes.filter(n => n.selected).map(n => n.id), ['b']);
    state().setSelectedNodeIds(['a']);
    assert.equal(state().selectedNodeId, 'a');
    assert.deepEqual(state().selectedNodeIds, ['a']);
    assert.equal(state().nodes[0].data.canvasGroupId, state().nodes[1].data.canvasGroupId);
  });
  await test('creating a frame preserves original positions and edges, and is undoable', () => {
    const store = start(true); const state = () => store.getState();
    store.setState({ nodes: state().nodes.map(n => n.id === 'b' ? { ...n, measured: { width: 260, height: 160 } } : n) });
    const before = state();
    const frameId = state().createFrameFromSelection(['b']);
    const frame = state().nodes.find(n => n.id === frameId);
    assert.ok(frame);
    assert.equal(frame.data.stepKind, 'frame');
    assert.equal(frame.data.question, '');
    assert.equal(frame.data.frameCarry, true);
    assert.equal(frame.data.canvasGroupId, undefined);
    assert.deepEqual(frame.position, { x: 268, y: 136 });
    assert.equal(frame.width, 324);
    assert.equal(frame.height, 256);
    assert.equal(state().edges, before.edges);
    for (const original of before.nodes) {
      const current = state().nodes.find(n => n.id === original.id);
      assert.equal(current.data, original.data);
      assert.equal(current.position, original.position);
    }
    assert.equal(state().selectedNodeId, frameId);
    assert.deepEqual(state().selectedNodeIds, [frameId]);
    assert.deepEqual(frameMembers(frame, state().nodes).map(n => n.id), ['b']);
    state().undo(); assert.equal(state().nodes.length, 4);
    state().redo(); assert.equal(state().nodes.length, 5);
    const restored = JSON.parse(JSON.stringify(state().nodes));
    assert.deepEqual(resolveCarriedNodeIds(restored, [frameId]), ['b', frameId]);
  });
  await test('frame creation and legacy selection layout reject frame targets without recording history', async () => {
    const store = start(); const state = () => store.getState();
    const frameId = state().createFrameFromSelection(['a', 'b']);
    const before = state();
    assert.equal(state().createFrameFromSelection([frameId, 'c']), undefined);
    assert.equal(state().createFrameFromSelection(['missing']), undefined);
    assert.equal(state().history, before.history);
    await state().alignSelection([frameId, 'c']);
    assert.equal(state().nodes, before.nodes);
    assert.equal(state().history, before.history);
  });
  await test('frame carry ignores legacy metadata shared by inside and outside nodes', () => {
    const frame = { ...node('frame'), width: 500, height: 500, data: { ...node('frame').data, stepKind: 'frame', frameCarry: true } };
    const a = { ...node('a', 40, 100), data: { ...node('a').data, canvasGroupId: 'cross' } };
    const b = { ...node('b', 440, 300), data: { ...node('b').data, canvasGroupId: 'cross' } };
    const single = node('single', 450, 50); single.width = 50;
    const nodes = [frame, a, b, single];
    assert.deepEqual(frameMembers(frame, nodes).map(n => n.id), ['a', 'single']);
    assert.deepEqual(resolveCarriedNodeIds(nodes, ['frame']), ['frame', 'a', 'single']);
    assert.deepEqual(resolveCarriedNodeIds(nodes, ['a']), ['a']);
    const inside = nodes.map(n => n.id === 'b' ? { ...n, position: { x: 250, y: 300 } } : n);
    assert.deepEqual(resolveCarriedNodeIds(inside, ['frame']), ['frame', 'a', 'b', 'single']);
  });
  await test('nested linked frames recurse and legacy frame group metadata remains inert', () => {
    const outer = { ...node('outer'), width: 600, height: 600, data: { ...node('outer').data, stepKind: 'frame', frameCarry: true, canvasGroupId: 'legacy' } };
    const inner = { ...node('inner', 50, 60), width: 300, height: 300, data: { ...node('inner').data, stepKind: 'frame', frameCarry: true } };
    const card = node('card', 80, 120);
    const outside = { ...node('outside', 900, 900), data: { ...node('outside').data, canvasGroupId: 'legacy' } };
    const nodes = [outer, inner, card, outside];
    assert.deepEqual(resolveCarriedNodeIds(nodes, ['outside']), ['outside']);
    assert.deepEqual(resolveCarriedNodeIds(nodes, ['outer']), ['outer', 'inner', 'card']);
    assert.deepEqual(resolveCarriedNodeIds(nodes, ['inner']), ['inner', 'card']);
    assert.deepEqual(nodeRect({ ...card, measured: { width: 123, height: 87 } }), { x: 80, y: 120, width: 123, height: 87 });
  });
} finally {
  if (existsSync(bundle)) unlinkSync(bundle);
  rmdirSync(temporary);
}
if (failures) process.exitCode = 1;
