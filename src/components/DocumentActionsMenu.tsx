import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Download, MoreHorizontal } from 'lucide-react';
import { useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { NodeMenuIcon } from '../design-system/NodeMenuIcon';
import './CanvasFilesPanel.css';

/** A file node and its reader share the same secondary action menu. */
export default function DocumentActionsMenu({ compact, documentMenu, nodeReader, triggerRef, download, children, overflowDelete }: {
  download?: boolean;
  documentMenu?: boolean;
  compact?: boolean;
  nodeReader?: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
  overflowDelete?: ReactNode;
}) {
  const t = useT();
  const label = t(download ? 'officeDocument.export' : compact ? 'ctx.nodeActions' : 'document.more');
  const id = useId();
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [collectDelete, setCollectDelete] = useState(false);
  useDismissableLayer({ open, refs: [trigger, menu], restoreFocusRef: trigger,
    dismissOnFocusOutside: true, dismissOnRightClickOutside: true, onDismiss: () => setOpen(false) });
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const row = trigger.current.closest('.node-header-main');
    const remove = row?.querySelector('[data-node-header-delete]');
    const sync = () => setCollectDelete(!!remove && !remove.getClientRects().length);
    const observer = remove && new ResizeObserver(sync);
    if (row && observer) { sync(); observer.observe(row); }
    const stop = followAnchoredMenu(trigger.current, menu.current, 'end', 6, { onAnchorHidden: () => setOpen(false) });
    menu.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    return () => { observer?.disconnect(); stop(); };
  }, [open, trigger]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return <>
    <button ref={trigger} type="button" data-document-more={download ? undefined : ''} data-node-header-menu={!download && compact || undefined}
      data-office-export={download || undefined} data-tooltip={download ? label : undefined} data-tooltip-icon-only={download || undefined} data-node-reader={nodeReader} data-export-omit="files"
      aria-label={label} aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined}
      className={`${compact ? 'w-6 h-6' : 'w-8 h-8'} shrink-0 flex items-center justify-center rounded-control text-ink-muted hover:bg-wash hover:text-ink aria-expanded:bg-wash`}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); setOpen(true); }
      }}
      onClick={event => { event.stopPropagation(); setOpen(!open); }}>
      {download ? <Download size={15} strokeWidth={1.75} /> : compact && !documentMenu ? <NodeMenuIcon /> : <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden />}
    </button>
    {open && createPortal(<div ref={menu} id={id} role="menu" aria-label={label} data-node-header-overflow={!download && compact || undefined}
      data-document-actions-menu data-context-menu="anchor" data-selection-menu data-cursor="neutral" data-type-surface="portal" data-export-omit="files"
      className="canvas-file-menu text-control nodrag nopan nowheel"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onClick={event => {
        // Let the item's own action run before unmounting the menu.
        event.stopPropagation();
        if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) close();
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowRight' && event.target instanceof Element && event.target.closest('[data-ruler]')) {
          event.preventDefault();
          event.target.closest('button')?.click();
        }
        navigateActionMenu(event, close);
        if (event.key !== 'Tab') event.stopPropagation();
      }}>
      {children}
      {collectDelete && overflowDelete}
    </div>, document.body)}
  </>;
}
