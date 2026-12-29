import { useId, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { ChevronRight, Trash2 } from 'lucide-react';
import { useT } from '../i18n';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { isViewerMode } from '../lib/viewer-mode';
import NodeContextMenu from './NodeContextMenu';
import NodeDetailsButton from './NodeDetailsButton';
import { NodeMenuIcon } from '../design-system/NodeMenuIcon';

const stop = (event: SyntheticEvent) => event.stopPropagation();

export function NodeHeaderFold({ collapsed, accent, toggle, label }: {
  collapsed: boolean; accent: boolean; toggle?: () => void; label?: string;
}) {
  const t = useT();
  return <div className="node-header-identity">
    <button type="button" data-node-header-fold aria-expanded={!collapsed} disabled={!toggle} onClick={toggle}
      onKeyDown={event => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
      aria-label={label ?? t(collapsed ? 'node.expandCard' : 'node.collapseCard')}
      className={'nodrag nopan rounded-control w-7 h-7 flex items-center justify-center transition-colors text-body font-bold disabled:opacity-40 when-unavailable ' +
        (accent ? 'text-accent bg-accent/10 hover:bg-accent/15' : 'text-ink-faint hover:bg-wash')}>
      <ChevronRight data-disclosure-indicator aria-hidden size={18} strokeWidth={1.75} />
    </button>
  </div>;
}

export function NodeHeaderActions({ id, card, collapsed, toggleBody, children, before, onDetails, runnable }: {
  id: string; card: RefObject<HTMLDivElement | null>; collapsed?: boolean; toggleBody?: () => void;
  children?: ReactNode; before?: ReactNode; onDetails?: () => void; runnable?: boolean;
}) {
  const t = useT();
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<'pointer' | 'keyboard' | null>(null);
  if (isViewerMode) return <div className="node-header-actions nodrag nopan">
    <NodeDetailsButton nodeId={id} onToggle={onDetails} />
  </div>;
  return <div className="node-header-actions nodrag nopan">
    {before}
    {children}
    <button ref={trigger} type="button" data-node-header-menu data-node-panel={id} data-export-omit="node-menu"
      aria-label={t('ctx.nodeActions')} aria-expanded={!!menu} aria-controls={menu ? menuId : undefined}
      onPointerDown={stop} onMouseDown={stop} onFocus={stop} onDoubleClick={stop} onKeyUp={stop}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'ArrowDown') { event.preventDefault(); setMenu('keyboard'); }
      }}
      onClick={event => {
        event.stopPropagation();
        setMenu(menu ? null : event.detail === 0 ? 'keyboard' : 'pointer');
      }} className="rounded-control w-7 h-7 inline-flex items-center justify-center text-ink-muted hover:bg-wash hover:text-ink aria-expanded:bg-accent/10 aria-expanded:text-accent-strong">
      <NodeMenuIcon />
    </button>
    <button type="button" data-node-header-delete data-runnable-delete={runnable || undefined} onPointerDown={stop} onMouseDown={stop} onFocus={stop}
      onClick={event => { event.stopPropagation(); void confirmNodeDeletion({ nodeIds: [id] }); }}
      className="rounded-control w-7 h-7 flex items-center justify-center transition-colors object-action-danger"
      data-icon-only aria-label={t('actions.deleteNode')}>
      <Trash2 size={16} strokeWidth={1.75} />
    </button>
    {menu && <NodeContextMenu nodeId={id} onClose={() => setMenu(null)}
      header={{ trigger, card, collapsed, toggleBody, menuId, keyboard: menu === 'keyboard', onDetails }} />}
  </div>;
}
