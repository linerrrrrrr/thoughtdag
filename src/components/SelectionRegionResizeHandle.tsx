import { useRef, useState, type PointerEvent } from 'react';
import { useReactFlow, useStore as useFlowStore, useViewport } from '@xyflow/react';
import { useT } from '../i18n';
import { applyRegionSelection, useCanvasEditing } from '../lib/canvas-editing';
import { measureSelectionRegion, regionCandidates, snapshotEdgeSelectionPaths, type EdgeSelectionPath, type SelectionRegion } from '../lib/canvas-selection';
import { resizeControlStyle } from '../lib/resize-controls';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { isImeComposing } from '../utils';
import ResizeGrip from './ResizeGrip';

/** Resize the spatial query at its top-left corner, keeping the opposite corner fixed. */
export default function SelectionRegionResizeHandle({ region }: { region: SelectionRegion }) {
  const t = useT();
  const flow = useReactFlow<ThoughtNode>();
  const { zoom } = useViewport();
  const activate = useCanvasEditing(state => state.resumeSelectionRegion);
  const root = useFlowStore(state => state.domNode);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const ref = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; zoom: number; region: SelectionRegion; paths: EdgeSelectionPath[]; changed: boolean } | null>(null);
  const [active, setActive] = useState(false);
  const paths = () => {
    const edges = new Set(useStore.getState().edges.filter(edge => !edge.hidden && edge.selectable !== false).map(edge => edge.id));
    return root ? snapshotEdgeSelectionPaths(root).filter(path => edges.has(path.id)) : [];
  };
  const apply = (next: SelectionRegion) => {
    const graph = useStore.getState();
    const editing = useCanvasEditing.getState();
    const ids = regionCandidates(next, graph.nodes, graph.edges)[editing.selectionTarget];
    editing.setSelectionRegion(next);
    applyRegionSelection(editing.selectionTarget, ids);
  };
  const resize = (original: SelectionRegion, dx: number, dy: number, edgePaths: EdgeSelectionPath[]) => {
    const right = original.rect.x + original.rect.width;
    const bottom = original.rect.y + original.rect.height;
    const x = Math.min(right - 1, original.rect.x + dx);
    const y = Math.min(bottom - 1, original.rect.y + dy);
    const rect = { x, y, width: right - x, height: bottom - y };
    const start = flow.flowToScreenPosition({ x, y });
    const end = flow.flowToScreenPosition({ x: right, y: bottom });
    apply(measureSelectionRegion(flow.getNodes(), rect, edgePaths,
      { ...start, width: end.x - start.x, height: end.y - start.y }, original.base));
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.changed && Math.hypot(dx, dy) < 3) return;
    current.changed = true;
    resize(current.region, dx / current.zoom, dy / current.zoom, current.paths);
  };
  const finish = (cancel: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setActive(false);
    if (cancel && current.changed) apply(current.region);
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    if (drag.current?.id !== event.pointerId) return;
    event.stopPropagation();
    if (!cancel) move(event);
    finish(cancel);
  };
  useDismissableLayer({ open: active, refs: [ref], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => finish(true) });
  return <button ref={ref} type="button" data-selection-region-resize
    hidden={connecting && !active} className="selection-resize-handle selection-resize-both selection-region-resize nodrag nopan"
    aria-label={t('selection.resizeRegion')} data-tooltip={t('selection.resizeRegion')} style={resizeControlStyle(zoom)}
    data-resize-active={active || undefined}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, zoom, region, paths: paths(), changed: false };
      setActive(true);
      activate();
    }}
    onPointerMove={move} onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)}
    onLostPointerCapture={event => release(event, true)}
    onClick={event => { event.stopPropagation(); if (!event.detail) activate(); }}
    onKeyDown={event => {
      if (isImeComposing(event)) return;
      const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!dx && !dy) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 10 : 1;
      activate();
      resize(region, dx * step, dy * step, paths());
    }}><ResizeGrip direction="both" /></button>;
}
