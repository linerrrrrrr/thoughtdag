import { useCallback, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { useDismissableLayer } from '../use-dismissable-layer';
import { insertionIndex, isDetachedPointer, type QueuePoint, type QueueRect } from './geometry';
import type { AttachmentRef, PromptItem } from './types';

export interface PromptDragPreview {
  itemId: string;
  /** Client pixels; a body portal must convert with screenToUi exactly once. */
  rect: QueueRect;
  delta: QueuePoint;
  detaching: boolean;
}
export interface PromptQueueDragOptions<A extends AttachmentRef> {
  scopeId: string;
  items: readonly PromptItem<A>[];
  listRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  screenToFlowPosition: (point: QueuePoint) => QueuePoint;
  /** Pause the list and reject a row already committed to an irreversible send. */
  onBeforeDrag: (itemId: string) => boolean;
  beforeOrderChange?: () => void;
  onReorder: (ids: readonly string[]) => void;
  /** Position is the preview's top-left in canvas units, preserving the grab offset.
   * Commit node + context edge + queue membership in ONE store transaction. */
  onDetach: (itemId: string, position: QueuePoint) => void;
  canDetachAt: (clientPoint: QueuePoint) => boolean;
  onCancel?: () => void;
  announce?: (message: 'reordered' | 'detached' | 'cancelled') => void;
}
interface Gesture {
  scopeId: string;
  pointerId: number;
  itemId: string;
  capture: HTMLElement;
  start: QueuePoint;
  current: QueuePoint;
  rect: QueueRect;
  started: boolean;
  detaching: boolean;
  order: string[];
  initialOrder: string[];
}
const rectOf = (element: Element): QueueRect => {
  const r = element.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};
const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** Owns only the reversible drag geometry. It never restores content snapshots,
 * writes attachment payloads, sends prompts, or adds global event listeners. */
export function usePromptQueueDrag<A extends AttachmentRef>(options: PromptQueueDragOptions<A>) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const rows = useRef(new Map<string, HTMLDivElement>());
  const gesture = useRef<Gesture | null>(null);
  const gripRef = useRef<HTMLButtonElement | null>(null);
  const frame = useRef<number | null>(null);
  const [active, setActive] = useState(false);
  const [dragPreview, setDragPreview] = useState<PromptDragPreview | null>(null);
  const [previewOrder, setPreviewOrder] = useState<readonly string[] | null>(null);

  const clear = useCallback(() => {
    const old = gesture.current;
    gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setActive(false); setDragPreview(null); setPreviewOrder(null);
    if (old?.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId);
    gripRef.current = null;
    return old;
  }, []);

  const cancel = useCallback(() => {
    const old = clear();
    if (!old) return;
    latest.current.onCancel?.();
    latest.current.announce?.('cancelled');
  }, [clear]);

  useDismissableLayer({ open: active, refs: [gripRef], dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });

  useLayoutEffect(() => () => {
    const old = gesture.current;
    gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (old?.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId);
  }, []);

  useLayoutEffect(() => {
    const current = gesture.current;
    // A concurrent addition/removal/reorder must not be replaced by an old preview.
    if (!current || !options.disabled && current.scopeId === options.scopeId
      && sameOrder(options.items.map(item => item.id), current.initialOrder)) return;
    const next = requestAnimationFrame(() => { if (gesture.current === current) cancel(); });
    return () => cancelAnimationFrame(next);
  }, [options.items, options.disabled, options.scopeId, cancel]);

  const flush = useCallback(() => {
    frame.current = null;
    const g = gesture.current;
    if (!g?.started) return;
    latest.current.beforeOrderChange?.();
    setPreviewOrder(current => current && sameOrder(current, g.order) ? current : [...g.order]);
    setDragPreview({ itemId: g.itemId, rect: g.rect, delta: { x: g.current.x - g.start.x, y: g.current.y - g.start.y }, detaching: g.detaching });
  }, []);

  const move = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    g.current = { x: event.clientX, y: event.clientY };
    if (!g.started && Math.hypot(g.current.x - g.start.x, g.current.y - g.start.y) < 5) return;
    g.started = true;
    const list = latest.current.listRef.current;
    if (!list) { cancel(); return; }
    g.detaching = isDetachedPointer(g.current, rectOf(list));
    if (!g.detaching) {
      const others = g.order.filter(id => id !== g.itemId);
      const measured = others.map(id => rows.current.get(id)?.parentElement).filter((slot): slot is HTMLElement => !!slot).map(rectOf);
      if (measured.length !== others.length) { cancel(); return; }
      const centerY = g.rect.y + g.rect.height / 2 + g.current.y - g.start.y;
      const at = insertionIndex(centerY, measured);
      g.order = [...others.slice(0, at), g.itemId, ...others.slice(at)];
    }
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  }, [cancel, flush]);

  const finish = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    move(event);
    latest.current.beforeOrderChange?.();
    const final = clear();
    if (!final?.started) return;
    const current = latest.current;
    if (current.disabled || final.scopeId !== current.scopeId || !sameOrder(current.items.map(item => item.id), final.initialOrder)) {
      current.onCancel?.(); current.announce?.('cancelled'); return;
    }
    if (final.detaching) {
      if (!current.canDetachAt(final.current)) { current.onCancel?.(); current.announce?.('cancelled'); return; }
      current.onDetach(final.itemId, current.screenToFlowPosition({
        x: final.rect.x + final.current.x - final.start.x,
        y: final.rect.y + final.current.y - final.start.y,
      }));
      current.announce?.('detached');
    } else if (!sameOrder(final.order, final.initialOrder)) {
      current.onReorder(final.order);
      current.announce?.('reordered');
    }
  }, [clear, move]);

  const registerRow = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) rows.current.set(id, element); else rows.current.delete(id);
  }, []);

  const rowDragProps = useCallback((item: PromptItem<A>): ButtonHTMLAttributes<HTMLButtonElement> & { 'data-cursor': string } => ({
    'data-cursor': active && gesture.current?.itemId === item.id ? 'dragging' : 'draggable',
    onPointerDown: event => {
      if (event.button !== 0 || latest.current.disabled || gesture.current) return;
      const row = rows.current.get(item.id);
      const capture = latest.current.listRef.current;
      if (!row || !capture || !latest.current.onBeforeDrag(item.id)) return;
      event.preventDefault(); event.stopPropagation();
      const order = latest.current.items.map(entry => entry.id);
      if (!order.includes(item.id)) return;
      const start = { x: event.clientX, y: event.clientY };
      gesture.current = { scopeId: latest.current.scopeId, pointerId: event.pointerId, itemId: item.id, capture,
        start, current: start, rect: rectOf(row), started: false, detaching: false, order, initialOrder: [...order] };
      gripRef.current = event.currentTarget;
      event.currentTarget.focus({ preventScroll: true });
      capture.setPointerCapture(event.pointerId);
      setActive(true);
    },
    onKeyDown: event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || latest.current.disabled) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault(); event.stopPropagation();
      const ids = latest.current.items.map(entry => entry.id), from = ids.indexOf(item.id);
      const to = Math.max(0, Math.min(ids.length - 1, from + (event.key === 'ArrowUp' ? -1 : 1)));
      if (from < 0 || from === to || !latest.current.onBeforeDrag(item.id)) return;
      ids.splice(from, 1); ids.splice(to, 0, item.id);
      latest.current.beforeOrderChange?.();
      latest.current.onReorder(ids); latest.current.announce?.('reordered');
    },
  }), [active]);

  return {
    rowDragProps, registerRow, previewOrder, hiddenPlaceholderId: dragPreview?.itemId ?? null, dragPreview, active,
    pointerHandlers: { onPointerMove: move, onPointerUp: finish, onPointerCancel: cancel, onLostPointerCapture: cancel },
  };
}
