import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import type { ThoughtNode, ThoughtEdge } from '../../types';
import type { StoreState } from '../../store/types';
import type { CanvasStore } from '../../store/canvas-sessions';
import { useProjects } from '../../store/projects';
import { sameGraph } from '../../store/slices/history';
import { useI18n } from '../../i18n';
import type { ContextMessage } from '../api';
import { condenseGuard } from '../condense-guard';
import { useCanvasGeometry } from '../canvas-geometry-session';
import { canvasLayoutInputKey } from '../canvas-layout';
import { isFrameNode } from '../frames';
import { nodeDraftKey } from '../node-draft-key';
import { useRunnableTasks, runnableTaskKey } from '../runnable-node';
import { confirmDeletion, confirmDialog, useUiStore } from '../ui-store';
import type { CanvasRun } from './canvas-workflow';

type Binding = {
  canvasId: string;
  nodeId: string;
  surfaceId: string;
  signal?: AbortSignal;
  currentCanvas: () => { store: CanvasStore; state: StoreState; owner: ThoughtNode };
  visible: (node: ThoughtNode) => boolean;
  ownText: (node: ThoughtNode) => boolean;
  ownDraft: (node: ThoughtNode) => boolean;
  created: (node: ThoughtNode) => void;
  grantedGeometry: Set<string>;
  grantedEdits: Set<string>;
  messages: readonly ContextMessage[];
};
export type Action = keyof typeof actions;
export type Ref = number | string;
type Commit = (state: StoreState) => object | void | Promise<object | void>;
type PlanOptions = {
  review?: string;
  deletion?: boolean;
  geometry?: boolean;
  check?: () => boolean;
  allowBusy?: boolean;
  allowOwner?: boolean;
  wholeGraph?: boolean;
};
type Plan = { expires: number; apply: () => Promise<object> };
export function ui(zh: string, en: string) { return useI18n.getState().lang === 'zh' ? zh : en; }
export function page<T>(list: T[], offset = 0) {
  return { rows: list.slice(offset, offset + 20), nextOffset: offset + 20 < list.length ? offset + 20 : undefined };
}
export function requireValue<T>(value: T | undefined | null, what: string): T {
  if (value == null) throw new Error('Missing or unavailable ' + what + '.');
  return value;
}
export function fail(message: string): never { throw new Error(message); }
function stale(): never { return fail('Stale preview. Check the current state and preview again.'); }

function blocked(canvasId: string, node: ThoughtNode) {
  const uiState = useUiStore.getState();
  const key = nodeDraftKey('question-edit', canvasId, node.id);
  if (node.data.isEditing || node.data.isEditingResponse || uiState.questionExecutionDrafts[key]
    || node.data.attachments?.some(file => uiState.drafts[nodeDraftKey('extraction',canvasId,node.id,file.id)] !== undefined)
    || [key, nodeDraftKey('response-edit', canvasId, node.id), nodeDraftKey('node-metadata-title', canvasId, node.id),
      nodeDraftKey('markdown', canvasId, node.id), 'runnable:' + canvasId + ':' + node.id]
      .some(field => uiState.drafts[field] !== undefined)) return 'editing';
  if (node.data.isLoading || node.data.attachments?.some(a => a.isExtracting)
    || useRunnableTasks.getState().active.has(runnableTaskKey(canvasId, node.id))) return 'running';
}

