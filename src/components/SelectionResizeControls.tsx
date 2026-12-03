import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { nodesRect, resolveCarriedNodeIds } from '../lib/frames';
import { beginSelectionMove, translatedNodes, type GroupOffset } from '../lib/selection-move';
import { deferCanvasAutosave } from '../lib/persistence';
import { resizeSelectionBy } from '../lib/node-geometry';
import { canvasBoundsStyle } from '../lib/canvas-dimensions';
import { RESIZE_HIT_SIZE, RESIZE_TARGET_GAP, resizeControlStyle } from '../lib/resize-controls';
import { condenseGuard } from '../lib/condense-guard';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { leaveRegionForObjectPick, useCanvasEditing, type SelectionRegionMode } from '../lib/canvas-editing';
import { isCanvasPanTarget, type SelectionRegion, type SelectionTarget } from '../lib/canvas-selection';
import { useT } from '../i18n';
import type { ThoughtNode } from '../types';
import ResizeGrip from './ResizeGrip';
import './SelectionResizeControls.css';

type Direction = 'move' | 'width' | 'height' | 'both';
type Gesture = { x: number; y: number; zoom: number; pointerId: number; direction: Direction; originals: ThoughtNode[]; changed: boolean; clickedId?: string; region: SelectionRegion | null; target: SelectionTarget; regionMode: SelectionRegionMode; resumeAutosave?: () => void; preview?: ReturnType<typeof beginSelectionMove>; offset?: { x: number; y: number } };

function resizeObjects(originals: ThoughtNode[], dx?: number, dy?: number) {
  const graph = useStore.getState();
  const next = resizeSelectionBy(graph.nodes, originals, dx, dy);
  if (next !== graph.nodes) graph.setNodes(next);
}

