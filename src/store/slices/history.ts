import type { StateCreator } from 'zustand';
import { HISTORY_LIMIT } from '../../lib/constants';
import type { StoreState, HistorySlice, Snapshot } from '../types';
import type { ThoughtData, ThoughtEdge, ThoughtNode } from '../../types';
import { DERIVED, SETTINGS, TRANSIENT, same, sameAttachment, sameById, sameContent } from '../node-content';
import { condenseGuard } from '../../lib/condense-guard';
import { toast } from '../../lib/ui-store';
import { t } from '../../i18n';
import { intendedContentHeight, pixelDimension } from '../../lib/node-content-height';
import { finishCanvasGeometry } from '../../lib/canvas-geometry-session';
import { canvasIdFor } from '../canvas-sessions';
import { canvasNodePositions } from '../../lib/canvas-alignment-scene';

// Undo snapshots are SHALLOW references, not deep copies. Every store
// update is immutable (map + spread; React Flow's applyNodeChanges too),
// so a snapshot's arrays and objects are never mutated after the fact —
// structural sharing makes snapshots O(1) instead of a full serialize of
// every attachment. With PDF-heavy canvases (base64 content + page
// images on nodes) the deep copy was 100-400ms per interaction and up
// to 50× the store size in memory; shallow is microseconds and ~1×.
// INVARIANT this relies on: never mutate a node/edge object that has
// entered the store — always map to fresh objects.
//
// What a step is. Undo then redo returns the canvas to exactly where it
// was, and each undo takes back one thing the person did. So the history
// compares what the person made (text, wiring, arrangement) and nothing
// else: the snapshot at the cursor is checked against the live canvas
// before every move, and a change no call site recorded (a drag, an edit
// committed after its snapshot) becomes its own step instead of riding
// along with the one before it. What the app writes while it works is not
// a step: transient fields always come from the live canvas, derived ones
// follow the content they were written from.

const NODE_VIEW = new Set<string>(['selected', 'dragging', 'measured', 'resizing', 'data']);
/** What identifies an answer version while it is still streaming. */
const VERSION: (keyof ThoughtData)[] = ['question', 'questions', 'responses', 'responseIndex', 'stepKind'];
const sameVersion = (a: ThoughtData, b: ThoughtData) => VERSION.every((k) => same(a[k], b[k]));

function sameReadingSettings(a: ThoughtData, b: ThoughtData): boolean {
  return a.isCollapsed === b.isCollapsed && a.questionHeightRatio === b.questionHeightRatio
    && a.sideChatWidth === b.sideChatWidth && a.sideChatMember === b.sideChatMember
    && a.detailLevel === b.detailLevel && a.fitContentHeight === b.fitContentHeight
    && a.overviewResizeHeight === b.overviewResizeHeight && a.lockAspectRatio === b.lockAspectRatio
    && a.keepOverviewHeight === b.keepOverviewHeight && same(a.contentHeightIntent, b.contentHeightIntent)
    && same(a.heightBeforeFit, b.heightBeforeFit) && same(a.rulerOptions, b.rulerOptions);
}

function restoreReadingSettings(live: ThoughtData, target: ThoughtData): ThoughtData {
  if (sameReadingSettings(live, target)) return live;
  return { ...live, isCollapsed: target.isCollapsed, questionHeightRatio: target.questionHeightRatio, detailLevel: target.detailLevel,
    fitContentHeight: target.fitContentHeight, heightBeforeFit: target.heightBeforeFit, lockAspectRatio: target.lockAspectRatio,
    overviewResizeHeight: target.overviewResizeHeight, keepOverviewHeight: target.keepOverviewHeight,
    contentHeightIntent: target.contentHeightIntent, rulerOptions: target.rulerOptions,
    sideChatWidth: target.sideChatWidth, sideChatMember: target.sideChatMember };
}

function sameNode(a: ThoughtNode, b: ThoughtNode): boolean {
  const ao = a as unknown as Record<string, unknown>;
  const bo = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (!NODE_VIEW.has(k) && !same(ao[k], bo[k])) return false;
  }
  // While text is streaming, compare the answer version and the person's reading settings.
  return a.data.isLoading || b.data.isLoading
    ? sameReadingSettings(a.data, b.data) && sameVersion(a.data, b.data)
    : sameContent(a.data, b.data);
}

