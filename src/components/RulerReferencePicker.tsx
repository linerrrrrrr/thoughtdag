import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, GripVertical, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { passageLabel, referenceSummary } from '../lib/ruler-reference-labels';
import type { RulerDrop, RulerSourceMenu } from '../lib/use-ruler-wiring';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { uiScale } from '../lib/ui-scale';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { passageNumbers, type RulerStack } from '../lib/ruler-branches';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import './RulerReferencePicker.css';

interface Props extends RulerSourceMenu {
  wiring?: boolean;
  onWire?: (entries: RulerStack, event: PointerEvent) => void;
  onPick?: (entry: OverviewRulerMark) => void;
  onClose: () => void;
  drop?: RulerDrop;
}

const pageSize = 8;
const noLinks = new Set<string>();
export default function RulerReferencePicker({ anchor, entries, marks, onWire, wiring, onPick, onClose, drop }: Props) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const press = useRef<PointerEvent | null>(null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const existing = drop?.existing ?? noLinks;
  const numbers = passageNumbers(marks);
  const onePage = entries.every(m => m.page === entries[0].page);
  const available = useMemo(() => entries.filter(m => !existing.has(m.id)), [entries, existing]);
  const chosen = useMemo(() => available.filter(m => selection.has(m.id)), [available, selection]);
  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => term ? entries.filter((m, i) => String(i + 1) === term ||
    [m.text, m.comment, m.native?.author].some(text => text?.toLocaleLowerCase().includes(term))) : entries, [entries, term]);
  const count = matches.length;
  const candidates = term ? matches.filter(m => !existing.has(m.id)) : available;
  const checked = !!candidates.length && candidates.every(m => selection.has(m.id));
  const partial = !checked && candidates.some(m => selection.has(m.id));
  const canSelect = !!onWire || !!drop;
  const close = useEffectEvent(onClose);
  useDismissableLayer({ open: true, refs: [root], onDismiss: onClose,
    restoreFocusRef: { current: anchor }, dismissOnFocusOutside: !wiring });
  useLayoutEffect(() => { if (all.current) all.current.indeterminate = partial; }, [partial]);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu || wiring) return;
    if (!drop) {
      const stop = followAnchoredMenu(anchor, menu, (r, width, scale) => {
        const above = innerHeight - r.bottom < r.top;
        if (menu.hasAttribute('data-above') !== above) menu.toggleAttribute('data-above', above);
        const gap = 12 * scale;
        return r.left >= width + 2 * gap ? r.left - gap - width : r.right + gap;
      }, 8, { onAnchorHidden: () => { if (!menu.hidden) close(); } });
      if (anchor.matches(':focus-visible')) menu.querySelector<HTMLElement>('[data-pdf-layer]')?.focus({ preventScroll: true });
      return stop;
    }
    const place = () => {
      const { x, y } = drop.point;
      const { width, height } = menu.getBoundingClientRect();
      const scale = uiScale(), gap = 12 * scale;
      const start = x + gap + width < innerWidth ? x + gap : x - gap - width;
      menu.style.left = Math.max(8, Math.min(innerWidth - width - 8, start)) / scale + 'px';
      menu.style.top = Math.max(8, Math.min(innerHeight - height - 8, y - 42)) / scale + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener('resize', place);
    (menu.querySelector<HTMLElement>('[data-check-all]:enabled') ?? menu).focus({ preventScroll: true });
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [anchor, drop, wiring]);
  const toggle = (items: RulerStack, add: boolean) => setSelection(previous => {
    const next = new Set(previous);
    for (const item of items) if (add) next.add(item.id); else next.delete(item.id);
    return next;
  });
  const drag = (entry?: OverviewRulerMark) => !onWire ? {} : {
    'data-cursor': 'draggable',
    onPointerDown(event: React.PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      press.current = event.nativeEvent;
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onLostPointerCapture() { press.current = null; },
    onPointerCancel() { press.current = null; },
    onPointerMove(event: React.PointerEvent) {
      const down = press.current;
      if (!down || down.pointerId !== event.pointerId || !(event.buttons & 1)
        || Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 5) return;
      press.current = null;
      event.currentTarget.releasePointerCapture(event.pointerId);
      onWire(entry && !selection.has(entry.id) ? [entry] : chosen, event.nativeEvent);
    },
  };
  const title = t('rulerRefs.select');
  const status = chosen.length ? fmt(t('rulerRefs.selected'), { n: chosen.length })
    : !available.length ? t('rulerRefs.allLinked') : existing.size ? fmt(t('rulerRefs.remaining'), { n: available.length })
    : fmt(t('rulerRefs.total'), { n: count });
  const pages = count > pageSize;
  const hasHeadings = entries.some(entry => entry.chapter);
  return createPortal(<div ref={root} data-ref-menu data-pdf-layer-picker={!drop || undefined} data-drop-picker={drop ? true : undefined}
    data-type-surface="portal" role="dialog" aria-label={title} tabIndex={-1} hidden={wiring}
    className="pdf-layer-picker fixed bg-card text-ink rounded-content border border-line shadow-md nodrag nopan nowheel"
    data-cursor="neutral" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onMouseUp={e => { if (!wiring) e.stopPropagation(); }} onDoubleClick={e => e.stopPropagation()}>
    <header>
      <div><div className="text-control font-medium">{title}</div>
        <div className="text-meta text-ink-muted">{referenceSummary(entries, t)}</div></div>
      <button type="button" className="rounded-control text-ink-muted hover:bg-wash" aria-label={t(drop ? 'rulerRefs.cancel' : 'common.close')}
        onClick={onClose}><X size={16} /></button>
    </header>
    {entries.length > pageSize * 3 && <input type="text" data-editor="field" aria-label={t('rulerRefs.find')}
      placeholder={t('rulerRefs.find')} value={query} onChange={e => { setQuery(e.target.value); setOffset(0); }} />}
    {pages && <div className="flex items-center justify-center gap-related text-meta">
      <button type="button" disabled={!offset} aria-label={t(hasHeadings ? 'rulerRefs.prev' : 'pdfDocument.prevLayers')} onClick={() => setOffset(offset - pageSize)}><ChevronLeft size={16} /></button>
      <span aria-live="polite">{offset / pageSize + 1}/{Math.ceil(count / pageSize)}</span>
      <button type="button" disabled={offset + pageSize >= count} aria-label={t(hasHeadings ? 'rulerRefs.next' : 'pdfDocument.nextLayers')} onClick={() => setOffset(offset + pageSize)}><ChevronRight size={16} /></button>
    </div>}
    {canSelect && <div data-check-head className="text-meta">
      <label><input data-check-all ref={all} type="checkbox" checked={checked} disabled={!candidates.length}
        onChange={() => toggle(candidates, !checked)} />{t(term ? 'rulerRefs.matches' : existing.size ? 'rulerRefs.rest' : 'rulerRefs.all')}</label>
      <span aria-live={pages ? undefined : 'polite'} className={chosen.length ? 'text-accent' : 'text-ink-muted'}>{status}</span>
    </div>}
    <div data-choices>
      {matches.slice(offset, offset + pageSize).map(entry => {
        const linked = existing.has(entry.id), active = selection.has(entry.id);
        const n = numbers.get(entry.id) ?? '';
        const label = passageLabel(entry, n, t);
        const text = entry.text || entry.comment || t('overviewRuler.area');
        const detail = [entry.native?.author, entry.comment && entry.text && entry.comment].filter(Boolean).join(' · ');
        return <div key={entry.id} data-ref-row data-selected={active || undefined} data-linked={linked || undefined} className="rounded-control">
          {canSelect && <label data-hit-check><input data-ref-check={entry.id} type="checkbox" aria-label={label + ' ' + text}
            disabled={linked} checked={linked || active} onChange={() => toggle([entry], !active)} /></label>}
          <button type="button" data-ref-item data-pdf-layer={entry.id} disabled={linked} className="text-control rounded-control"
            {...drag(entry)} onClick={() => {
              if (wiring) return;
              if (drop || chosen.length) toggle([entry], !active);
              else onPick?.(entry);
            }}>
            <span className="text-meta" data-ref-caption>
              {!entry.chapter && <span data-ref-color style={{ backgroundColor: entry.color || 'var(--color-trace)' }} />}
              {entries.length > pageSize * 3 && <span className="tabular-nums">{entries.indexOf(entry) + 1}</span>}
              {[label, !onePage && entry.page && fmt(t('pdfDocument.page'), { page: entry.page }), linked && t('rulerRefs.linked')].filter(Boolean).join(' · ')}
            </span>
            <span>{text}</span>{detail && <span className="text-meta text-ink-muted">{detail}</span>}
          </button>
        </div>;
      })}
      {!count && <div className="text-control text-ink-muted p-2">{t('rulerRefs.none')}</div>}
    </div>
    {canSelect && <footer>{drop ?
      <button type="button" data-commit-refs data-button="primary"
        disabled={!chosen.length} onClick={() => drop.commit(chosen)}>{t(drop.destination ? 'rulerRefs.add' : 'rulerRefs.new')}</button>
      : chosen.length ? <div data-cursor="draggable" data-batch-drag="active" className="rounded-control text-control text-accent font-medium" {...drag()}>
        <GripVertical size={16} />{fmt(t('rulerRefs.drag'), { n: chosen.length })}</div>
        : <div data-batch-drag="idle" className="text-control text-ink-muted">{t('rulerRefs.jump')}</div>}</footer>}
  </div>, document.body);
}

export function RulerDropMenu({ drop, onClose }: { drop: RulerDrop; onClose: () => void }) {
  const rect = drop.anchor.getBoundingClientRect();
  const x = rect.right, y = rect.top + rect.height / 2, tip = drop.point;
  const bend = Math.min(175, Math.max(36, Math.abs(tip.x - x) / 2));
  return <>
    {createPortal(<svg data-pending-line aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${innerWidth} ${innerHeight}`} preserveAspectRatio="none">
      <path d={`M${x} ${y} C${x + bend} ${y} ${tip.x - bend} ${tip.y} ${tip.x} ${tip.y}`}
        fill="none" stroke="var(--color-accent)" strokeDasharray="6 4" strokeWidth={2} />
      <circle cx={tip.x} cy={tip.y} r={4} fill="var(--color-card)" stroke="var(--color-accent)" strokeWidth={2} />
    </svg>, document.body)}
    <RulerReferencePicker {...drop} drop={drop} onClose={onClose} />
  </>;
}
