import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { navigateActionMenu } from '../lib/menu-keyboard';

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
  useDismissableLayer({ open: true, refs: [ref, anchorRef], dismissOnFocusOutside: true,
    // Explicit menu-to-dialog actions unmount in the same update as the new
    // dialog mounts. Read this ref at cleanup, not at the previous render.
    get restoreFocus() { return suppressRestoreRef?.current !== true; },
    restoreFocusRef: anchorRef, onDismiss: onClose });
  useLayoutEffect(() => {
    if (!anchorRef.current || !ref.current) return;
    const stop = followAnchoredMenu(anchorRef.current, ref.current, 'end', 4);
    ref.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    return stop;
  }, [anchorRef]);
  useEffect(() => {
    const close = (event: Event) => { if (!(event.target instanceof Node) || !ref.current?.contains(event.target)) onClose(); };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [onClose]);
  return createPortal(<div ref={ref} id={id} role="menu" data-type-surface="portal"
    data-context-menu="anchor" className="canvas-library-card-menu" aria-label={label}
    onKeyDown={event => navigateActionMenu(event, onClose)}>{children}</div>, document.body);
}
