#!/usr/bin/env node
// Run side conversations, adoption, history and context building with a local response recorder.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const stubs = {
  store: 'export let useStore; export const install = store => { useStore = store; };',
  projects: 'export const useProjects = { getState: () => ({activeId: "sandbox"}) };',
  'ui-store': `
    export const toast = () => "";
    const ui = { condenseRun: {}, drafts: {}, questionExecutionDrafts: {},
      setDraft() {}, setQuestionExecutionDraft() {} };
    export const useUiStore = { getState: () => ui };
    export const recallSnapshot = () => ({});`,
  'use-models': `
    export const getCachedModels = () => null, useModels = getCachedModels;
    export const availableExecutionModels = () => [], rememberDraftExecutionModel = () => {};`,
  'agent-runtime': 'export const requestAgentStop = () => {}; export const runtimeOf = () => null;',
  'stale-judge': 'export const shownStaleIds = () => [];',
  'prompt-queues': 'export const pauseOwnerQueues = () => {};',
  'runnable-deletion': 'export const runnableDeletionBlocked = () => false;',
  'disk-storage': 'export const appSettings = {getItem: () => null}, diskStorageNamespace = () => "", supportsVaultBinaryIO = () => false;',
  i18n: 'export const t = k => k, fmt = k => k, useI18n = {getState: () => ({lang:"zh"})};',
  api: 'export const llmCallStream = () => { throw Error("Unexpected network request"); };',
  'runtime-providers': 'export const contextLengthFor = () => undefined;',
  streaming: `
    export const calls = [];
    export async function runNodeGeneration(set, get, id, request) {
      calls.push(request.messages.map(m => m.content));
      const response = 'Private answer ' + calls.length;
      set({ nodes: get().nodes.map(n => n.id !== id ? n : { ...n,
        data: { ...n.data, response, responses: [response], responseIndex: 0, isLoading: false } }) });
      get().settleNode(id);
    }`,
};
const bundle = await build({
  stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
    export * from './lib/side-chat';
    export * from './lib/side-discussion';
    export { sideDistillInput } from './lib/side-chat-distill';
    export { buildQuestionDraft } from './lib/question-draft';
    export { normalizeConversationGraph } from './lib/normalize-graph';
    export { buildIncomingContext } from './store/context-builder';
    export { calls } from './store/streaming';
    import { createStore } from 'zustand/vanilla';
    import { createNodeSlice } from './store/slices/nodes';
    import { createLlmSlice } from './store/slices/llm';
    import { createHistorySlice } from './store/slices/history';
    import { install } from './store';
    export const store = createStore((...args) => ({ ...createNodeSlice(...args), ...createHistorySlice(...args),
      ...createLlmSlice(...args), logEvent: () => {} }));
    install(store);` },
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
const { store, calls, createSide, ensureSideDraft, sendSide, detachSide, sideThreads, sideDistillInput,
  discussionSource, discussionVersions, saveSideDiscussion, buildQuestionDraft,
  buildIncomingContext, normalizeConversationGraph } = await import('data:text/javascript;base64,' +
    Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const state = store.getState;
const find = id => state().nodes.find(n => n.id === id);
const visible = () => state().nodes.filter(n => !n.hidden).map(n => n.id);
const thread = id => sideThreads(state().nodes, state().edges).find(t => t.id === id);
const input = id => sideDistillInput(thread(id), discussionSource(thread(id), state().nodes));
const versions = id => discussionVersions(thread(id), input(id));
function downstream(parentId) {
  const { node, edge } = buildQuestionDraft(state(), { parentId }, 'follow-up');
  return buildIncomingContext(node.id, [...state().nodes, node], [...state().edges, edge])
    .messages.map(message => message.content);
}
const source = { id: 'source', type: 'thought', position: { x: 100, y: 20 }, width: 672, data: {
  question: 'Original question', response: 'Only the excerpt. Secret remainder.', responseIndex: 0,
  responses: ['Only the excerpt. Secret remainder.'], attachments: [], highlights: [], highlightMode: 'off', isLoading: false,
} };
const graph = { nodes: [source], edges: [] };
store.setState({ ...graph, history: [graph] });
const original = downstream(source.id);
const branch = createSide(source.id, { text: 'Only the excerpt', occurrence: 0 });
assert.ok(branch);
assert.equal(await sendSide(branch, 'First private question'), true);
const second = ensureSideDraft(branch);
assert.equal(await sendSide(branch, 'Small detail?'), true);
const prior = input(branch);
assert.deepEqual(prior.origin, { id: 'S1', question: source.data.question, quote: 'Only the excerpt' });
const updated = { question: 'Do not replace this question', answer: 'Revised without the old selection.', scope: {}, reviseCurrent: true };
assert.equal(saveSideDiscussion(branch, updated), source.id);
assert.deepEqual(visible(), [source.id]);
assert.equal(find(source.id).data.question, source.data.question);
assert.deepEqual(find(source.id).data.responses, [source.data.response, updated.answer]);
assert.deepEqual(downstream(source.id), [source.data.question, updated.answer]);
assert.equal(thread(branch).owner, source.id);
assert.ok(downstream(second).some(line => line.includes('Only the excerpt')));
state().undo();
assert.deepEqual(downstream(source.id), original);
const before = state().historyIndex;
const focus = { focus: 'Main topic', focusNodeId: second, reviewedTurns: versions(branch) };
assert.deepEqual(focus.reviewedTurns.map(item => item.id), [branch, second]);
const pair = { question: 'Standalone question?', answer: 'Public answer.', model: 'chat', scope: focus };

// Incomplete submissions must leave the graph, the original side thread and history intact.
assert.equal(saveSideDiscussion(branch), null);
assert.equal(saveSideDiscussion(branch, { ...pair, question: ' ' }), null);
assert.equal(saveSideDiscussion(branch, { ...pair, answer: '' }), null);
assert.equal(saveSideDiscussion(branch, { question: pair.question }), null);
assert.deepEqual(visible(), [source.id]);
assert.equal(thread(branch).owner, source.id);
assert.equal(state().historyIndex, before);

const card = saveSideDiscussion(branch, pair);
assert.ok(card);
assert.equal(state().historyIndex, before + 1);
assert.deepEqual(visible(), [source.id, card]);
assert.equal(find(card).width, source.width, 'A resized source passes its working width to the new question');
assert.deepEqual(find(card).data.sideDiscussion, focus);
assert.equal(thread(branch).owner, card);
assert.equal(thread(branch).edge.data.sideDiscussionRoot, true);
assert.equal(discussionSource(thread(branch), state().nodes).id, source.id);
assert.equal(state().edges.find(e => e.target === card).data.isAssociation, true);
assert.ok(find(branch).hidden && find(second).hidden);
assert.deepEqual(input(branch), prior);
assert.deepEqual(downstream(card), [pair.question, pair.answer]);
assert.deepEqual(downstream(source.id), original);
assert.equal(detachSide(branch), null);
assert.equal(saveSideDiscussion(branch), null);
assert.equal(state().historyIndex, before + 1);
state().undo();
assert.deepEqual(visible(), [source.id]);
assert.equal(thread(branch).owner, source.id);
assert.equal(thread(branch).mark.text, prior.origin.quote);
state().redo();
assert.equal(thread(branch).owner, card);
assert.deepEqual(downstream(card), [pair.question, pair.answer]);

// Copy only the public pair; the private thread has one owner.
state().duplicateNode(card);
const cloneId = state().selectedNodeId;
assert.equal(find(cloneId).data.sideDiscussion, undefined);
assert.deepEqual(downstream(cloneId), [pair.question, pair.answer]);
assert.deepEqual(sideThreads(state().nodes, state().edges).map(t => t.owner), [card]);
assert.equal(visible().length, 3);
state().undo();
state().deleteNode(card);
assert.equal(thread(branch).owner, source.id);
assert.equal(thread(branch).mark.text, prior.origin.quote);
assert.deepEqual(visible(), [source.id]);
state().undo();
assert.equal(thread(branch).owner, card);
assert.deepEqual(downstream(card), [pair.question, pair.answer]);

// Later side turns include the original passage and prior private turns, without reading back the adopted answer.
assert.ok(ensureSideDraft(branch));
assert.equal(await sendSide(branch, 'Last private question'), true);
assert.deepEqual(calls.at(-1), ['[Discussion source]\nOriginal question\nOnly the excerpt',
  'First private question', 'Private answer 1', 'Small detail?', 'Private answer 2', 'Last private question']);
assert.deepEqual(versions(branch).slice(0, 2), focus.reviewedTurns);
assert.notDeepEqual(versions(branch), focus.reviewedTurns);
assert.deepEqual(downstream(card), [pair.question, pair.answer]);
assert.deepEqual(downstream(source.id), original);
const revision = { question: 'Revised question?', answer: 'New public answer.', scope: { reviewedTurns: versions(branch) } };
const edgeCount = state().edges.length;
assert.equal(saveSideDiscussion(branch, revision), card);
assert.equal(state().edges.length, edgeCount);
assert.deepEqual(visible(), [source.id, card]);
assert.deepEqual(find(card).data.questions, [pair.question, revision.question]);
assert.deepEqual(find(card).data.responses, [pair.answer, revision.answer]);
assert.deepEqual(find(card).data.generatedBy, [pair.model, undefined]);
assert.equal(find(card).data.responseIndex, 1);
assert.deepEqual(downstream(card), [revision.question, revision.answer]);
state().undo();
assert.deepEqual(downstream(card), [pair.question, pair.answer]);
state().redo();
assert.deepEqual(downstream(card), [revision.question, revision.answer]);
const loaded = normalizeConversationGraph(JSON.parse(JSON.stringify({ nodes: state().nodes, edges: state().edges })));
assert.equal(sideThreads(loaded.nodes, loaded.edges).find(t => t.id === branch).owner, card);
assert.deepEqual(loaded.nodes.find(n => n.id === card).data.sideDiscussion.reviewedTurns, versions(branch));

// A discussion without a text selection retains its original source answer.
const whole = createSide(source.id);
assert.equal(await sendSide(whole, 'Another private question'), true);
const previous = state().historyIndex;
const direct = saveSideDiscussion(whole, { ...pair, scope: { reviewedTurns: versions(whole) } });
assert.equal(state().historyIndex, previous + 1);
assert.deepEqual(visible(), [source.id, card, direct]);
assert.equal(thread(whole).owner, direct);
assert.equal(input(whole).origin.quote, source.data.response);
assert.deepEqual(downstream(direct), [pair.question, pair.answer]);
assert.deepEqual(downstream(card), [revision.question, revision.answer]);
assert.deepEqual(downstream(source.id), original);
state().undo();
assert.equal(find(direct), undefined);
assert.equal(thread(whole).owner, source.id);
state().redo();
assert.equal(thread(whole).owner, direct);
assert.deepEqual(downstream(direct), [pair.question, pair.answer]);
assert.equal(calls.length, 4);

// Later edits on the source must not alter either frozen passage.
state().editResponse(source.id, 'Source has since changed.');
assert.deepEqual(input(branch).origin, prior.origin);
assert.equal(input(whole).origin.quote, source.data.response);
assert.deepEqual(downstream(direct), [pair.question, pair.answer]);
assert.deepEqual(downstream(card), [revision.question, revision.answer]);
console.log('Side discussion graph, context and history checks passed.');
