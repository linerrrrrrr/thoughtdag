import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { BookOpen, ChevronDown, ChevronUp, ListTree, Maximize2, MessagesSquare, Minimize2, Network, Search, X } from 'lucide-react';
import { useT } from '../../i18n';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import type { Attachment } from '../../types';
import type { StructureTarget } from '../../lib/ui-store';
import type { StructureSession } from '../../lib/structure/use-structure';
import RulerCard from './RulerCard';

export interface Frame {
  full: boolean;
  toggle: () => void;
  move: (x: number, y: number) => void;
  x: number;
  y: number;
}

interface SearchProps {
  query: string; slot: number; count: number;
  onQuery: (term: string) => void; step: (by: number) => void;
}

function Finder({ query, slot, count, onQuery, step }: SearchProps) {
  const t = useT();
  const [open, show] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  function close() { onQuery(''); show(false); }
  useDismissableLayer({ open, refs: [anchor, box], priority: 4, dismissOnFocusOutside: true, onDismiss: close, restoreFocusRef: anchor });
  useLayoutEffect(() => { if (open) box.current?.querySelector('input')?.focus(); }, [open]);
  return <>
    <button className="st-icon" type="button" aria-label={t('structure.search')} aria-expanded={open} data-structure-search
      ref={anchor} data-tooltip={t('structure.search') + ' · Ctrl F'} onClick={() => open ? close() : show(true)}>
      <Search size={17} /></button>
    {open && <div role="search" data-editor-frame="field" className="st-float st-finder" ref={box}>
      <Search size={16} />
      <input data-editor="embedded" type="text" aria-label={t('structure.searchBox')} placeholder={t('structure.searchBox')} value={query}
        onChange={e => onQuery(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        }} />
      {!!query && <output aria-live="polite">{count ? (slot + 1) + ' / ' + count : t('structure.noMatch')}</output>}
      {count > 1 && <>
        <button type="button" aria-label={t('structure.searchPrev')} onClick={() => step(-1)}><ChevronUp size={16} /></button>
        <button type="button" aria-label={t('structure.searchNext')} onClick={() => step(1)}><ChevronDown size={16} /></button>
      </>}
      <button type="button" aria-label={t('structure.closeSearch')} onClick={close}><X size={16} /></button>
    </div>}
  </>;
}

export default function ChapterHeader({ target, file, session: s, frame, search, switchView, showPaper, chat }: {
  target: StructureTarget; file: Attachment; session: StructureSession; frame: Frame; search?: SearchProps;
  switchView?: () => void; showPaper?: boolean;
  chat?: { open: boolean; toggle: () => void };
}) {
  const t = useT();
  const label = t(frame.full ? 'structure.smaller' : 'structure.larger');
  const header = useRef<HTMLElement>(null);
  const [drag, shift] = useState<{ startX: number; startY: number; x: number; y: number; ratio: number }>();
  useDismissableLayer({ open: !!drag, refs: [header], priority: 6, restoreFocus: false, dismissOnOutside: false,
    onDismiss: () => { if (drag) frame.move(drag.x, drag.y); shift(undefined); } });
  function start(e: PointerEvent<HTMLElement>) {
    if (frame.full || e.button !== 0 || (e.target as Element).closest('button,input,[role=group],[role=search]')) return;
    const head = e.currentTarget;
    head.setPointerCapture(e.pointerId);
    shift({ startX: e.clientX, startY: e.clientY, x: frame.x, y: frame.y, ratio: head.offsetWidth / head.getBoundingClientRect().width });
  }
  return <header className="st-head" ref={header} data-cursor={frame.full ? 'neutral' : drag ? 'dragging' : 'draggable'}
    onDoubleClick={e => { if (!(e.target as Element).closest('button,input,[role=group],[role=search]')) frame.toggle(); }}
    onPointerDown={start} onPointerMove={e => {
      if (drag) frame.move(drag.x + (e.clientX - drag.startX) * drag.ratio, drag.y + (e.clientY - drag.startY) * drag.ratio);
    }} onLostPointerCapture={() => shift(undefined)}>
    <div className="st-caption"><ListTree size={19} aria-hidden="true" />
      <h2 id={target.id + '-title'}>{t('structure.title')}</h2>
      <span data-tooltip={file.name} data-tooltip-overflow>{file.name}</span>
    </div>
    <div className="st-head-actions">
      {switchView && <button type="button" className="st-icon" data-switch-reading aria-label={t(showPaper ? 'structure.tree' : 'structure.source')}
        onClick={switchView}>{showPaper ? <Network size={16} /> : <BookOpen size={16} />}</button>}
      {search && <><Finder {...search} /><i className="st-divider" /></>}
      {chat && <button type="button" className="st-btn st-chat-toggle" data-structure-chat-toggle
        aria-expanded={chat.open} aria-label={t('chapterChat.title')} data-tooltip={t('chapterChat.title')}
        onClick={chat.toggle}><MessagesSquare size={16} aria-hidden /><span>{t('chapterChat.title')}</span></button>}
      <RulerCard file={file} nodeId={target.nodeId} session={s} />
      <i className="st-divider" />
      <button type="button" className="st-icon" aria-label={label} data-tooltip={label} onClick={frame.toggle}>
        {frame.full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
      <button type="button" className="st-icon" aria-label={t('structure.close')} data-structure-close
        data-tooltip={t(s.draft.dirty || s.draft.cut ? 'structure.draftHint' : 'structure.close')} onClick={s.close}><X size={18} /></button>
    </div>
  </header>;
}
