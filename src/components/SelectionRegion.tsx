import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { useCanvasEditing } from '../lib/canvas-editing';
import { canvasBoundsStyle } from '../lib/canvas-dimensions';
import { selectionLayerPriority, useDismissableLayer } from '../lib/use-dismissable-layer';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import SelectionTargetControl from './SelectionTargetControl';
import SelectionRegionResizeHandle from './SelectionRegionResizeHandle';
import { canvasObjectTarget, hasSelectionModifier, isCanvasPanTarget, isNodeCreationTarget, regionCandidates, selectionDisplacement, selectionMoveRoots, targetIds } from '../lib/canvas-selection';
import { selectionHits } from '../lib/selection-preview';
import type { Rect } from '../lib/frames';
import { useCanvasStateAttribute } from '../lib/use-canvas-state-attribute';
import './SelectionResizeControls.css';

/** A confirmed marquee is a canvas selection, not a temporary popup. */
export default function SelectionRegion({ leftDragPans = false, canResize = true }: { leftDragPans?: boolean; canResize?: boolean }) {
  const region = useCanvasEditing(state => state.selectionRegion);
  const [previewRect, setPreviewRect] = useState<Rect | null>(null);
  const mode = useCanvasEditing(state => state.selectionRegionMode);
  const target = useCanvasEditing(state => state.selectionTarget);
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const candidates = useMemo(() => region && regionCandidates(region, nodes, edges), [region, nodes, edges]);
  const hasCandidates = !!candidates && candidates.nodes.length + candidates.edges.length + candidates.frames.length > 0;
  const editing = mode === 'editing';
  const selectedNodeIds = useStore(state => state.selectedNodeIds);
  const root = useFlowStore(state => state.domNode);
  const additive = useFlowStore(state => state.multiSelectionActive);
  const drawing = useFlowStore(state => state.userSelectionActive && !!state.userSelectionRect);
  useCanvasStateAttribute(root, 'data-selection-additive', additive);
  useCanvasStateAttribute(root, 'data-selection-overlay', drawing ? 'marquee' : region ? 'region' : false);
  const ref = useRef<HTMLDivElement>(null);
  const geometry = useRef<{ region: typeof region; nodes: typeof nodes } | null>(null);
  const t = useT();
  useLayoutEffect(() => {
    if (!region || !candidates) return;
    const state = useCanvasEditing.getState();
    if (state.selectionRegion !== region || state.selectionRegionMode !== mode) return;
    const previous = geometry.current;
    geometry.current = { region, nodes };
    const hadCandidates = region.nodeIds.length + region.edgeIds.length + region.frameIds.length > 0;
    if (hadCandidates && !hasCandidates) {
      state.setSelectionRegion(null);
      return;
    }
    if (previous?.region === region && previous.nodes !== nodes) {
      const tracked = editing ? selectionMoveRoots(candidates, target) : [];
      // Undoing a size change also keeps the drawn range after switching
      // object types. Only an active group can translate the range.
      const resizeIds = mode !== 'inactive' ? [...candidates.nodes, ...candidates.frames] : tracked;
      const shift = selectionDisplacement(previous.nodes, nodes, tracked, { resizeIds });
      if (!shift) {
        state.setSelectionRegion(null);
        return;
      }
      if (shift.x || shift.y) {
        const rect = region.rect;
        state.setSelectionRegion({ ...region, rect: { ...rect, x: rect.x + shift.x, y: rect.y + shift.y } }, mode);
        return;
      }
    }
    if (mode === 'inactive') return;
    const actual = target === 'edges' ? edges.filter(edge => edge.selected && !edge.hidden).map(edge => edge.id) : selectedNodeIds;
    const captured = selectionHits(region, target);
    const expected = new Set(targetIds(candidates, target));
    const oppositeSelected = target === 'edges' ? selectedNodeIds.length > 0 : edges.some(edge => edge.selected);
    if (oppositeSelected || captured.length > 0 && expected.size === 0 || actual.length !== expected.size || actual.some(id => !expected.has(id))) {
      state.detachSelectionRegion();
    }
  }, [region, mode, editing, candidates, hasCandidates, target, nodes, edges, selectedNodeIds]);
  useDismissableLayer({
    open: !!region, refs: [ref], priority: selectionLayerPriority.selection, restoreFocus: false, independentOutside: true,
    onDismiss: reason => {
      const state = useCanvasEditing.getState();
      const detached = state.selectionRegionMode === 'inactive';
      if (reason === 'escape' || !hasCandidates) state.setSelectionRegion(null);
      else if (state.selectionRegionMode === 'editing') state.detachSelectionRegion();
      else return;
      if (detached) return;
      useStore.getState().setSelectedNodeIds([]);
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
    },
    ignoreOutside: event => {
      if (hasSelectionModifier(event) || isCanvasPanTarget(event.target) || isNodeCreationTarget(event.target)) return true;
      if (!(event.target instanceof Element)) return false;
      if (event.target.closest('[data-selection-region-grips], [data-selection-resizer], [data-selection-toolbar], [data-selection-menu], [data-selection-target-control], [data-edge-inspector], [data-batch-edge-inspector], [data-layout-quick], [data-canvas-layout-entry], [data-canvas-layout-panel], [data-node-details], [data-node-details-close]')) return true;
      // Canvas objects finish their own click or drag. Detaching on pointerdown
      // would put the retained fill above a node before its click can arrive.
      return event.target.classList.contains('react-flow__pane') || !!canvasObjectTarget(event.target);
    },
  });
  if (!region || !candidates || !root) return null;
  const renderer = root.querySelector('.react-flow__renderer');
  const viewportPortal = root.querySelector('.react-flow__viewport-portal');
  if (!renderer || !viewportPortal) return null;
  const rect = previewRect ?? region.rect;
  const bounds = canvasBoundsStyle(rect);
  const independentPick = mode === 'inactive' && (selectedNodeIds.length > 0 || edges.some(edge => edge.selected));
  return <>{createPortal(<><div ref={ref} data-type-surface="canvas-geometry"
    data-selection-region data-selection-region-target={target}
    data-selection-region-mode={mode} data-selection-region-surface
    data-zero-width={rect.width === 0 || undefined} data-zero-height={rect.height === 0 || undefined}
    className="selection-region nodrag"
    style={bounds}
    role="group" aria-label={t('selection.region')}
    onPointerDown={event => { if (event.button === 0) event.stopPropagation(); }}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <button type="button" className="selection-region-hit" data-selection-region-hit data-tooltip=""
      data-selection-region-resume={!editing || undefined} data-cursor={leftDragPans ? 'draggable' : 'action'}
      tabIndex={editing ? -1 : undefined} aria-label={t(editing ? 'selection.region' : 'selection.resumeRegion')}
      onClick={() => useCanvasEditing.getState().resumeSelectionRegion()}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.stopPropagation();
        if (isImeComposing(event) || event.repeat) event.preventDefault();
      }} />
    </div>
    {canResize && !independentPick && <SelectionRegionResizeHandle region={region} style={bounds} onPreviewRect={setPreviewRect} />}
    </>, viewportPortal)}
    {editing && createPortal(<SelectionTargetControl candidates={candidates} />, renderer)}
  </>;
}
