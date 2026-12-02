import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useViewport, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { nodesRect, resolveCarriedNodeIds } from '../lib/frames';
import { effectiveNodeGeometry, resizeSelectionBy } from '../lib/node-geometry';
import { projectedBounds } from '../lib/canvas-dimensions';
import { placeSelectionPad, useSelectionPadObstacles } from '../lib/selection-pad-placement';
import { createSizePadMotion, padCenter } from '../lib/selection-size-pad';
import { canvasHistoryCommand } from '../lib/canvas-shortcuts';
import { RESIZE_HIT_SIZE, RESIZE_TARGET_GAP, resizeControlStyle } from '../lib/resize-controls';
import { condenseGuard } from '../lib/condense-guard';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { leaveRegionForObjectPick, useCanvasEditing, type SelectionRegionMode } from '../lib/canvas-editing';
import { isCanvasPanTarget, type SelectionRegion, type SelectionTarget } from '../lib/canvas-selection';
import { fmt, useT } from '../i18n';
import type { ThoughtNode } from '../types';
import ResizeGrip from './ResizeGrip';
import './SelectionResizeControls.css';

type Direction = 'move' | 'width' | 'height' | 'both' | 'pad';
type Gesture = {
  x: number; y: number; zoom: number; pointerId: number;
  direction: Direction; originals: ThoughtNode[]; changed: boolean; clickedId?: string;
  region: SelectionRegion | null; target: SelectionTarget; regionMode: SelectionRegionMode;
  pad?: ReturnType<typeof createSizePadMotion>;
};

// Screen-space dimensions keep the pad usable even on a zoomed-out marquee.
const padSize = 64;
const padGap = 6;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), max);
// The trial URLs select a visual treatment without changing a canvas or its preferences.
const requestedPadStyle = new URLSearchParams(window.location.search).get('sizePad');
const padStyle = requestedPadStyle === 'cross' || requestedPadStyle === 'dot' ? requestedPadStyle : 'ticks';

function resizeObjects(originals: ThoughtNode[], dx?: number, dy?: number) {
  const graph = useStore.getState();
  const next = resizeSelectionBy(graph.nodes, originals, dx, dy);
  if (next !== graph.nodes) graph.setNodes(next);
}