function sameEdge(a: ThoughtEdge, b: ThoughtEdge): boolean {
  const ao = a as unknown as Record<string, unknown>;
  const bo = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (k !== 'selected' && !same(ao[k], bo[k])) return false;
  }
  return true;
}

/** Whether two canvases hold the same things the person made. */
export function sameGraph(a: Snapshot, b: Snapshot): boolean {
  if (!sameQueueDrafts(a.queueEntries, b.queueEntries)) return false;
  if (a.nodes === b.nodes && a.edges === b.edges) return true;
  return sameById(a.nodes, b.nodes, sameNode) && sameById(a.edges, b.edges, sameEdge);
}

const QUIET: Partial<ThoughtData> = { isLoading: false, isEditing: false, isEditingResponse: false, questionEditor: undefined, responseEditor: undefined, restreaming: undefined, pendingApprovals: undefined, agentTrace: undefined, agentActivity: undefined, liveCodexThreadId: undefined, liveResponseMedia: undefined, reasoning: undefined, recallProgress: undefined };

function restoreData(target: ThoughtData, live: ThoughtData | undefined): ThoughtData {
  if (!live) {
    const quiet = { ...target, ...QUIET };
    if (target.attachments?.some((a) => a.isExtracting)) quiet.attachments = target.attachments.map((a) => (a.isExtracting ? { ...a, isExtracting: false } : a));
    return quiet;
  }
  if (sameContent(target, live)) return live;
  const data = { ...target } as Record<string, unknown>;
  const cur = live as unknown as Record<string, unknown>;
  for (const k of [...TRANSIENT, ...SETTINGS]) data[k] = cur[k];
  const sameFile = target.stepKind !== 'file' || target.attachments?.[0]?.id === live.attachments?.[0]?.id;
  if (sameFile && target.question === live.question && target.response === live.response && same(target.responses, live.responses)) {
    for (const k of DERIVED) data[k] = cur[k];
    if (same(target.generatedAts, live.generatedAts) && same(target.codexThreadIds, live.codexThreadIds)) data.codexVisuals = live.codexVisuals;
  }
  const liveAtts = new Map((live.attachments ?? []).map((a) => [a.id, a]));
  data.attachments = (target.attachments ?? []).map((a) => {
    const la = liveAtts.get(a.id);
    if (la && sameAttachment(a, la)) return la;
    return a.isExtracting ? { ...a, isExtracting: false } : a;
  });
  return data as unknown as ThoughtData;
}

/** The canvas a snapshot describes, with the live canvas's working state laid over it. */
function restore(target: Snapshot, live: Snapshot): Snapshot {
  const liveNodes = new Map(live.nodes.map((n) => [n.id, n]));
  const liveEdges = new Map(live.edges.map((e) => [e.id, e]));
  const nodes = target.nodes.map((n) => {
    const cur = liveNodes.get(n.id);
    if (cur === n) return n;
    if (cur?.data.isLoading) {
      const data = restoreReadingSettings(cur.data, n.data);
      // Deleting an owner releases its side turns. Undo can dock a live
      // answer again without replacing its running generation.
      const hidden = cur.data.sideChatMember || n.data.sideChatMember ? n.hidden : cur.hidden;
      // Resizing a top or left edge changes both position and size. Restore
      // the whole gesture while the latest response keeps streaming.
      const style = cur.style?.height === n.style?.height ? cur.style : { ...cur.style, height: n.style?.height };
      if (data === cur.data && hidden === cur.hidden && cur.width === n.width && cur.height === n.height && style === cur.style
        && cur.position.x === n.position.x && cur.position.y === n.position.y) return cur;
      return { ...cur, hidden, width: n.width, height: n.height, position: n.position, style, data };
    }
    const data = restoreData(n.data, cur?.data);
    return { ...n, selected: cur?.selected ?? false, measured: cur?.measured ?? n.measured, data };
  });
  const edges = target.edges.map((e) => {
    const cur = liveEdges.get(e.id);
    if (cur && (cur === e || sameEdge(cur, e))) return cur;
    return { ...e, selected: cur?.selected ?? false };
  });
  const from = Object.keys(live.queueEntries ?? {}).length ? canvasNodePositions(live.nodes) : undefined;
  const to = from && canvasNodePositions(nodes);
  return { nodes, edges, queueEntries: restoreQueueDrafts(target.queueEntries, live.queueEntries, id => {
    const before = from?.get(id), after = to?.get(id);
    return before && after && (before.x !== after.x || before.y !== after.y) ? { before, after } : undefined;
  }) };
}

