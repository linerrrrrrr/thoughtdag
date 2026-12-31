import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, useViewport, useStoreApi, useStore as useFlowStore } from '@xyflow/react';
import { useStore } from '../store';
import { isFrameNode, nodeRect, resolveCarriedNodeIds, type Rect } from '../lib/frames';
import { useNodeDetail } from '../lib/node-detail';
import { type GroupOffset } from '../lib/selection-move';
import { movingWithChildren, translateMovingNodes } from '../lib/canvas-alignment-scene';
import { lastGeometryPick, rememberGeometryPick, useCanvasGeometry } from '../lib/canvas-geometry-session';
import { startCanvasMove } from '../lib/canvas-move-gesture';
import { resizePointerSamples, startCanvasResize } from '../lib/canvas-resize-gesture';
import { createResizeGesture, renderResizeNodes } from '../lib/node-geometry';
import { canvasBoundsStyle, projectedBounds } from '../lib/canvas-dimensions';
import { browserZoom } from '../lib/ui-scale';
import { useCanvasStateAttribute } from '../lib/use-canvas-state-attribute';
import { useSelectionPortClips } from '../lib/selection-port-hits';
import { resizeControlStyle, resizeEdges, resizeEdgeAxes, type ResizeEdge } from '../lib/resize-controls';
import { condenseGuard } from '../lib/condense-guard';
import { selectionLayerPriority, useDismissableLayer } from '../lib/use-dismissable-layer';
import { toggleNodeSelection, useCanvasEditing } from '../lib/canvas-editing';
import { canvasObjectTarget, fittedSelectionBounds, hasSelectionModifier, isCanvasPanTarget, isNodeCreationTarget, resolveSelectionGeometry } from '../lib/canvas-selection';
import { fmt, useT } from '../i18n';
import type { ThoughtNode } from '../types';
import SelectionSpringPad from './SelectionSpringPad';
import SelectionRegionResizeHandle from './SelectionRegionResizeHandle';
import './NodeResizeControls.css';
import './SelectionResizeControls.css';

type Direction = 'move' | ResizeEdge;
type ResizeSession = NonNullable<ReturnType<typeof startCanvasResize>>;
type PointerOrigin = { pointerId: number; clickedId?: string };
type Gesture =
  | (PointerOrigin & { direction: 'move'; session: NonNullable<ReturnType<typeof startCanvasMove>> })
  | (PointerOrigin & { direction: ResizeEdge; session: ResizeSession })
  | { direction: 'pad'; session: ResizeSession };

function nodeHitAt(x: number, y: number) {
  // Frame wrappers pass through pointer events. Their title and border still receive hits.
  return document.elementsFromPoint(x, y).find(element => element.closest('.react-flow__node'));
}

function headerActionAt(x: number, y: number) {
  return nodeHitAt(x, y)?.closest<HTMLButtonElement>('button[data-node-header-delete], button[data-node-header-menu]');
}

