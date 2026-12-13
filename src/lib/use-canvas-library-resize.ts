import { useCallback, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { uiScale, uiViewport } from './ui-scale';
import { useDismissableLayer } from './use-dismissable-layer';
import { constrainLibraryPanels, libraryNavPreference, resizeLibraryPanel, type LibraryPanelMetrics, type LibraryPanelWidths } from './canvas-library-geometry';

export const LIBRARY_LAYOUT_PREFERENCE = 'thoughtdag:canvas-library:layout:v1';
export interface CanvasLibraryResizeOptions {
  pageRef: RefObject<HTMLElement | null>;
  mainRef: RefObject<HTMLElement | null>;
  collapsed: boolean;
  disabled?: boolean;
  onBeforeResize?: () => void;
}
interface ResizeGesture {
  pointerId: number;
  startX: number;
  initial: LibraryPanelWidths;
  metrics: LibraryPanelMetrics;
  capture: HTMLButtonElement;
}
type SeparatorProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref: RefObject<HTMLButtonElement | null>;
  'data-cursor': 'resize-width';
  'data-library-resize': string;
};

function savedNavWidth() {
  try { return libraryNavPreference(JSON.parse(localStorage.getItem(LIBRARY_LAYOUT_PREFERENCE) ?? 'null')); }
  catch { return undefined; }
}

function measureMetrics(collapsed: boolean, page?: HTMLElement | null, main?: HTMLElement | null): LibraryPanelMetrics {
  const scale = uiScale(), viewport = uiViewport().width;
  const rootStyle = getComputedStyle(document.documentElement);
  const compact = viewport <= 56 * parseFloat(rootStyle.fontSize);
  const style = page ? getComputedStyle(page) : rootStyle;
  const mainStyle = main ? getComputedStyle(main) : null;
  const grid = main?.querySelector<HTMLElement>('.canvas-library-grid');
  const number = (value: string | undefined, fallback: number) => value && /^\s*\d+(?:\.\d+)?px\s*$/.test(value) ? parseFloat(value) : fallback;
  const token = (name: string, fallback: number) => number(style.getPropertyValue(name), fallback);
  const insetStart = number(mainStyle?.paddingInlineStart, 16), insetEnd = number(mainStyle?.paddingInlineEnd, 16);
  // The full-width path spans the actual content box. Integer offsetWidth
  // and clientWidth can lose a fraction of a card track under CSS zoom.
  const path = main?.querySelector<HTMLElement>('.canvas-library-path');
  const scrollbar = main && path
    ? Math.max(0, (main.getBoundingClientRect().width - path.getBoundingClientRect().width) / scale - insetStart - insetEnd)
    : 7;
  return {
    scale, viewport, peek: Math.max(16, Math.min(44, innerWidth * .03)),
    cardWidth: token('--library-card-width', 390), insetStart, insetEnd, scrollbar,
    gap: number(grid ? getComputedStyle(grid).columnGap : undefined, token('--library-grid-gap', 16)),
    divider: token('--library-resize-width', 6), edge: compact ? 0 : token('--library-edge-width', 8),
    border: compact ? 0 : number(style.borderRightWidth, 1), compact, collapsed,
  };
}

/** During a pointer gesture only CSS widths and ARIA change. One commit
 * persists the directory preference when the pointer is released. */