export default function SelectionResizeControls({ leftDragPans, onNodeContextMenu, projectPositions }: {
  projectPositions: (offset: GroupOffset | null) => void;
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
  const flow = useReactFlow();
  const zoom = useFlowStore(state => state.transform[2]);
  const snapToGrid = useFlowStore(state => state.snapToGrid);
  const snapGrid = useFlowStore(state => state.snapGrid);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const drawing = useFlowStore(state => state.userSelectionActive);
  const root = useFlowStore(state => state.domNode);
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  useLayoutEffect(() => () => {
    gesture.current?.resumeAutosave?.();
    gesture.current?.preview?.clear();
    gesture.current = null;
  }, [root]);
  const contextOrigin = useRef<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<Direction | null>(null);
  const t = useT();
  const geometryIds = region ? target === 'nodes' ? region.nodeIds : target === 'frames' ? region.frameIds : [] : ids;
  const selected = nodes.filter(node => geometryIds.includes(node.id) && !node.hidden && node.selectable !== false);
  const sizeObjects = !region || handleTarget === 'objects';
  const bounds = region && !sizeObjects ? region.rect : nodesRect(selected);
  const movable = region ? mode === 'editing' && selected.length > 0 : selected.length > 1;
  useLayoutEffect(() => {
    // Removing a captured handle need not deliver lostpointercapture to it.
    if (!ref.current && gesture.current) {
      gesture.current.resumeAutosave?.();
      gesture.current.preview?.clear();
      gesture.current = null;
      setActive(null);
    }
  });
  useLayoutEffect(() => {
    if (!root || !movable || drawing) return;
    root.dataset.groupMoveControls = '';
    return () => { delete root.dataset.groupMoveControls; };
  }, [root, movable, drawing]);
  const finish = (cancel = false) => {
    const drag = gesture.current;
    gesture.current = null;
    setActive(null);
    drag?.resumeAutosave?.();
    if (!drag?.changed) return;
    if (drag.direction === 'move') {
      flushSync(() => {
        drag.preview?.clear();
        if (cancel) {
          if (drag.regionMode === 'inactive' && drag.region) {
            const editing = useCanvasEditing.getState();
            editing.setSelectionRegion(drag.region, drag.regionMode);
            editing.setSelectionTarget(drag.target);
          }
          return;
        }
        const offset = drag.offset;
        if (!offset || (!offset.x && !offset.y)) return;
        const graph = useStore.getState();
        const moving = new Set(drag.originals.map(node => node.id));
        const nodes = translatedNodes(graph.nodes, { moving, ...offset });
        graph.pushHistory();
        const editing = useCanvasEditing.getState();
        if (drag.region && editing.selectionRegion === drag.region) {
          const rect = drag.region.rect;
          editing.setSelectionRegion({ ...drag.region, rect: { ...rect, x: rect.x + offset.x, y: rect.y + offset.y } }, editing.selectionRegionMode);
        }
        graph.setNodes(nodes);
        graph.pushHistory();
      });
      return;
    }
    if (cancel) {
      useCanvasEditing.getState().setSelectionRegion(drag.region, drag.regionMode);
      if (drag.region) useCanvasEditing.getState().setSelectionTarget(drag.target);
      const previous = new Map(drag.originals.map(node => [node.id, node]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const original = previous.get(node.id);
        if (!original) return node;
        return { ...node, width: original.width, height: original.height,
            data: { ...node.data, keepOverviewHeight: original.data.keepOverviewHeight, contentHeightIntent: original.data.contentHeightIntent,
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
  if (drawing || selected.length < (region ? 1 : 2) || !bounds) return null;
  const viewportPortal = root?.querySelector('.react-flow__viewport-portal');
  if (!viewportPortal) return null;
  const start = (event: PointerEvent<HTMLButtonElement>, direction: Direction) => {
    if (direction === 'move' && event.button === 2) contextOrigin.current = flow.getViewport();
    if (event.button !== 0 || gesture.current || (direction === 'move' && leftDragPans) || condenseGuard()) return;
    event.preventDefault(); event.stopPropagation();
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
    const moving = new Set(direction === 'move' ? resolveCarriedNodeIds(state.nodes, state.selectedNodeIds) : state.selectedNodeIds);
    const originals = state.nodes.filter(node => moving.has(node.id));
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const editing = useCanvasEditing.getState();
    gesture.current = { x: event.clientX, y: event.clientY, zoom, pointerId: event.pointerId, direction, originals, changed: false, clickedId,
      resumeAutosave: direction === 'move' ? deferCanvasAutosave() : undefined,
      region: editing.selectionRegion, target: editing.selectionTarget, regionMode: editing.selectionRegionMode };
    setActive(direction);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = drag.direction === 'height' ? undefined : (event.clientX - drag.x) / drag.zoom;
    const dy = drag.direction === 'width' ? undefined : (event.clientY - drag.y) / drag.zoom;
    if (!drag.changed && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    if (!drag.changed) {
      if (drag.direction !== 'move') useStore.getState().pushHistory();
      if (drag.region && drag.regionMode === 'inactive') useCanvasEditing.getState().setSelectionRegion(null);
    }
    drag.changed = true;
    if (drag.direction === 'move') {
      const anchor = drag.originals[0].position;
      const offsetX = snapToGrid ? Math.round((anchor.x + dx!) / snapGrid[0]) * snapGrid[0] - anchor.x : dx!;
      const offsetY = snapToGrid ? Math.round((anchor.y + dy!) / snapGrid[1]) * snapGrid[1] - anchor.y : dy!;
      if (drag.offset?.x === offsetX && drag.offset.y === offsetY) return;
      drag.offset = { x: offsetX, y: offsetY };
      drag.preview ??= beginSelectionMove(root!, drag.originals, useStore.getState(), projectPositions);
      flushSync(() => drag.preview!.paint(offsetX, offsetY));
    } else resizeObjects(drag.originals, dx, dy);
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
  return createPortal(<div ref={ref} data-type-surface="canvas-geometry" data-selection-resizer data-selection-region-surface={!region || undefined}
    role="group" aria-label={t('selection.region')} data-selection-gesture={active || undefined}
    data-single-selection-move={movable && selected.length === 1 || undefined} className="selection-resizer nodrag"
    style={canvasBoundsStyle(bounds)}>
    {movable && <button type="button" data-selection-move className={`selection-move-surface nodrag${active === 'move' ? ' is-moving' : ''}`}
      aria-label={t('selection.move')} onPointerDown={event => start(event, 'move')} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onContextMenu={event => {
        const origin = contextOrigin.current;
        contextOrigin.current = null;
        const { x, y } = flow.getViewport();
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
    {sizeObjects && (['width', 'height', 'both'] as const).map(direction => <button key={direction} type="button"
      hidden={connecting || (active !== direction && (
        direction === 'width' && bounds.height * zoom / 2 < RESIZE_HIT_SIZE + RESIZE_TARGET_GAP
        || direction === 'height' && bounds.width * zoom / 4 < RESIZE_HIT_SIZE + RESIZE_TARGET_GAP
        || direction === 'both' && Math.min(bounds.width, bounds.height) * zoom < RESIZE_HIT_SIZE + (region ? RESIZE_TARGET_GAP : 0)))}
      style={resizeControlStyle(zoom, true)} data-resize-active={active === direction || undefined}
      data-selection-resize={direction} className={`selection-resize-handle selection-resize-${direction} nodrag nopan`}
      aria-label={t(direction === 'width' ? 'selection.resizeWidth' : direction === 'height' ? 'selection.resizeHeight' : 'selection.resizeBoth')}
      onPointerDown={event => start(event, direction)} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const horizontal = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
        if ((!horizontal || direction === 'height') && (!vertical || direction === 'width')) return;
        event.preventDefault(); event.stopPropagation();
        if (condenseGuard()) return;
        if (region && mode !== 'editing') useCanvasEditing.getState().resumeSelectionRegion();
        if (!region && retained) useCanvasEditing.getState().setSelectionRegion(null);
        const step = event.shiftKey ? 10 : 1;
        const state = useStore.getState();
        state.pushHistory();
        resizeObjects(selected, horizontal && direction !== 'height' ? horizontal * step : undefined,
          vertical && direction !== 'width' ? vertical * step : undefined);
        state.pushHistory();
      }}><ResizeGrip direction={direction} /></button>)}
  </div>, viewportPortal);
}
