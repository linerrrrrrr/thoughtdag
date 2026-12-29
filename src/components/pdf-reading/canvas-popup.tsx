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
  children: ReactNode;
  onMouseLeave?: () => void;
};

export function CanvasPopup({ trigger, panel, close, label, className, children, onMouseLeave }: PopupProps) {
  const dismiss = useRef(close);
  useLayoutEffect(() => {
    dismiss.current = close;
  });
  useDismissableLayer({
    open: true,
    refs: [trigger, panel],
    restoreFocusRef: trigger,
    onDismiss: () => close(),
    dismissOnFocusOutside: true,
    priority: 14,
  });
  useLayoutEffect(() => {
    if (!trigger.current || !panel.current) return;
    const stop = followAnchoredMenu(trigger.current, panel.current, className === 'date-pop' ? 'start' : 'end', 6, {
      onAnchorHidden: () => dismiss.current(),
    });
    panel.current.focus({ preventScroll: true });
    return stop;
  }, [trigger, panel, className]);
  return createPortal(
    <section
      ref={panel}
      aria-label={label}
      role="dialog"
      tabIndex={-1}
      data-type-surface="portal"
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
    document.body,
  );
}