export function useCanvasLibraryResize(options: CanvasLibraryResizeOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const [initialNav] = useState(savedNavWidth);
  const preferred = useRef(initialNav);
  const [widths, setWidths] = useState(() => constrainLibraryPanels(initialNav, measureMetrics(options.collapsed)));
  const live = useRef(widths), gesture = useRef<ResizeGesture | null>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState(false);

  const write = useCallback((next: LibraryPanelWidths) => {
    live.current = next;
    const page = latest.current.pageRef.current;
    page?.style.setProperty('--library-nav-width', `${next.nav}px`);
    page?.style.setProperty('--library-panel-width', `${next.panel}px`);
    handleRef.current?.setAttribute('aria-valuenow', String(Math.round(next.nav)));
  }, []);
  const persist = useCallback((navWidth?: number) => {
    preferred.current = navWidth;
    try { localStorage.setItem(LIBRARY_LAYOUT_PREFERENCE, JSON.stringify({ navWidth })); } catch { /* Geometry remains usable when storage is unavailable. */ }
  }, []);
  const applyPointer = useCallback((event: Pick<ReactPointerEvent, 'pointerId' | 'clientX'>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    write(resizeLibraryPanel(current.initial, event.clientX - current.startX, current.metrics));
  }, [write]);
  const finish = useCallback((cancelled: boolean, event?: Pick<ReactPointerEvent, 'pointerId' | 'clientX'>) => {
    const current = gesture.current;
    if (!current || event && event.pointerId !== current.pointerId) return;
    if (!cancelled && event) applyPointer(event);
    gesture.current = null;
    const next = cancelled ? current.initial : live.current;
    write(next); setWidths(next); setActive(false);
    current.capture.classList.remove('is-resizing');
    latest.current.pageRef.current?.removeAttribute('data-library-resizing');
    try { if (current.capture.hasPointerCapture(current.pointerId)) current.capture.releasePointerCapture(current.pointerId); } catch { /* Capture may already be lost. */ }
    if (!cancelled && next.nav !== current.initial.nav) persist(next.nav);
  }, [applyPointer, persist, write]);
  const cancel = useCallback(() => finish(true), [finish]);
  useDismissableLayer({ open: active, refs: [handleRef], priority: 10, dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });

  const measure = useCallback(() => {
    if (gesture.current) finish(true);
    const { collapsed, pageRef, mainRef } = latest.current;
    const next = constrainLibraryPanels(preferred.current, measureMetrics(collapsed, pageRef.current, mainRef.current));
    write(next); setWidths(next);
  }, [finish, write]);
  useLayoutEffect(() => { measure(); }, [options.collapsed, measure]);
  useLayoutEffect(() => {
    // Container-query insets can settle after the window resize event.
    // Observe the viewport-sized overlay, never the panel we write to.
    const overlay = latest.current.pageRef.current?.parentElement;
    const viewport = new ResizeObserver(measure);
    if (overlay) viewport.observe(overlay);
    let frame: number | null = null;
    const scheduleMeasure = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    window.addEventListener('blur', cancel);
    const density = new MutationObserver(scheduleMeasure);
    density.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => {
      window.removeEventListener('blur', cancel); viewport.disconnect(); density.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      const old = gesture.current; gesture.current = null;
      if (old?.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId);
    };
  }, [cancel, measure]);
  useLayoutEffect(() => { if (options.disabled && gesture.current) cancel(); }, [options.disabled, cancel]);

  const commitValue = (requested?: number) => {
    if (options.disabled || options.collapsed || widths.narrow) return;
    if (gesture.current) finish(true);
    options.onBeforeResize?.();
    const metrics = measureMetrics(options.collapsed, options.pageRef.current, options.mainRef.current);
    const next = constrainLibraryPanels(requested, metrics);
    // Reset clears the preference even when the current pixels match.
    if (requested === undefined) persist();
    else if (next.nav !== live.current.nav) persist(next.nav);
    write(next); setWidths(next);
  };
  const navProps: SeparatorProps = {
    ref: handleRef,
    role: 'separator', 'aria-orientation': 'vertical', 'aria-valuemin': Math.round(widths.navMin),
    'aria-valuemax': Math.round(widths.navMax), 'aria-valuenow': Math.round(widths.nav),
    'data-cursor': 'resize-width', 'data-library-resize': '',
    disabled: options.disabled,
    onPointerDown: event => {
      if (event.button !== 0 || !event.isPrimary || gesture.current || options.disabled || options.collapsed || widths.narrow) return;
      options.onBeforeResize?.(); event.preventDefault(); event.stopPropagation();
      const metrics = measureMetrics(options.collapsed, options.pageRef.current, options.mainRef.current);
      gesture.current = { pointerId: event.pointerId, startX: event.clientX, initial: live.current, metrics, capture: event.currentTarget };
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.classList.add('is-resizing'); options.pageRef.current?.setAttribute('data-library-resizing', 'nav');
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { finish(true); return; }
      setActive(true);
    },
    onPointerMove: event => {
      if (gesture.current?.pointerId !== event.pointerId) return;
      event.preventDefault(); event.stopPropagation();
      if (event.buttons === 0) finish(true, event); else applyPointer(event);
    },
    onPointerUp: event => { if (gesture.current?.pointerId === event.pointerId) { event.stopPropagation(); finish(false, event); } },
    onPointerCancel: event => { if (gesture.current?.pointerId === event.pointerId) finish(true, event); },
    onLostPointerCapture: event => { if (gesture.current?.pointerId === event.pointerId && gesture.current.capture === event.target) finish(true, event); },
    onDoubleClick: event => { event.preventDefault(); event.stopPropagation(); commitValue(); },
    onKeyDown: event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); if (gesture.current) return;
      const step = event.shiftKey ? 32 : 8;
      commitValue(event.key === 'Home' ? undefined : event.key === 'End' ? widths.navMax : widths.nav + (event.key === 'ArrowLeft' ? -step : step));
    },
  };
  return {
    style: {
      '--library-nav-width': `${widths.nav}px`, '--library-panel-width': `${widths.panel}px`,
      '--library-columns': widths.columns,
    } as CSSProperties,
    navProps, active, cancel, widths, narrow: widths.narrow, columns: widths.columns,
  };
}