export type Context = ReturnType<typeof context>;
function context(binding: Binding, checkCurrent: () => StoreState, plans: Map<string, Plan>,
  frames: Map<string, string>, text: Set<string>, permissions: Set<string>, library: Map<string, string>, name: Action,
  runs: Map<string, CanvasRun>) {
  const { canvasId, nodeId, visible, signal, grantedGeometry } = binding;
  const state = checkCurrent();
  const { nodes, edges } = state;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const numbers = new Map(nodes.filter(n => !!n.data.nodeNumber).map(n => [n.data.nodeNumber!, n]));
  const selected = new Set(state.selectedNodeIds);
  if (state.selectedNodeId) selected.add(state.selectedNodeId);
  const canRead = (node: ThoughtNode) => visible(node) && (text.has(node.id) || binding.ownText(node));
  function ref(node: ThoughtNode): Ref {
    if (!isFrameNode(node)) return requireValue(node.data.nodeNumber, 'node number');
    if (!frames.has(node.id)) frames.set(node.id, 'f' + (frames.size + 1));
    return frames.get(node.id)!;
  }
  function resolve(target: Ref) {
    const node = typeof target === 'number' ? numbers.get(target)
      : byId.get([...frames].find(([, key]) => key === target)?.[0] ?? '');
    if (!node || !visible(node)) fail('Object unavailable. Use canvas_access for the requested scope.');
    return node;
  }
  function many(refs: Ref[]) {
    if (new Set(refs).size !== refs.length) fail('Duplicate targets.');
    return refs.map(resolve);
  }
  function read(target: Ref) {
    const node = resolve(target);
    if (!canRead(node)) fail('Saved text unavailable. Request canvas_access with text scope.');
    return node;
  }
  function grant(node: ThoughtNode, readable = false) {
    grantedGeometry.add(node.id);
    if (readable) text.add(node.id);
    return ref(node);
  }
  function commit(patch: { nodes?: ThoughtNode[]; edges?: ThoughtEdge[] }) {
    const store = binding.currentCanvas().store;
    store.getState().pushHistory();
    store.setState(patch);
    store.getState().pushHistory();
  }
  function lock() {
    const gesture = useCanvasGeometry.getState().session;
    if (condenseGuard() || (gesture && (!gesture.canvasId || gesture.canvasId === canvasId))) fail('Canvas edits are locked.');
  }
  async function approve(message: string, deletion = false, expires = Date.now() + 120000) {
    checkCurrent();
    if (useUiStore.getState().confirmRequest) fail('Another confirmation is in progress.');
    const title = ui('助手请求确认', 'Review assistant request');
    const project = useProjects.getState().projects.find(project => project.id === canvasId);
    const details = { title, message: [project?.name, message].filter(Boolean).join('\n\n') };
    const result = deletion ? confirmDeletion(details) : confirmDialog({ ...details, initialFocus: 'cancel' });
    const request = useUiStore.getState().confirmRequest;
    const close = () => {
      if (request && useUiStore.getState().confirmRequest === request) useUiStore.getState().resolveConfirm(false);
    };
    const stop = useProjects.subscribe(p => { if (p.switching || p.activeId !== canvasId) close(); });
    const timeout = window.setTimeout(close, Math.max(0, expires - Date.now()));
    signal?.addEventListener('abort', close, { once: true });
    try {
      if (!await result) fail('Cancelled or timed out. No approval. Do not retry.');
      checkCurrent();
      if (Date.now() >= expires) stale();
    } finally {
      window.clearTimeout(timeout);
      stop();
      signal?.removeEventListener('abort', close);
    }
  }

  function plan(targets: ThoughtNode[], preview: object, run: Commit, options: PlanOptions = {}) {
    const expires = Date.now() + 120000;
    const layoutKey = options.geometry ? canvasLayoutInputKey(nodes, edges) : undefined;
    const verify = () => {
      const live = checkCurrent();
      lock();
      if (Date.now() >= expires) stale();
      if (live.historyIndex !== state.historyIndex || (name === 'canvas_history' && live.history !== state.history))
        fail('Stale preview: undo history changed.');
      // An unrelated file may be hydrated or indexed in the background.
      // Only whole-graph operations depend on every node's current content.
      const whole = options.wholeGraph || ['canvas_history', 'canvas_export', 'canvas_edges', 'canvas_generate', 'canvas_dispatch',
        'canvas_combine'].includes(name);
      if (whole && !sameGraph(state, live)) fail('Stale preview: graph changed.');
      if (layoutKey !== undefined && layoutKey !== canvasLayoutInputKey(live.nodes, live.edges))
        fail('Stale preview: canvas dimensions changed.');
      if (options.check && !options.check()) fail('Stale preview: action preconditions changed.');
      const current = new Map(live.nodes.map(n => [n.id, n]));
      for (const target of targets) {
        const node = current.get(target.id);
        if (!node || !visible(node) || node.data.nodeNumber !== target.data.nodeNumber) stale();
        if (!options.allowOwner && node.id === nodeId) fail('Cannot modify the running owner.');
        const reason = blocked(canvasId, node);
        if (reason && !(options.allowBusy && reason === 'running')) fail('Target is ' + reason + '.');
        if (!options.geometry && node.id !== nodeId && node.data !== target.data && !options.allowBusy) fail('Stale preview: target revision changed.');
      }
      return live;
    };
    verify();
    const planId = crypto.randomUUID();
    for (const [id, p] of plans) if (p.expires <= Date.now()) plans.delete(id);
    if (plans.size >= 5) plans.delete(plans.keys().next().value!);
    const refs = targets.map(ref);
    plans.set(planId, { expires, apply: async () => {
      verify();
      if (options.review) {
        const labels = refs.map((id, i) => typeof id === 'number' ? '#' + id : id + ' ' + targets[i].data.question);
        await approve([options.review, labels.join(', ')].filter(Boolean).join('\n\n'), options.deletion, expires);
      }
      const live = verify();
      const result = await run(live);
      return { action: name, applied: true, ...result };
    } });
    return { planId, action: name, expiresInSeconds: 120, humanReview: !!options.review,
      count: refs.length, targets: refs.slice(0, 20), ...preview };
  }
  return { ...binding, state, nodes, edges, byId, selected, canRead, text, permissions, library, runs,
    resolve, many, ref, read, grant, approve, plan, commit, checkCurrent,
    blocker: (node: ThoughtNode) => blocked(canvasId, node) };
}

