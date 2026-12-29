import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { useStore } from '../store';
import { commitSelectionRegion, useCanvasEditing } from './canvas-editing';
import { hasSelectionModifier, measureSelectionRegion, partitionSpatialSelection, snapshotEdgeSelectionPaths } from './canvas-selection';
import { selectionPreview } from './selection-preview';
import { useDismissableLayer } from './use-dismissable-layer';

type Flow = ReactFlowInstance<ThoughtNode, ThoughtEdge>;
type Point = { x: number; y: number };

function beginMarquee(flow: Flow, pane: HTMLElement, root: HTMLElement, start: Point, additive: boolean) {
  const editing = useCanvasEditing.getState();
  const graph = useStore.getState();
  const previous = additive && editing.selectionRegionMode !== 'inactive' ? editing.selectionRegion : null;
  const base = previous ? { nodeIds: previous.nodeIds, edgeIds: previous.edgeIds, frameIds: previous.frameIds }
    : additive ? { ...partitionSpatialSelection(graph.nodes, graph.selectedNodeIds),
    edgeIds: graph.edges.filter(edge => edge.selected).map(edge => edge.id) } : undefined;
  const target = previous ? editing.selectionTarget : base?.frameIds.length ? 'spatial' : 'nodes';
  const preview = selectionPreview(root, target, flow.getZoom());
  const bounds = root.getBoundingClientRect();
  const paths = snapshotEdgeSelectionPaths(root, graph.edges);
  const box = document.createElement('div');
  box.className = 'react-flow__selection react-flow__container';
  box.style.width = box.style.height = '0';
  pane.append(box);
  // The toolbar and the viewport are siblings in the same workspace.
  const scope = root.closest('[data-canvas-workspace]') ?? root;
  scope.setAttribute('data-drawing-marquee', '');
  const measure = (point: Point) => {
    const screen = { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) };
    const camera = flow.getViewport();
    const left = screen.x - bounds.x, top = screen.y - bounds.y;
    const rect = { x: (left - camera.x) / camera.zoom, y: (top - camera.y) / camera.zoom,
      width: screen.width / camera.zoom, height: screen.height / camera.zoom };
    return { screen, left, top, region: measureSelectionRegion(flow.getNodes(), rect, paths, screen, base) };
  };
  const clear = () => {
    preview.clear();
    box.remove();
    scope.removeAttribute('data-drawing-marquee');
  };
  return {
    box,
    move(point: Point) {
      preview.schedule(() => {
        const { region, screen, left, top } = measure(point);
        Object.assign(box.style, { transform: `translate(${left}px, ${top}px)`, width: screen.width + 'px', height: screen.height + 'px' });
        preview.update(region);
      });
    },
    commit(point: Point) {
      const { region } = measure(point);
      clear();
      commitSelectionRegion(region, target);
    },
    clear,
  };
}

export function useCanvasMarquee(flow: RefObject<Flow | null>, enabled: boolean, project: string | null, paneClick: () => void) {
  const pane = useRef<HTMLElement | null>(null);
  const outline = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; start: Point; additive: boolean; preview?: ReturnType<typeof beginMarquee> } | null>(null);
  const [drawing, setDrawing] = useState(false);
  const cancel = () => {
    drag.current?.preview?.clear();
    drag.current = null;
    outline.current = null;
    setDrawing(false);
  };
  useEffect(() => cancel, [enabled, project]);
  useDismissableLayer({ open: drawing, refs: [outline], priority: 10, dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });
  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      const target = event.target;
      if (!enabled || !event.isPrimary || event.button !== 0 || !(target instanceof HTMLElement)
        || !target.matches('.react-flow__pane.selection')) return;
      event.stopPropagation();
      target.setPointerCapture(event.pointerId);
      pane.current = target;
      drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY },
        additive: hasSelectionModifier(event) };
    },
    onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.id !== event.pointerId || !flow.current || !pane.current) return;
      if (!current.preview) {
        if (Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) <= 1) return;
        current.preview = beginMarquee(flow.current, pane.current, event.currentTarget, current.start, current.additive);
        outline.current = current.preview.box;
        setDrawing(true);
      }
      current.preview.move({ x: event.clientX, y: event.clientY });
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.id !== event.pointerId) return;
      event.stopPropagation();
      drag.current = null;
      if (current.preview) current.preview.commit({ x: event.clientX, y: event.clientY });
      else paneClick();
      outline.current = null;
      setDrawing(false);
    },
    onPointerCancel(event: PointerEvent) { if (drag.current?.id === event.pointerId) cancel(); },
    onLostPointerCapture(event: PointerEvent) { if (drag.current?.id === event.pointerId) cancel(); },
  };
}
