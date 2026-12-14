import type { StateCreator } from 'zustand';
import { visualsAfterResponseEdit } from '../../lib/codex-visuals';
import { insertedAfterResponseEdit } from '../../lib/answer-assets';
import { webReferenceVersions } from '../../lib/web-references';
import type { ThoughtNode, ThoughtEdge } from '../../types';
import { generateId, countTokens } from '../../utils';
import { COLORS, FRAME_COLORS } from '../../lib/constants';
import { healLegacyMarkdownEdges, autoLayout, placeNewNodes, estimateNodeHeight, nodeHeight } from '../../lib/layout';
import { carriesContext, chapterReferenceHandle, getDescendantIds, isStructuralEdge, walkUpAncestors } from '../../lib/graph';
import { referenceBlockContent, upstreamFingerprint, buildContext } from '../context-builder';
import { pruneHighlights, resolvedHighlights } from '../../lib/highlight-match';
import { summariesForVersions } from '../node-content';
import { toast, useUiStore } from '../../lib/ui-store';
import { t, fmt, type MessageKey } from '../../i18n';
import type { StoreState, NodeSlice } from '../types';
import { condenseGuard } from '../../lib/condense-guard';
import { abortNodeRun } from '../running-tasks';
import { codexVersionThreadIds } from '../../lib/codex-thread-link';
import { arrangeNodes } from '../../lib/arrange-selection';
import { reorderNodeLayers } from '../../lib/node-layer';
import { fitFrameNodes, frameContentIds, isFrameNode, nodesRect, selectableFrameContents } from '../../lib/frames';
import { applySelectionGeometry } from '../../lib/node-geometry';
import { recordedNodeWidth } from '../../lib/node-content-height';
import { applyEdgeSettings, applyBatchEdgeSettings } from '../../lib/edge-edit';
import { rulerSourceHandle } from '../../lib/edge-anchors';
import { liveDocxRulerData } from '../../lib/docx-ruler-data';
import { isChapterRulerHandle, resolveRulerHandle, remapOverviewRulerHandle } from '../../lib/overview-ruler';
import { canvasLayoutInputKey, planCanvasLayout } from '../../lib/canvas-layout';
import { canvasSelectionFragment } from '../../lib/canvas-selection';
import { questionHeightRatio } from '../../lib/conversation-split';
import { getCachedModels } from '../../lib/use-models';
import { modelMatchesExecution, nodeExecutionKind, withQuestionExecution } from '../../lib/node-execution';

const copiedAttachmentIds = (data: ThoughtNode['data']) =>
  new Map((data.attachments ?? []).map(attachment => [attachment.id, generateId()]));

const copiedHighlightIds = (data: ThoughtNode['data']) =>
  new Map((data.highlights ?? []).map(highlight => [highlight.id, generateId()]));

function copiedNodeData(data: ThoughtNode['data'], attachmentIds: ReadonlyMap<string, string>,
  highlightIds: ReadonlyMap<string, string>, edgeIds: ReadonlyMap<string, string>, selectionAttachments = attachmentIds): ThoughtNode['data'] {
  const remapAttachment = (id: string) => attachmentIds.get(id) ?? selectionAttachments.get(id) ?? id;
  const copy: ThoughtNode['data'] = {
    ...data,
    liveHighlightPrompt: undefined,
    highlightPrompts: data.highlightPrompts?.map(prompt => !prompt || typeof prompt === 'string' ? prompt :
      Object.fromEntries(Object.entries(prompt).flatMap(([key, text]) => {
        const id = edgeIds.get(key);
        return id ? [[id, text]] : [];
      }))),
    attachments: (data.attachments ?? []).map(attachment => ({
      ...attachment,
      id: attachmentIds.get(attachment.id)!,
      // Keep the immutable payload address, including originals stored under a legacy attachment ID.
      contentVaultId: attachment.contentInVault ? attachment.contentVaultId ?? attachment.id : undefined,
      // A working file is owned by the new node and materialized from the copied revision.
      treePath: undefined,
      officeFileId: undefined,
      officeNodeId: undefined,
      nodeFileRevision: undefined,
      isExtracting: attachment.isExtracting ? false : attachment.isExtracting,
    })),
    excludedAttachmentIds: (data.excludedAttachmentIds ?? []).map(remapAttachment),
    includedAttachmentIds: (data.includedAttachmentIds ?? []).map(remapAttachment),
    digestOf: data.digestOf ? remapAttachment(data.digestOf) : undefined,
    anchor: data.anchor?.attId ? { ...data.anchor, attId: remapAttachment(data.anchor.attId) } : data.anchor,
    highlights: (data.highlights ?? []).map(highlight => ({
      ...highlight,
      id: highlightIds.get(highlight.id)!,
      ...(highlight.attachmentId && { attachmentId: remapAttachment(highlight.attachmentId) }),
    })),
    isEditing: false,
    isEditingResponse: false,
    isLoading: false,
  };
  Reflect.deleteProperty(copy, 'canvasGroupId');
  Reflect.deleteProperty(copy, 'previousCanvasGroupId');
  return copy;
}

function closesStructuralCycle(edge: ThoughtEdge, nodes: ThoughtNode[], edges: ThoughtEdge[]): boolean {
  const structural = edges.filter(isStructuralEdge);
  return walkUpAncestors(edge.source, nodes, structural).ordered.some(n => n.id === edge.target);
}

