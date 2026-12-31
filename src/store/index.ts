import { createStore, type StateCreator } from 'zustand';
import { readingArchive } from '../lib/reading/archive';
import { normalizeMindMapLinks } from '../lib/mind-map-context';
import { showCanvas, type CanvasStore } from './canvas-sessions';
import { browserRenderStore } from '../lib/browser-render-store';
import { persist } from 'zustand/middleware';
import { createIdbObjectStorage } from '../lib/persistence';
import { isViewerMode } from '../lib/viewer';
import type { ThoughtNode } from '../types';
import type { StoreState, PersistedState } from './types';
import { buildContext } from './context-builder';
import { createHistorySlice } from './slices/history';
import { createNodeSlice } from './slices/nodes';
import { createLlmSlice } from './slices/llm';
import { createHighlightSlice } from './slices/highlights';
import { createAttachmentSlice } from './slices/attachments';
import { createReplaySlice } from './slices/replay';
import { createEventSlice } from './slices/events';
import { recoverInterruptedAgentRun, settleAgentActivity } from '../lib/agent-activity';
import { t } from '../i18n';
import { normalizeConversationNode, normalizeConversationEdge } from '../lib/normalize-graph';
import { savedDocxRulerEdges } from '../lib/docx-ruler-data';
import { splitLegacyFileNodes } from '../lib/single-file-nodes';
import { numberCanvasNodes } from '../lib/node-numbers';
import { createNodeMeasurements, editedNodesChanged } from './node-measurements';
import { loadPromptQueues, savePromptQueues } from '../lib/prompt-queue/canvas-data';
import { translateQueueWithOwner } from '../lib/prompt-queue/geometry';
import { canvasNodePositions } from '../lib/canvas-alignment-scene';
import { finishCanvasGeometry } from '../lib/canvas-geometry-session';

export { getCanvasStore } from './canvas-sessions';

// Reset transient UI flags — applied both when persisting and when rehydrating,
// so a refresh mid-stream/mid-edit never restores a node stuck in loading state.
export function stripTransient(nodes: ThoughtNode[]): ThoughtNode[] {
  return nodes.map((node) => {
    const n = normalizeConversationNode(node);
    const data = recoverInterruptedAgentRun(n.data, t('node.stoppedPlaceholder'));
    return {
      ...n,
      selected: false,
      data: {
        ...data,
        isLoading: false,
        isEditing: false,
        isEditingResponse: false,
        questionEditor: undefined,
        responseEditor: undefined,
        restreaming: undefined,
        toolProgress: undefined,
        liveCodexThreadId: undefined,
        liveResponseMedia: undefined,
        liveGeneration: undefined,
        ...(data.livePromptVersion !== undefined && { livePromptVersion: undefined }),
        ...(data.liveHighlightPrompt !== undefined && { liveHighlightPrompt: undefined }),
        pendingApprovals: undefined,
        agentTrace: undefined,
        agentActivity: settleAgentActivity(data.agentActivity, 'interrupted'),
        attachments: (data.attachments || []).map((a) =>
          a.isExtracting ? { ...a, isExtracting: false } : a
        ),
      },
    };
  });
}

// Both slice actions and imperative writes (imports, drops, runtime updates)
// enter through this boundary. Allocate before subscribers or history see them.
function withNodeNumbers(createState: StateCreator<StoreState>): StateCreator<StoreState> {
  return (set, get, api) => {
    const setNumbered: typeof set = (update, replace) => {
      const current = get();
      let patch = typeof update === 'function' ? update(current) : update;
      const incoming = patch.nodes;
      if (incoming && incoming !== current.nodes) {
        if (!patch.queueEntries && Object.keys(current.queueEntries).length) {
          const prior = canvasNodePositions(current.nodes);
          const next = canvasNodePositions(incoming);
          let moved = false;
          const queueEntries = Object.fromEntries(Object.entries(current.queueEntries).map(([id, entry]) => {
            if (entry.dock.anchor.side === 'bottom') return [id, entry];
            const owner = entry.state.document.ownerNodeId;
            const before = prior.get(owner), after = next.get(owner);
            if (!before || !after || before.x === after.x && before.y === after.y) return [id, entry];
            moved = true;
            return [id, { ...entry, dock: { ...entry.dock, rowOrigin: translateQueueWithOwner(entry.dock.rowOrigin, before, after) } }];
          }));
          if (moved) patch = { ...patch, queueEntries };
        }
        const restoring = patch.historyIndex !== undefined && (patch.historyIndex !== current.historyIndex
          || patch.history?.[patch.historyIndex]?.nodes === incoming);
        const numbered = numberCanvasNodes(incoming, current.lastNodeNumber, restoring ? undefined : current.nodes);
        if (numbered.nodes !== incoming || numbered.lastNodeNumber !== current.lastNodeNumber) {
          const history = patch.history?.map(snapshot => snapshot.nodes === incoming ? { ...snapshot, nodes: numbered.nodes } : snapshot);
          patch = { ...patch, ...numbered, ...(history ? { history } : {}) };
        }
      }
      const links = patch.edges ?? current.edges;
      if (links !== current.edges || (links.length && incoming && incoming !== current.nodes && incoming.some((n, i) =>
        n !== current.nodes[i] && (n.data.stepKind !== current.nodes[i]?.data.stepKind || !!n.data.mindMap !== !!current.nodes[i]?.data.mindMap)))) {
        const edges = normalizeMindMapLinks(patch.nodes ?? current.nodes, links);
        if (edges !== links) patch = { ...patch, edges };
      }
      if (replace) set(patch as StoreState, true);
      else set(patch);
    };
    api.setState = setNumbered;
    return createState(setNumbered, get, api);
  };
}

