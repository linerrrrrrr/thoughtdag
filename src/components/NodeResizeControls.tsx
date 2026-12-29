import { useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useStore as useFlowStore, useStoreApi, useUpdateNodeInternals } from '@xyflow/react';
import { useStore } from '../store';
import { applyObjectSelection, toggleNodeSelection, useCanvasEditing } from '../lib/canvas-editing';
import { hasSelectionModifier } from '../lib/canvas-selection';
import { condenseGuard } from '../lib/condense-guard';
import { rememberGeometryPick } from '../lib/canvas-geometry-session';
import { resizePointerSamples, startCanvasResize } from '../lib/canvas-resize-gesture';
import { createResizeGesture } from '../lib/node-geometry';
import { resizeEdges, resizeEdgeAxes, resizeControlStyle, type ResizeEdge } from '../lib/resize-controls';
import { useT } from '../i18n';
import type { ThoughtNode } from '../types';
import './NodeResizeControls.css';

type Gesture = {
  pointerId: number;
  resize: NonNullable<ReturnType<typeof startCanvasResize>>;
};

const legacyDirection = (edge: ResizeEdge) => edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : edge;

export default function NodeResizeControls({ id, selected, overview = false, frame = false, onFitWidth, editorBoundary }: {
  id: string; selected: boolean; overview?: boolean; frame?: boolean; onFitWidth?: () => void;
  editorBoundary?: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const flow = useStoreApi<ThoughtNode>();
  const zoom = useFlowStore(state => state.transform[2]);
  const unavailable = useFlowStore(state => state.connection.inProgress || !state.nodesDraggable || state.nodeLookup.get(id)?.selectable === false);
  const multi = useStore(state => selected && state.selectedNodeIds.length > 1);
  const updateNodeInternals = useUpdateNodeInternals();
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(editorBoundary, () => ref.current!, []);
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const firstClickDragged = useRef(false);
  const [active, setActive] = useState<ResizeEdge | null>(null);
  useLayoutEffect(() => () => gesture.current?.resize.finish(true), [id, overview]);
  useLayoutEffect(() => { if (unavailable || multi) gesture.current?.resize.finish(true); }, [unavailable, multi]);

  const basisFor = (original: ThoughtNode, zoom: number) => {
    const box = ref.current!.parentElement!.getBoundingClientRect();
    return { ...original, measured: { width: box.width / zoom, height: box.height / zoom } };
  };
  const start = (event: PointerEvent<HTMLButtonElement>, edge: ResizeEdge) => {
    if (event.button !== 0 || gesture.current || unavailable || multi || condenseGuard()) return;
    // A press used to dismiss another node can still turn into a real resize.
    const deferPick = event.defaultPrevented;
    event.preventDefault();
    event.stopPropagation();
    // Decide at press time so changing modifiers mid-drag cannot toggle the object.
    if (hasSelectionModifier(event)) {
      rememberGeometryPick(flow.getState().domNode, id);
      toggleNodeSelection(id);
      return;
    }
    const state = useStore.getState();
    const original = state.nodes.find(node => node.id === id);
    if (!original || original.selectable === false) return;
    const target = event.currentTarget;
    dragged.current = false;
    const pointerId = event.pointerId;
    const pick = () => {
      if (!editorBoundary) target.focus({ preventScroll: true });
      if (!selected) {
        useCanvasEditing.getState().detachSelectionRegion();
        applyObjectSelection([id], []);
      }
      setActive(edge);
    };
    const { transform, snapGrid, snapToGrid } = flow.getState();
    const resize = startCanvasResize({ flow, originals: [basisFor(original, transform[2])], edge, primaryId: id,
      overviewIds: overview ? new Set([id]) : undefined, grid: snapToGrid ? snapGrid : undefined,
      pointer: { x: event.clientX, y: event.clientY }, onEngage: () => {
        dragged.current = true;
        if (deferPick) pick();
      }, finish: () => {
        gesture.current = null;
        setActive(null);
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
        updateNodeInternals(id);
      } });
    if (!resize) return;
    gesture.current = { pointerId, resize };
    target.setPointerCapture(pointerId);
    if (!deferPick) pick();
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = gesture.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.resize.samples(resizePointerSamples(event.nativeEvent));
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (event.pointerId !== gesture.current?.pointerId) return;
    event.stopPropagation();
    if (!cancel) move(event);
    gesture.current?.resize.finish(cancel);
  };
  const toggleFitHeight = () => {
    if (frame || gesture.current || unavailable || multi) return;
    const state = useStore.getState();
    if (onFitWidth) {
      if (state.nodes.find(node => node.id === id)?.data.mindMap?.canvasHeight) {
        state.setSelectionGeometry([id], { autoHeight: true });
      }
      return;
    }
    if (!overview) state.setSelectionGeometry([id], { heightPreset: 'toggleFit' });
    else if (state.nodes.find(node => node.id === id)?.data.overviewResizeHeight !== undefined) {
      state.pushHistory();
      state.setNodes(state.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, overviewResizeHeight: undefined } } : node));
      state.pushHistory();
    }
  };
  return <div ref={ref} className="node-resize-controls" hidden={unavailable || multi}
    style={resizeControlStyle(zoom, true)}
    data-node-resizing={active ? legacyDirection(active) : undefined}>
    {resizeEdges.map(edge => <button key={edge} type="button" data-node-resize={legacyDirection(edge)} data-resize-edge={edge}
      data-tooltip="" data-resize-active={active === edge || undefined}
      data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
        : edge === 'top-left' || edge === 'bottom-right' ? 'resize-diagonal' : 'resize-antidiagonal'}
      className="shape-resize-handle node-resize-handle react-flow__resize-control nodrag nopan" tabIndex={selected ? 0 : -1}
      aria-label={edge === 'bottom' && !frame && !onFitWidth
        ? t(overview ? 'node.resizeOverviewHeight' : 'node.resizeHeight') : t(`resizeEdge.${edge}`)}
      onPointerDown={event => start(event, edge)} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => {
        event.stopPropagation();
        if (event.detail === 0 && edge === 'bottom') toggleFitHeight();
        if (event.detail === 1) firstClickDragged.current = dragged.current;
      }}
      onDoubleClick={event => {
        event.stopPropagation();
        // A browser may deliver a double click even if one press was a short drag.
        if (dragged.current || firstClickDragged.current || hasSelectionModifier(event)) return;
        if (edge === 'bottom') toggleFitHeight();
        if (edge === 'left' || edge === 'right') onFitWidth?.();
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (gesture.current) return;
        const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
        const axes = resizeEdgeAxes(edge);
        if (!(dx && axes.x || dy && axes.y)) return;
        event.preventDefault(); event.stopPropagation();
        if (condenseGuard()) return;
        const state = useStore.getState(), original = state.nodes.find(node => node.id === id);
        if (!original) return;
        const step = event.shiftKey ? 10 : 1;
        const basis = basisFor(original, flow.getState().transform[2]);
        const resize = createResizeGesture([basis], edge, overview ? new Set([id]) : undefined);
        const next = resize.advance(state.nodes, dx * step, dy * step);
        if (next === state.nodes) return;
        state.pushHistory(); state.setNodes(next); state.pushHistory();
        requestAnimationFrame(() => updateNodeInternals(id));
      }} />)}
  </div>;
}