function asStructuralEdge(edge: ThoughtEdge): ThoughtEdge {
  const data = { ...edge.data };
  delete data.isCrossLink;
  delete data.isAssociation;
  delete data.chapterHandle;
  return {
    ...edge, sourceHandle: chapterReferenceHandle(edge) ? 'continue' : rulerSourceHandle(edge.sourceHandle) ?? 'continue', targetHandle: 'top', animated: false,
    style: { stroke: COLORS.accent, strokeWidth: 2 },
    markerEnd: { type: 'arrowclosed', color: COLORS.accent, width: 18, height: 18 }, data,
  };
}

// A node that goes while it is still generating takes its stream with it:
// the Stop button went with the card, so the only way to end the call is
// here (#49). The stream's own writes to a removed node are no-ops.
const abortGenerations = (get: () => StoreState, ids: Iterable<string>): void => {
  for (const id of ids) abortNodeRun(get, id, true);
};

export const createNodeSlice: StateCreator<StoreState, [], [], NodeSlice> = (set, get, api) => ({
  nodes: [],
  lastNodeNumber: 0,
  edges: [],
  selectedNodeId: null,
  selectedNodeIds: [],

  setNodes: (nodes) => set({ nodes }),
  setEdges: (edges) => set({ edges }),
  setSelectedNodeId: (id) => {
    const ids = id && get().nodes.some(node => node.id === id) ? [id] : [];
    const selected = new Set(ids);
    set((state) => ({
      selectedNodeId: ids.length === 1 ? ids[0] : null,
      selectedNodeIds: ids,
      // Programmatic selection and React Flow outlines share one selection.
      nodes: state.nodes.map((n) => !!n.selected === selected.has(n.id) ? n : { ...n, selected: selected.has(n.id) }),
    }));
  },
  setSelectedNodeIds: (ids) => {
    const requested = new Set(ids);
    const selectedIds = get().nodes.filter(node => requested.has(node.id)).map(node => node.id);
    const selected = new Set(selectedIds);
    set((state) => ({
      selectedNodeIds: selectedIds,
      selectedNodeId: selectedIds.length === 1 ? selectedIds[0] : null,
      nodes: state.nodes.map((n) => !!n.selected === selected.has(n.id) ? n : { ...n, selected: selected.has(n.id) }),
    }));
  },

  setSelectionGeometry: (ids, patch) => {
    if (condenseGuard()) return;
    const patches = Array.isArray(patch) ? patch : [patch];
    const nodes = patches.reduce((current, edit) => applySelectionGeometry(current, ids, edit), get().nodes);
    if (nodes === get().nodes) return;
    get().pushHistory();
    set({ nodes });
    get().pushHistory();
  },

  setQuestionHeightRatio: (nodeId, ratio) => {
    const node = get().nodes.find(n => n.id === nodeId);
    const next = questionHeightRatio(ratio);
    if (!node || questionHeightRatio(node.data.questionHeightRatio) === next) return;
    get().pushHistory();
    set(state => ({ nodes: state.nodes.map(n => n.id === nodeId
      ? { ...n, data: { ...n.data, questionHeightRatio: next } } : n) }));
    get().pushHistory();
  },

  deleteNode: (nodeId: string) => {
    if (condenseGuard()) return;
    get().logEvent('delete', nodeId, { n: 1 });
    get().pushHistory();
    const { edges } = get();
    const descendants = getDescendantIds(nodeId, edges);
    const removeIds = new Set([nodeId, ...descendants]);
    abortGenerations(get, removeIds);
    set((state) => ({
      nodes: state.nodes.filter((n) => !removeIds.has(n.id)),
      edges: state.edges.filter((e) => !removeIds.has(e.source) && !removeIds.has(e.target)),
    }));
    get().pushHistory();
  },

  deleteEdges: (edgeIds: string[]) => {
    if (condenseGuard()) return;
    get().logEvent('disconnect', edgeIds[0], { n: edgeIds.length });
    const remove = new Set(edgeIds);
    if (!get().edges.some((e) => remove.has(e.id))) return;
    get().pushHistory();
    set((state) => ({ edges: state.edges.filter((e) => !remove.has(e.id)) }));
    get().pushHistory();
  },

  editResponse: (nodeId: string, response: string) => {
    if (condenseGuard()) return;
    get().logEvent('edit-response', nodeId, { chars: response.length });
    get().pushHistory();
    const tokenCount = countTokens(get().nodes.find((n) => n.id === nodeId)?.data.question + response || response);
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              data: {
                ...n.data,
                response,
                responses: n.data.responses.map((r, i) => (i === n.data.responseIndex ? response : r)),
                codexVisuals: visualsAfterResponseEdit(n.data, response),
                insertedAnswers: insertedAfterResponseEdit(n.data, response),
                // a hand-edited answer invalidates its auto summary
                ...summariesForVersions(n.data, n.data.responses.map((_, i) => i === n.data.responseIndex ? undefined : i)),
                // timeline: the human revised this version (generation stamp stays)
                editedAts: n.data.responses.map((_, i) => (i === n.data.responseIndex ? new Date().toISOString() : n.data.editedAts?.[i])),
                highlights: pruneHighlights(n.data.highlights, response),
                isEditingResponse: false,
                tokenCount,
              },
            }
          : n
      ),
    }));
    get().pushHistory();
  },

  toggleCollapse: (nodeId: string) => {
    const node = get().nodes.find((n) => n.id === nodeId);
    if (!node) return;
    // folding moves everything below it: one step of its own
    get().pushHistory();

    // Current height is measured; the post-toggle height must be estimated
    const oldHeight = nodeHeight(node);
    const newHeight = node.data.isCollapsed && node.height != null
      ? node.height
      : estimateNodeHeight({ ...node, data: { ...node.data, isCollapsed: !node.data.isCollapsed } });
    const delta = newHeight - oldHeight;

    // Find all descendants of this node
    const descendants = getDescendantIds(nodeId, get().edges);
    const descSet = new Set(descendants);

    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id === nodeId) {
          return { ...n, data: { ...n.data, isCollapsed: !n.data.isCollapsed } };
        }
        // Shift descendants vertically by delta
        if (descSet.has(n.id)) {
          return { ...n, position: { ...n.position, y: n.position.y + delta } };
        }
        return n;
      }),
    }));
    get().pushHistory();
  },

  setEditing: (nodeId: string, editing: boolean, surface = 'canvas') => {
    if (editing && condenseGuard()) return;
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, isEditing: editing, questionEditor: editing ? surface : undefined,
          questionBubbleVersion: editing ? undefined : n.data.questionBubbleVersion } } : n
      ),
    }));
  },

  setEditingResponse: (nodeId: string, editing: boolean, surface = 'canvas') => {
    if (editing && condenseGuard()) return;
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, isEditingResponse: editing, responseEditor: editing ? surface : undefined } } : n
      ),
    }));
  },

  duplicateNode: (nodeId: string) => {
    const node = get().nodes.find((n) => n.id === nodeId);
    if (!node || condenseGuard()) return;
    get().pushHistory();
    const id = generateId();
    const parentEdge = get().edges.find((e) => e.target === nodeId && carriesContext(e));
    const newEdge = parentEdge ? { ...parentEdge, id: `edge-${parentEdge.source}-${id}`, target: id } : null;
    const edgeIds = new Map<string, string>();
    if (parentEdge && newEdge) edgeIds.set(parentEdge.id, newEdge.id);
    const newNode: ThoughtNode = {
      id,
      type: 'thought',
      width: recordedNodeWidth(node),
      position: { x: 0, y: 0 },
      dragHandle: '.drag-handle',
      data: {
        ...copiedNodeData(node.data, copiedAttachmentIds(node.data), copiedHighlightIds(node.data), edgeIds),
        isCollapsed: true,
      },
    };
    const newEdges = newEdge ? [...get().edges, newEdge] : get().edges;
    const newNodes = placeNewNodes([...get().nodes, newNode], newEdges, [id]);
    set({ nodes: newNodes, edges: newEdges, selectedNodeId: id });
    get().pushHistory();
  },

  addCrossLink: (sourceId, targetId, sourceHandle) => {
    const { edges, nodes } = get();
    const src = nodes.find(n => n.id === sourceId), tgt = nodes.find(n => n.id === targetId);
    if (!src || !tgt || sourceId === targetId) return;
    const markId = rulerSourceHandle(sourceHandle);
    const pair = edges.filter(e => e.source === sourceId && e.target === targetId);
    const rulerData = liveDocxRulerData(src.data);
    if (markId && resolveRulerHandle(rulerData, markId) !== markId) return;
    if (pair.some(e => (chapterReferenceHandle(e) ?? resolveRulerHandle(rulerData, e.sourceHandle)) === markId)) return;
    // MATERIAL sources wire SOLID by default. A dashed reference carries a
    // node's Q/A transcript — a material has none, so a dashed wire from a
    // material is a nearly-empty gesture that LOOKS like "file connected"
    // (the exact misreading a real canvas produced). Solid is the only
    // honest default; the toast offers the way back down.
    if (!isChapterRulerHandle(markId) && ['markdown', 'file', 'link'].includes(src.data.stepKind ?? '')) {
      get().pushHistory();
      const matEdge: ThoughtEdge = {
        id: markId ? `edge-${generateId()}` : `edge-${sourceId}-${targetId}`,
        source: sourceId, sourceHandle: markId ?? 'continue',
        target: targetId, targetHandle: 'top',
        type: 'smoothstep',
        style: { stroke: COLORS.accent, strokeDasharray: '8 4', strokeWidth: 2 },
        animated: true,
        data: { isCrossLink: true, createdAt: new Date().toISOString() },
      };
      const converted = closesStructuralCycle(matEdge, nodes, edges) ? matEdge : asStructuralEdge(matEdge);
      set((state) => ({ edges: [...state.edges, converted] }));
      get().logEvent('connect', matEdge.id);
      get().pushHistory();
      if (converted.data?.isCrossLink) toast('error', t('edge.cycleBlocked'));
      else {
        const ctx = buildContext(sourceId, get().nodes, get().edges, undefined, undefined, undefined, useUiStore.getState().explicitContextOnly);
        const tok = ctx.messages.reduce((s2, m) => s2 + countTokens(m.content), 0);
        toast('success', fmt(t('edge.materialWiredFull'), { n: tok.toLocaleString() }), 8000, {
          label: t('edge.materialMakeQuote'),
          run: () => get().setEdgeStructural(matEdge.id, false),
        });
      }
      return;
    }
    get().pushHistory();
    // Anchor by geometry: a reference into a node right below reads as part
    // of the vertical grammar (bottom→top); anything else routes via the
    // side channel so dashed lines never cut across the chain columns.
    const vertical = tgt.position.y > src.position.y + 60
      && Math.abs(tgt.position.x - src.position.x) < 320;
    const newEdge: ThoughtEdge = {
      id: markId ? `crosslink-${generateId()}` : `crosslink-${sourceId}-${targetId}`,
      source: sourceId,
      sourceHandle: markId ?? (vertical ? 'continue' : 'branch'),
      target: targetId,
      targetHandle: vertical ? 'top' : 'left',
      type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeDasharray: '8 4', strokeWidth: 2 },
      animated: true,
      // createdAt only here: manual connect is the one edge born
      // independently of a node (elsewhere edge time = target's createdAt)
      data: { isCrossLink: true, createdAt: new Date().toISOString(),
        ...(isChapterRulerHandle(markId) && { chapterHandle: markId }) },
    };
    set((state) => ({ edges: [...state.edges, newEdge] }));
    get().logEvent('connect', newEdge.id);
    get().pushHistory();
    if (isChapterRulerHandle(markId)) return;
    // Price tag at the moment of connection — BOTH prices, so it's a
    // decision, not a nudge. When the source has no upstream chain the two
    // relationships carry the same conversation, so no choice is needed.
    const { ordered } = walkUpAncestors(sourceId, nodes, edges.filter(isStructuralEdge));
    const chain = ordered.filter((n) => n.id !== sourceId && !['markdown', 'file', 'link'].includes(n.data.stepKind ?? ''));
    if (chain.length > 0) {
      const quoteTok = countTokens(referenceBlockContent({ source: src, edge: newEdge }));
      // Full tier = SOLID wiring: the target reads the source's whole
      // upstream, files included — price the real thing, not a transcript.
      const ctx = buildContext(sourceId, nodes, edges, undefined, undefined, undefined, useUiStore.getState().explicitContextOnly);
      const fullTok = ctx.messages.reduce((sum, m) => sum + countTokens(m.content), 0)
        + countTokens(src.data.question + src.data.response);
      toast('info', fmt(t('edge.linkedQuote'), { n: quoteTok }), 8000, {
        label: fmt(t('edge.makeFull'), { m: fullTok }),
        run: () => get().setEdgeStructural(newEdge.id, true),
      });
    }
  },

  staleIds: [],
  staleFps: {},
  staleVerdicts: {},
  setStaleVerdicts: (verdicts) => set((s) => ({ staleVerdicts: { ...s.staleVerdicts, ...verdicts } })),

  // A node is stale when the live fingerprint of everything it depended on
  // (materials, references, ancestor turns) no longer matches the one
  // recorded when its answer was generated. Nodes generated before
  // provenance recording (no lastContextHash) are never flagged — honest:
  // unknown provenance, not known-stale. Re-running a node re-records.
  recomputeStaleness: () => {
    const { nodes, edges } = get();
    const stale: string[] = [];
    const fps: Record<string, string> = {};
    for (const n of nodes) {
      if (!n.data.lastContextHash || !n.data.response) continue;
      if (['markdown', 'file', 'link', 'frame'].includes(n.data.stepKind ?? '')) continue;
      // an archived answer feeds no context: replaying it would only cost model calls
      if (n.data.archived) continue;
      const fp = upstreamFingerprint(n.id, nodes, edges);
      if (fp !== n.data.lastContextHash) { stale.push(n.id); fps[n.id] = fp; }
    }
    const prevFps = get().staleFps;
    const prev = get().staleIds;
    if (prev.length === stale.length && prev.every((id, i) => id === stale[i] && prevFps[id] === fps[id])) return;
    set({ staleIds: stale, staleFps: fps });
    // with a judge, each newly stale node is asked about: does the change matter?
    if (stale.length) void import('../../lib/stale-judge').then((m) => m.judgeStaleness()).catch(() => undefined);
  },

  setEdgeStructural: (edgeId: string, structural: boolean) => {
    const { nodes, edges } = get();
    const edge = edges.find((e) => e.id === edgeId);
    if (!edge || !carriesContext(edge)) return;
    if (structural && closesStructuralCycle(edge, nodes, edges)) {
      toast('error', t('edge.cycleBlocked'));
      return;
    }
    get().pushHistory();
    get().logEvent(structural ? 'connect' : 'disconnect', edgeId, { convert: true });
    set((state) => ({
      edges: state.edges.map((e) => {
        if (e.id !== edgeId) return e;
        if (structural) return asStructuralEdge(e);
        return {
          ...e,
          animated: true,
          style: { stroke: COLORS.accent, strokeDasharray: '8 4', strokeWidth: 2 },
          markerEnd: { type: 'arrowclosed' as const, color: COLORS.accent, width: 18, height: 18 },
          data: { ...(e.data ?? {}), isCrossLink: true },
        };
      }),
    }));
    get().pushHistory();
  },

  updateEdgeSettings: (edgeId, settings) => {
    const { nodes, edges } = get();
    const edge = edges.find((item) => item.id === edgeId);
    if (!edge) return { ok: false, error: 'missing-node' };
    const result = applyEdgeSettings(edge, nodes, edges, settings);
    if (!result.ok) return result;
    if (JSON.stringify(result.edge) === JSON.stringify(edge)) return { ok: true };
    get().pushHistory();
    set({ edges: edges.map((item) => item.id === edgeId ? result.edge : item) });
    get().pushHistory();
    return { ok: true };
  },

  updateSelectedEdges: (ids, patch, { recordHistory = true } = {}) => {
    if (condenseGuard()) return { ok: false, error: 'restricted' };
    const { nodes, edges } = get();
    const result = applyBatchEdgeSettings(nodes, edges, ids, patch);
    if (!result.ok) return result;
    if (result.edges === edges) return { ok: true };
    if (recordHistory) get().pushHistory();
    set({ edges: result.edges });
    if (recordHistory) get().pushHistory();
    return { ok: true };
  },

  applyCanvasLayout: async (options, selectedIds, isCurrent, onCommit) => {
    const state = get();
    const input = canvasLayoutInputKey(state.nodes, state.edges);
    const selection = [...state.selectedNodeIds].sort().join('\0');
    // Project boot depends on the main store; load this guard only after the
    // store has initialized instead of creating a module-evaluation cycle.
    const { useProjects } = await import('../projects');
    const current = get();
    if (isCurrent?.() === false || current.history !== state.history || current.historyIndex !== state.historyIndex
      || [...current.selectedNodeIds].sort().join('\0') !== selection
      || canvasLayoutInputKey(current.nodes, current.edges) !== input) return { ok: false, error: 'stale-layout' };
    const project = useProjects.getState().activeId;
    let stale = false;
    // A layout must not undo edits made while its worker was computing. Keep
    // even transient edits/undo/project switches invalidating the request.
    const stopGraph = api.subscribe((next) => {
      if (stale) return;
      stale = next.history !== state.history || next.historyIndex !== state.historyIndex
        || [...next.selectedNodeIds].sort().join('\0') !== selection
        || canvasLayoutInputKey(next.nodes, next.edges) !== input;
    });
    const stopProject = useProjects.subscribe((next) => { if (next.activeId !== project) stale = true; });
    let result;
    try { result = await planCanvasLayout(state.nodes, state.edges, options, selectedIds); }
    catch { return { ok: false, error: 'layout-failed' }; }
    finally { stopGraph(); stopProject(); }
    if (stale || isCurrent?.() === false) return { ok: false, error: 'stale-layout' };
    if (result.error) return { ok: false, error: result.error };
    if (result.nodes === state.nodes) return { ok: true };
    const planned = new Map(result.nodes.map((node) => [node.id, node]));
    let changed = false;
    const nodes = get().nodes.map((node) => {
      const draft = planned.get(node.id);
      if (!draft || (draft.position.x === node.position.x && draft.position.y === node.position.y
        && draft.width === node.width && draft.height === node.height
        && draft.data.layoutDirection === node.data.layoutDirection && draft.data.edgeRouteDefault === node.data.edgeRouteDefault)) return node;
      changed = true;
      const resized = draft.width !== node.width || draft.height !== node.height;
      return { ...node, position: draft.position, width: draft.width, height: draft.height,
        measured: resized ? draft.measured : node.measured,
        style: resized ? { ...node.style, width: draft.style?.width, height: draft.style?.height } : node.style,
        data: { ...node.data, layoutDirection: draft.data.layoutDirection, edgeRouteDefault: draft.data.edgeRouteDefault } };
    });
    if (!changed) return { ok: true };
    get().pushHistory();
    onCommit?.(nodes);
    set({ nodes });
    get().pushHistory();
    return { ok: true };
  },

  navigateVersion: (nodeId: string, direction: 'prev' | 'next') => {
    // the version shown is the one downstream reads: switching is a step
    get().pushHistory();
    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const { responses, responseIndex } = n.data;
        let newIndex = direction === 'prev' ? responseIndex - 1 : responseIndex + 1;
        if (newIndex < 0) newIndex = responses.length - 1;
        if (newIndex >= responses.length) newIndex = 0;
        const question = n.data.questions?.[newIndex] ?? n.data.question;
        const response = responses[newIndex];
        return {
          ...n,
          // navigating away from a failed placeholder reclaims the older answer;
          // the question mirrors its version's wording (a version is a PAIR)
          data: { ...n.data, responseIndex: newIndex, response, agentActivity: undefined, question, generationFailed: undefined,
            highlights: pruneHighlights(resolvedHighlights(n.data), response, question, { ...n.data, responseIndex: newIndex }) },
        };
      }),
    }));
    get().pushHistory();
  },

  deleteVersion: (nodeId: string, versionIndex: number) => {
    get().pushHistory();
    set((state) => ({
      nodes: state.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const newResponses = n.data.responses.filter((_, i) => i !== versionIndex);
        if (newResponses.length === 0) return n; // Don't delete last version
        const remainingReferences = webReferenceVersions(n.data)?.filter((_, i) => i !== versionIndex);
        if (newResponses.length === n.data.responses.length) return n;
        const current = n.data.responseIndex;
        const newIndex = Math.min(current > versionIndex ? current - 1 : current, newResponses.length - 1);
        const questions = n.data.questions?.filter((_, i) => i !== versionIndex);
        const question = questions?.[newIndex] ?? n.data.question;
        const promptVersions = n.data.promptVersions?.filter((_, i) => i !== versionIndex);
        const agentActivities = n.data.agentActivities?.filter((_, i) => i !== versionIndex);
        const bubbleVersion = n.data.questionBubbleVersion;
        return {
          ...n,
          data: {
            ...n.data,
            responses: newResponses,
            references: remainingReferences?.at(-1),
            priorReferences: remainingReferences?.slice(0, -1),
            interruptedResponses: n.data.interruptedResponses?.filter((_, i) => i !== versionIndex),
            responseIndex: newIndex,
            response: newResponses[newIndex],
            questions, question,
            questionBubbleVersion: bubbleVersion === undefined || bubbleVersion === versionIndex ? undefined
              : bubbleVersion > versionIndex ? bubbleVersion - 1 : bubbleVersion,
            ...summariesForVersions(n.data, n.data.responses.map((_, i) => i).filter(i => i !== versionIndex)),
            generatedBy: n.data.generatedBy?.filter((_, i) => i !== versionIndex),
            reasonings: n.data.reasonings?.filter((_, i) => i !== versionIndex),
            reasoningTokens: n.data.reasoningTokens?.filter((_, i) => i !== versionIndex),
            agentActivities,
            codexHistories: n.data.codexHistories?.filter((_, i) => i !== versionIndex),
            codexThreadIds: codexVersionThreadIds(n.data)?.filter((_, i) => i !== versionIndex),
            codexVisuals: n.data.codexVisuals?.filter((_, i) => i !== versionIndex),
            insertedAnswers: n.data.insertedAnswers?.filter((_, i) => i !== versionIndex),
            agentActivity: undefined,
            generatedAts: n.data.generatedAts?.filter((_, i) => i !== versionIndex),
            promptVersions,
            highlightPrompts: n.data.highlightPrompts?.filter((_, i) => i !== versionIndex),
            gatewaySearches: n.data.gatewaySearches?.filter((_, i) => i !== versionIndex),
            generatedEfforts: n.data.generatedEfforts?.filter((_, i) => i !== versionIndex),
            responseDurationsMs: n.data.responseDurationsMs?.filter((_, i) => i !== versionIndex),
            editedAts: n.data.editedAts?.filter((_, i) => i !== versionIndex),
            highlights: pruneHighlights(resolvedHighlights(n.data), newResponses[newIndex], question, {
              questions, responseIndex: newIndex, promptVersions, agentActivities, promptGuidance: n.data.promptGuidance,
            }),
          },
        };
      }),
    }));
    get().pushHistory();
  },

  relayout: () => {
    if (condenseGuard()) return;
    get().pushHistory();
    set((state) => {
      // Older canvases placed Markdown nodes inside the conversation chain.
      const edges = healLegacyMarkdownEdges(state.nodes, state.edges);
      return { nodes: autoLayout(state.nodes, edges), edges };
    });
    get().pushHistory();
  },

  setArchived: (nodeIds: string[], archived: boolean) => {
    const ids = new Set(nodeIds);
    get().pushHistory();
    get().logEvent(archived ? 'archive' : 'unarchive', nodeIds[0], { n: nodeIds.length });
    set((state) => ({
      nodes: state.nodes.map((n) =>
        ids.has(n.id)
          ? { ...n, data: { ...n.data, archived: archived || undefined, archivedAt: archived ? new Date().toISOString() : undefined } }
          : n
      ),
    }));
    get().pushHistory();
  },

  setNodeModel: (nodeId: string, model: string | undefined) => {
    const node = get().nodes.find(n => n.id === nodeId);
    if (!node || node.data.isLoading || node.data.model === model) return;
    const models = getCachedModels()?.models;
    get().pushHistory();
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: withQuestionExecution(n.data, { model, agentOptions: n.data.agentOptions },
          useUiStore.getState().selectedModel, models) } : n
      ),
    }));
    get().pushHistory();
  },

  setNodeAgentOptions: (nodeId, agentOptions) => {
    const node = get().nodes.find(n => n.id === nodeId);
    if (!node || node.data.isLoading || nodeExecutionKind(node.data) === 'api') return;
    if (node.data.agentOptions?.effort === agentOptions?.effort && node.data.agentOptions?.fast === agentOptions?.fast) return;
    get().pushHistory();
    set(state => ({ nodes: state.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, agentOptions } } : n) }));
    get().pushHistory();
  },

  setNodeExecutionKind: (nodeId, executionKind) => {
    const node = get().nodes.find(n => n.id === nodeId);
    if (!node || node.data.isLoading || node.data.executionKind === executionKind) return;
    get().pushHistory();
    set(state => ({ nodes: state.nodes.map(n => n.id === nodeId ? { ...n, data: {
      ...n.data, executionKind,
      agentSession: executionKind !== nodeExecutionKind(n.data) ? undefined : n.data.agentSession,
      model: modelMatchesExecution(n.data.model, executionKind) ? n.data.model : undefined,
      agentOptions: executionKind === 'codex' ? n.data.agentOptions : undefined,
    } } : n) }));
    get().pushHistory();
  },

  arrangeSelection: (nodeIds, action, reference, viewport) => {
    if (condenseGuard()) return;
    const state = get();
    const result = arrangeNodes(state.nodes, nodeIds, action, reference, viewport);
    if (result.reason) {
      toast('info', t(`arrange.blocked.${result.reason}` as MessageKey));
      return;
    }
    if (!result.changed) return;
    state.pushHistory();
    set({ nodes: result.nodes });
    get().pushHistory();
  },

  reorderSelection: (nodeIds, action) => {
    if (condenseGuard()) return;
    const state = get();
    const nodes = reorderNodeLayers(state.nodes, nodeIds, action);
    if (nodes === state.nodes) return;
    state.pushHistory();
    set({ nodes });
    get().pushHistory();
  },

  createFrameFromSelection: (nodeIds) => {
    if (condenseGuard()) return undefined;
    const state = get();
    const ids = new Set(nodeIds);
    const members = state.nodes.filter((node) => ids.has(node.id));
    if (!members.length || members.some((node) => node.data.stepKind === 'frame')) return undefined;
    const bounds = nodesRect(members)!;
    const id = generateId();
    const frame: ThoughtNode = {
      id, type: 'thought',
      position: { x: bounds.x - 32, y: bounds.y - 64 },
      width: Math.max(280, bounds.width + 64),
      height: Math.max(180, bounds.height + 96),
      zIndex: -1, dragHandle: '.drag-handle', selected: true,
      data: {
        question: '', stepKind: 'frame', frameCarry: true,
        response: '', responses: [], responseIndex: -1,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
        tokenCount: 0, highlights: [], highlightMode: 'tag',
        attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      },
    };
    state.pushHistory();
    set({
      nodes: [...state.nodes.map((node) => node.selected ? { ...node, selected: false } : node), frame],
      selectedNodeId: id, selectedNodeIds: [id],
    });
    get().pushHistory();
    return id;
  },

  setFrameProperties: (frameIds, patch) => {
    if (condenseGuard()) return;
    if (patch.title !== undefined && typeof patch.title !== 'string') return;
    if (patch.color !== undefined && !Object.hasOwn(FRAME_COLORS, patch.color)) return;
    if (patch.carry !== undefined && typeof patch.carry !== 'boolean') return;
    const state = get();
    const requested = new Set(frameIds);
    const frames = state.nodes.filter(node => isFrameNode(node) && requested.has(node.id));
    const title = frames.length === 1 && patch.title !== undefined ? patch.title.trim() : undefined;
    let changed = false;
    const nodes = state.nodes.map(node => {
      if (!isFrameNode(node) || !requested.has(node.id)) return node;
      const data = { ...node.data };
      if (title !== undefined) data.question = title;
      if (patch.color !== undefined) data.frameColor = patch.color;
      if (patch.carry !== undefined) data.frameCarry = patch.carry;
      if (data.question === node.data.question
        && (data.frameColor ?? 'gray') === (node.data.frameColor ?? 'gray')
        && (data.frameCarry !== false) === (node.data.frameCarry !== false)) return node;
      changed = true;
      return { ...node, data };
    });
    if (!changed) return;
    state.pushHistory();
    set({ nodes });
    get().pushHistory();
  },

  selectFrameContents: (frameIds, includeFrames = false, keepNodeIds = []) => {
    const { nodes, setSelectedNodeIds } = get();
    const contents = selectableFrameContents(nodes, frameIds);
    const selectedNodes = new Set([...keepNodeIds, ...contents.nodeIds]);
    const selectedFrames = new Set(includeFrames ? [...frameIds, ...contents.frameIds] : []);
    setSelectedNodeIds(nodes.filter(node => !node.hidden && node.selectable !== false
      && (isFrameNode(node) ? selectedFrames : selectedNodes).has(node.id)).map(node => node.id));
  },

  fitFramesToContents: (frameIds) => {
    if (condenseGuard()) return;
    const state = get();
    const nodes = fitFrameNodes(state.nodes, frameIds);
    if (nodes === state.nodes) return;
    state.pushHistory();
    set({ nodes });
    get().pushHistory();
  },

  duplicateFrames: (frameIds, withContents) => {
    if (condenseGuard()) return;
    const nodes = get().nodes;
    const requested = new Set(frameIds);
    const roots = nodes.filter(node => isFrameNode(node) && requested.has(node.id)).map(node => node.id);
    const selected = new Set(withContents ? [...roots, ...frameContentIds(nodes, roots, true)] : roots);
    get().duplicateSelection(nodes.filter(node => selected.has(node.id)).map(node => node.id));
  },

  alignSelection: async (nodeIds: string[]) => {
    if (nodeIds.length < 2) return;
    const selected = new Set(nodeIds);
    const { nodes } = get();
    if (nodes.filter(node => selected.has(node.id)).length < 2) return;
    if (nodes.some((node) => selected.has(node.id) && node.data.stepKind === 'frame')) {
      toast('info', t('arrange.nodesOnly'));
      return;
    }

    const first = nodes.find((node) => selected.has(node.id));
    const result = await get().applyCanvasLayout({
      method: 'chains', direction: first?.data.layoutDirection ?? 'vertical',
      density: 'standard', route: first?.data.edgeRouteDefault ?? 'auto',
    }, nodeIds);
    if (!result.ok) toast('info', t(result.error === 'stale-layout' ? 'canvasLayout.stale' : 'canvasLayout.boundaryBlocked'));
  },

  batchDelete: (nodeIds: string[], edgeIds: string[] = []) => {
    if (condenseGuard()) return;
    get().logEvent('delete', nodeIds[0], { n: nodeIds.length, edges: edgeIds.length });
    get().pushHistory();
    const removeSet = new Set(nodeIds);
    const removeEdges = new Set(edgeIds);
    abortGenerations(get, removeSet);
    set((state) => {
      const remainingSelection = state.selectedNodeIds.filter(id => !removeSet.has(id));
      return {
        nodes: state.nodes.filter((n) => !removeSet.has(n.id)),
        edges: state.edges.filter((e) => !removeEdges.has(e.id) && !removeSet.has(e.source) && !removeSet.has(e.target)),
        selectedNodeId: remainingSelection.length === 1 ? remainingSelection[0] : null,
        selectedNodeIds: remainingSelection,
      };
    });
    get().pushHistory();
  },

  duplicateSelection: (nodeIds) => {
    const { nodes, edges, insertSelectionCopy } = get();
    insertSelectionCopy(canvasSelectionFragment(nodes, edges, nodeIds));
  },

  insertSelectionCopy: ({ nodes: originals, edges }, position) => {
    if (originals.length === 0 || condenseGuard()) return false;
    const { nodes } = get();
    get().pushHistory();

    const boxOf = (n: ThoughtNode) => ({
      x: n.position.x,
      y: n.position.y,
      w: n.measured?.width ?? n.width ?? 520,
      h: n.measured?.height ?? n.height ?? nodeHeight(n),
    });

    const boxes = originals.map(boxOf);
    const left = Math.min(...boxes.map(box => box.x));
    const top = Math.min(...boxes.map(box => box.y));
    // Frames are background regions. Both commands can place nodes inside them.
    const obstacles = nodes.filter(node => !isFrameNode(node)).map(boxOf);
    let offset: { dx: number; dy: number };
    if (position) {
      offset = { dx: position.x - left, dy: position.y - top };
      // Cascade at a repeated paste point so each copy stays visible near the pointer.
      const first = boxes[0];
      const occupiedOrigins = new Set(obstacles.map(box => `${box.x},${box.y}`));
      while (occupiedOrigins.has(`${first.x + offset.dx},${first.y + offset.dy}`)) {
        offset.dx += 24;
        offset.dy += 24;
      }
    } else {
      const gap = 80;
      const stepX = Math.max(...boxes.map(box => box.x + box.w)) - left + gap;
      const stepY = Math.max(...boxes.map(box => box.y + box.h)) - top + gap;
      const candidates: { dx: number; dy: number }[] = [];
      for (let k = 1; k <= 6; k++) {
        candidates.push({ dx: k * stepX, dy: 0 }, { dx: 0, dy: k * stepY }, { dx: k * stepX, dy: k * stepY });
      }
      const overlaps = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) =>
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      offset = candidates.find(({ dx, dy }) =>
        !boxes.some(box => obstacles.some(obstacle => overlaps({ ...box, x: box.x + dx, y: box.y + dy }, obstacle)))
      ) ?? { dx: stepX, dy: stepY };
    }

    const idMap = new Map(originals.map(node => [node.id, generateId()]));
    // Older duplicated nodes may share attachment ids. Resolve local marks against their own node first.
    const attachmentIds = new Map(originals.map(node => [node.id, copiedAttachmentIds(node.data)]));
    const selectionAttachments = new Map([...attachmentIds.values()].flatMap(ids => [...ids]));
    const highlightIds = new Map(originals.map(node => [node.id, copiedHighlightIds(node.data)]));
    const edgeIds = new Map(edges.map(edge => [edge.id, `edge-${generateId()}`]));

    const copies: ThoughtNode[] = originals.map((n) => ({
      ...n,
      id: idMap.get(n.id)!,
      position: { x: n.position.x + offset.dx, y: n.position.y + offset.dy },
      selected: true,
      dragging: false,
      resizing: false,
      data: copiedNodeData(n.data, attachmentIds.get(n.id)!, highlightIds.get(n.id)!, edgeIds, selectionAttachments),
    }));

    // Edges INSIDE the selection are copied; edges crossing the boundary are
    // cut — the copy has no wires to the original graph, so its stale check
    // (lastContextHash vs. the now-empty upstream) flags it naturally.
    const innerEdges = edges.map(e => {
      const remapHandle = (handle: string) => remapOverviewRulerHandle(handle, attachmentIds.get(e.source)!, highlightIds.get(e.source)!);
      return {
        ...e,
        id: edgeIds.get(e.id)!,
        source: idMap.get(e.source)!,
        target: idMap.get(e.target)!,
        selected: false,
        sourceHandle: e.sourceHandle && remapHandle(e.sourceHandle),
        data: e.data?.chapterHandle ? { ...e.data, chapterHandle: remapHandle(e.data.chapterHandle) }
          : e.data ? { ...e.data } : e.data,
      };
    });

    const newIds = copies.map((c) => c.id);
    set((state) => ({
      nodes: [...state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...copies],
      edges: [...state.edges.map(edge => position && edge.selected ? { ...edge, selected: false } : edge), ...innerEdges],
      selectedNodeId: newIds.length === 1 ? newIds[0] : null,
      selectedNodeIds: newIds,
    }));
    get().pushHistory();
    return true;
  },
});
