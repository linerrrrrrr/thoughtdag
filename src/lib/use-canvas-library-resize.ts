import { useCallback, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { uiScale, uiViewport } from './ui-scale';
import { useDismissableLayer } from './use-dismissable-layer';
import { constrainLibraryPanels, libraryPanelLimits, resizeLibraryPanel, updateLibraryPanelPreference, type LibraryPanelMetrics, type LibraryPanelPreferences, type LibraryPanelWidths, type LibraryResizeKind } from './canvas-library-geometry';

export const LIBRARY_LAYOUT_PREFERENCE = 'thoughtdag:canvas-library:layout:v1';
export interface CanvasLibraryResizeOptions {
  pageRef: RefObject<HTMLElement | null>;
  mainRef: RefObject<HTMLElement | null>;
  narrow: boolean;
  collapsed: boolean;
  disabled?: boolean;
  onBeforeResize?: () => void;
}
interface ResizeGesture {
  kind: LibraryResizeKind;
  pointerId: number;
  startX: number;
  initial: LibraryPanelWidths;
  metrics: LibraryPanelMetrics;
  capture: HTMLButtonElement;
}
type SeparatorProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref: (element: HTMLButtonElement | null) => void;
  'data-cursor': 'resize-width';
  'data-library-resize'?: string;
  'data-library-panel-resize'?: string;
};
const sameWidths = (a: LibraryPanelWidths, b: LibraryPanelWidths) => Math.abs(a.nav - b.nav) < .001 && Math.abs(a.panel - b.panel) < .001;
function savedWidths(): LibraryPanelPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(LIBRARY_LAYOUT_PREFERENCE) ?? 'null');
    return { ...(Number.isFinite(stored?.navWidth) && stored.navWidth > 0 ? { nav: stored.navWidth } : {}),
      ...(Number.isFinite(stored?.panelWidth) && stored.panelWidth > 0 ? { panel: stored.panelWidth } : {}) };
  } catch { return {}; }
}
function measureMetrics(options: CanvasLibraryResizeOptions): LibraryPanelMetrics {
  const scale = uiScale(), page = options.pageRef.current, main = options.mainRef.current;
  const style = page ? getComputedStyle(page) : getComputedStyle(document.documentElement);
  const mainStyle = main ? getComputedStyle(main) : null;
  const grid = main?.querySelector<HTMLElement>('.canvas-library-grid');
  const gridStyle = grid ? getComputedStyle(grid) : null;
  const number = (value: string | undefined, fallback: number) => value && /^\s*\d+(?:\.\d+)?px\s*$/.test(value) ? parseFloat(value) : fallback;
  const token = (name: string, fallback: number) => number(style.getPropertyValue(name), fallback);
  const height = token('--library-card-screen-height', innerWidth >= 1700 ? 227 : 212);
  const border = number(mainStyle?.borderLeftWidth, 0) + number(mainStyle?.borderRightWidth, 0);
  return {
    scale, viewport: uiViewport().width, peek: Math.max(16, Math.min(44, innerWidth * .03)), cardWidth: height * 5 / (3 * scale),
    insetStart: number(mainStyle?.paddingInlineStart, 16), insetEnd: number(mainStyle?.paddingInlineEnd, 16),
    gap: number(gridStyle?.columnGap, token('--library-grid-gap', 16)), scrollbar: main ? Math.max(0, main.offsetWidth - main.clientWidth - border) : 7,
    divider: token('--library-resize-width', 6), edge: options.narrow ? 0 : token('--library-edge-width', 8),
    border: number(style.borderRightWidth, 1), narrow: options.narrow, collapsed: options.collapsed,
  };
}

/** Reversible geometry only. During a pointer gesture React's card tree does
 * not rerender: CSS widths/ARIA update in place, then one commit persists. */
