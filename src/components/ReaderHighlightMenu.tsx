import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Trash2 } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useStore } from '../store';
import type { Highlight } from '../types';

export interface ReaderHighlightEntry {
  nodeId: string;
  mark: Highlight;
  label?: string;
}

export default function ReaderHighlightMenu({ entries, penRef }: {
  entries: ReaderHighlightEntry[];
  penRef: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  const removeHighlight = useStore(s => s.removeHighlight);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismissableLayer({ open, refs: [trigger, panel], dismissOnFocusOutside: true,
    restoreFocusRef: trigger, onDismiss: () => setOpen(false) });
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const stop = followAnchoredMenu(trigger.current, panel.current, 'end');
    panel.current.focus({ preventScroll: true });
    return stop;
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="reader-heading-action" data-reader-highlight-menu-toggle data-export-omit="edit"
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      {t('highlight.title')} <span className="tabular-nums">{entries.length}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={panel} id={id} role="dialog" tabIndex={-1} aria-label={t('highlight.title')}
      data-reader-highlight-menu data-export-omit="edit" data-type-surface="portal"
      className="reader-highlight-menu fixed z-[95] overflow-y-auto overscroll-contain rounded-overlay border border-line bg-card p-toolbar-inset shadow-lg">
      <ul className="node-highlight-list">
        {entries.map(({ nodeId, mark, label }, index) => <li key={JSON.stringify([nodeId, mark.id])} className="node-highlight-item">
          <div className="node-highlight-text">
            {label && <div className="text-meta text-ink-muted">{label}</div>}
            {mark.text}
          </div>
          <button type="button" className="object-action-danger flex size-control-size shrink-0 items-center justify-center rounded-control"
            data-tooltip={t('actions.deleteHighlight')} data-tooltip-icon-only
            aria-label={fmt(t('hlov.deleteRecord'), { entry: label ? `${label} · ${mark.text}` : mark.text })}
            onClick={() => {
              const actions = panel.current?.querySelectorAll('button');
              (actions?.[index + 1] ?? actions?.[index - 1] ?? penRef.current)?.focus({ preventScroll: true });
              removeHighlight(nodeId, mark.id);
            }}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </div>, document.body)}
  </>;
}
