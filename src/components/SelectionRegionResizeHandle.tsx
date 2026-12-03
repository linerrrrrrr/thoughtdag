import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useT } from '../i18n';
import { applyRegionSelection, useCanvasEditing } from '../lib/canvas-editing';
import { measureSelectionRegion, regionCandidates, snapshotEdgeSelectionPaths, type EdgeSelectionPath, type SelectionRegion } from '../lib/canvas-selection';
import { RESIZE_HIT_SIZE, RESIZE_TARGET_GAP, resizeControlStyle } from '../lib/resize-controls';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { selectionPreview } from '../lib/selection-preview';
import type { canvasBoundsStyle } from '../lib/canvas-dimensions';
import { useStore } from '../store';
import type { ThoughtNode } from '../types';
import { isImeComposing } from '../utils';
import ResizeGrip from './ResizeGrip';

const handles = ['origin', 'width', 'height', 'both'] as const;
type Handle = typeof handles[number];
const labels = { origin: 'selection.resizeRegion', width: 'selection.regionWidth', height: 'selection.regionHeight', both: 'selection.regionCorner' } as const;
const clearance = RESIZE_HIT_SIZE + RESIZE_TARGET_GAP;

function resizedRange(rect: SelectionRegion['rect'], handle: Handle, dx: number, dy: number) {
  if (handle === 'origin') {
    const right = rect.x + rect.width, bottom = rect.y + rect.height;
    const x = Math.min(right, rect.x + dx), y = Math.min(bottom, rect.y + dy);
    return { x, y, width: right - x, height: bottom - y };
  }
  return { ...rect,
    width: handle === 'height' ? rect.width : Math.max(0, rect.width + dx),
    height: handle === 'width' ? rect.height : Math.max(0, rect.height + dy),
  };
}

/** Range grips edit the same spatial query, including when it has no hits. */
export default function SelectionRegionResizeHandle({ region, style, onPreviewRect }: {
  region: SelectionRegion; style: ReturnType<typeof canvasBoundsStyle>; onPreviewRect: (rect: SelectionRegion['rect'] | null) => void;
}) {
  const t = useT();
  const flow = useReactFlow<ThoughtNode>();
  const zoom = useFlowStore(state => state.transform[2]);
  const activate = useCanvasEditing(state => state.resumeSelectionRegion);
  const root = useFlowStore(state => state.domNode);
  const connecting = useFlowStore(state => state.connection.inProgress);
  const ref = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; handle: Handle; x: number; y: number; zoom: number; region: SelectionRegion; paths: EdgeSelectionPath[];
    preview: ReturnType<typeof selectionPreview>; changed: boolean } | null>(null);
  useEffect(() => () => {
    drag.current?.preview.clear();
    drag.current = null;
    onPreviewRect(null);
  }, [onPreviewRect]);
  const [active, setActive] = useState<Handle | null>(null);
  const paths = () => root ? snapshotEdgeSelectionPaths(root, useStore.getState().edges) : [];
  const apply = (next: SelectionRegion) => {
    const graph = useStore.getState();
    const editing = useCanvasEditing.getState();
    const ids = regionCandidates(next, graph.nodes, graph.edges)[editing.selectionTarget];
    editing.setSelectionRegion(next);
    applyRegionSelection(editing.selectionTarget, ids);
  };
  const resize = (original: SelectionRegion, handle: Handle, dx: number, dy: number, edgePaths: EdgeSelectionPath[]) => {
    const rect = resizedRange(original.rect, handle, dx, dy);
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
      const next = resize(current.region, current.handle, dx / current.zoom, dy / current.zoom, current.paths);
      onPreviewRect(next.rect);
      current.preview.update(next);
    });
  };
  const restoreGripFocus = (button: HTMLButtonElement) => {
    requestAnimationFrame(() => {
      if (button.hidden && (document.activeElement === button || document.activeElement === document.body)) {
        corner.current?.focus({ preventScroll: true });
      }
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
      apply(resize(current.region, current.handle, dx / current.zoom, dy / current.zoom, current.paths));
    }
  };
  useDismissableLayer({ open: !!active, refs: [ref], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: finish });

  const width = style.width * zoom, height = style.height * zoom;
  const narrow = Math.min(width, height) < clearance;
  const fits = { both: true, origin: !narrow, width: !narrow && height >= 2 * clearance, height: !narrow && width >= 2 * clearance };
  const capturedOnly = active && !fits[active];
  return <div ref={ref} className="selection-region-grips nodrag" data-selection-region-grips data-type-surface="canvas-geometry"
    style={style} data-narrow={narrow || undefined} onDoubleClick={event => event.stopPropagation()}>
    {handles.map(handle => {
      const origin = handle === 'origin';
      const direction = handle === 'width' ? 'width' : handle === 'height' ? 'height' : 'both';
      const label = t(labels[handle]);
      return <button key={handle} ref={handle === 'both' ? corner : undefined} type="button"
        data-selection-region-resize={origin || undefined} data-selection-region-axis={origin ? undefined : handle}
        hidden={capturedOnly ? handle !== active : !fits[handle] || (connecting && !active)}
        className={`selection-resize-handle selection-resize-${direction}${origin ? ' selection-region-resize' : ''} nodrag nopan`}
        aria-label={label} data-tooltip={label} style={resizeControlStyle(zoom, true)} data-resize-active={active === handle || undefined}
        onPointerDown={event => {
          if (event.button !== 0 || drag.current || !root) return;
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, handle, x: event.clientX, y: event.clientY, zoom, region, paths: paths(),
            preview: selectionPreview(root, useCanvasEditing.getState().selectionTarget, zoom), changed: false };
          setActive(handle);
          activate();
        }}
        onPointerMove={move} onPointerUp={event => release(event)} onPointerCancel={event => release(event, true)}
        onLostPointerCapture={event => release(event, true)}
        onClick={event => { event.stopPropagation(); if (!event.detail) activate(); }}
        onKeyDown={event => {
          if (isImeComposing(event)) return;
          const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (!(dx && handle !== 'height' || dy && handle !== 'width')) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 10 : 1;
          activate();
          apply(resize(region, handle, dx * step, dy * step, paths()));
          restoreGripFocus(event.currentTarget);
        }}><ResizeGrip direction={direction} /></button>;
    })}
  </div>;
}
