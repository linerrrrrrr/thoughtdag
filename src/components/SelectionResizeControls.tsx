import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useReactFlow, useViewport, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { isFrameNode, nodeRect, nodesRect, resolveCarriedNodeIds } from '../lib/frames';
import { useNodeDetail } from '../lib/node-detail';
import { beginSelectionMove, translatedNodes, type GroupOffset } from '../lib/selection-move';
import { deferCanvasAutosave } from '../lib/persistence';
import { createResizeGesture, restoreResizeGeometry } from '../lib/node-geometry';
import { canvasBoundsStyle, projectedBounds } from '../lib/canvas-dimensions';
import { canvasHistoryCommand } from '../lib/canvas-shortcuts';
import { useSelectionPortClips } from '../lib/selection-port-hits';
import { resizeControlStyle, resizeEdges, resizeEdgeAxes, type ResizeEdge } from '../lib/resize-controls';
import { condenseGuard } from '../lib/condense-guard';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { leaveRegionForObjectPick, useCanvasEditing, type SelectionRegionMode } from '../lib/canvas-editing';
import { isCanvasPanTarget, type SelectionRegion, type SelectionTarget } from '../lib/canvas-selection';
import { fmt, useT } from '../i18n';
import type { ThoughtNode } from '../types';
import SelectionSpringPad from './SelectionSpringPad';
import './NodeResizeControls.css';
import './SelectionResizeControls.css';

type Direction = 'move' | ResizeEdge;
type Snapshot = {
  originals: ThoughtNode[]; changed: boolean;
  resumeAutosave?: () => void; preview?: ReturnType<typeof beginSelectionMove>; offset?: { x: number; y: number };
  region: SelectionRegion | null; target: SelectionTarget; regionMode: SelectionRegionMode;
};
type ResizeSession = ReturnType<typeof createResizeGesture>;
type PointerOrigin = {
  x: number; y: number; zoom: number; pointerId: number; clickedId?: string;
  lastX: number; lastY: number; engaged: boolean;
};
type ResizeAction = Snapshot & { resize: ResizeSession };
type Gesture =
  | (Snapshot & PointerOrigin & { direction: 'move' })
  | (ResizeAction & PointerOrigin & { direction: ResizeEdge })
  | (ResizeAction & { direction: 'pad' });

function headerActionAt(x: number, y: number) {
  const front = document.elementsFromPoint(x, y).find(element => element.closest('.react-flow__node'));
  return front?.closest<HTMLButtonElement>('button[data-node-header-delete], button[data-node-header-menu]');
}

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

function beginChange(drag: Snapshot) {
  if (drag.changed) return;
  useStore.getState().pushHistory();
  if (drag.region && drag.regionMode === 'inactive') useCanvasEditing.getState().setSelectionRegion(null);
  drag.changed = true;
}

function advanceResize(drag: ResizeAction, dx: number, dy: number, direction?: { x: number; y: number }) {
  const graph = useStore.getState();
  const next = drag.resize.advance(graph.nodes, dx, dy, direction);
  if (next === graph.nodes) return;
  beginChange(drag);
  graph.setNodes(next);
}

