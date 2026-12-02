import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useStore as useFlowStore, useStoreApi, useUpdateNodeInternals } from '@xyflow/react';
import { useStore } from '../store';
import { useCanvasEditing } from '../lib/canvas-editing';
import { condenseGuard } from '../lib/condense-guard';
import { effectiveNodeGeometry, resizeFromEdge } from '../lib/node-geometry';
import { resizeEdges, resizeEdgeAxes, resizeControlStyle, type ResizeEdge } from '../lib/resize-controls';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useT } from '../i18n';
import type { ThoughtNode } from '../types';
import './NodeResizeControls.css';

type Gesture = {
  x: number; y: number; zoom: number; pointerId: number; edge: ResizeEdge;
  original: ThoughtNode; basis: ThoughtNode; overviewIds?: Set<string>;
  changed: boolean;
};

const legacyDirection = (edge: ResizeEdge) => edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : edge;

function restoreSize({ original }: Gesture) {
  useStore.setState(state => ({ nodes: state.nodes.map(node => {
    if (node.id !== original.id) return node;
    const data = { ...node.data };
    for (const key of ['keepOverviewHeight', 'overviewResizeHeight', 'contentHeightIntent', 'fitContentHeight'] as const) {
      if (key in original.data) Object.assign(data, { [key]: original.data[key] });
      else delete data[key];
    }
    return { ...node, position: original.position, width: original.width, height: original.height, data };
  }) }));
}

export default function NodeResizeControls({ id, selected, overview = false }: {
  id: string; selected: boolean; overview?: boolean;
}) {
  const t = useT();
  const flow = useStoreApi();
  const zoom = useFlowStore(state => state.transform[2]);
  const unavailable = useFlowStore(state => state.connection.inProgress || !state.nodesDraggable || state.nodeLookup.get(id)?.selectable === false);
  const multi = useStore(state => selected && state.selectedNodeIds.length > 1);
  const updateNodeInternals = useUpdateNodeInternals();
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [active, setActive] = useState<ResizeEdge | null>(null);
  const finish = (cancel = false) => {
    const drag = gesture.current;
    gesture.current = null;
    setActive(null);
    if (!drag?.changed) return;
    if (cancel) restoreSize(drag);
    else useStore.getState().pushHistory();
    requestAnimationFrame(() => updateNodeInternals(id));
  };
  useDismissableLayer({ open: active !== null, refs: [ref], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => finish(true) });
  useEffect(() => () => {
    if (gesture.current?.changed) restoreSize(gesture.current);
    gesture.current = null;
  }, []);

  const basisFor = (original: ThoughtNode, zoom: number) => {
    const box = ref.current!.parentElement!.getBoundingClientRect();
    return { ...original, measured: { width: box.width / zoom, height: box.height / zoom } };
  };
  const start = (event: PointerEvent<HTMLButtonElement>, edge: ResizeEdge) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || gesture.current || unavailable || multi || condenseGuard()) return;
    const state = useStore.getState();
    const original = state.nodes.find(node => node.id === id);
    if (!original || original.selectable === false) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const zoom = flow.getState().transform[2];
    gesture.current = { x: event.clientX, y: event.clientY, zoom, pointerId: event.pointerId, edge, original,
      basis: basisFor(original, zoom), changed: false, overviewIds: overview ? new Set([id]) : undefined };
    if (!selected) {
      useCanvasEditing.getState().detachSelectionRegion();
      state.setSelectedNodeId(id);
      if (state.edges.some(e => e.selected)) state.setEdges(state.edges.map(e => e.selected ? { ...e, selected: false } : e));
    }
    setActive(edge);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = gesture.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    let dx = (event.clientX - drag.x) / drag.zoom, dy = (event.clientY - drag.y) / drag.zoom;
    if (!drag.changed && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    const { snapToGrid, snapGrid } = flow.getState();
    if (snapToGrid) {
      const size = effectiveNodeGeometry(drag.basis);
      const height = drag.overviewIds ? drag.basis.measured!.height! : size.height;
      const axes = resizeEdgeAxes(drag.edge);
      if (axes.x) dx = axes.x * (Math.round((size.width + axes.x * dx) / snapGrid[0]) * snapGrid[0] - size.width);
      if (axes.y) dy = axes.y * (Math.round((height + axes.y * dy) / snapGrid[1]) * snapGrid[1] - height);
    }
    const state = useStore.getState();
    const next = resizeFromEdge(state.nodes, [drag.basis], drag.edge, dx, dy, drag.overviewIds);
    if (next === state.nodes) return;
    if (!drag.changed) state.pushHistory();
    drag.changed = true;
    state.setNodes(next);
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (event.pointerId !== gesture.current?.pointerId) return;
    event.stopPropagation();
    if (!cancel) move(event);
    finish(cancel);
  };
  const fitHeight = () => {
    const state = useStore.getState();
    const original = state.nodes.find(node => node.id === id);
    if (!original || original.data.stepKind === 'frame' || gesture.current || unavailable || multi) return;
    if (!overview) state.setSelectionGeometry([id], { fitContentHeight: true });
    else if (original.data.overviewResizeHeight !== undefined) {
      state.pushHistory();
      state.setNodes(state.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, overviewResizeHeight: undefined } } : node));
      state.pushHistory();
    }
  };
  return <div ref={ref} className="node-resize-controls" hidden={unavailable || multi}
    style={resizeControlStyle(zoom, true)}
    data-node-resizing={active ? legacyDirection(active) : undefined}>
    {resizeEdges.map(edge => <button key={edge} type="button" data-node-resize={legacyDirection(edge)} data-resize-edge={edge}
      data-resize-active={active === edge || undefined}
      data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
        : edge === 'top-left' || edge === 'bottom-right' ? 'resize-diagonal' : 'resize-antidiagonal'}
      className="shape-resize-handle node-resize-handle react-flow__resize-control nodrag nopan" tabIndex={selected ? 0 : -1}
      aria-label={t(`resizeEdge.${edge}`)}
      onPointerDown={event => start(event, edge)} onPointerMove={move}
      onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)} onLostPointerCapture={event => release(event, true)}
      onClick={event => { event.stopPropagation(); if (edge === 'bottom' && event.detail === 0) fitHeight(); }}
      onDoubleClick={event => { event.stopPropagation(); if (edge === 'bottom') fitHeight(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || gesture.current) return;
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
        const next = resizeFromEdge(state.nodes, [basis], edge, dx * step, dy * step, overview ? new Set([id]) : undefined);
        if (next === state.nodes) return;
        state.pushHistory(); state.setNodes(next); state.pushHistory();
        requestAnimationFrame(() => updateNodeInternals(id));
      }} />)}
  </div>;
}