/** A step may not remove or rewrite a node whose answer is still streaming. */
function touchesStream(target: Snapshot, live: Snapshot): boolean {
  const byId = new Map(target.nodes.map((n) => [n.id, n]));
  return live.nodes.some((n) => {
    if (!n.data.isLoading) return false;
    const was = byId.get(n.id);
    return !was || !sameVersion(was.data, n.data);
  });
}

function canShrinkToContent(node: ThoughtNode | undefined): boolean {
  if (!node) return false;
  const height = Math.max(pixelDimension(node.height) ?? 0, pixelDimension(node.style?.height) ?? 0);
  return height > 0 && height > (intendedContentHeight(node.data) ?? 0);
}

function clampContentHeight(node: ThoughtNode, limit: number): ThoughtNode {
  limit = Math.max(limit, intendedContentHeight(node.data) ?? 0);
  const height = pixelDimension(node.height);
  const styleHeight = pixelDimension(node.style?.height);
  const clampHeight = height !== undefined && height > limit;
  const clampStyle = styleHeight !== undefined && styleHeight > limit;
  if (!clampHeight && !clampStyle) return node;
  return { ...node,
    ...(clampHeight || (height === undefined && clampStyle) ? { height: limit } : {}),
    ...(clampStyle ? { style: { ...node.style, height: limit } } : {}),
  };
}

/** What the undo and redo buttons can do right now. */
export function undoState(s: Pick<StoreState, 'nodes' | 'edges' | 'history' | 'historyIndex'> & Pick<Snapshot, 'queueEntries'>): { canUndo: boolean; canRedo: boolean } {
  const top = s.history[s.historyIndex];
  const dirty = !top || !sameGraph(top, { nodes: s.nodes, edges: s.edges, queueEntries: s.queueEntries });
  return { canUndo: s.historyIndex > 0 || dirty, canRedo: !dirty && s.historyIndex < s.history.length - 1 };
}

