import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useT } from '../../i18n';
import { protect } from './side-chat-dom';
import './CardWorkspace.css';

interface StudioProps {
  box: RefObject<HTMLDivElement | null>;
  kind: 'card' | 'branch';
  id: string;
  full: boolean;
  label: string;
  chat: ReactNode;
  children: ReactNode;
}

/** The caller owns the dismissal boundary and the lifetime of each draft. */
export function SideStudio({ box, kind, id, full, label, chat, children }: StudioProps) {
  const t = useT();
  return createPortal(<div data-scrim="viewport" data-scrim-light="muted" data-card-layer="" data-full={full}
    className="card-layer" data-type-surface="portal" data-cursor="native" data-export-omit="" {...protect}>
    <div role="dialog" aria-modal="true" ref={box} tabIndex={-1} aria-label={t(kind === 'card' ? 'cards.open' : 'discussion.organize')}
      data-card-studio={kind === 'card' ? id : undefined} data-branch-studio={kind === 'branch' ? id : undefined}
      className="card-studio text-control nodrag nopan nowheel" data-cursor="native" data-selection-menu="">
      <aside className="card-chat side-chat-window" data-type-surface="conversation" aria-label={t('cards.sideChat')}>
        {chat}
      </aside>
      <section className="card-sheet" aria-label={label}>{children}</section>
    </div>
  </div>, document.body);
}

export function StudioTools({ full, toggle, close, branch = false }: {
  full: boolean; toggle: () => void; close: () => void; branch?: boolean;
}) {
  const t = useT();
  const Maximize = full ? Minimize2 : Maximize2;
  const maxLabel = t(full ? 'cards.restore' : 'cards.expand');
  const closeLabel = t(branch ? 'discussion.back' : 'cards.close');
  return <div data-action-group="tool">
    <button type="button" data-button="quiet" data-icon-only data-card-full="" aria-label={maxLabel} data-tooltip={maxLabel}
      onClick={toggle}><Maximize size={16} aria-hidden /></button>
    <button type="button" data-button="quiet" data-icon-only data-card-close={branch ? undefined : ''}
      data-discussion-back={branch ? '' : undefined} aria-label={closeLabel} data-tooltip={closeLabel}
      onClick={close}><X size={17} aria-hidden /></button>
  </div>;
}
