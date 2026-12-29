import { useLayoutEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { PANEL_MIN_WINDOW_WIDTH } from './constants';
import { useCanvasEditing } from './canvas-editing';
import { uiRect, uiViewport, uiToScreen } from './ui-scale';

export const hasFocusPanelSpace = () => uiViewport().width >= PANEL_MIN_WINDOW_WIDTH;
const subscribeToFocusPanelSpace = (onChange: () => void) => {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
};

/** Hide the reader before paint when the canvas no longer has room beside it. */
export function useFocusPanelSpace() {
  return useSyncExternalStore(subscribeToFocusPanelSpace, hasFocusPanelSpace);
}

/** Tool cards dock below their toolbar; geometry inspectors keep the right dock. */
export function useCanvasPanelPosition(open = true, dock: 'left' | 'right' | 'selection-properties' = 'right'): CSSProperties {
  const side = dock === 'left' ? 'left' : 'right';
  const region = useCanvasEditing(state => dock === 'selection-properties' && state.selectionRegionMode === 'editing' ? state.selectionRegion : null);
  const [position, setPosition] = useState<CSSProperties>({ top: 82, [side]: 16 });
  useLayoutEffect(() => {
    if (!open) return;
    const header = document.querySelector<HTMLElement>('[data-canvas-header]');
    const pane = header?.closest<HTMLElement>('[data-canvas-pane]');
    const workspace = pane?.closest('[data-canvas-workspace]');
    const toolbar = header?.querySelector<HTMLElement>(side === 'left' ? '[data-project-switcher]' : '[data-top-toolbar]');
    const measure = () => {
      const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-canvas-inset'));
      const bounds = header ? uiRect(header) : undefined;
      const viewport = uiViewport();
      const bottom = pane && workspace?.hasAttribute('data-topic-tools-bottom')
        ? Math.max(0, viewport.height - uiRect(pane).bottom) : 0;
      const selectionToolbar = region && document.querySelector<HTMLElement>('[data-selection-target-control]');
      const selectionInset = selectionToolbar ? selectionToolbar.offsetHeight + gap : 0;
      const top = (bounds?.bottom ?? 66) + gap + selectionInset;
      const toolbarBounds = toolbar ? uiRect(toolbar) : undefined;
      const left = side === 'left' ? Math.max(16, toolbarBounds?.left ?? bounds?.left ?? 16) : undefined;
      const right = side === 'right' ? Math.max(16, viewport.width - (toolbarBounds?.right ?? viewport.width - 16)) : undefined;
      const oppositeInset = side === 'left' ? Math.max(gap, viewport.width - (bounds?.right ?? viewport.width - gap)) : Math.max(gap, bounds?.left ?? gap);
      const horizontalInsets = (left ?? right ?? 16) + oppositeInset;
      // CSS viewport units constrain the surface during resize, before observers run.
      const next = { top, left, right, maxWidth: `max(0px, calc(100 * var(--ui-vw) - ${horizontalInsets}px))`, maxHeight: `max(0px, calc(100 * var(--ui-dvh) - ${top + 16 + bottom}px))`, '--canvas-tools-top': `${top}px` };
      setPosition((previous) => Object.entries(next).every(([key, value]) => previous[key as keyof CSSProperties] === value) ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    if (pane) observer.observe(pane);
    if (toolbar) observer.observe(toolbar);
    const selectionToolbar = document.querySelector('[data-selection-target-control]');
    if (selectionToolbar) observer.observe(selectionToolbar);
    // At its minimum width the canvas can move sideways while its header stays the same size.
    let details: Element | null = null;
    const observeDetails = () => {
      const next = workspace?.querySelector(':scope > [data-focus-panel]') ?? null;
      if (next === details) return;
      if (details) observer.unobserve(details);
      details = next;
      if (details) observer.observe(details);
      measure();
    };
    const columns = new MutationObserver(observeDetails);
    if (workspace) columns.observe(workspace, { childList: true });
    observeDetails();
    window.addEventListener('resize', measure);
    return () => { columns.disconnect(); observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [open, side, region]);
  return position;
}

/** Keep preview and locate actions in the larger unobscured canvas region. */
export function canvasToolViewport(canvas: HTMLElement, panel: HTMLElement) {
  const gap = uiToScreen(16);
  const canvasBounds = canvas.getBoundingClientRect();
  const panelBounds = panel.getBoundingClientRect();
  const top = Math.max(gap, (document.querySelector('[data-canvas-header]')?.getBoundingClientRect().bottom ?? uiToScreen(66)) - canvasBounds.top + gap);
  const beside = { x: gap, y: top, width: Math.max(0, panelBounds.left - canvasBounds.left - gap * 2), height: Math.max(0, canvasBounds.height - top - gap) };
  const belowTop = panelBounds.bottom - canvasBounds.top + gap;
  const below = { x: gap, y: belowTop, width: Math.max(0, canvasBounds.width - gap * 2), height: Math.max(0, canvasBounds.height - belowTop - gap) };
  return beside.width * beside.height >= below.width * below.height ? beside : below;
}
