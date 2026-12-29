import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useDismissableLayer } from './use-dismissable-layer';

export type Region = [number, number, number, number];
export type ScreenRect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
export type ClipHandler = (page: number, rect: Region, crop: HTMLCanvasElement, screen: ScreenRect,
  png?: { content: string; size: number }) => void;
type Point = { x: number; y: number };
export const regionEdges = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw'] as const;
type Handle = 'move' | typeof regionEdges[number];
type Drag = { pointer: number; target: HTMLDivElement; start: Point; original?: Region; handle?: Handle };

export function areaStyle([left, top, width, height]: Region) {
  return { left: left * 100 + '%', top: top * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' };
}

export function screenRegion([x, y, w, h]: Region, bounds: ScreenRect): ScreenRect {
  return { left: bounds.left + x * bounds.width, top: bounds.top + y * bounds.height,
    width: w * bounds.width, height: h * bounds.height };
}

export function cropRegion(source: HTMLImageElement | HTMLCanvasElement, [x, y, w, h]: Region) {
  const width = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const height = 'naturalHeight' in source ? source.naturalHeight : source.height;
  const crop = document.createElement('canvas');
  crop.width = Math.max(1, Math.round(w * width));
  crop.height = Math.max(1, Math.round(h * height));
  crop.getContext('2d')!.drawImage(source, x * width, y * height, w * width, h * height, 0, 0, crop.width, crop.height);
  return crop;
}

const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction));
function point(event: PointerEvent, bounds: ScreenRect) {
  return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
}

function region({ start, original, handle }: Drag, end: Point): Region {
  const dx = end.x - start.x, dy = end.y - start.y;
  if (!original || !handle) {
    return [Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(dx), Math.abs(dy)];
  }
  const [x, y, w, h] = original;
  if (handle === 'move') {
    return [Math.min(1 - w, clamp(x + dx)), Math.min(1 - h, clamp(y + dy)), w, h];
  }
  // Work from the initial edges, never the rounded screen position of a grip.
  const left = handle.includes('w') ? Math.min(x + w - .01, clamp(x + dx)) : x;
  const top = handle.includes('n') ? Math.min(y + h - .005, clamp(y + dy)) : y;
  const right = handle.includes('e') ? Math.max(x + .01, clamp(x + w + dx)) : x + w;
  const bottom = handle.includes('s') ? Math.max(y + .005, clamp(y + h + dy)) : y + h;
  return [left, top, right - left, bottom - top];
}

/** A single captured pointer owns the gesture. Only its primary release
 * commits, including a clamped release beyond the page or image edge. */
export function useRegionSelection(holder: RefObject<HTMLElement | null>, mode: string | false,
  commit: (rect: Region, screen: ScreenRect, start: Point) => void, editable?: Region) {
  const drag = useRef<Drag | null>(null);
  const [band, setBand] = useState<Region | null>(null);
  const [handle, setHandle] = useState<Handle>();
  const cancel = useCallback(() => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setBand(null);
    setHandle(undefined);
    if (active.target.hasPointerCapture(active.pointer)) active.target.releasePointerCapture(active.pointer);
  }, []);
  useLayoutEffect(() => cancel, [cancel, mode]);
  useDismissableLayer({ open: !!band, refs: [holder], dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });
  const abortPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) cancel();
  };
  return {
    band,
    activeHandle: handle,
    regionProps: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (!mode || !event.isPrimary || event.button !== 0 || drag.current) return;
        const bounds = holder.current?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = point(event, bounds);
        const hit = editable && event.target instanceof HTMLElement ? event.target.dataset.regionHandle as Handle | undefined : undefined;
        drag.current = { target: event.currentTarget, pointer: event.pointerId, start, original: editable, handle: hit };
        setHandle(hit);
        setBand(region(drag.current, start));
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId || !holder.current) return;
        if (!(event.buttons & 1)) return cancel();
        setBand(region(active, point(event, holder.current.getBoundingClientRect())));
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        const bounds = holder.current?.getBoundingClientRect();
        cancel();
        if (!mode || !event.isPrimary || event.button !== 0 || !bounds?.width || !bounds.height) return;
        const rect = region(active, point(event, bounds));
        commit(rect, screenRegion(rect, bounds), active.start);
      },
      onPointerCancel: abortPointer,
      onLostPointerCapture: abortPointer,
    },
  };
}
