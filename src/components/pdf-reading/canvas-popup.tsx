import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { followAnchoredMenu } from '../../lib/anchored-menu';

type PopupProps = {
  trigger: RefObject<HTMLButtonElement | null>;
  panel: RefObject<HTMLElement | null>;
  close: (focus?: boolean) => void;
  label: string;
  className: string;
  matchWidth?: HTMLElement;
  children: ReactNode;
  onMouseLeave?: () => void;
};

export function CanvasPopup({ trigger, panel, close, label, className, matchWidth, children, onMouseLeave }: PopupProps) {
  const canvas = matchWidth?.matches('[data-reading-slot]')
    ? matchWidth.closest<HTMLElement>('[data-type-surface="canvas-viewport"]') ?? undefined
    : undefined;
  const resizeHandle = useRef<HTMLElement>(null);
  const dismiss = useRef(close);
  useLayoutEffect(() => {
    dismiss.current = close;
  });
  useDismissableLayer({
    open: true,
    refs: [trigger, panel, resizeHandle],
    restoreFocusRef: trigger,
    onDismiss: () => close(),
    dismissOnFocusOutside: true,
    priority: 14,
  });
  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = panel.current;
    if (!button || !popup) return;
    // Resizing this dock is part of the open settings interaction. The grip
    // owns Escape during its drag; all other outside clicks still dismiss.
    resizeHandle.current = matchWidth?.querySelector<HTMLElement>(':scope > [data-side-width]') ?? null;
    // Measure the dock's painted edges in the portal's own zoom coordinates.
    const stop = followAnchoredMenu(button, popup, matchWidth ? (_rect, width, scale) => {
      const bounds = matchWidth.getBoundingClientRect();
      if (Math.abs(width - bounds.width) > 0.02) popup.style.width = bounds.width / scale + 'px';
      return bounds.left;
    } : 'end', 6, {
      host: canvas,
      onAnchorHidden: () => dismiss.current(),
    });
    popup.focus({ preventScroll: true });
    return () => {
      resizeHandle.current = null;
      stop();
    };
  }, [trigger, panel, matchWidth, canvas]);
  return createPortal(
    <section
      ref={panel}
      aria-label={label}
      role="dialog"
      tabIndex={-1}
      data-type-surface={canvas ? 'node-model-menu' : 'portal'}
      data-reading-popup
      data-cursor="neutral"
      className={className + ' canvas-popup text-control nowheel nopan nodrag'}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </section>,
    canvas ?? document.body,
  );
}
