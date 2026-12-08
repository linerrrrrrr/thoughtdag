import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { uiRect, uiViewport } from '../lib/ui-scale';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { isImeComposing } from '../utils';

interface Props {
  id: string;
  label: string;
  anchorRef: RefObject<HTMLButtonElement | null>;
  suppressRestoreRef?: RefObject<boolean>;
  onClose: () => void;
  children: ReactNode;
}

export default function CanvasLibraryMenu({ id, label, anchorRef, suppressRestoreRef, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  useDismissableLayer({ open: true, refs: [ref, anchorRef], dismissOnFocusOutside: true,
    // Explicit menu-to-dialog actions unmount in the same update as the new
    // dialog mounts. Read this ref at cleanup, not at the previous render.
    get restoreFocus() { return suppressRestoreRef?.current !== true; },
    restoreFocusRef: anchorRef, onDismiss: onClose });
  useLayoutEffect(() => {
    if (!anchorRef.current || !ref.current) return;
    const anchor = uiRect(anchorRef.current), menu = uiRect(ref.current), viewport = uiViewport();
    setPosition({
      left: Math.max(8, Math.min(viewport.width - menu.width - 8, anchor.right - menu.width)),
      top: Math.max(8, anchor.bottom + menu.height + 8 <= viewport.height ? anchor.bottom + 4 : anchor.top - menu.height - 4),
    });
    ref.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [anchorRef]);
  useEffect(() => {
    const close = (event: Event) => { if (!(event.target instanceof Node) || !ref.current?.contains(event.target)) onClose(); };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [onClose]);
  return createPortal(<div ref={ref} id={id} role="menu" data-type-surface="portal"
    className="canvas-library-card-menu text-control" aria-label={label} style={position}
    onKeyDown={event => {
      if (isImeComposing(event) || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>{children}</div>, document.body);
}
