import { create } from 'zustand';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { regionCandidates, targetIds, type SelectionRegion, type SelectionTarget } from './canvas-selection';
import { useCanvasToolCards } from './canvas-tool-card-store';
import { selectionHits } from './selection-preview';

// A selected region still supplies the graph selection to another tool.
// An inactive region keeps its rectangle while the user selects something else.
export type SelectionRegionMode = 'editing' | 'selected' | 'inactive';

/** Changing the membership of the marquee releases it. A separate selection can grow beside it. */
export function leaveRegionForObjectPick(additive: boolean) {
  const state = useCanvasEditing.getState();
  if (state.selectionRegionMode === 'inactive') return;
  if (additive) state.setSelectionRegion(null);
  else state.detachSelectionRegion();
}

/** Resize handles and the selection fill intercept the normal React Flow node click. */
export function toggleNodeSelection(id: string) {
  const { nodes, selectedNodeIds: ids, setSelectedNodeIds } = useStore.getState();
  const node = nodes.find(item => item.id === id);
  if (!node || node.hidden || node.selectable === false) return;
  leaveRegionForObjectPick(true);
  useCanvasEditing.getState().requestProperties();
  setSelectedNodeIds(ids.includes(id) ? ids.filter(selected => selected !== id) : [...ids, id]);
}

function withSelection<T extends { id: string; selected?: boolean }>(items: T[], selected: ReadonlySet<string> | null): T[] {
  let result = items;
  for (const [index, item] of items.entries()) {
    const next = selected?.has(item.id) ?? false;
    if (!!item.selected === next) continue;
    if (result === items) result = items.slice();
    result[index] = { ...item, selected: next };
  }
  return result;
}

export function applyRegionSelection(target: SelectionTarget, ids: string[]) {
  applyObjectSelection(target === 'edges' ? [] : ids, target === 'edges' ? ids : []);
}

/** Update node and edge flags together so switching kinds cannot leave stale selections. */
export function applyObjectSelection(spatialIds: string[], edgeIds: string[]) {
  const state = useStore.getState();
  const nodes = withSelection(state.nodes, spatialIds.length ? new Set(spatialIds) : null);
  const edges = withSelection(state.edges, edgeIds.length ? new Set(edgeIds) : null);
  const nodeIds = nodes.filter(node => node.selected).map(node => node.id);
  const selectedNodeId = nodeIds.length === 1 ? nodeIds[0] : null;
  const sameIds = nodeIds.length === state.selectedNodeIds.length && nodeIds.every((id, i) => id === state.selectedNodeIds[i]);
  // Even a no-op setState reaches the persistence middleware.
  if (nodes === state.nodes && edges === state.edges && sameIds && selectedNodeId === state.selectedNodeId) return;
  useStore.setState({ nodes, edges, selectedNodeId, selectedNodeIds: sameIds ? state.selectedNodeIds : nodeIds });
}

/** A drawn rectangle and the first edit of a fitted outline both establish a spatial selection. */
export function commitSelectionRegion(region: SelectionRegion, target: SelectionTarget) {
  const ids = selectionHits(region, target);
  applyRegionSelection(target, ids);
  useCanvasEditing.setState(state => ({
    selectionRegion: region, selectionRegionMode: 'editing', selectionTarget: target,
    propertiesRequest: state.propertiesRequest + (ids.length ? 1 : 0),
  }));
  if (!ids.length && (region.nodeIds.length || region.frameIds.length || region.edgeIds.length)) useCanvasToolCards.getState().active?.suspend();
}

/** Layout previews stay separate from the persisted graph and undo history. */
export const useCanvasEditing = create<{
  propertiesRequest: number;
  requestProperties: () => void;
  selectionTarget: SelectionTarget;
  selectionRegion: SelectionRegion | null;
  selectionRegionMode: SelectionRegionMode;
  setSelectionRegion: (region: SelectionRegion | null, mode?: SelectionRegionMode) => void;
  suspendSelectionRegion: () => void;
  detachSelectionRegion: () => void;
  resumeSelectionRegion: () => void;
  setSelectionTarget: (target: SelectionTarget) => void;
  layoutOpen: boolean;
  layoutPreview: ThoughtNode[] | null;
  layoutBusy: boolean;
  layoutRequest: number;
  beginLayout: () => number;
  finishLayout: (request: number) => void;
  cancelLayout: () => void;
  setLayoutOpen: (open: boolean) => void;
  setLayoutPreview: (nodes: ThoughtNode[] | null) => void;
  reset: () => void;
}>((set, get) => ({
  propertiesRequest: 0,
  requestProperties: () => set(state => ({ propertiesRequest: state.propertiesRequest + 1 })),
  selectionTarget: 'nodes',
  selectionRegion: null,
  selectionRegionMode: 'inactive',
  setSelectionRegion: (region, mode = 'editing') => set(region
    ? { selectionRegion: { ...region, frameIds: region.frameIds ?? [] }, selectionRegionMode: mode }
    : { selectionRegion: null, selectionRegionMode: 'inactive', selectionTarget: 'nodes' }),
  suspendSelectionRegion: () => {
    if (get().selectionRegionMode === 'editing') set({ selectionRegionMode: 'selected' });
  },
  detachSelectionRegion: () => {
    if (get().selectionRegionMode !== 'inactive') set({ selectionRegionMode: 'inactive' });
  },
  resumeSelectionRegion: () => {
    const { selectionRegion, selectionTarget } = get();
    if (!selectionRegion) return;
    const graph = useStore.getState();
    const candidates = regionCandidates(selectionRegion, graph.nodes, graph.edges);
    const hadCandidates = selectionRegion.nodeIds.length || selectionRegion.frameIds.length || selectionRegion.edgeIds.length;
    if (hadCandidates && !candidates.nodes.length && !candidates.frames.length && !candidates.edges.length) {
      get().setSelectionRegion(null);
      return;
    }
    const ids = targetIds(candidates, selectionTarget);
    if (!ids.length) useCanvasToolCards.getState().active?.suspend();
    applyRegionSelection(selectionTarget, ids);
    set(state => ({ selectionRegionMode: 'editing', propertiesRequest: state.propertiesRequest + 1 }));
  },
  setSelectionTarget: (selectionTarget) => {
    if (get().selectionTarget !== selectionTarget) set({ selectionTarget });
  },
  layoutOpen: false,
  layoutPreview: null,
  layoutBusy: false,
  layoutRequest: 0,
  beginLayout: () => {
    const request = get().layoutRequest + 1;
    // Keep an accepted preview visible while applying it. Removing the
    // overlay here would restore original DOM sizes during snapshot capture.
    set({ layoutRequest: request, layoutBusy: true });
    return request;
  },
  finishLayout: (request) => set((state) => state.layoutRequest === request ? { layoutBusy: false } : state),
  cancelLayout: () => set((state) => ({ layoutRequest: state.layoutRequest + 1, layoutBusy: false, layoutPreview: null })),
  setLayoutOpen: (layoutOpen) => set((state) => ({ layoutOpen, layoutPreview: null, layoutBusy: false, layoutRequest: state.layoutRequest + 1 })),
  setLayoutPreview: (layoutPreview) => set({ layoutPreview }),
  reset: () => set((state) => ({ selectionRegion: null, selectionRegionMode: 'inactive', selectionTarget: 'nodes', layoutOpen: false, layoutPreview: null,
    layoutBusy: false, layoutRequest: state.layoutRequest + 1 })),
}));

if (import.meta.env.DEV) Object.assign(window, { __canvasEditing: useCanvasEditing });