export const createHistorySlice: StateCreator<StoreState, [], [], HistorySlice> = (set, get) => ({
  history: [{ nodes: [], edges: [] }],
  historyIndex: 0,

  pushHistory: () => {
    const { nodes, edges, history, historyIndex, queueEntries } = get();
    const live = { nodes, edges, queueEntries };
    const top = history[historyIndex];
    if (top && sameGraph(top, live)) {
      // nothing the person made changed: refresh the snapshot in place (it
      // picks up plaques and ladders written since) and keep the redo path
      if (top.nodes !== nodes || top.edges !== edges || top.queueEntries !== queueEntries) {
        const next = history.slice();
        next[historyIndex] = live;
        set({ history: next });
      }
      return;
    }
    const next = history.slice(0, historyIndex + 1);
    next.push(live);
    if (next.length > HISTORY_LIMIT) next.shift();
    set({ history: next, historyIndex: next.length - 1 });
  },

  settleNode: (nodeId: string, pending = (d: ThoughtData) => d.isLoading) => {
    // what the app fills in is part of the step that asked for it: snapshots
    // taken while it was pending get the finished node, so undoing a later
    // step never brings back a half-written answer or a spinner
    const { nodes, history } = get();
    const done = nodes.find((n) => n.id === nodeId);
    if (done && !pending(done.data)) {
      const inFlight = (n: ThoughtNode) => n.id === nodeId && pending(n.data);
      const next = history.map((s) => (s.nodes.some(inFlight)
        ? { ...s, nodes: s.nodes.map((n) => (inFlight(n) ? { ...n, data: restoreReadingSettings(done.data, n.data) } : n)) }
        : s));
      set({ history: next });
    }
    get().pushHistory();
  },

  normalizeNodeContentHeight: (nodeId, requested) =>
    get().normalizeNodeContentHeights(new Map([[nodeId, requested]])),

  normalizeNodeContentHeights: limits => {
    const state = get();
    const active = state.history[state.historyIndex];
    const snapshot = new Map(active?.nodes.map(node => [node.id, node]));
    const changed = new Map<string, ThoughtNode>();
    const historyChanges = new Map<string, ThoughtNode>();
    for (const live of state.nodes) {
      const requested = limits.get(live.id);
      if (requested === undefined) continue;
      const historical = snapshot.get(live.id);
      // Skip layout reads for natural heights and explicitly retained sizes.
      if (typeof requested === 'function' && !canShrinkToContent(live) && !canShrinkToContent(historical)) continue;
      const limit = typeof requested === 'function' ? requested() : requested;
      if (limit === undefined || !Number.isFinite(limit) || limit <= 0) continue;
      const normalized = clampContentHeight(live, limit);
      if (normalized !== live) changed.set(live.id, normalized);
      // Only the active undo snapshot with matching width and prose can share this limit.
      if (historical && historical.width === live.width && historical.style?.width === live.style?.width) {
        const clamped = historical === live ? normalized : clampContentHeight(historical, limit);
        if (clamped !== historical && sameContent(historical.data, live.data)) historyChanges.set(live.id, clamped);
      }
    }
    // Zustand persist schedules a save even when a set updater returns its input.
    if (!changed.size && !historyChanges.size) return;
    const nodes = changed.size ? state.nodes.map(node => changed.get(node.id) ?? node) : state.nodes;
    let history = state.history;
    if (historyChanges.size) {
      history = history.slice();
      history[state.historyIndex] = { ...active, nodes: active.nodes.map(node => historyChanges.get(node.id) ?? node) };
    }
    set({ nodes, history });
  },

  undo: () => {
    if (condenseGuard()) return;
    const canvasId = canvasIdFor(get);
    if (canvasId) finishCanvasGeometry(false, canvasId);
    const { nodes, edges, history, historyIndex, queueEntries } = get();
    const live = { nodes, edges, queueEntries };
    const top = history[historyIndex];
    // an unrecorded change is the step to take back
    const dirty = !top || !sameGraph(top, live);
    const target = dirty ? top : history[historyIndex - 1];
    if (!target) return;
    if (touchesStream(target, live)) { toast('info', t('toast.undoWhileGenerating')); return; }
    let next = history;
    let index = historyIndex;
    if (dirty) {
      next = history.slice(0, historyIndex + 1);
      next.push(live);
      if (next.length > HISTORY_LIMIT) next.shift();
      index = next.length - 1;
    } else if (top.nodes !== nodes || top.edges !== edges) {
      next = history.slice();
      next[historyIndex] = live;
    }
    const restored = restore(target, live);
    set({ nodes: restored.nodes, edges: restored.edges, queueEntries: restored.queueEntries ?? {}, history: next, historyIndex: index - 1 });
    get().logEvent('undo');
  },

  redo: () => {
    if (condenseGuard()) return;
    const canvasId = canvasIdFor(get);
    if (canvasId) finishCanvasGeometry(false, canvasId);
    const { nodes, edges, history, historyIndex, queueEntries } = get();
    const live = { nodes, edges, queueEntries };
    const top = history[historyIndex];
    // a change made since the undo starts a new path: record it, nothing to redo
    if (!top || !sameGraph(top, live)) { get().pushHistory(); return; }
    if (historyIndex >= history.length - 1) return;
    const target = history[historyIndex + 1];
    if (touchesStream(target, live)) { toast('info', t('toast.undoWhileGenerating')); return; }
    const next = top.nodes !== nodes || top.edges !== edges ? history.map((s, i) => (i === historyIndex ? live : s)) : history;
    const restored = restore(target, live);
    set({ nodes: restored.nodes, edges: restored.edges, queueEntries: restored.queueEntries ?? {}, history: next, historyIndex: historyIndex + 1 });
    get().logEvent('redo');
  },
});
import { restoreQueueDrafts, sameQueueDrafts } from '../../lib/prompt-queue/canvas-data';
