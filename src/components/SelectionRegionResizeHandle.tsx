import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useT } from '../i18n';
import { applyRegionSelection, commitSelectionRegion, useCanvasEditing } from '../lib/canvas-editing';
import { measureSelectionRegion, regionCandidates, snapshotEdgeSelectionPaths, targetIds, type EdgeSelectionPath, type SelectionRegion, type SelectionTarget } from '../lib/canvas-selection';
import { resizeControlStyle, resizeEdgeAxes, resizeEdges, type ResizeEdge } from '../lib/resize-controls';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { selectionPreview } from '../lib/selection-preview';
import { useSelectionPortClips } from '../lib/selection-port-hits';
import type { canvasBoundsStyle } from '../lib/canvas-dimensions';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { isImeComposing } from '../utils';
import './NodeResizeControls.css';

function resizedRange(rect: SelectionRegion['rect'], edge: ResizeEdge, dx: number, dy: number) {
  const axes = resizeEdgeAxes(edge);
  const width = Math.max(0, rect.width + axes.x * dx);
  const height = Math.max(0, rect.height + axes.y * dy);
  return {
    x: axes.x < 0 ? rect.x + (rect.width - width) : rect.x,
    y: axes.y < 0 ? rect.y + (rect.height - height) : rect.y,
    width, height,
  };
}

/** Range grips edit the same spatial query, including when it has no hits. */
export default function SelectionRegionResizeHandle({ region, fittedTarget, style, onPreviewRect }: {
  region: Pick<SelectionRegion, 'rect' | 'base'>; fittedTarget?: SelectionTarget;
  style: ReturnType<typeof canvasBoundsStyle>; onPreviewRect: (rect: SelectionRegion['rect'] | null) => void;
}) {
  const t = useT();
  const flow = useReactFlow<ThoughtNode>();
  const zoom = useFlowStore(state => state.transform[2]);
  const activate = () => { if (!fittedTarget) useCanvasEditing.getState().resumeSelectionRegion(); };
  const root = useFlowStore(state => state.domNode);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; edge: ResizeEdge; x: number; y: number; zoom: number; region: typeof region; paths: EdgeSelectionPath[];
    preview: ReturnType<typeof selectionPreview>; changed: boolean } | null>(null);
  useEffect(() => () => {
    drag.current?.preview.clear();
    drag.current = null;
    onPreviewRect(null);
  }, [onPreviewRect]);
  const [active, setActive] = useState<ResizeEdge | null>(null);
  const editing = useCanvasEditing(state => state.selectionRegionMode === 'editing');
  const ids = useStore(state => state.selectedNodeIds);
  const clips = useSelectionPortClips(ids, editing && ids.length === 1 && !active && !connecting, region.rect, zoom);
  const paths = () => root ? snapshotEdgeSelectionPaths(root, useStore.getState().edges) : [];
  const apply = (next: SelectionRegion) => {
    if (fittedTarget) {
      commitSelectionRegion(next, fittedTarget);
      return;
    }
    const graph = useStore.getState();
    const editing = useCanvasEditing.getState();
    const ids = targetIds(regionCandidates(next, graph.nodes, graph.edges), editing.selectionTarget);
    editing.setSelectionRegion(next);
    applyRegionSelection(editing.selectionTarget, ids);
  };
  const resize = (original: typeof region, edge: ResizeEdge, dx: number, dy: number, edgePaths: EdgeSelectionPath[]) => {
    const rect = resizedRange(original.rect, edge, dx, dy);
    const start = flow.flowToScreenPosition(rect);
    const end = flow.flowToScreenPosition({ x: rect.x + rect.width, y: rect.y + rect.height });
    return measureSelectionRegion(flow.getNodes(), rect, edgePaths,
      { ...start, width: end.x - start.x, height: end.y - start.y }, original.base);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!current.changed && Math.hypot(dx, dy) < 3) return;
    current.changed = true;
    current.preview.schedule(() => {
      const next = resize(current.region, current.edge, dx / current.zoom, dy / current.zoom, current.paths);
      onPreviewRect(next.rect);
      current.preview.update(next);
    });
  };
  const restoreGripFocus = (button: HTMLButtonElement) => {
    if (button !== document.activeElement) return;
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if ((button.isConnected && !button.hidden) || (focused !== button && focused !== document.body)) return;
      // Committing a fitted range replaces its grips. Collapsing to a point leaves only one.
      const grips = root?.querySelector('[data-selection-region-grips]');
      const next = grips?.querySelector<HTMLButtonElement>(`[data-selection-region-edge="${button.dataset.selectionRegionEdge}"]:not([hidden])`)
        ?? grips?.querySelector<HTMLButtonElement>('button:not([hidden])');
      next?.focus({ preventScroll: true });
    });
  };
  const finish = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    current.preview.clear();
    onPreviewRect(null);
    setActive(null);
  };
  const release = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    event.stopPropagation();
    finish();
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!cancel && (current.changed || Math.hypot(dx, dy) >= 3)) {
      restoreGripFocus(event.currentTarget);
      apply(resize(current.region, current.edge, dx / current.zoom, dy / current.zoom, current.paths));
    }
  };
  useDismissableLayer({ open: !!active, refs: [ref], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: finish });

  const point = region.rect.width === 0 && region.rect.height === 0;
  return <div ref={ref} className="selection-region-grips nodrag" data-selection-region-grips data-type-surface="canvas-geometry"
    style={{ ...resizeControlStyle(zoom, true), ...style, clipPath: clips.surface }}
    data-point={point || undefined} onDoubleClick={event => event.stopPropagation()}>
    {resizeEdges.map(edge => {
      const axis = edge === 'right' ? 'width' : edge === 'bottom' ? 'height' : edge === 'bottom-right' ? 'both' : undefined;
      return <button key={edge} type="button"
        data-selection-region-edge={edge} data-resize-edge={edge}
        data-selection-region-resize={edge === 'top-left' || undefined} data-selection-region-axis={axis}
        hidden={(point && edge !== (active ?? 'bottom-right')) || (connecting && !active)}
        className="shape-resize-handle nodrag nopan"
        data-cursor={edge === 'left' || edge === 'right' ? 'resize-width' : edge === 'top' || edge === 'bottom' ? 'resize-height'
          : edge === 'top-right' || edge === 'bottom-left' ? 'resize-antidiagonal' : 'resize-diagonal'}
        aria-label={`${t('selection.resizeRegion')} · ${t(`resizeEdge.${edge}`)}`} data-tooltip="" data-resize-active={active === edge || undefined}
        onPointerDown={event => {
          if (event.button !== 0 || drag.current || !root) return;
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, edge, x: event.clientX, y: event.clientY, zoom, region, paths: paths(),
            preview: selectionPreview(root, fittedTarget ?? useCanvasEditing.getState().selectionTarget, zoom), changed: false };
          setActive(edge);
          activate();
        }}
        onPointerMove={move} onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)}
        onLostPointerCapture={event => release(event, true)}
        onClick={event => { event.stopPropagation(); if (!event.detail) activate(); }}
        onKeyDown={event => {
          if (isImeComposing(event)) return;
          const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          const axes = resizeEdgeAxes(edge);
          if (!(dx && axes.x || dy && axes.y)) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 10 : 1;
          activate();
          restoreGripFocus(event.currentTarget);
          apply(resize(region, edge, dx * step, dy * step, paths()));
        }} />;
    })}
  </div>;
}