function dimensionRange(low: number, high: number) {
  const min = Math.round(low);
  const max = Math.round(high);
  return min === max ? String(min) : `${min}–${max}`;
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
  const { x, y, zoom } = useViewport();
  const detail = useNodeDetail();
  const snapToGrid = useFlowStore(state => state.snapToGrid);
  const snapGrid = useFlowStore(state => state.snapGrid);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const drawing = useFlowStore(state => state.userSelectionActive);
  const root = useFlowStore(state => state.domNode);
  const pane = root?.querySelector<HTMLElement>('.react-flow__pane');
  const paneHeight = useFlowStore(state => state.height);
  const paneWidth = useFlowStore(state => state.width);
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const headerPress = useRef<{ button: HTMLButtonElement; x: number; y: number; pointerId: number } | null>(null);
  useLayoutEffect(() => () => {
    gesture.current?.resumeAutosave?.();
    gesture.current?.preview?.clear();
    gesture.current = null;
  }, [root]);
  const contextOrigin = useRef<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<Gesture['direction'] | null>(null);
  const t = useT();
  const geometryIds = new Set(region ? target === 'nodes' ? region.nodeIds : target === 'frames' ? region.frameIds : [] : ids);
  const selected = nodes.filter(node => geometryIds.has(node.id) && !node.hidden && node.selectable !== false);
  const sizeObjects = !region || handleTarget === 'objects';
  const bounds = region && !sizeObjects ? region.rect : nodesRect(selected);
  const movable = region ? mode === 'editing' && selected.length > 0 : selected.length > 1;
  const multiple = selected.length > 1;
  const clips = useSelectionPortClips(ids, movable && !multiple && !drawing && !active && !connecting, bounds, zoom, true);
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
      if (drag.region && drag.regionMode === 'inactive') {
        useCanvasEditing.getState().setSelectionRegion(drag.region, drag.regionMode);
        if (drag.region) useCanvasEditing.getState().setSelectionTarget(drag.target);
      }
      const previous = new Map(drag.originals.map(node => [node.id, node]));
      useStore.setState(state => ({ nodes: state.nodes.map(node => {
        const original = previous.get(node.id);
        if (!original) return node;
        return restoreResizeGeometry(node, original);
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
  useDismissableLayer({ open: active !== null && active !== 'pad', refs: [ref], priority: 10, dismissOnOutside: false, restoreFocus: false, onDismiss: () => finish(true) });
  if (drawing || selected.length < (region ? 1 : 2) || !bounds || !pane) return null;
  const viewportPortal = root?.querySelector('.react-flow__viewport-portal');
  if (!viewportPortal) return null;
  const screen = projectedBounds(bounds, x, y, zoom);
  const snapshot = (originals: ThoughtNode[]): Snapshot => {
    const editing = useCanvasEditing.getState();
    return { originals, changed: false, region: editing.selectionRegion, target: editing.selectionTarget, regionMode: editing.selectionRegionMode };
  };
  const beginResize = (edge: ResizeEdge) => {
    const { originals, overviewIds } = resizeBasis(pane, selected, zoom, detail);
    return { ...snapshot(originals), resize: createResizeGesture(originals, edge, overviewIds) };
  };
  const start = (event: PointerEvent<HTMLButtonElement>, direction: Direction) => {
    headerPress.current = null;
    if (direction === 'move' && event.button === 2) contextOrigin.current = flow.getViewport();
    if (event.button !== 0 || gesture.current) return;
    // A single selected card keeps its visible header actions available.
    // Multi-selection controls own those points instead.
    if (!multiple && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const button = headerActionAt(event.clientX, event.clientY);
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        headerPress.current = { button, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }
    if ((direction === 'move' && leftDragPans) || condenseGuard()) return;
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
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointer = { x: event.clientX, y: event.clientY, zoom, pointerId: event.pointerId, lastX: 0, lastY: 0, engaged: false, clickedId };
    if (direction === 'move') {
      const moving = new Set(resolveCarriedNodeIds(state.nodes, state.selectedNodeIds));
      gesture.current = { ...pointer, direction, ...snapshot(state.nodes.filter(node => moving.has(node.id))),
        resumeAutosave: deferCanvasAutosave() };
    } else gesture.current = { ...pointer, direction, ...beginResize(direction) };
    setActive(direction);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const press = headerPress.current;
    if (press?.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 3) headerPress.current = null;
    const drag = gesture.current;
    if (!drag || drag.direction === 'pad' || event.pointerId !== drag.pointerId) return;
    const axes = drag.direction === 'move' ? { x: 1, y: 1 } : resizeEdgeAxes(drag.direction);
    const dx = axes.x ? (event.clientX - drag.x) / drag.zoom : 0;
    const dy = axes.y ? (event.clientY - drag.y) / drag.zoom : 0;
    if (!drag.engaged && Math.hypot(dx, dy) * drag.zoom < 3) return;
    drag.engaged = true;
    if (drag.direction === 'move') {
      if (!drag.changed && drag.region && drag.regionMode === 'inactive') useCanvasEditing.getState().setSelectionRegion(null);
      drag.changed = true;
      const anchor = drag.originals[0].position;
      const offsetX = snapToGrid ? Math.round((anchor.x + dx) / snapGrid[0]) * snapGrid[0] - anchor.x : dx;
      const offsetY = snapToGrid ? Math.round((anchor.y + dy) / snapGrid[1]) * snapGrid[1] - anchor.y : dy;
      if (drag.offset?.x === offsetX && drag.offset.y === offsetY) return;
      drag.offset = { x: offsetX, y: offsetY };
      drag.preview ??= beginSelectionMove(root!, drag.originals, useStore.getState(), projectPositions);
      flushSync(() => drag.preview!.paint(offsetX, offsetY));
    } else {
      advanceResize(drag, dx - drag.lastX, dy - drag.lastY);
      drag.lastX = dx;
      drag.lastY = dy;
    }
  };
  const clickSurface = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const press = headerPress.current;
    headerPress.current = null;
    if (press && event.detail > 0 && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 3
      && headerActionAt(event.clientX, event.clientY) === press.button) press.button.click();
  };
  const nudge = (edge: ResizeEdge, dx: number, dy: number) => {
    if (gesture.current || condenseGuard()) return;
    const drag = beginResize(edge);
    advanceResize(drag, dx, dy);
    if (drag.changed) useStore.getState().pushHistory();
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
    nudge(edge, horizontal * step, vertical * step);
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    const drag = gesture.current;
    if (!drag || drag.direction === 'pad' || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    if (!cancel) move(event);
    const clickedId = !cancel && !drag.changed ? drag.clickedId : undefined;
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
    const rect = nodeRect(node);
    const box = projectedBounds(rect, x, y, zoom);
    if (!active && (box.left + box.width < 0 || box.top + box.height < 0 || box.left > paneWidth || box.top > paneHeight)) return [];
    return [{ id: node.id, box, style: { left: rect.x - bounds.x, top: rect.y - bounds.y, width: rect.width, height: rect.height } }];
  });
  const boundaries = sizeObjects ? [
    { id: '', style: { left: 0, top: 0, width: '100%', height: '100%' } },
    ...(selected.length > 1 ? memberSurfaces : []),
  ] : memberSurfaces;
  const onScreen = screen.left < paneWidth && screen.left + screen.width > 0 && screen.top < paneHeight && screen.top + screen.height > 0;
  const showPad = !!region && mode === 'editing' && !connecting && (onScreen || active === 'pad');
  let padStatus = '';
  if (showPad && active !== 'pad') {
    let minWidth = Infinity, maxWidth = 0, minHeight = Infinity, maxHeight = 0;
    for (const node of selected) {
      const rect = nodeRect(node);
      minWidth = Math.min(minWidth, rect.width);
      maxWidth = Math.max(maxWidth, rect.width);
      minHeight = Math.min(minHeight, rect.height);
      maxHeight = Math.max(maxHeight, rect.height);
    }
    padStatus = fmt(t('selection.padDimensions'), { width: dimensionRange(minWidth, maxWidth), height: dimensionRange(minHeight, maxHeight) });
  }
  return createPortal(<div ref={ref} data-type-surface="canvas-geometry" data-selection-resizer data-selection-region-surface={!region || undefined}
    onPointerCancelCapture={() => { headerPress.current = null; }}
    role="group" aria-label={t('selection.region')} data-selection-gesture={active || undefined}
    data-selection-multiple={multiple || undefined}
    data-single-selection-move={movable && selected.length === 1 || undefined} className="selection-resizer nodrag"
    style={canvasBoundsStyle(bounds)}>
    {movable && !connecting && <button type="button" data-selection-move data-tooltip="" style={{ clipPath: clips.surface }}
      className={`selection-move-surface nodrag${active === 'move' ? ' is-moving' : ''}`}
      aria-label={t('selection.move')} onPointerDown={event => start(event, 'move')} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={clickSurface} onDoubleClick={event => event.stopPropagation()}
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
    {!connecting && (!region || mode === 'editing' || sizeObjects && mode !== 'inactive') && boundaries.map(({ id, style }, index) =>
      <div key={id} data-selection-shape-edges data-shape-node-id={id || undefined}
        style={{ ...resizeControlStyle(zoom, true), ...style, clipPath: id ? clips.byMember.get(id) : clips.surface }}>
        {resizeEdges.map(edge => {
          const axis = edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : edge;
          return <button key={edge} type="button" tabIndex={index ? -1 : 0}
            className="shape-resize-handle react-flow__resize-control nodrag nopan" data-resize-edge={edge} data-selection-resize={!sizeObjects || !id ? axis : undefined}
            data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
              : edge === 'top-right' || edge === 'bottom-left' ? 'resize-antidiagonal' : 'resize-diagonal'}
            aria-label={t(`resizeEdge.${edge}`)} data-tooltip="" data-resize-active={active === edge || undefined}
            onPointerDown={event => start(event, edge)} onPointerMove={move}
            onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
            onClick={clickSurface} onDoubleClick={event => event.stopPropagation()}
            onKeyDown={event => resizeWithKeys(event, edge)} />;
        })}
      </div>)}
    {showPad && <SelectionSpringPad key={JSON.stringify([target, ...selected.map(node => node.id)])}
      pane={pane} screen={screen} zoom={zoom} members={memberSurfaces.map(member => member.box)}
      paneWidth={paneWidth} paneHeight={paneHeight} status={padStatus}
      onStart={() => {
        if (gesture.current || condenseGuard()) return false;
        gesture.current = { direction: 'pad', ...beginResize('bottom-right') };
        setActive('pad');
        return true;
      }}
      onStep={(dx, dy, direction) => {
        const drag = gesture.current;
        if (drag?.direction === 'pad') advanceResize(drag, dx, dy, direction);
      }}
      onFinish={cancel => { if (gesture.current?.direction === 'pad') finish(cancel); }}
      onNudge={(dx, dy) => nudge('bottom-right', dx, dy)} />}
  </div>, viewportPortal);
}