export function useCanvasLibraryResize(options: CanvasLibraryResizeOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const [initial] = useState(() => {
    const preferred = savedWidths();
    const metrics = measureMetrics({ pageRef: { current: null }, mainRef: { current: null }, narrow: options.narrow, collapsed: options.collapsed });
    return { preferred, metrics, widths: constrainLibraryPanels(preferred, metrics) };
  });
  const preferred = useRef<LibraryPanelPreferences>(initial.preferred);
  const metrics = useRef(initial.metrics);
  const [measured, setMeasured] = useState(initial.metrics);
  const [widths, setWidths] = useState(initial.widths);
  const live = useRef(widths), gesture = useRef<ResizeGesture | null>(null);
  const handleRef = useRef<HTMLElement | null>(null);
  const handles = useRef<Partial<Record<LibraryResizeKind, HTMLButtonElement>>>({});
  const [activeKind, setActiveKind] = useState<LibraryResizeKind | null>(null);

  const write = useCallback((next: LibraryPanelWidths) => {
    live.current = next;
    const page = latest.current.pageRef.current;
    page?.style.setProperty('--library-nav-width', `${next.nav}px`);
    page?.style.setProperty('--library-panel-width', `${next.panel}px`);
    page?.style.setProperty('--library-scrollbar-width', `${metrics.current.scrollbar}px`);
    const limits = libraryPanelLimits(next, metrics.current);
    for (const kind of ['nav', 'panel'] as const) {
      const handle = handles.current[kind]; if (!handle) continue;
      handle.setAttribute('aria-valuemin', String(Math.round(limits[kind].min)));
      handle.setAttribute('aria-valuemax', String(Math.round(limits[kind].max)));
      handle.setAttribute('aria-valuenow', String(Math.round(next[kind])));
    }
  }, []);
  const persist = useCallback((kind: LibraryResizeKind, value?: number) => {
    const next = updateLibraryPanelPreference(preferred.current, kind, value);
    preferred.current = next;
    try { localStorage.setItem(LIBRARY_LAYOUT_PREFERENCE, JSON.stringify({ navWidth: next.nav, panelWidth: next.panel })); } catch { /* Geometry remains usable when storage is unavailable. */ }
  }, []);
  const applyPointer = useCallback((event: Pick<ReactPointerEvent, 'pointerId' | 'clientX'>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    write(resizeLibraryPanel(current.initial, current.kind, event.clientX - current.startX, current.metrics));
  }, [write]);
  const finish = useCallback((cancelled: boolean, event?: Pick<ReactPointerEvent, 'pointerId' | 'clientX'>) => {
    const current = gesture.current;
    if (!current || event && event.pointerId !== current.pointerId) return;
    if (!cancelled && event) applyPointer(event);
    gesture.current = null; handleRef.current = null;
    const next = cancelled ? current.initial : live.current;
    write(next); setWidths(previous => sameWidths(previous, next) ? previous : next); setActiveKind(null);
    current.capture.classList.remove('is-resizing');
    latest.current.pageRef.current?.removeAttribute('data-library-resizing');
    try { if (current.capture.hasPointerCapture(current.pointerId)) current.capture.releasePointerCapture(current.pointerId); } catch { /* Capture may already be lost. */ }
    if (!cancelled && !sameWidths(current.initial, next)) persist(current.kind, next[current.kind]);
  }, [applyPointer, persist, write]);
  const cancel = useCallback(() => finish(true), [finish]);
  useDismissableLayer({ open: activeKind !== null, refs: [handleRef], priority: 10, dismissOnOutside: false, restoreFocus: false, onDismiss: cancel });

  const measure = useCallback(() => {
    if (gesture.current) finish(true);
    metrics.current = measureMetrics(latest.current);
    const next = constrainLibraryPanels(preferred.current, metrics.current);
    write(next);
    setMeasured(metrics.current);
    setWidths(previous => sameWidths(previous, next) ? previous : next);
  }, [finish, write]);
  useLayoutEffect(() => { measure(); }, [options.narrow, options.collapsed, measure]);
  useLayoutEffect(() => {
    // Page zoom changes the CSS viewport without changing --ui-scale. An
    // inherited vw-based inset may resolve only after the first new layout,
    // so take one follow-up measurement on the next frame, never a resize loop.
    let frame: number | null = null;
    const scheduleMeasure = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        measure();
        frame = requestAnimationFrame(() => {
          frame = null;
          // A new explicit resize owns its geometry after the first layout.
          if (!gesture.current) measure();
        });
      });
    };
    window.addEventListener('resize', scheduleMeasure); window.addEventListener('blur', cancel);
    const density = new MutationObserver(scheduleMeasure);
    density.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => {
      window.removeEventListener('resize', scheduleMeasure); window.removeEventListener('blur', cancel); density.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      const old = gesture.current; gesture.current = null;
      if (old?.capture.hasPointerCapture(old.pointerId)) old.capture.releasePointerCapture(old.pointerId);
    };
  }, [cancel, measure]);
  useLayoutEffect(() => { if (options.disabled && gesture.current) cancel(); }, [options.disabled, cancel]);

  const commitValue = useCallback((kind: LibraryResizeKind, requested?: number) => {
    if (latest.current.disabled || latest.current.narrow || kind === 'nav' && latest.current.collapsed) return;
    if (gesture.current) finish(true);
    latest.current.onBeforeResize?.(); metrics.current = measureMetrics(latest.current);
    setMeasured(metrics.current);
    const before = live.current;
    const value = requested ?? libraryPanelLimits(before, metrics.current)[kind].default;
    const next = resizeLibraryPanel(before, kind, (value - before[kind]) * metrics.current.scale, metrics.current);
    // Reset is a mode change even when the current pixels already match. Only
    // an explicitly resized boundary is saved; the other remains responsive.
    if (requested === undefined) persist(kind);
    else if (!sameWidths(before, next)) persist(kind, next[kind]);
    if (sameWidths(before, next)) return;
    write(next); setWidths(next);
  }, [finish, persist, write]);
  const separator = useCallback((kind: LibraryResizeKind): SeparatorProps => {
    const limits = libraryPanelLimits(widths, measured)[kind];
    return {
      ref: element => { if (element) handles.current[kind] = element; else delete handles.current[kind]; },
      role: 'separator', 'aria-orientation': 'vertical', 'aria-valuemin': Math.round(limits.min),
      'aria-valuemax': Math.round(limits.max), 'aria-valuenow': Math.round(widths[kind]),
      'data-cursor': 'resize-width', [kind === 'nav' ? 'data-library-resize' : 'data-library-panel-resize']: '',
      disabled: options.disabled,
      onPointerDown: event => {
        if (event.button !== 0 || !event.isPrimary || gesture.current || latest.current.disabled || latest.current.narrow || kind === 'nav' && latest.current.collapsed) return;
        latest.current.onBeforeResize?.(); event.preventDefault(); event.stopPropagation();
        metrics.current = measureMetrics(latest.current);
        gesture.current = { kind, pointerId: event.pointerId, startX: event.clientX, initial: { ...live.current }, metrics: metrics.current, capture: event.currentTarget };
        handleRef.current = event.currentTarget; event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.classList.add('is-resizing'); latest.current.pageRef.current?.setAttribute('data-library-resizing', kind);
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { finish(true); return; }
        setActiveKind(kind);
      },
      onPointerMove: event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.preventDefault(); event.stopPropagation();
        if (event.buttons === 0) finish(true, event); else applyPointer(event);
      },
      onPointerUp: event => { if (gesture.current?.pointerId === event.pointerId) { event.stopPropagation(); finish(false, event); } },
      onPointerCancel: event => { if (gesture.current?.pointerId === event.pointerId) finish(true, event); },
      onLostPointerCapture: event => { if (gesture.current?.pointerId === event.pointerId && gesture.current.capture === event.target) finish(true, event); },
      onDoubleClick: event => { event.preventDefault(); event.stopPropagation(); commitValue(kind); },
      onKeyDown: event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation(); if (gesture.current) return;
        const bounds = libraryPanelLimits(live.current, metrics.current)[kind], step = event.shiftKey ? 32 : 8;
        commitValue(kind, event.key === 'Home' ? undefined : event.key === 'End' ? bounds.max : live.current[kind] + (event.key === 'ArrowLeft' ? -step : step));
      },
    };
  }, [applyPointer, commitValue, finish, measured, options.disabled, widths]);
  return {
    style: { '--library-nav-width': `${widths.nav}px`, '--library-panel-width': `${widths.panel}px`, '--library-scrollbar-width': `${measured.scrollbar}px` } as CSSProperties,
    navProps: separator('nav'), panelProps: separator('panel'), active: activeKind !== null, activeKind, cancel, widths,
    limits: libraryPanelLimits(widths, measured),
  };
}
