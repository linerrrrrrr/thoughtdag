import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronDown, GitBranch } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { getNodeNameSource } from '../lib/node-display-name';
import { inputGraph } from '../lib/node-input-sources';
import { toast, useUiStore } from '../lib/ui-store';
import { hasFocusPanelSpace } from '../lib/use-canvas-panel-position';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useStore } from '../store';

export function HighlightBranchLink({ targets, number }: { targets?: readonly string[]; number: number }) {
  const t = useT();
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const multiple = !!targets && targets.length > 1;
  if (open && !multiple) setOpen(false);
  if (!targets?.length) return null;
  const label = fmt(t(multiple ? 'highlight.chooseBranch' : 'highlight.openBranch'), { n: number, count: targets.length });
  const show = (id: string) => {
    setOpen(false);
    if (!hasFocusPanelSpace()) return toast('info', t('highlight.widenWindow'));
    const ui = useUiStore.getState();
    if (trigger.current?.closest('[data-material-reader][data-scrim]')) ui.setReaderNodeId(null);
    ui.setPanelOpen(true, id);
  };
  return <>
    <button ref={trigger} type="button" className="highlight-branch-link nodrag nopan" data-highlight-branch-link
      data-export-omit aria-label={label} data-tooltip={open ? '' : label} data-tooltip-icon-only
      aria-haspopup={multiple ? 'menu' : undefined} aria-expanded={multiple ? open : undefined} aria-controls={open ? menuId : undefined}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onFocus={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (multiple) setOpen(!open);
        else show(targets[0]);
      }}>
      <GitBranch size={13} strokeWidth={1.75} aria-hidden />
      <span>{t('highlight.branch')}</span>
      {multiple ? <>{targets.length}<ChevronDown size={12} aria-hidden /></> : <ArrowUpRight size={12} aria-hidden />}
    </button>
    {multiple && open && <HighlightBranchPicker id={menuId} trigger={trigger} targets={targets} label={label}
      onClose={() => setOpen(false)} onPick={show} />}
  </>;
}

function HighlightBranchPicker({ id, trigger, targets, label, onClose, onPick }: {
  id: string; trigger: RefObject<HTMLButtonElement | null>; targets: readonly string[]; label: string;
  onClose: () => void; onPick: (id: string) => void;
}) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  const byId = useStore(state => inputGraph(state).byId);
  const dismiss = useEffectEvent(onClose);
  useDismissableLayer({ open: true, refs: [trigger, menu], restoreFocusRef: trigger,
    dismissOnFocusOutside: true, onDismiss: onClose });
  useLayoutEffect(() => {
    if (!menu.current || !trigger.current) return;
    const stop = followAnchoredMenu(trigger.current, menu.current, 'end', 6, { onAnchorHidden: () => dismiss() });
    menu.current.querySelector('button')?.focus({ preventScroll: true });
    return stop;
  }, [trigger]);
  return createPortal(<div ref={menu} id={id} role="menu" data-highlight-branch-picker data-type-surface="portal" aria-label={label}
    className="fixed z-[95] w-[280px] max-w-[calc(100*var(--ui-vw)-16px)] max-h-(--menu-available-height) rounded-overlay border border-line bg-card shadow-lg p-1 overflow-y-auto overscroll-contain nodrag nopan nowheel"
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()} onKeyDown={event => navigateActionMenu(event)}>
    {targets.map((target, index) => {
      const node = byId.get(target);
      if (!node) return null;
      const name = getNodeNameSource(node.data, t('ctx.unnamedNode'));
      return <button key={target} type="button" role="menuitem" data-highlight-branch-target={target}
        data-tooltip={name} data-tooltip-overflow onClick={() => onPick(target)}
        className="flex w-full items-center gap-related text-left text-control text-ink rounded-control px-2 py-1.5 hover:bg-wash focus-visible:bg-wash">
        <span className="text-meta tabular-nums text-ink-muted">{index + 1}</span>
        <span className="truncate">{name}</span>
      </button>;
    })}
  </div>, document.body);
}