const createCanvas: StateCreator<StoreState, [], [['zustand/persist', PersistedState]]> = (setLive, get, api) => persist(withNodeNumbers((...a) => ({
  ...createHistorySlice(...a),
  ...createNodeSlice(...a),
  ...createLlmSlice(...a),
  ...createHighlightSlice(...a),
  ...createAttachmentSlice(...a),
  ...createReplaySlice(...a),
  ...createEventSlice(...a),
  ...createNodeMeasurements(setLive),
  readingRecords: {},
  queueEntries: {},
  queueResources: {},
})), {
  // Placeholder name — bootProjects() (src/store/projects.ts) points this at
  // the active project's key via persist.setOptions() before rehydrating.
  name: 'thoughtdag',
  version: 1,
  skipHydration: true,
  // Viewer mode is a guest session: nothing it does may touch local storage —
  // decided HERE at store creation so no early set() can race a later swap.
  storage: isViewerMode
    ? { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    : createIdbObjectStorage<PersistedState>(),
  // Persist only the graph. Undo history (full-graph snapshots ×50) and
  // selection are session-scoped and would bloat the stored payload.
  partialize: (state): PersistedState => ({
    nodes: stripTransient(state.nodes),
    lastNodeNumber: state.lastNodeNumber,
    edges: savedDocxRulerEdges(state.nodes, state.edges).map(normalizeConversationEdge).map((e) => (e.selected ? { ...e, selected: false } : e)),
    events: state.events,
    ...(Object.keys(state.readingRecords).length && { readingRecords: state.readingRecords }),
    promptQueues: savePromptQueues(state.queueEntries, state.queueResources),
  }),
  merge: (persisted, current) => {
    const p = (persisted ?? { nodes: [], edges: [] }) as PersistedState;
    const queueData = loadPromptQueues(p.promptQueues);
    const cancelledReservations = new Map(Object.values(queueData.queueEntries).flatMap(entry =>
      Object.values(entry.state.document.attempts).flatMap(attempt => attempt.phase === 'cancelled' && attempt.childNodeId
        ? [[attempt.childNodeId, attempt.attemptId] as const] : [])));
    const removed = new Set((p.nodes ?? []).filter(node => node.data.promptReservation
      && cancelledReservations.get(node.id) === node.data.promptReservation).map(node => node.id));
    const graph = splitLegacyFileNodes({
      nodes: stripTransient((p.nodes ?? []).filter(node => !removed.has(node.id))),
      edges: (p.edges ?? []).filter(edge => !removed.has(edge.source) && !removed.has(edge.target))
        .map(normalizeConversationEdge).map((e) => (e.selected ? { ...e, selected: false } : e)),
    });
    const { nodes, lastNodeNumber } = numberCanvasNodes(graph.nodes, p.lastNodeNumber);
    const edges = normalizeMindMapLinks(nodes, graph.edges);
    return {
      ...current,
      nodes,
      lastNodeNumber,
      edges,
      events: p.events ?? [],
      readingRecords: readingArchive(p).readingRecords ?? {},
      ...queueData,
      // The restored graph becomes the base snapshot of the undo stack.
      history: [{ nodes, edges, queueEntries: queueData.queueEntries }], // shallow baseline — updates never mutate
      historyIndex: 0,
    };
  },
  // Surface rehydration failures — zustand's hydrate() swallows them silently,
  // which would leave the app stuck behind the hydration gate.
  onRehydrateStorage: () => (_state, error) => {
    if (error) console.error('[thoughtdag] rehydration failed:', error);
  },
})(setLive, get, api);

// Each canvas owns its slice closures, undo history and storage key. Only the
// visible store feeds React and the editor's imperative subscriptions.
let current = createStore<StoreState>()(createCanvas);
const subscribers = new Set<Parameters<CanvasStore['subscribe']>[0]>();
function publish(next: StoreState, previous: StoreState) {
  subscribers.forEach(listener => listener(next, previous));
}
let detach = current.subscribe(publish);
const foreground: Omit<CanvasStore, 'persist'> = {
  getState: () => current.getState(),
  getInitialState: () => current.getInitialState(),
  setState: (update, replace) => replace ? current.setState(update as StoreState, true) : current.setState(update),
  subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  },
};
export const useStore = Object.assign(browserRenderStore(foreground), { persist: current.persist });

export async function loadCanvas(name: string) {
  const next = createStore<StoreState>()(createCanvas);
  next.persist.setOptions({ name });
  await next.persist.rehydrate();
  return next.persist.hasHydrated() ? next : null;
}

export function activateCanvas(id: string, next: CanvasStore = current) {
  if (current !== next) finishCanvasGeometry(true);
  showCanvas(id, next);
  if (current === next) return;
  const previous = current.getState();
  detach();
  current = next;
  useStore.persist = current.persist;
  detach = current.subscribe(publish);
  publish(current.getState(), previous);
}

// Staleness watcher: whenever the graph itself changes (any source — edits,
// generation, undo, project switch, rehydration), recompute which answers
// now predate their upstream. Debounced so streaming chunks coalesce.
let staleTimer: ReturnType<typeof setTimeout> | undefined;
useStore.subscribe((s, prev) => {
  if (!editedNodesChanged(s, prev) && s.edges === prev.edges) return;
  clearTimeout(staleTimer);
  staleTimer = setTimeout(() => useStore.getState().recomputeStaleness(), 400);
});

// Debug: expose store for testing (DEV only)
if (import.meta.env.DEV && typeof window !== 'undefined') {
  Object.assign(window, { __store: useStore, __buildContext: buildContext });
  // the bundle compiler rides along for protocol fixture tests
  void import('../lib/context-bundle').then((m) => {
    Object.assign(window, { __compileBundle: m.compileContextBundle, __graphSnapshotHash: m.graphSnapshotHash });
  });
}
