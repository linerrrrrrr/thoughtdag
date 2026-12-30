import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

interface Layer {
  id: string;
  color?: string;
  text?: string;
  comment?: string;
  page?: number;
  native?: { author?: string };
}
const PAGE_SIZE = 8;

/** Materialize only the visible choices even when a PDF has thousands of layers. */
export default function PdfLayerPicker<T extends Layer>({ anchor, entries, action, chapters, onPick, onClose }: {
  chapters?: boolean;
  anchor: HTMLElement; entries: T[]; action: 'erase' | 'comment' | 'jump';
  onPick: (entry: T) => void; onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const results = useMemo(() => {
    const key = query.trim().toLowerCase();
    if (!key) return null;
    const matches: number[] = [];
    entries.forEach((entry, i) => {
      if (String(i + 1) === key || [entry.text, entry.comment, entry.native?.author]
        .some(value => value?.toLowerCase().includes(key))) matches.push(i);
    });
    return matches;
  }, [query, entries]);
  const count = results?.length ?? entries.length;
  const title = fmt(t(chapters ? 'structure.pickHeading' : action === 'erase' ? 'pdfDocument.chooseErase' : action === 'comment'
    ? 'pdfDocument.chooseComment' : 'pdfDocument.chooseJump'), { n: count });
  useDismissableLayer({ open: true, refs: [ref], onDismiss: onClose, restoreFocusRef: { current: anchor } });
  const dismiss = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const menu = ref.current;
    const column = anchor.closest('[data-reader-body]');
    const stop = followAnchoredMenu(anchor, menu, (rect, width, scale) => {
      const box = column?.getBoundingClientRect();
      if (!box) return rect.left;
      return Math.max(box.left + 8 * scale, Math.min(rect.left, box.right - width - 8 * scale));
    }, 6, { onAnchorHidden: () => dismiss() });
    if (anchor.matches(':focus-visible')) menu.querySelector<HTMLElement>('[data-pdf-layer]')?.focus({ preventScroll: true });
    return stop;
  }, [anchor]);
  return createPortal(<div ref={ref} data-pdf-layer-picker data-type-surface="portal" role="dialog" aria-label={title}
    className="pdf-layer-picker fixed z-[90] bg-card text-ink rounded-content border border-line shadow-md p-1 nodrag nopan nowheel"
    data-cursor="neutral" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onMouseUp={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    <div className="flex flex-wrap items-center gap-1 py-1 px-2 text-meta text-ink-muted">
      <span className="flex-1">{title}</span>
      {count > PAGE_SIZE && <>
        <button type="button" className="p-1 rounded-control hover:bg-wash disabled:opacity-40" aria-label={t('pdfDocument.prevLayers')}
          disabled={!offset} onClick={() => setOffset(offset - PAGE_SIZE)}><ChevronLeft size={15} /></button>
        <span aria-live="polite">{offset / PAGE_SIZE + 1}/{Math.ceil(count / PAGE_SIZE)}</span>
        <button type="button" className="p-1 rounded-control hover:bg-wash disabled:opacity-40" aria-label={t('pdfDocument.nextLayers')}
          disabled={offset + PAGE_SIZE >= count} onClick={() => setOffset(offset + PAGE_SIZE)}><ChevronRight size={15} /></button>
      </>}
    </div>
    {entries.length > PAGE_SIZE * 3 && <input data-editor="field" type="text" value={query} aria-label={t('pdfDocument.findLayer')}
      placeholder={t('pdfDocument.findLayer')} onChange={event => { setQuery(event.target.value); setOffset(0); }}
      className="w-full" />}
    {Array.from({ length: Math.min(PAGE_SIZE, count - offset) }, (_, i) => {
      const index = results?.[offset + i] ?? offset + i;
      const entry = entries[index];
      const text = entry.text || entry.comment || t('overviewRuler.area');
      const detail = [entry.native?.author, entry.text && entry.comment].filter(Boolean).join(' · ');
      return <button type="button" key={entry.id} data-pdf-layer={entry.id}
        data-tooltip={[text, detail].filter(Boolean).join('\n')} data-tooltip-overflow
        className="flex items-center text-left gap-2 px-2 py-1.5 rounded-control w-full text-control hover:bg-wash focus-visible:bg-wash"
        onClick={() => onPick(entry)}>
        <span className="text-ink-faint text-meta tabular-nums">{index + 1}</span>
        {!chapters && <span className="shrink-0 w-3 h-3 rounded-sm" style={{ backgroundColor: entry.color || 'var(--color-trace)' }} />}
        <span className="flex-1 min-w-0">
          <span className="block truncate">{text}</span>
          {detail && <span className="block truncate text-meta text-ink-muted">{detail}</span>}
        </span>
        {entry.comment && <MessageSquare size={13} className="text-ink-muted shrink-0" />}
        {action === 'jump' && entry.page && <span className="shrink-0 text-meta text-ink-muted">{fmt(t('pdfDocument.page'), {page: entry.page})}</span>}
      </button>;
    })}
  </div>, document.body);
}
