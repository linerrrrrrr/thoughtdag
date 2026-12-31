import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, GripVertical, Loader2, Paperclip, Pause, Play, Square, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { placementIndex } from '../../lib/magnetic-sort/geometry';
import { useMagneticSort } from '../../lib/magnetic-sort/use-magnetic-sort';
import type { PromptMode } from '../../lib/prompt-queue/types';
import type { SideThread } from '../../lib/side-chat';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { isViewerMode } from '../../lib/viewer-mode';
import { useStore } from '../../store';
import { isImeComposing } from '../../utils';
import { PromptQueueMode } from '../prompt-queue/PromptQueueRow';
import './SideChatQueue.css';

export function SideChatStop({ thread }: { thread: SideThread }) {
  const t = useT();
  const active = thread.turns.find(turn => turn.node.data.isLoading)?.node;
  if (!active || isViewerMode) return null;
  return <button type="button" data-button="quiet" data-icon-only className="side-chat-stop"
    aria-label={t('actions.stop')} data-tooltip={t('actions.stop')} onClick={() => useStore.getState().stopGeneration(active.id)}>
    <Square size={13} fill="currentColor" strokeWidth={1.75} aria-hidden />
  </button>;
}

type Message = {
  id: string; text: string; mode: PromptMode;
  attachments: readonly { name: string }[];
  unavailable?: string;
};

interface Props {
  items: readonly Message[];
  paused: boolean;
  busy?: boolean;
  checkReceipt?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onModeChange: (id: string, mode: PromptMode) => void;
  onReorder: (ids: string[]) => void;
  onRemove: (id: string) => void;
}

/** The composer owns typing. This anchored list only acts on submitted messages. */
export function SideChatQueue({ items, paused, busy, checkReceipt, onEnabledChange, onModeChange, onReorder, onRemove }: Props) {
  const t = useT();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string> | null>(null);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const ids = items.map(item => item.id);
  const open = !collapsed || ids.some(id => !collapsed.has(id));
  const byId = new Map(items.map(item => [item.id, item]));
  const first = items[0];
  const locked = busy || checkReceipt;
  const previousCount = useRef(items.length);
  useLayoutEffect(() => {
    if (items.length > previousCount.current && !root.current?.contains(document.activeElement)) {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    }
    previousCount.current = items.length;
  }, [items.length]);
  useDismissableLayer({ open: open && focused, refs: [root], restoreFocusRef: toggle, dismissOnOutside: false,
    onDismiss: () => { setCollapsed(new Set(ids)); toggle.current?.focus({ preventScroll: true }); } });
  const move = (id: string, to: number) => {
    if (locked || to < 0 || to >= ids.length || !byId.has(id) || ids[to] === id) return;
    const order = ids.filter(key => key !== id);
    order.splice(to, 0, id);
    onReorder(order);
  };
  const sort = useMagneticSort({
    rootRef: list, groups: [{ id: listId, ids }], disabled: !!locked || !open || ids.length < 2,
    onPlace: intent => move(intent.itemId, placementIndex(ids, intent)),
  });
  const label = fmt(t(paused ? 'sideChat.paused' : 'sideChat.queued'), { count: items.length });
  const runLabel = t(checkReceipt ? 'sideChat.checkReceipt' : !paused ? 'promptQueue.pause'
    : first.mode === 'guide' ? 'sideChat.sendGuide' : 'sideChat.resumeQueue');
  return <div ref={root} className="side-chat-queue nodrag nopan" data-side-queue="" data-cursor="native"
    onFocusCapture={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <div className="side-queue-heading">
      <button ref={toggle} type="button" data-button="quiet" data-side-queue-toggle=""
        aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setCollapsed(open ? new Set(ids) : null)}>
        <ChevronDown size={14} aria-hidden /><span aria-live="polite">{label}</span>
        {!open && <span className="truncate" data-tooltip={first.text} data-tooltip-overflow>{first.text}</span>}
      </button>
      <button type="button" data-button="quiet" className="side-queue-run" data-icon-only={!paused || undefined}
        data-side-queue-resume={paused ? '' : undefined} aria-label={runLabel} data-tooltip-icon-only disabled={busy}
        onClick={() => onEnabledChange(paused)}>
        {busy ? <Loader2 className="animate-spin" size={14} aria-hidden /> : paused
          ? <><Play size={14} aria-hidden /><span>{runLabel}</span></> : <Pause size={14} aria-hidden />}
      </button>
    </div>
    {open && <ol {...sort.pointerHandlers} id={listId} ref={el => { list.current = el; sort.registerList(listId, el); }}
      className="nowheel" aria-label={t('sideChat.queueList')} data-cursor={sort.active ? 'dragging' : 'native'}>
      {(sort.previewGroups?.[0]?.ids ?? ids).map((id, index) => {
        const item = byId.get(id);
        if (!item) return null;
        const files = item.attachments.map(file => file.name).join(', ');
        const summary = [item.text, files].filter(Boolean).join(' · ');
        return <li key={id} data-side-queue-item={id} ref={el => sort.registerSlot(id, el)}
          data-magnetic-placeholder={sort.hiddenId === id || undefined}>
          <div ref={el => sort.registerCard(id, el)} className="prompt-queue-row side-queue-row" data-mode={item.mode}>
            <button type="button" className="prompt-queue-grip" {...sort.handleProps(id)} disabled={locked || ids.length < 2}
              aria-label={t('promptQueue.drag') + ' · ' + summary} data-tooltip={t('sideChat.moveQueued')}
              aria-keyshortcuts="ArrowUp ArrowDown" onKeyDown={e => {
                if (isImeComposing(e) || sort.active || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                e.preventDefault(); e.stopPropagation();
                move(id, index + (e.key === 'ArrowUp' ? -1 : 1));
                const button = e.currentTarget;
                requestAnimationFrame(() => { if (button.isConnected) { button.focus({ preventScroll: true }); button.scrollIntoView({ block: 'nearest' }); } });
              }}>
              <GripVertical size={16} strokeWidth={1.75} aria-hidden />
            </button>
            <span className="side-queue-message text-control" tabIndex={0} data-cursor="native" data-tooltip={summary} data-tooltip-overflow>
              {files && <Paperclip size={13} aria-hidden />}{summary}
            </span>
            <div className="prompt-queue-row-actions">
              <PromptQueueMode mode={item.mode} disabled={locked} unavailable={item.mode === 'queue' ? item.unavailable : undefined}
                onChange={mode => onModeChange(id, mode)} />
              <button type="button" className="prompt-queue-delete object-action-danger" data-side-queue-remove=""
                data-icon-only disabled={locked} aria-label={t('sideChat.removeQueued') + ' · ' + summary}
                data-tooltip={t('sideChat.removeQueued')} onClick={() => {
                  toggle.current?.focus({ preventScroll: true });
                  onRemove(id);
                }}><X size={15} aria-hidden /></button>
            </div>
          </div>
        </li>;
      })}
    </ol>}
  </div>;
}