function dimensionRange(values: number[]) {
  const low = Math.round(Math.min(...values));
  const high = Math.round(Math.max(...values));
  return low === high ? String(low) : `${low}–${high}`;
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
  const [padAnchor, setPadAnchor] = useState<{ x: number; y: number } | null>(null);
  const [padPoint, setPadPoint] = useState(padCenter);
  const [padFocused, setPadFocused] = useState(false);
  const padStatusId = useId();
  const t = useT();
  const geometryIds = region ? target === 'nodes' ? region.nodeIds : target === 'frames' ? region.frameIds : [] : ids;
  const selected = nodes.filter(node => geometryIds.includes(node.id) && !node.hidden && node.selectable !== false);
  const sizeObjects = !region || handleTarget === 'objects';
  const bounds = region && !sizeObjects ? region.rect : nodesRect(selected);
  const movable = region ? mode === 'editing' && selected.length > 0 : selected.length > 1;
  const padRegion = mode === 'editing' && !drawing && !connecting && selected.length > 0 ? region : null;
  const padObstacles = useSelectionPadObstacles(padRegion ? pane : null);
  const finish = useCallback((cancel = false) => {
    const drag = gesture.current;
    gesture.current = null;
    setActive(null);
    if (drag?.pad) {
      drag.pad.stop();
      setPadAnchor(null);
      setPadPoint(padCenter);
    }
    if (!drag?.changed) return;
    if (cancel) {
      if (!drag.pad) {
        useCanvasEditing.getState().setSelectionRegion(drag.region, drag.regionMode);
        if (drag.region) useCanvasEditing.getState().setSelectionTarget(drag.target);
      }
      const previous = new Map(drag.originals.map(node => [node.id, node]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const original = previous.get(node.id);
        if (!original) return node;
        return drag.direction === 'move' ? { ...node, position: original.position }
          : { ...node, width: original.width, height: original.height,
            data: { ...node.data, keepOverviewHeight: original.data.keepOverviewHeight, contentHeightIntent: original.data.contentHeightIntent,
              fitContentHeight: original.data.fitContentHeight } };
      }) }));
    } else useStore.getState().pushHistory();
  }, [setPadPoint]);
  useLayoutEffect(() => {
    if (!padRegion) return;
    const stopPad = () => {
      if (gesture.current?.pad) finish();
      else setPadPoint(padCenter);
    };
    const onVisibility = () => { if (document.hidden) stopPad(); };
    window.addEventListener('blur', stopPad);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', stopPad);
      document.removeEventListener('visibilitychange', onVisibility);
      stopPad();
    };
  }, [padRegion, target, finish]);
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
  const right = screen.left + screen.width;
  const bottom = screen.top + screen.height;
  const gripRadius = RESIZE_HIT_SIZE / 2;
  const cornerClearance = gripRadius + RESIZE_TARGET_GAP;
  const cornerGrip = { left: right - gripRadius, right: right + gripRadius,
    top: bottom - gripRadius, bottom: bottom + gripRadius };
  const { x: padLeft, y: padTop } = padAnchor ?? placeSelectionPad({
    x: clamp(right - padSize, padGap, paneWidth - padSize - padGap),
    y: clamp(bottom + cornerClearance + padSize <= paneHeight
      ? bottom + cornerClearance : bottom - padSize - cornerClearance, padGap, paneHeight - padSize - padGap),
  }, paneWidth, paneHeight, padSize, RESIZE_TARGET_GAP, [...padObstacles, cornerGrip]);
  const onScreen = screen.left < paneWidth && screen.left + screen.width > 0 && screen.top < paneHeight && bottom > 0;
  const start = (event: PointerEvent<HTMLButtonElement>, direction: Direction) => {
    if (direction === 'move' && event.button === 2) contextOrigin.current = { x, y };
    if (event.button !== 0 || gesture.current || (direction === 'move' && leftDragPans) || condenseGuard()) return;
    // Let the pad's native pointer focus keep the keyboard outline out of a drag.
    if (direction !== 'pad') event.preventDefault();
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
    const originals = moving ? state.nodes.filter(node => moving.has(node.id)) : selected;
    if (direction !== 'pad') event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const editing = useCanvasEditing.getState();
    const drag: Gesture = { x: event.clientX, y: event.clientY, zoom, pointerId: event.pointerId, direction, originals, changed: false, clickedId,
      region: editing.selectionRegion, target: editing.selectionTarget, regionMode: editing.selectionRegionMode };
    gesture.current = drag;
    setActive(direction);
    if (direction === 'pad') {
      const members = new Set(originals.map(node => node.id));
      drag.pad = createSizePadMotion(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY, (dx, dy, velocity) => {
        const graph = useStore.getState();
        // Increment from the actual size each tick so reversal works immediately at a size limit.
        const live = graph.nodes.filter(node => members.has(node.id));
        const next = resizeSelectionBy(graph.nodes, live, dx || undefined, dy || undefined, velocity);
        if (next === graph.nodes) return;
        if (!drag.changed) graph.pushHistory();
        drag.changed = true;
        graph.setNodes(next);
      });
      setPadAnchor({ x: padLeft, y: padTop });
      setPadPoint(drag.pad.point(event.clientX, event.clientY));
    }
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.pad) {
      setPadPoint(drag.pad.point(event.clientX, event.clientY));
      return;
    }
    const dx = drag.direction === 'height' ? undefined : (event.clientX - drag.x) / drag.zoom;
    const dy = drag.direction === 'width' ? undefined : (event.clientY - drag.y) / drag.zoom;
    if (!drag.changed && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    if (!drag.changed) {
      useStore.getState().pushHistory();
      if (drag.region && drag.regionMode === 'inactive') useCanvasEditing.getState().setSelectionRegion(null);
    }
    drag.changed = true;
    if (drag.direction === 'move') {
      const anchor = drag.originals[0].position;
      const offsetX = snapToGrid ? Math.round((anchor.x + dx!) / snapGrid[0]) * snapGrid[0] - anchor.x : dx!;
      const offsetY = snapToGrid ? Math.round((anchor.y + dy!) / snapGrid[1]) * snapGrid[1] - anchor.y : dy!;
      const positions = new Map(drag.originals.map(node => [node.id, { x: node.position.x + offsetX, y: node.position.y + offsetY }]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const position = positions.get(node.id);
        return position ? { ...node, position } : node;
      }) }));
    } else resizeObjects(drag.originals, dx, dy);
  };
  const resizeWithKeys = (event: KeyboardEvent<HTMLButtonElement>, direction: Exclude<Direction, 'move'>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (gesture.current) {
      // Let the canvas shortcut undo the completed hold in one step.
      if (gesture.current.pad && canvasHistoryCommand(event)) finish();
      return;
    }
    const horizontal = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if ((!horizontal || direction === 'height') && (!vertical || direction === 'width')) return;
    event.preventDefault(); event.stopPropagation();
    if (condenseGuard()) return;
    if (region && mode !== 'editing') useCanvasEditing.getState().resumeSelectionRegion();
    if (!region && retained) useCanvasEditing.getState().setSelectionRegion(null);
    if (direction === 'pad') {
      setPadPoint({ x: 0.5 + horizontal * 0.25, y: 0.5 + vertical * 0.25, axis: horizontal ? 'x' : 'y' });
    }
    const step = event.shiftKey ? 10 : 1;
    const state = useStore.getState();
    state.pushHistory();
    resizeObjects(selected, horizontal && direction !== 'height' ? horizontal * step : undefined,
      vertical && direction !== 'width' ? vertical * step * (direction === 'pad' ? -1 : 1) : undefined);
    state.pushHistory();
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (event.pointerId !== gesture.current?.pointerId) return;
    event.stopPropagation();
    if (!cancel) {
      if (gesture.current.pad) gesture.current.pad.flush();
      else move(event);
    }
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
  // Announce the actual constrained dimensions after a step or a completed drag.
  const sizes = padFocused && active !== 'pad' ? selected.map(effectiveNodeGeometry) : [];
  const padStatus = sizes.length ? fmt(t('selection.padDimensions'), {
    width: dimensionRange(sizes.map(size => size.width)), height: dimensionRange(sizes.map(size => size.height)),
  }) : '';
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
    {sizeObjects && (['width', 'height', 'both'] as const).map(direction => <button key={direction} type="button"
      hidden={connecting || (active !== direction && (
        direction === 'width' && bounds.height * zoom / 2 < RESIZE_HIT_SIZE + RESIZE_TARGET_GAP
        || direction === 'height' && bounds.width * zoom / 4 < RESIZE_HIT_SIZE + RESIZE_TARGET_GAP
        || direction === 'both' && Math.min(bounds.width, bounds.height) * zoom < RESIZE_HIT_SIZE + (region ? RESIZE_TARGET_GAP : 0)))}
      style={resizeControlStyle(zoom)} data-resize-active={active === direction || undefined}
      data-selection-resize={direction} className={`selection-resize-handle selection-resize-${direction} nodrag nopan`}
      aria-label={t(direction === 'width' ? 'selection.resizeWidth' : direction === 'height' ? 'selection.resizeHeight' : 'selection.resizeBoth')}
      onPointerDown={event => start(event, direction)} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => resizeWithKeys(event, direction)}><ResizeGrip direction={direction} /></button>)}
    {region && mode === 'editing' && !connecting && (onScreen || active === 'pad') &&
      <><button type="button" data-selection-size-pad className="selection-size-pad nodrag nopan"
        data-pad-style={padStyle} data-pad-axis={padPoint.axis}
        aria-label={t('selection.sizePad')} aria-describedby={padStatusId}
        data-cursor={active === 'pad' ? 'dragging' : 'crosshair'}
        style={{ left: padLeft - screen.left, top: padTop - screen.top, width: padSize, height: padSize,
          '--pad-x': `${padPoint.x * 100}%`, '--pad-y': `${padPoint.y * 100}%`,
          '--pad-angle': `${Math.atan2(padPoint.y - 0.5, padPoint.x - 0.5)}rad` } as CSSProperties}
        onPointerDown={event => start(event, 'pad')} onPointerMove={move}
        onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
        onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
        onFocus={() => setPadFocused(true)} onBlur={() => {
          setPadFocused(false);
          if (gesture.current?.pad) finish();
          else setPadPoint(padCenter);
        }}
        onKeyUp={event => {
          if (!gesture.current?.pad && event.key.startsWith('Arrow')) setPadPoint(padCenter);
        }}
        onKeyDown={event => resizeWithKeys(event, 'pad')}>
        <span className="selection-size-pad-grid" aria-hidden="true"><span className="selection-size-pad-thumb" /></span>
      </button>
      <output id={padStatusId} data-selection-size-status data-type-surface="canvas-screen-tools"
        className="sr-only" aria-live="polite" aria-atomic="true">{padStatus}</output></>}
  </div>, pane);
}