function resizeBasis(pane: HTMLElement, selected: ThoughtNode[], zoom: number, detail: ReturnType<typeof useNodeDetail>) {
  const overviewIds = new Set<string>();
  const elements = new Map(Array.from(pane.querySelectorAll<HTMLElement>('.react-flow__node[data-id]'),
    element => [element.dataset.id, element] as const));
  const originals = selected.map(node => {
    const element = elements.get(node.id);
    if (!element) {
      // A hidden or newly inserted member may still lack a mounted card.
      // Use its last measurement and the same locked or automatic detail tier.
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

function dimensionRange(low: number, high: number) {
  const min = Math.round(low);
  const max = Math.round(high);
  return min === max ? String(min) : `${min}–${max}`;
}

export default function SelectionResizeControls({ leftDragPans, onNodeContextMenu, projectPositions }: {
  projectPositions?: (offset: GroupOffset | null) => void;
  leftDragPans: boolean;
  onNodeContextMenu: (event: MouseEvent, node: { id: string }) => void;
}) {
  const nodes = useStore(state => state.nodes);
  const ids = useStore(state => state.selectedNodeIds);
  const hasSelectedEdges = useStore(state => state.edges.some(edge => edge.selected && !edge.hidden));
  const retained = useCanvasEditing(state => state.selectionRegion);
  const mode = useCanvasEditing(state => state.selectionRegionMode);
  const target = useCanvasEditing(state => state.selectionTarget);
  const [rangePreview, setRangePreview] = useState<Rect | null>(null);
  // An independently picked node or multi-selection owns its own geometry,
  // while clicking the parked marquee can resume the earlier range.
  const region = mode === 'inactive' && (ids.length || hasSelectedEdges) ? null : retained;
  const flow = useReactFlow();
  const flowStore = useStoreApi<ThoughtNode>();
  const { x, y, zoom } = useViewport();
  // Lay out the pad and its clearances in page pixels. Pointer deltas still
  // use the full projection because the browser reports client coordinates.
  const scale = browserZoom.getState();
  const logicalZoom = zoom / scale;
  const detail = useNodeDetail();
  const snapToGrid = useFlowStore(state => state.snapToGrid);
  const snapGrid = useFlowStore(state => state.snapGrid);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const drawing = useFlowStore(state => state.userSelectionActive);
  const root = useFlowStore(state => state.domNode);
  const sizes = useCanvasGeometry(state => state.session?.root === root ? state.sizes : null);
  const presented = useMemo(() => renderResizeNodes(nodes, sizes), [nodes, sizes]);
  const pane = root?.querySelector<HTMLElement>('.react-flow__pane');
  const paneHeight = useFlowStore(state => state.height) / scale;
  const paneWidth = useFlowStore(state => state.width) / scale;
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const headerPress = useRef<{ button: HTMLButtonElement; x: number; y: number; pointerId: number } | null>(null);
  useLayoutEffect(() => () => gesture.current?.session.finish(true), [root]);
  const contextOrigin = useRef<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<Gesture['direction'] | null>(null);
  const t = useT();
  const { move: moveRoots, resize: resizeTargets } = useMemo(() => resolveSelectionGeometry(presented, ids, region, target),
    [presented, ids, region, target]);
  const multiple = moveRoots.length > 1;
  const bounds = region?.rect ?? rangePreview ?? fittedSelectionBounds(moveRoots, logicalZoom);
  const movable = region ? mode === 'editing' && moveRoots.length > 0 : multiple;
  const clips = useSelectionPortClips(ids, movable && !multiple && !drawing && !active && !connecting, bounds, zoom, true);
  const viewportPortal = !drawing && moveRoots.length >= (region ? 1 : 2) && bounds && pane
    ? root?.querySelector('.react-flow__viewport-portal') : null;
  useLayoutEffect(() => {
    // Removing a captured handle need not deliver lostpointercapture to it.
    if (!viewportPortal || connecting) gesture.current?.session.finish(true);
  }, [viewportPortal, connecting]);
  const controls = viewportPortal ? root : null;
  useCanvasStateAttribute(controls, 'data-group-controls', multiple ? 'multiple' : 'single');
  useCanvasStateAttribute(controls, 'data-group-move-controls', movable);
  useCanvasStateAttribute(controls, 'data-group-resizing', !!active && active !== 'move');
  useDismissableLayer({
    open: !drawing && multiple && !region, refs: [ref], priority: selectionLayerPriority.selection, restoreFocus: false, independentOutside: true,
    onDismiss: () => {
      useStore.getState().setSelectedNodeIds([]);
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
    },
    // The selection's own editing controls form one interaction boundary.
    // Additive gestures must retain the old selection until React Flow reads it.
    ignoreOutside: event => !!gesture.current || hasSelectionModifier(event) || isCanvasPanTarget(event.target) || isNodeCreationTarget(event.target)
      // Keep the picks until the canvas can consume the outside press.
      || (!!canvasObjectTarget(event.target) && moveRoots.some(node => !isFrameNode(node)))
      || event.target instanceof Element && !!event.target.closest('[data-selection-region-grips], [data-selection-toolbar], [data-selection-menu], [data-selection-target-control], [data-layout-quick], [data-canvas-layout-entry], [data-canvas-layout-panel], [data-node-details], [data-node-details-close]'),
  });
  if (!bounds || !pane || !viewportPortal || !root) return null;
  const project = (rect: Rect) => projectedBounds(rect, x / scale, y / scale, logicalZoom);
  const screen = project(bounds);
  const carried = (graphNodes: ThoughtNode[]) => resolveCarriedNodeIds(graphNodes, moveRoots.map(node => node.id));
  const clearParkedRegion = () => { if (mode === 'inactive' && retained) useCanvasEditing.getState().setSelectionRegion(null); };
  const start = (event: PointerEvent<HTMLButtonElement>, direction: Direction, memberId?: string) => {
    headerPress.current = null;
    if (direction === 'move' && event.button === 2) contextOrigin.current = flow.getViewport();
    if (event.button !== 0 || gesture.current) return;
    // A single selected card keeps its visible header actions available.
    // Multi-selection controls own those points instead.
    const additive = hasSelectionModifier(event);
    if (!multiple && !additive) {
      const button = headerActionAt(event.clientX, event.clientY);
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        headerPress.current = { button, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }
    if ((direction === 'move' && leftDragPans && !additive) || condenseGuard()) return;
    event.preventDefault();
    event.stopPropagation();
    const clickedId = direction === 'move'
      ? nodeHitAt(event.clientX, event.clientY)?.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined;
    if (additive) {
      const id = memberId ?? clickedId;
      if (id) { rememberGeometryPick(root, id); toggleNodeSelection(id); }
      return;
    }
    if (region && mode !== 'editing') useCanvasEditing.getState().resumeSelectionRegion();
    const button = event.currentTarget, pointerId = event.pointerId;
    const pointer = { x: event.clientX, y: event.clientY };
    const done = () => {
      gesture.current = null;
      setActive(null);
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
    };
    if (direction === 'move') {
      const nodes = useStore.getState().nodes;
      const roots = carried(nodes);
      const anchor = nodes.find(node => roots.includes(node.id));
      if (!anchor) return;
      const session = startCanvasMove({ flow: flowStore, roots, anchor, pointer, threshold: 3, held: false,
        grid: snapToGrid ? snapGrid : undefined, region, regionMode: mode, target, projectPositions,
        finish: (cancel, engaged) => { done(); if (!cancel && engaged) clearParkedRegion(); } });
      if (!session) return;
      gesture.current = { pointerId, clickedId, direction, session };
    } else {
      const { originals, overviewIds } = resizeBasis(root, resizeTargets, zoom, detail);
      const session = startCanvasResize({ flow: flowStore, originals, overviewIds, primaryId: memberId!, edge: direction, pointer,
        finish: cancel => { done(); if (!cancel) clearParkedRegion(); } });
      if (!session) return;
      gesture.current = { pointerId, direction, session };
    }
    button.focus({ preventScroll: true });
    button.setPointerCapture(pointerId);
    setActive(direction);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const press = headerPress.current;
    if (press?.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 3) headerPress.current = null;
    const drag = gesture.current;
    if (!drag || drag.direction === 'pad' || event.pointerId !== drag.pointerId) return;
    if (drag.direction === 'move') drag.session.step({ x: event.clientX, y: event.clientY });
    else drag.session.samples(resizePointerSamples(event.nativeEvent));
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
    const { originals, overviewIds } = resizeBasis(root, resizeTargets, zoom, detail);
    const graph = useStore.getState();
    const next = createResizeGesture(originals, edge, overviewIds).advance(graph.nodes, dx, dy);
    if (next === graph.nodes) return;
    graph.pushHistory();
    clearParkedRegion();
    graph.setNodes(next);
    graph.pushHistory();
  };
  const resizeWithKeys = (event: KeyboardEvent<HTMLButtonElement>, edge: ResizeEdge) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (gesture.current) return;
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
    const clickedId = !cancel && drag.direction === 'move' && !drag.session.engaged ? drag.clickedId : undefined;
    drag.session.finish(cancel);
    // A click drills into a selected node; a drag still moves the whole selection.
    if (clickedId) {
      rememberGeometryPick(root, clickedId);
      useCanvasEditing.getState().detachSelectionRegion();
      useCanvasEditing.getState().requestProperties();
      useStore.setState(state => ({ edges: state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge) }));
      useStore.getState().setSelectedNodeId(clickedId);
    }
  };
  // The marquee keeps its own whitespace. Each member's visible contour also
  // accepts a resize gesture for the captured set. Skip offscreen contours.
  const memberSurfaces = resizeTargets.flatMap(node => {
    const rect = nodeRect(node);
    const box = project(rect);
    if (!active && (box.left + box.width < 0 || box.top + box.height < 0 || box.left > paneWidth || box.top > paneHeight)) return [];
    return [{ id: node.id, box, style: { left: rect.x - bounds.x, top: rect.y - bounds.y, width: rect.width, height: rect.height } }];
  });
  const onScreen = screen.left < paneWidth && screen.left + screen.width > 0 && screen.top < paneHeight && screen.top + screen.height > 0;
  const showPad = resizeTargets.length > 0 && (!region || mode === 'editing') && !connecting && (onScreen || active === 'pad');
  let padStatus = '';
  if (showPad && active !== 'pad') {
    let minWidth = Infinity, maxWidth = 0, minHeight = Infinity, maxHeight = 0;
    for (const node of resizeTargets) {
      const rect = nodeRect(node);
      minWidth = Math.min(minWidth, rect.width);
      maxWidth = Math.max(maxWidth, rect.width);
      minHeight = Math.min(minHeight, rect.height);
      maxHeight = Math.max(maxHeight, rect.height);
    }
    padStatus = fmt(t('selection.padDimensions'), { width: dimensionRange(minWidth, maxWidth), height: dimensionRange(minHeight, maxHeight) });
  }
  return createPortal(<><div ref={ref} data-type-surface="canvas-geometry" data-selection-resizer data-selection-region-surface={!region || undefined}
    data-zero-width={bounds.width === 0 || undefined} data-zero-height={bounds.height === 0 || undefined}
    onPointerCancelCapture={() => { headerPress.current = null; }}
    role="group" aria-label={t('selection.region')} data-selection-gesture={active || undefined}
    data-selection-multiple={multiple || undefined}
    data-single-selection-move={movable && !multiple || undefined} className="selection-resizer nodrag"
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
        const step = event.shiftKey ? 10 : 1;
        state.pushHistory();
        state.setNodes(translateMovingNodes(state.nodes, movingWithChildren(state.nodes, new Set(carried(state.nodes))),
          { x: horizontal * step, y: vertical * step }));
        state.pushHistory();
      }} />}
    {!connecting && (!region || mode === 'editing') && memberSurfaces.map(({ id, style }, index) =>
      <div key={id} data-selection-shape-edges data-shape-node-id={id}
        style={{ ...resizeControlStyle(zoom, true), ...style, clipPath: clips.byMember.get(id) }}>
        {resizeEdges.map(edge => {
          const axis = edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : edge;
          return <button key={edge} type="button" tabIndex={index ? -1 : 0}
            className="shape-resize-handle react-flow__resize-control nodrag nopan" data-resize-edge={edge} data-selection-resize={axis}
            data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
              : edge === 'top-right' || edge === 'bottom-left' ? 'resize-antidiagonal' : 'resize-diagonal'}
            aria-label={t(`resizeEdge.${edge}`)} data-tooltip="" data-resize-active={active === edge || undefined}
            onPointerDown={event => start(event, edge, id)} onPointerMove={move}
            onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
            onClick={clickSurface} onDoubleClick={event => event.stopPropagation()}
            onKeyDown={event => resizeWithKeys(event, edge)} />;
        })}
      </div>)}
    {showPad && <SelectionSpringPad key={JSON.stringify([target, ...resizeTargets.map(node => node.id)])}
      pane={pane} screen={screen} zoom={logicalZoom} members={memberSurfaces.map(member => member.box)}
      paneWidth={paneWidth} paneHeight={paneHeight} status={padStatus}
      onStart={(flushInput, stop) => {
        if (gesture.current || condenseGuard()) return false;
        const { originals, overviewIds } = resizeBasis(root, resizeTargets, zoom, detail);
        const recent = lastGeometryPick(root);
        const primaryId = recent && originals.some(node => node.id === recent) ? recent : originals.map(node => node.id).sort()[0];
        const session = startCanvasResize({ flow: flowStore, originals, overviewIds, primaryId, edge: 'bottom-right', flushInput,
          finish: cancel => { gesture.current = null; stop(); setActive(null); if (!cancel) clearParkedRegion(); } });
        if (!session) return false;
        gesture.current = { direction: 'pad', session };
        setActive('pad');
        return true;
      }}
      onStep={(dx, dy, direction) => {
        const drag = gesture.current;
        if (drag?.direction === 'pad') drag.session.padStep(dx, dy, direction);
      }}
      onFinish={cancel => { if (gesture.current?.direction === 'pad') gesture.current.session.finish(cancel); }}
      onNudge={(dx, dy) => nudge('bottom-right', dx, dy)} />}
  </div>
    {!region && <SelectionRegionResizeHandle region={{ rect: bounds }}
      fittedTarget={moveRoots.every(isFrameNode) ? 'frames' : moveRoots.some(isFrameNode) ? 'spatial' : 'nodes'}
      style={canvasBoundsStyle(bounds)} onPreviewRect={setRangePreview} />}
  </>, viewportPortal);
}
