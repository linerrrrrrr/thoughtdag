import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useViewport, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { isFrameNode, nodeRect, nodesRect, resolveCarriedNodeIds } from '../lib/frames';
import { useNodeDetail } from '../lib/node-detail';
import { resizeFromEdge } from '../lib/node-geometry';
import { projectedBounds } from '../lib/canvas-dimensions';
import { canvasHistoryCommand } from '../lib/canvas-shortcuts';
import { resizeControlStyle, resizeEdges, resizeEdgeAxes, type ResizeEdge } from '../lib/resize-controls';
import { condenseGuard } from '../lib/condense-guard';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { leaveRegionForObjectPick, useCanvasEditing, type SelectionRegionMode } from '../lib/canvas-editing';
import { isCanvasPanTarget, type SelectionRegion, type SelectionTarget } from '../lib/canvas-selection';
import { useT } from '../i18n';
import type { ThoughtNode } from '../types';
import './NodeResizeControls.css';
import './SelectionResizeControls.css';

type Direction = 'move' | ResizeEdge;
type Gesture = {
  x: number; y: number; zoom: number; pointerId: number;
  direction: Direction; originals: ThoughtNode[]; changed: boolean; clickedId?: string;
  region: SelectionRegion | null; target: SelectionTarget; regionMode: SelectionRegionMode;
  overviewIds?: Set<string>;
};

function resizeBasis(pane: HTMLElement, selected: ThoughtNode[], zoom: number, detail: ReturnType<typeof useNodeDetail>) {
  const overviewIds = new Set<string>();
  const elements = new Map(Array.from(pane.querySelectorAll<HTMLElement>('.react-flow__node[data-id]'),
    element => [element.dataset.id, element] as const));
  const originals = selected.map(node => {
    const element = elements.get(node.id);
    if (!element) {
      // React Flow unmounts offscreen cards when panning a captured selection.
      // Use their last measurement and the same locked or automatic detail tier.
      const fixed = node.data.detailLevel ?? detail.fixed;
      const reduced = fixed ? fixed !== 'full' : detail.tier !== 'work' || node.data.isCollapsed;
      if (!isFrameNode(node) && reduced) overviewIds.add(node.id);
      return node;
    }
    if (element.querySelector(':scope > [data-node-overview-surface]')) overviewIds.add(node.id);
    const rect = element.getBoundingClientRect();
    return { ...node, measured: { width: rect.width / zoom, height: rect.height / zoom } };
  });
  return { originals, overviewIds };
}

function resizeObjects(originals: ThoughtNode[], edge: ResizeEdge, dx: number, dy: number, overviewIds?: Set<string>) {
  const graph = useStore.getState();
  const next = resizeFromEdge(graph.nodes, originals, edge, dx, dy, overviewIds);
  if (next !== graph.nodes) graph.setNodes(next);
}

