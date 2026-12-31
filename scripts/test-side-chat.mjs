#!/usr/bin/env node
// Drive the production graph, context, question and history paths in memory.
// The transport is a local recorder. No project data, disk storage or model.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const stubs = {
  store: 'export let useStore; export const install = store => { useStore = store; };',
  projects: 'export const project = {activeId: "one"}; export const useProjects = { getState: () => project };',
  'ui-store': `
    export const toast = () => "";
    export const ui = { condenseRun: {}, drafts: {}, questionExecutionDrafts: {},
      setDraft(key, value) { ui.drafts[key] = value; },
      setQuestionExecutionDraft(key, value) { ui.questionExecutionDrafts[key] = value; } };
    export const useUiStore = { getState: () => ui };
    export const recallSnapshot = () => ({});`,
  'use-models': 'export const getCachedModels = () => null; export const rememberDraftExecutionModel = () => {};',
  'agent-runtime': 'export const requestAgentStop = () => {}; export const runtimeOf = () => null;',
  'background-model': 'export const streamApiAnswer = () => { throw new Error("Unexpected model call"); };',
  'stale-judge': 'export const shownStaleIds = () => [];',
  'prompt-queues': 'export const pauseOwnerQueues = () => {};',
  'runnable-deletion': 'export const runnableDeletionBlocked = () => false;',
  'disk-storage': 'export const appSettings = {getItem: () => null}, diskStorageNamespace = () => "", supportsVaultBinaryIO = () => false;',
  i18n: 'export const t = key => key; export const fmt = key => key;',
  streaming: `
    export const calls = [];
    export async function runNodeGeneration(set, get, id, request) {
      calls.push(request);
      const response = 'An answer.';
      set({ nodes: get().nodes.map(n => n.id !== id ? n : { ...n,
        data: { ...n.data, response, responses: [response], responseIndex: 0, isLoading: false } }) });
      get().settleNode(id);
    }`,
};
const bundle = await build({
  stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
    export * from './lib/side-chat';
    export { publishQueueRun } from './lib/prompt-queue/run-events';
    export { structureRevision } from './lib/structure/model';
    export { project } from './store/projects';
    export { ui } from './lib/ui-store';
    export { calls } from './store/streaming';
    export { normalizeConversationGraph } from './lib/normalize-graph';
    export { autoLayout, placeNewNodes } from './lib/layout';
    export { frameMembers } from './lib/frames';
    export { canvasLayoutInputKey, canvasLayoutBounds, planCanvasLayout } from './lib/canvas-layout';
    export { undoState } from './store/slices/history';
    export { questionBranches } from './lib/question-highlight-drafts';
    export { inputGraph } from './lib/node-input-sources';
    export { buildCanvasChat } from './lib/canvas-chat';
    export { resolveNodeNumberReferences } from './lib/node-numbers';
    import { createStore } from 'zustand/vanilla';
    import { createNodeSlice } from './store/slices/nodes';
    import { createLlmSlice } from './store/slices/llm';
    import { createHistorySlice } from './store/slices/history';
    import { install } from './store';
    export const store = createStore((...args) => ({ ...createNodeSlice(...args), ...createHistorySlice(...args),
      ...createLlmSlice(...args), logEvent: () => {} }));
    install(store);
  ` },
  bundle: true, platform: 'node', format: 'esm', write: false, loader: { '.css': 'empty' },
  define: { 'import.meta.env.DEV': 'false', 'import.meta.env.VITE_API_BASE': '""' },
  plugins: [{ name: 'memory-only', setup(builder) {
    builder.onResolve({ filter: /\// }, ({ path }) => {
      const key = path.split('/').at(-1);
      if (Object.hasOwn(stubs, key)) return { path: key, namespace: 'fixture' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: stubs[path] }));
  } }],
});
const { createSide, sideThreads, sameSidePassage, sideDraftKey, ensureSideDraft, isSideDraft, attachSide, detachSide, sendSide, structureRevision,
  enqueueSide, queuedSideTurns, resumeSideQueue, removeQueuedSide, publishQueueRun, reorderSideQueue, setSideQueueMode,
  autoLayout, placeNewNodes, frameMembers, canvasLayoutInputKey, canvasLayoutBounds, planCanvasLayout,
  buildCanvasChat, resolveNodeNumberReferences,
  project, ui, calls, store, undoState, questionBranches, inputGraph, normalizeConversationGraph } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const state = store.getState;
const find = id => state().nodes.find(node => node.id === id);
const threads = () => sideThreads(state().nodes, state().edges);
const thread = id => threads().find(item => item.id === id);
const source = { id: 'source', type: 'thought', position: { x: 14, y: 50 }, width: 520, data: {
  question: 'What?', response: 'read **here**, then read here', responses: ['read **here**, then read here'], responseIndex: 0,
  sideChatWidth: 316, attachments: [], highlights: [], highlightMode: 'off', isLoading: false,
} };
const reserved = { ...source, id: 'queued', hidden: true, data: { ...source.data, promptReservation: 'reserved' } };
const graph = { nodes: [source, reserved], edges: [{ id: 'reservation', target: reserved.id, source: source.id, hidden: true }] };
store.setState({ ...graph, history: [graph] });
assert.equal(createSide('source', { text: 'absent', occurrence: 0 }), null);
assert.equal(state().nodes.length, 2);
const id = createSide('source', { text: 'read here', occurrence: 1 });
assert.ok(id);
assert.equal(thread(id).mark.occurrence, 1);
assert.deepEqual(thread(id).edge.data.highlightPrompt, { before: '', after: '' });
assert.equal(find('source').data.highlightMode, 'off');
assert.equal(questionBranches(inputGraph(state()), id, project.activeId)[0].mark.id, thread(id).mark.id);
assert.equal(state().historyIndex, 1);
state().undo();
assert.equal(threads().length, 0);
assert.equal(find('source').data.highlights.length, 0);
state().redo();
assert.equal(thread(id).mark.occurrence, 1);
assert.equal(ensureSideDraft(id), id);
const key = sideDraftKey(find(id));
ui.setDraft(key, 'Question');
project.activeId = 'two';
assert.notEqual(sideDraftKey(find(id)), key);
project.activeId = 'one';
assert.equal(detachSide(id), id);
assert.ok(find(id).data.isEditing);
assert.equal(ui.drafts[sideDraftKey(find(id))], 'Question');
assert.equal(attachSide(id), 'source');
const preferences = { webSearch: false, scholarSearch: true, recall: false, recallReach: 'deep', recallScale: 'lean' };
Object.assign(ui, { webSearchEnabled: true, scholarSearchEnabled: false, recallEnabled: true });
store.setState({ nodes: state().nodes.map(node => node.id !== id ? node : { ...node, data: { ...node.data, ...preferences } }) });
assert.equal(await sendSide(id, ui.drafts[key]), true);
for (const [field, value] of Object.entries(preferences)) assert.equal(find(id).data[field], value);
assert.equal(ui.drafts[key], '');
assert.equal(calls.length, 1);
assert.equal(calls[0].sources.find(source => source.part === 'highlight').highlightHandle, thread(id).mark.id);
assert.equal(calls[0].messages.at(-1).content, 'Question');
const index = state().historyIndex;
const next = ensureSideDraft(id);
assert.ok(next && isSideDraft(find(next)));
assert.equal(ensureSideDraft(id), next);
assert.equal(state().historyIndex, index);
state().undo();
assert.equal(isSideDraft(find(id)), true);
assert.equal(undoState(state()).canRedo, true);
state().redo();
assert.equal(ensureSideDraft(id), next);
assert.equal(await sendSide(id, 'Next question'), true);
assert.equal(calls[1].sources.some(item => item.nodeId === id && item.part === 'response'), true);
const blank = ensureSideDraft(id);
const child = createSide(next, { text: 'answer', occurrence: 0 });
assert.equal(thread(child).depth, 1);
assert.equal(thread(child).surface, source.id);
assert.equal(thread(child).parent, id);
const saved = normalizeConversationGraph(JSON.parse(JSON.stringify({ nodes: state().nodes, edges: state().edges })));
assert.equal(sideThreads(saved.nodes, saved.edges).length, 2);
assert.equal(saved.nodes[0].data.sideChatWidth, 316);
assert.equal(detachSide(child), child);
assert.equal(state().edges.find(edge => edge.target === child).hidden, false);
assert.equal(thread(child), undefined);
assert.equal(attachSide(child), source.id);
assert.equal(detachSide(id), id);
assert.equal(find(blank), undefined);
assert.equal(thread(child).surface, next);
assert.ok(!find(id).hidden && !find(next).hidden);
assert.equal(attachSide(id), source.id);
assert.equal(thread(child).depth, 1);
const plain = createSide('source');
assert.equal(thread(plain).edge.data.sidePlain, true);
ui.explicitContextOnly = true;
assert.equal(await sendSide(plain, 'No passage'), true);
assert.equal(find(plain).data.webSearch, false);
assert.equal(find(plain).data.recall, false);
ui.explicitContextOnly = false;
assert.equal(calls[2].sources.some(item => item.part === 'highlight'), false);
state().deleteEdges([thread(plain).edge.id]);
assert.equal(find(plain).hidden, false);
state().undo();
assert.ok(thread(plain));
state().deleteNode('source');
assert.ok(!find(id).hidden && !find(next).hidden && !find(plain).hidden);
assert.equal(find('queued').hidden, true);
assert.equal(thread(child).surface, next);
state().undo();
assert.equal(threads().length, 3);
assert.equal(thread(child).surface, source.id);
assert.equal(calls.length, 3);

const update = (id, patch) => store.setState({ nodes: state().nodes.map(node => node.id === id
  ? { ...node, data: { ...node.data, ...patch } } : node) });
update(plain, { isLoading: true, response: 'Pending' });
state().deleteNode('source');
assert.equal(find(plain).hidden, false);
update(plain, { response: 'Still streaming' });
state().undo();
assert.equal(find(plain).hidden, true);
assert.equal(find(plain).data.sideChatMember, true);
assert.equal(find(plain).data.response, 'Still streaming');
assert.ok(thread(plain));
update(plain, { isLoading: false, response: 'An answer.' });

// Only attached side chats disappear from layout. An ordinary hidden card
// keeps its footprint and its membership in a geometric frame.
const detached = { ...source, id: 'follow', position: { x: 40, y: 640 } };
const normalNodes = [find('source'), detached];
const normalEdges = [{ id: 'wire', source: 'source', target: 'follow' }];
const side = { ...find(id), width: 2500, position: { x: -1000, y: -1000 } };
const nodes = [...normalNodes, side], edges = [thread(id).edge, ...normalEdges];
assert.deepEqual(canvasLayoutBounds(nodes), canvasLayoutBounds(normalNodes));
assert.equal(canvasLayoutInputKey(nodes, edges), canvasLayoutInputKey(normalNodes, normalEdges));
assert.deepEqual(placeNewNodes(nodes, edges, ['follow']), [...placeNewNodes(normalNodes, normalEdges, ['follow']), side]);
assert.deepEqual(autoLayout(nodes, edges), [...autoLayout(normalNodes, normalEdges), side]);
const options = { direction: 'vertical', method: 'chains', density: 'standard', route: 'auto' };
const planned = await planCanvasLayout(nodes, edges, options);
assert.ok(!planned.error);
assert.deepEqual(planned.nodes, [...(await planCanvasLayout(normalNodes, normalEdges, options)).nodes, side]);
const frame = { id: 'frame', data: { stepKind: 'frame' }, width: 1600, height: 2600, position: { x: 0, y: 0 } };
assert.deepEqual(frameMembers(frame, state().nodes).map(node => node.id), ['source', 'queued']);
assert.equal(detachSide(id), id);
assert.equal(find(id).data.sideChatMember, undefined);
const extra = { id: 'extra', source: 'source', target: id };
store.setState({ edges: [...state().edges, extra] });
assert.equal(attachSide(id), null);
assert.equal(find(id).hidden, false);
console.log('PASS side chat passages, shared context, settings, drafts, nesting, history, deletion and layout');

// A preview may contain text that the document extractor never saw.
const file = { id: 'page/1', type: 'application/pdf', name: 'pages.pdf', size: 120, numPages: 3,
  content: '', extractedText: 'Extracted document body' };
const doc = { ...source, id: 'doc', data: { ...source.data, question: '', stepKind: 'file',
  response: '', responses: [], responseIndex: -1, attachments: [file] } };
const materialGraph = { nodes: [doc], edges: [] };
store.setState({ ...materialGraph, history: [materialGraph], historyIndex: 0 });
const selection = { text: 'Printed caption', attachmentId: file.id, occurrence: 1,
  previewAnchor: { revision: structureRevision(file), page: 2, fraction: .42, occurrence: 1 } };
const quoted = createSide(doc.id, selection);
assert.ok(quoted);
assert.equal(thread(quoted).mark.page, 2);
assert.equal(thread(quoted).mark.occurrence, 1);
assert.deepEqual(find(doc.id).data.attachments, [file]);
assert.equal(await sendSide(quoted, 'Explain the caption'), true);
const focus = calls.at(-1).messages.find(message => message.canvasSource.part === 'highlight');
assert.ok(focus.content.includes('Printed caption') && focus.content.includes('pages.pdf') && focus.content.includes('"page":2'));
const restored = normalizeConversationGraph(JSON.parse(JSON.stringify({ nodes: state().nodes, edges: state().edges })));
assert.equal(sideThreads(restored.nodes, restored.edges)[0].mark.id, thread(quoted).mark.id);
assert.equal(detachSide(quoted), quoted);
assert.equal(attachSide(quoted), doc.id);
ensureSideDraft(quoted);
const beforeChange = calls.length;
update(doc.id, { attachments: [{ ...file, extractedText: 'Replacement' }] });
assert.equal(thread(quoted).mark, undefined);
assert.equal(await sendSide(quoted, 'Stale selection'), false);
assert.equal(calls.length, beforeChange);
assert.equal(createSide(doc.id, selection), null);
update(doc.id, { attachments: [file] });
assert.equal(thread(quoted).mark.attachmentId, file.id);

// Distinguish repeated text on the original page even if its extracted copy is empty.
const snapshot = { ...doc, id: 'snapshot', data: { ...doc.data, stepKind: 'link', attachments: [],
  linkSnapshotHtml: '<p>Caption</p><p>Caption</p>' } };
store.setState({ nodes: [snapshot], edges: [] });
const caption = occurrence => ({ text: 'Caption', occurrence, htmlAnchor: { fraction: occurrence ? .8 : .2, occurrence } });
const firstCaption = createSide(snapshot.id, caption(0));
const secondCaption = createSide(snapshot.id, caption(1));
assert.ok(firstCaption && secondCaption);
assert.notEqual(thread(firstCaption).mark.id, thread(secondCaption).mark.id);
assert.equal(sameSidePassage(thread(firstCaption).mark, caption(1)), false);
assert.equal(sameSidePassage(thread(secondCaption).mark, caption(1)), true);

for (const stepKind of ['markdown', 'link', 'python', 'cli', 'notebook-cell', 'todo']) {
  const text = 'a = 2 * (b + 1)';
  const item = { ...doc, id: stepKind, data: { ...doc.data, stepKind, question: text, attachments: [] } };
  store.setState({ nodes: [item], edges: [] });
  const branch = createSide(stepKind);
  assert.ok(branch);
  assert.equal(await sendSide(branch, 'Explain this node'), true);
  assert.ok(calls.at(-1).messages.some(message => message.content.includes(text)), stepKind);
}
console.log('PASS material and code context, page quotes, revision checks, persistence and reattachment');

{
  const publicCard = { ...source, data: { ...source.data, nodeNumber: 21, question: 'Official question',
    response: 'Official answer', responses: ['Official answer'] } };
  const hidden = { ...source, id: 'inside', hidden: true, data: { ...source.data, nodeNumber: 22,
    sideChatMember: true, question: 'Private follow-up', response: 'Private reply', responses: ['Private reply'] } };
  const initial = { nodes: [publicCard, hidden], edges: [{ id: 'side', source: publicCard.id, target: hidden.id,
    hidden: true, data: { sideDock: 'root', sidePlain: true } }] };
  store.setState({ ...initial, history: [initial], historyIndex: 0 });
  const numbered = resolveNodeNumberReferences('#21 #22', state().nodes);
  assert.deepEqual(numbered.nodes, [publicCard]);
  assert.deepEqual(numbered.missing, [22]);
  const chat = buildCanvasChat(state().nodes, state().edges, hidden.id, '#21 #22', [], 'en');
  assert.match(JSON.stringify(chat.messages), /Official answer/);
  assert.doesNotMatch(JSON.stringify(chat.messages), /Private/);
  assert.equal(chat.byId.has(hidden.id), false);
  const count = calls.length;
  await state().addQuestion('Attempt', { parentId: hidden.id });
  await state().batchMergeSummarize([hidden.id, publicCard.id]);
  assert.equal(calls.length, count);
  await state().addQuestion('Review #21 and #22', { mentions: [hidden.id] });
  assert.equal(calls.length, count + 1);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /Private/);
  assert.deepEqual(state().edges.filter(e => !e.hidden).map(e => e.source), [publicCard.id]);
}
console.log('PASS hidden side turns stay out of number references, mentions and canvas chat');

{
  const base = { nodes: [source], edges: [] };
  store.setState({ ...base, history: [base], historyIndex: 0 });
  const branch = createSide(source.id);
  const pending = () => queuedSideTurns(thread(branch));
  const count = calls.length;
  const run = { projectId: project.activeId, nodeId: branch, versionKey: 'side-run', runId: 'first' };
  const update = fields => store.setState({ nodes: state().nodes.map(node =>
    node.id === branch ? { ...node, data: { ...node.data, ...fields } } : node) });
  update({ isLoading: true, question: 'First question', livePromptVersion: run.versionKey });
  const queued = ensureSideDraft(branch);
  assert.notEqual(queued, branch);
  assert.ok(enqueueSide(branch, 'Edit the card', undefined, 'original-card'));
  assert.ok(enqueueSide(branch, 'Another question'));
  const second = pending()[1].id;
  const editor = ensureSideDraft(branch);
  assert.equal(setSideQueueMode(branch, queued, 'guide'), false, 'Card edits cannot be reduced to a text instruction');
  assert.equal(setSideQueueMode(branch, second, 'guide'), true);
  assert.equal(reorderSideQueue(branch, [second, second]), false);
  assert.equal(reorderSideQueue(branch, [second, editor]), false);
  assert.ok(reorderSideQueue(branch, [second, queued]));
  assert.equal(pending()[0].data.sideQueued, 'guide');
  assert.deepEqual(pending()[1].data.sideQueued, { cardId: 'original-card' });
  assert.equal(ensureSideDraft(branch), editor);
  assert.ok(reorderSideQueue(branch, [queued, second]));
  assert.ok(setSideQueueMode(branch, second, 'queue'));
  assert.equal(ensureSideDraft(branch), editor);
  assert.equal(await sendSide(branch, 'Skip the queue'), false);
  const failed = { ...run, status: 'failed' };
  update({ isLoading: false, livePromptVersion: undefined, promptLatestRun: failed });
  publishQueueRun(failed);
  await Promise.resolve();
  assert.equal(calls.length, count);
  assert.equal(pending().length, 2);
  const restored = normalizeConversationGraph(JSON.parse(JSON.stringify({ nodes: state().nodes, edges: state().edges })));
  store.setState(restored);
  assert.deepEqual(pending().map(node => node.data.initialDraftText), ['Edit the card', 'Another question']);
  let requested;
  assert.equal(await resumeSideQueue(branch, (...args) => { requested = args; }), false);
  assert.deepEqual(requested, [branch, 'Edit the card', 'original-card']);
  assert.equal(calls.length, count, 'An unavailable card keeps the queue paused after reload');
  assert.ok(removeQueuedSide(branch, queued));
  const head = pending()[0];
  assert.equal(await resumeSideQueue(branch), true);
  assert.equal(calls.at(-1).messages.at(-1).content, 'Another question');
  assert.equal(find(head.id).data.sideQueued, undefined);
  assert.equal(pending().length, 0);
  assert.equal(calls.length, count + 1);
}
console.log('PASS failed runs, reload and a changed card keep queued messages paused until explicit resume');
