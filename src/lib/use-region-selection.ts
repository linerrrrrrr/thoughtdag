import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { useDismissableLayer } from './use-dismissable-layer';

export type Region = [number, number, number, number];
type ScreenRect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
export type ClipHandler = (page: number, rect: Region, crop: HTMLCanvasElement, screen: ScreenRect) => void;
type Point = { x: number; y: number };
type Drag = { pointer: number; target: HTMLDivElement; start: Point };

export function areaStyle([left, top, width, height]: Region) {
  return { left: left * 100 + '%', top: top * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' };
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

function region(a: Point, b: Point): Region {
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)];
}

/** A single captured pointer owns the gesture. Only its primary release
 * commits, including a clamped release beyond the page or image edge. */
export function useRegionSelection(holder: RefObject<HTMLElement | null>, mode: string | false,
  commit: (rect: Region, screen: ScreenRect, start: Point) => void) {
  const drag = useRef<Drag | null>(null);
  const [band, setBand] = useState<Region | null>(null);
  const cancel = useCallback(() => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setBand(null);
    if (active.target.hasPointerCapture(active.pointer)) active.target.releasePointerCapture(active.pointer);
  }, []);
  useLayoutEffect(() => cancel, [cancel, mode]);
  useDismissableLayer({ open: !!band, refs: [holder], dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });
  const abortPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) cancel();
  };
  return {
    band,
    regionProps: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (!mode || !event.isPrimary || event.button !== 0 || drag.current) return;
        const bounds = holder.current?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        const start = point(event, bounds);
        drag.current = { target: event.currentTarget, pointer: event.pointerId, start };
        setBand(region(start, start));
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId || !holder.current) return;
        if (!(event.buttons & 1)) return cancel();
        setBand(region(active.start, point(event, holder.current.getBoundingClientRect())));
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        const bounds = holder.current?.getBoundingClientRect();
        cancel();
        if (!mode || !event.isPrimary || event.button !== 0 || !bounds?.width || !bounds.height) return;
        const rect = region(active.start, point(event, bounds));
        const [x, y, w, h] = rect;
        commit(rect, { left: bounds.left + x * bounds.width, top: bounds.top + y * bounds.height,
          width: w * bounds.width, height: h * bounds.height }, active.start);
      },
      onPointerCancel: abortPointer,
      onLostPointerCapture: abortPointer,
    },
  };
}
