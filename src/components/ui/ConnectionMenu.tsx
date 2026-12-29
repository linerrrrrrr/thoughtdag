import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { followAnchoredMenu } from '../../lib/anchored-menu';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';

interface MenuProps {
  label: string;
  value: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  compact?: boolean;
  field?: string;
  invalid?: boolean;
}

/** Keep the popup in the settings focus boundary, outside the scrolling field list. */
export default function ConnectionMenu({ label, value, children, disabled, compact, field, invalid }: MenuProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useDismissableLayer({
    open, refs: [trigger, menu], dismissOnFocusOutside: true,
    restoreFocusRef: trigger, onDismiss: () => setOpen(false),
  });
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const popup = menu.current;
    if (!open || !anchor || !popup) return;
    const place = () => { if (!compact) popup.style.width = anchor.offsetWidth + 'px'; };
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    place();
    const stop = followAnchoredMenu(anchor, popup, compact ? 'end' : 'start', 5,
      host ? { host, onAnchorHidden: () => setOpen(false) } : undefined);
    const first = popup.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? popup.querySelector<HTMLElement>('button:enabled');
    (first ?? popup).focus({ preventScroll: true });
    if (first) popup.scrollTop = Math.max(0, first.offsetTop - popup.clientHeight / 2);
    return () => { stop(); observer.disconnect(); };
  }, [open, compact, host]);

  return <>
    <button type="button" className={compact ? 'connection-count' : 'connection-select'}
      ref={trigger} aria-expanded={open} aria-label={label} aria-controls={open ? id : undefined}
      data-field={field} data-invalid={invalid || undefined} disabled={disabled} onClick={event => {
        setHost(event.currentTarget.closest<HTMLElement>('.workspace-settings-layout'));
        setOpen(!open);
      }}>
      {value}<ChevronDown size={14} strokeWidth={1.75} aria-hidden />
    </button>
    {open && createPortal(<div ref={menu} id={id} data-cursor="native" data-type-surface="portal" data-connection-menu={field ?? 'models'} tabIndex={-1}
      role="group" aria-label={label} className="connection-popover text-control"
      data-compact={compact || undefined} style={{ position: host ? 'absolute' : 'fixed' }}
      onClick={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button:enabled')) return;
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        if (!buttons.length) return;
        event.preventDefault();
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }}>{children}</div>, host ?? document.body)}
  </>;
}