export default function SelectionResizeControls({ leftDragPans, onNodeContextMenu }: {
  leftDragPans: boolean;
  onNodeContextMenu: (event: MouseEvent, node: { id: string }) => void;
}) {
  const nodes = useStore(state => state.nodes);
  const ids = useStore(state => state.selectedNodeIds);
  const hasSelectedEdges = useStore(state => state.edges.some(edge => edge.selected && !edge.hidden));
  const retained = useCanvasEditing(state => state.selectionRegion);
  const mode = useCanvasEditing(state => state.selectionRegionMode);
  const target = useCanvasEditing(state => state.selectionTarget);
  const handleTarget = useCanvasEditing(state => state.selectionHandleTarget);
  // An independently picked node or multi-selection owns its own geometry,
  // while clicking the parked marquee can resume the earlier range.
  const region = mode === 'inactive' && (ids.length || hasSelectedEdges) ? null : retained;
  const { x, y, zoom } = useViewport();
  const detail = useNodeDetail();
  const snapToGrid = useFlowStore(state => state.snapToGrid);
  const snapGrid = useFlowStore(state => state.snapGrid);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const drawing = useFlowStore(state => state.userSelectionActive);
  const pane = useFlowStore(state => state.domNode?.querySelector<HTMLElement>('.react-flow__pane'));
  const paneHeight = useFlowStore(state => state.height);
  const paneWidth = useFlowStore(state => state.width);
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const contextOrigin = useRef<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<Direction | null>(null);
  const t = useT();
  const geometryIds = new Set(region ? target === 'nodes' ? region.nodeIds : target === 'frames' ? region.frameIds : [] : ids);
  const selected = nodes.filter(node => geometryIds.has(node.id) && !node.hidden && node.selectable !== false);
  const sizeObjects = !region || handleTarget === 'objects';
  const bounds = region && !sizeObjects ? region.rect : nodesRect(selected);
  const movable = region ? mode === 'editing' && selected.length > 0 : selected.length > 1;
  const finish = (cancel = false) => {
    const drag = gesture.current;
    gesture.current = null;
    setActive(null);
    if (!drag?.changed) return;
    if (cancel) {
      if (drag.region && drag.regionMode === 'inactive') {
        useCanvasEditing.getState().setSelectionRegion(drag.region, drag.regionMode);
        if (drag.region) useCanvasEditing.getState().setSelectionTarget(drag.target);
      }
      const previous = new Map(drag.originals.map(node => [node.id, node]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const original = previous.get(node.id);
        if (!original) return node;
        return drag.direction === 'move' ? { ...node, position: original.position }
          : { ...node, position: original.position, width: original.width, height: original.height,
            data: { ...node.data, overviewResizeHeight: original.data.overviewResizeHeight,
              keepOverviewHeight: original.data.keepOverviewHeight, contentHeightIntent: original.data.contentHeightIntent,
              fitContentHeight: original.data.fitContentHeight } };
      }) }));
    } else useStore.getState().pushHistory();
  };
  useDismissableLayer({
    open: !drawing && selected.length > 1 && !region, refs: [ref], priority: -100, restoreFocus: false, independentOutside: true,
    onDismiss: () => {
      useStore.getState().setSelectedNodeIds([]);
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
    },
    // The selection's own editing controls form one interaction boundary.
    // Additive gestures must retain the old selection until React Flow reads it.
    ignoreOutside: event => !!gesture.current || event.ctrlKey || event.metaKey || event.shiftKey || isCanvasPanTarget(event.target)
      || event.target instanceof Element && !!event.target.closest('[data-selection-toolbar], [data-selection-menu], [data-selection-target-control], [data-layout-quick], [data-canvas-layout-entry], [data-canvas-layout-panel], [data-node-details], [data-node-details-close]'),
  });
  useDismissableLayer({ open: active !== null, refs: [ref], priority: 10, dismissOnOutside: false, restoreFocus: false, onDismiss: () => finish(true) });
  if (drawing || selected.length < (region ? 1 : 2) || !bounds || !pane) return null;
  const screen = projectedBounds(bounds, x, y, zoom);
  const start = (event: PointerEvent<HTMLButtonElement>, direction: Direction) => {
    if (direction === 'move' && event.button === 2) contextOrigin.current = { x, y };
    if (event.button !== 0 || gesture.current || (direction === 'move' && leftDragPans) || condenseGuard()) return;
    event.preventDefault();
    event.stopPropagation();
    if (region && mode !== 'editing') useCanvasEditing.getState().resumeSelectionRegion();
    const state = useStore.getState();
    const hit = direction === 'move' ? document.elementsFromPoint(event.clientX, event.clientY).find(element => element.matches('.react-flow__node')) : undefined;
    const clickedId = hit?.getAttribute('data-id') ?? undefined;
    if (direction === 'move' && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      if (clickedId) {
        leaveRegionForObjectPick(true);
        useCanvasEditing.getState().requestProperties();
        state.setSelectedNodeIds(state.selectedNodeIds.includes(clickedId)
          ? state.selectedNodeIds.filter(selectedId => selectedId !== clickedId) : [...state.selectedNodeIds, clickedId]);
      }
      return;
    }
    const moving = direction === 'move' ? new Set(resolveCarriedNodeIds(state.nodes, state.selectedNodeIds)) : null;
    const basis = moving ? { originals: state.nodes.filter(node => moving.has(node.id)) } : resizeBasis(pane, selected, zoom, detail);
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const editing = useCanvasEditing.getState();
    gesture.current = { x: event.clientX, y: event.clientY, zoom, pointerId: event.pointerId, direction, ...basis, changed: false, clickedId,
      region: editing.selectionRegion, target: editing.selectionTarget, regionMode: editing.selectionRegionMode };
    setActive(direction);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const axes = drag.direction === 'move' ? { x: 1, y: 1 } : resizeEdgeAxes(drag.direction);
    const dx = axes.x ? (event.clientX - drag.x) / drag.zoom : 0;
    const dy = axes.y ? (event.clientY - drag.y) / drag.zoom : 0;
    if (!drag.changed && Math.hypot(dx, dy) * drag.zoom < 3) return;
    if (!drag.changed) {
      useStore.getState().pushHistory();
      if (drag.region && drag.regionMode === 'inactive') useCanvasEditing.getState().setSelectionRegion(null);
    }
    drag.changed = true;
    if (drag.direction === 'move') {
      const anchor = drag.originals[0].position;
      const offsetX = snapToGrid ? Math.round((anchor.x + dx) / snapGrid[0]) * snapGrid[0] - anchor.x : dx;
      const offsetY = snapToGrid ? Math.round((anchor.y + dy) / snapGrid[1]) * snapGrid[1] - anchor.y : dy;
      const positions = new Map(drag.originals.map(node => [node.id, { x: node.position.x + offsetX, y: node.position.y + offsetY }]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const position = positions.get(node.id);
        return position ? { ...node, position } : node;
      }) }));
    } else resizeObjects(drag.originals, drag.direction, dx, dy, drag.overviewIds);
  };
  const resizeWithKeys = (event: KeyboardEvent<HTMLButtonElement>, edge: ResizeEdge) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (gesture.current) {
      if (canvasHistoryCommand(event)) finish();
      return;
    }
    const horizontal = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    const axes = resizeEdgeAxes(edge);
    if (!(horizontal && axes.x || vertical && axes.y)) return;
    event.preventDefault(); event.stopPropagation();
    if (condenseGuard()) return;
    if (region && mode !== 'editing') useCanvasEditing.getState().resumeSelectionRegion();
    if (!region && retained) useCanvasEditing.getState().setSelectionRegion(null);
    const step = event.shiftKey ? 10 : 1;
    const state = useStore.getState();
    state.pushHistory();
    const basis = resizeBasis(pane, selected, zoom, detail);
    resizeObjects(basis.originals, edge, horizontal * step, vertical * step, basis.overviewIds);
    state.pushHistory();
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (event.pointerId !== gesture.current?.pointerId) return;
    event.stopPropagation();
    if (!cancel) move(event);
    const clickedId = !cancel && !gesture.current?.changed ? gesture.current?.clickedId : undefined;
    finish(cancel);
    // A click drills into a selected node; a drag still moves the whole selection.
    if (clickedId) {
      useCanvasEditing.getState().detachSelectionRegion();
      useCanvasEditing.getState().requestProperties();
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
      useStore.getState().setSelectedNodeId(clickedId);
    }
  };
  // The marquee keeps its own whitespace. Each member's visible contour also
  // accepts a resize gesture for the captured set. Skip offscreen contours.
  const memberSurfaces = selected.flatMap(node => {
    const box = projectedBounds(nodeRect(node), x, y, zoom);
    if (!active && (box.left + box.width < 0 || box.top + box.height < 0 || box.left > paneWidth || box.top > paneHeight)) return [];
    return [{ id: node.id, style: { ...box, left: box.left - screen.left, top: box.top - screen.top } }];
  });
  const boundaries = sizeObjects ? [
    { id: '', style: { left: 0, top: 0, width: '100%', height: '100%' } },
    ...(selected.length > 1 ? memberSurfaces : []),
  ] : memberSurfaces;
  // Stay in screen coordinates, inside the native wheel/pan event boundary.
  return createPortal(<div ref={ref} data-type-surface="canvas-geometry" data-selection-resizer data-selection-region-surface={!region || undefined}
    role="group" aria-label={t('selection.region')} data-selection-gesture={active || undefined}
    data-single-selection-move={movable && selected.length === 1 || undefined} className="selection-resizer nodrag"
    style={screen}>
    {movable && <button type="button" data-selection-move className={`selection-move-surface nodrag${active === 'move' ? ' is-moving' : ''}`}
      aria-label={t('selection.move')} onPointerDown={event => start(event, 'move')} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onContextMenu={event => {
        const origin = contextOrigin.current;
        contextOrigin.current = null;
        if (origin && (Math.abs(x - origin.x) > 1 || Math.abs(y - origin.y) > 1)) {
          event.preventDefault();
          return;
        }
        const hit = document.elementsFromPoint(event.clientX, event.clientY).find(element => element.matches('.react-flow__node'));
        const id = hit?.getAttribute('data-id');
        if (id) onNodeContextMenu(event, { id });
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const horizontal = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
        if (!horizontal && !vertical) return;
        event.preventDefault(); event.stopPropagation();
        if (condenseGuard()) return;
        if (!region && retained) useCanvasEditing.getState().setSelectionRegion(null);
        const state = useStore.getState();
        const moving = new Set(resolveCarriedNodeIds(state.nodes, state.selectedNodeIds));
        const step = event.shiftKey ? 10 : 1;
        state.pushHistory();
        state.setNodes(state.nodes.map(node => moving.has(node.id) ? { ...node, position: { x: node.position.x + horizontal * step, y: node.position.y + vertical * step } } : node));
        state.pushHistory();
      }} />}
    {!connecting && (!region || mode === 'editing' || sizeObjects && mode !== 'inactive') && boundaries.map(({ id, style }, index) =>
      <div key={id} data-selection-shape-edges data-shape-node-id={id || undefined} style={{ ...resizeControlStyle(zoom), ...style }}>
        {resizeEdges.map(edge => {
          const axis = edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : edge;
          return <button key={edge} type="button" tabIndex={index ? -1 : 0}
            className="shape-resize-handle react-flow__resize-control nodrag nopan" data-resize-edge={edge} data-selection-resize={!sizeObjects || !id ? axis : undefined}
            data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
              : edge === 'top-right' || edge === 'bottom-left' ? 'resize-antidiagonal' : 'resize-diagonal'}
            aria-label={t(`resizeEdge.${edge}`)} data-resize-active={active === edge || undefined}
            onPointerDown={event => start(event, edge)} onPointerMove={move}
            onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
            onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
            onKeyDown={event => resizeWithKeys(event, edge)} />;
        })}
      </div>)}
  </div>, pane);
}