export function canvasOperations(binding: Binding) {
  const plans = new Map<string, Plan>();
  const runs = new Map<string, CanvasRun>();
  const text = new Set<string>(), permissions = new Set<string>();
  const frames = new Map<string, string>(), library = new Map<string, string>();
  const clear = () => {
    const active = [...runs.values()];
    runs.clear();
    plans.clear(); text.clear(); permissions.clear(); binding.grantedGeometry.clear(); binding.grantedEdits.clear();
    library.clear(); frames.clear();
    for (const run of active) run.close();
  };
  if (binding.signal && !binding.signal.aborted) {
    const stop = useProjects.subscribe(p => { if (p.switching || p.activeId !== binding.canvasId) clear(); });
    binding.signal.addEventListener('abort', () => { stop(); clear(); }, { once: true });
  }
  return async (action: string, input: unknown, assertCurrent?: () => void): Promise<object> => {
    const check = () => {
      assertCurrent?.();
      const project = useProjects.getState();
      if (project.switching || project.activeId !== binding.canvasId || useUiStore.getState().explicitContextOnly) {
        clear();
        return fail('This action requires the original foreground canvas and canvas tools.');
      }
      return binding.currentCanvas().state;
    };
    check();
    if (!Object.hasOwn(actions, action)) fail('Unknown canvas action.');
    const name = action as Action;
    if (name === 'canvas_apply') {
      const { planId } = actions[name].schema.parse(input);
      const plan = plans.get(planId);
      plans.delete(planId);
      if (!plan || plan.expires <= Date.now()) stale();
      return plan.apply();
    }
    const group = actions[name].group;
    const handler = group === 'workspace' || group === 'files' ? (await import('./canvas-workspace')).workspaceAction
      : group === 'run' ? (await import('./canvas-run')).runAction
      : group === 'review' || group === 'write' ? (await import('./canvas-edit')).editAction
      : name === 'canvas_edges' || name === 'canvas_build' || group === 'layout' && !['canvas_view','canvas_nearby','canvas_frames'].includes(name)
        ? (await import('./canvas-structure')).structureAction
        : (await import('./canvas-query')).queryAction;
    return handler(name, input, context(binding, check, plans, frames, text, permissions, library, name, runs));
  };
}
