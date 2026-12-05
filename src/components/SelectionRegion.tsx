import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { applyRegionSelection, useCanvasEditing } from '../lib/canvas-editing';
import { canvasBoundsStyle } from '../lib/canvas-dimensions';
import { nodesRect } from '../lib/frames';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useT } from '../i18n';
import { isImeComposing } from '../utils';
import SelectionTargetControl from './SelectionTargetControl';
import SelectionRegionResizeHandle from './SelectionRegionResizeHandle';
import { isCanvasPanTarget, measureSelectionRegion, regionCandidates, selectionDisplacement, snapshotEdgeSelectionPaths } from '../lib/canvas-selection';
import type { ThoughtNode } from '../types';
import type { Rect } from '../lib/frames';
import './SelectionResizeControls.css';

/** A confirmed marquee is a canvas selection, not a temporary popup. */
export default function SelectionRegion({ leftDragPans = false, canResize = true }: { leftDragPans?: boolean; canResize?: boolean }) {
  const region = useCanvasEditing(state => state.selectionRegion);
  const [previewRect, setPreviewRect] = useState<Rect | null>(null);
  const mode = useCanvasEditing(state => state.selectionRegionMode);
  const target = useCanvasEditing(state => state.selectionTarget);
  const handleTarget = useCanvasEditing(state => state.selectionHandleTarget);
  const nodes = useStore(state => state.nodes);
  const edges = useStore(state => state.edges);
  const candidates = useMemo(() => region && regionCandidates(region, nodes, edges), [region, nodes, edges]);
  const hasCandidates = !!candidates && candidates.nodes.length + candidates.edges.length + candidates.frames.length > 0;
  const editing = mode === 'editing';
  const selectedNodeIds = useStore(state => state.selectedNodeIds);
  const flow = useReactFlow<ThoughtNode>();
  const root = useFlowStore(state => state.domNode);
  const additive = useFlowStore(state => state.multiSelectionActive);
  const ref = useRef<HTMLDivElement>(null);
  const geometry = useRef<{ region: typeof region; nodes: typeof nodes; handleTarget: typeof handleTarget } | null>(null);
  const t = useT();
  useLayoutEffect(() => {
    if (!region || !candidates) return;
    const state = useCanvasEditing.getState();
    if (state.selectionRegion !== region || state.selectionRegionMode !== mode) return;
    const previous = geometry.current;
    geometry.current = { region, nodes, handleTarget };
    if (previous?.region === region && previous.handleTarget === 'objects' && handleTarget === 'range' && root) {
      // Object sizing freezes membership. Re-run the original spatial query when returning to its editor.
      const rect = region.rect;
      const zoom = flow.getZoom();
      const screen = { ...flow.flowToScreenPosition(rect), width: rect.width * zoom, height: rect.height * zoom };
      const next = measureSelectionRegion(flow.getNodes(), rect, snapshotEdgeSelectionPaths(root, edges), screen, region.base);
      state.setSelectionRegion(next, mode);
      if (mode !== 'inactive') applyRegionSelection(target, regionCandidates(next, nodes, edges)[target]);
      return;
    }
    const hadCandidates = region.nodeIds.length + region.edgeIds.length + region.frameIds.length > 0;
    if (hadCandidates && !hasCandidates) {
      state.setSelectionRegion(null);
      return;
    }
    if (previous?.region === region && previous.nodes !== nodes) {
      const sizingSelection = handleTarget === 'objects';
      const tracked = (editing || sizingSelection) && target !== 'edges' ? candidates[target] : [];
      // Undoing a size change also keeps the drawn range after switching
      // object types. Only an active group can translate the range.
      const resizeIds = mode !== 'inactive' && !sizingSelection ? [...candidates.nodes, ...candidates.frames] : tracked;
      const shift = selectionDisplacement(previous.nodes, nodes, tracked, { resizeIds, sizingSelection });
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
    const captured = target === 'nodes' ? region.nodeIds : target === 'frames' ? region.frameIds : region.edgeIds;
    const expected = new Set(candidates[target]);
    const oppositeSelected = target === 'edges' ? selectedNodeIds.length > 0 : edges.some(edge => edge.selected);
    if (oppositeSelected || captured.length > 0 && expected.size === 0 || actual.length !== expected.size || actual.some(id => !expected.has(id))) {
      state.detachSelectionRegion();
    }
  }, [region, mode, editing, handleTarget, candidates, hasCandidates, target, nodes, edges, selectedNodeIds, flow, root]);
  useDismissableLayer({
    open: !!region, refs: [ref], priority: -100, restoreFocus: false, independentOutside: true,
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
      if (event.ctrlKey || event.metaKey || event.shiftKey || isCanvasPanTarget(event.target)) return true;
      if (!(event.target instanceof Element)) return false;
      if (event.target.closest('[data-selection-region-grips], [data-selection-resizer], [data-selection-toolbar], [data-selection-menu], [data-selection-target-control], [data-edge-inspector], [data-batch-edge-inspector], [data-layout-quick], [data-canvas-layout-entry], [data-canvas-layout-panel], [data-node-details], [data-node-details-close]')) return true;
      // Canvas objects finish their own click or drag. Detaching on pointerdown
      // would put the retained fill above a node before its click can arrive.
      return event.target.classList.contains('react-flow__pane')
        || !!event.target.closest('.react-flow__node,.react-flow__edge');
    },
  });
  if (!region || !candidates || !root) return null;
  const renderer = root.querySelector('.react-flow__renderer');
  const viewportPortal = root.querySelector('.react-flow__viewport-portal');
  if (!renderer || !viewportPortal) return null;
  const sizingObjects = handleTarget === 'objects' && mode !== 'inactive' && target !== 'edges';
  const objectIds = sizingObjects ? new Set(candidates[target]) : null;
  const objectBounds = objectIds ? nodesRect(nodes.filter(node => objectIds.has(node.id))) : undefined;
  const rect = objectBounds ?? previewRect ?? region.rect;
  const bounds = canvasBoundsStyle(rect);
  const independentPick = mode === 'inactive' && (selectedNodeIds.length > 0 || edges.some(edge => edge.selected));
  return <>{createPortal(<><div ref={ref} data-type-surface="canvas-geometry"
    data-selection-region={!objectBounds || undefined} data-selection-object-bounds={!!objectBounds || undefined} data-selection-region-target={target}
    data-selection-region-mode={mode} data-selection-region-surface data-selection-additive={additive || undefined}
    data-zero-width={rect.width === 0 || undefined} data-zero-height={rect.height === 0 || undefined}
    className="selection-region nodrag"
    style={bounds}
    role="group" aria-label={t(objectBounds ? 'format.size' : 'selection.region')}
    onPointerDown={event => { if (event.button === 0) event.stopPropagation(); }}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <button type="button" className="selection-region-hit" data-selection-region-hit data-tooltip=""
      data-selection-region-resume={!editing || undefined} data-cursor={leftDragPans ? 'draggable' : 'action'}
      tabIndex={editing ? -1 : undefined} aria-label={t(!editing ? 'selection.resumeRegion' : objectBounds ? 'format.size' : 'selection.region')}
      onClick={() => useCanvasEditing.getState().resumeSelectionRegion()}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.stopPropagation();
        if (isImeComposing(event) || event.repeat) event.preventDefault();
      }} />
    </div>
    {canResize && !objectBounds && !independentPick && <SelectionRegionResizeHandle region={region} style={bounds} onPreviewRect={setPreviewRect} />}
    </>, viewportPortal)}
    {editing && createPortal(<SelectionTargetControl candidates={candidates} />, renderer)}
  </>;
}
