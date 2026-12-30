import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { BookOpenCheck, BookOpenText, Pause, Play, Trash2 } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtData } from '../types';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { confirmDeletion } from '../lib/ui-store';
import { isViewerMode } from '../lib/viewer-mode';
import { compact, lastPassage, passageCount, readingProgress, sourceRef, recordKey, wordEvidence, type Quote, type ReadingSource } from '../lib/reading/model';
import { canTrackReading, readingSource } from '../lib/reading/sources';
import { emptyRecord, updateRecord } from '../lib/reading/records';
import { openQuote, readingKey, useReadingMode } from '../lib/reading/use-reading';
import { timeLabel } from '../lib/video';
import './ReadingTools.css';

export function ReadingMeter({ fraction, label }: { fraction: number; label: string }) {
  return <progress className="reading-meter" value={Math.min(1, Math.max(0, fraction))} max={1} aria-label={label} />;
}

export function ReadingHistory({ source, close, pdfReview }: {
  source: ReadingSource; close: () => void; pdfReview?: boolean;
}) {
  const t = useT();
  const key = recordKey(source);
  const record = useStore(s => s.readingRecords[key] ?? emptyRecord);
  const modeKey = readingKey(source.nodeId, source.fileId);
  const active = useReadingMode(s => s.key === modeKey);
  const [expanded, setDetails] = useState(false);
  const details = pdfReview || expanded;
  const fraction = details ? readingProgress(source, record).fraction : 0;
  const [query, setQuery] = useState('');
  const needle = compact(query).toLocaleLowerCase();
  const words = details && needle ? wordEvidence(record, needle) : [];
  // PDF searches already group located marks by word. Keep unlocated legacy matches searchable.
  const history = details && (!pdfReview || needle)
    ? (record.reads ?? []).filter(r => (!pdfReview || r.start === undefined)
      && compact(r.text).toLocaleLowerCase().includes(needle)).reverse()
    : [];
  const empty = needle ? !words.length && !history.length : !record.reads?.length;
  const [limit, setLimit] = useState(10);
  const recent = lastPassage(record);
  const locate = ({ text, page, start }: Pick<Quote, 'text' | 'page' | 'start'>) => {
    const time = start !== undefined ? source.parts.find(p => p.start <= start && start < p.end)?.time?.[0] : undefined;
    openQuote({ ...sourceRef(source), text, start, page, time });
    close();
  };
  const clear = async () => {
    const project = useProjects.getState().activeId;
    close();
    if (await confirmDeletion({ title: t('reading.clear'), message: t('reading.clearHint'), excerpt: source.name })
      && project === useProjects.getState().activeId) {
      updateRecord(source, current => ({ paused: current.paused }));
    }
  };
  const resume = recent && <button type="button" data-reading-resume onClick={() => locate(recent)}>{t('reading.continue')}</button>;
  const log = details && <div className={pdfReview ? 'reading-stack' : 'reading-stack pt-related'}>
    <div className="reading-row justify-between flex-wrap">
      <strong className="text-title">{fmt(t('reading.reads'),
        { n: fraction > 0 && fraction < .01 ? '<1' : Math.floor(fraction * 100) })}</strong>
      {pdfReview
        ? resume && <div className="reading-actions">{resume}</div>
        : <span className="text-meta text-ink-muted">{fmt(t('reading.visits'), { n: record.gestures ?? 0 })}</span>}
    </div>
    <ReadingMeter fraction={fraction} label={t('reading.progress')} />
    <input data-editor="field" type="search" className="w-full" placeholder={t('reading.searchRecord')} aria-label={t('reading.searchRecord')}
      value={query} onChange={e => { setQuery(e.target.value); setLimit(10); }} />
    {empty && <p className="text-control text-ink-muted">{t(needle ? 'reading.noMatch' : 'reading.noHistory')}</p>}
    {words.length > 0 && <div data-reading-words>
      <h3 className="text-control font-medium">{fmt(t('reading.wordLocations'), { text: query, n: words.length })}</h3>
      {words.slice(0, limit).map(hit => {
        const part = source.parts.find(p => p.start <= hit.start && hit.start < p.end);
        const time = part?.time?.[0];
        const page = hit.page ?? part?.page;
        return <button type="button" key={hit.start} className="reading-next my-2"
          onClick={() => locate({ ...hit, page })}>
          <span className="text-meta text-ink-muted">
            {[page && fmt(t('reading.sourcePage'), { n: page }), time !== undefined && timeLabel(time),
              hit.count && fmt(t('reading.visitsCount'), { n: hit.count }),
              hit.dwell && fmt(t('reading.dwellTime'), { n: (hit.dwell / 1000).toFixed(1) })].filter(Boolean).join(' · ')}
          </span>
          <span className="text-control line-clamp-2">{part?.text ?? hit.text}</span>
        </button>;
      })}
    </div>}
    {history.length > 0 && <div>
      {!pdfReview && <h3 className="text-control font-medium">{t('reading.lastReads')}</h3>}
      {history.slice(0, limit).map(item => (
        <details className="reading-history" key={JSON.stringify([item.kind, item.page, item.start, item.text])}>
          <summary className="text-control"><span className="truncate">{item.text}</span>
            <span className="text-meta text-ink-muted">{item.page && 'p.' + item.page + ' · '}{t(`reading.${item.kind}`)} · {item.count}</span></summary>
          <p className="text-body">{item.text}</p>
          {item.kind !== 'dwell' && <div className="text-meta text-ink-muted">
            {fmt(t('reading.visitsCount'), { n: passageCount(record, item) })}</div>}
          {item.ms > 0 && <div className="text-meta text-ink-muted">
            {fmt(t(item.kind === 'dwell' ? 'reading.dwellTime' : 'reading.duration'), { n: (item.ms / 1000).toFixed(1) })}</div>}
          <div className="reading-actions"><button type="button" onClick={() => locate(item)}>{t('reading.original')}</button></div>
        </details>
      ))}
    </div>}
    {Math.max(history.length, words.length) > limit && <button type="button" className="text-control text-accent" onClick={() => setLimit(limit + 30)}>{t('reading.more')}</button>}
    {(!!record.reads?.length || !!record.pdfJournal?.length || !!record.pdfProgress) &&
      <button type="button" className="reading-row text-control text-ink-muted hover:text-danger self-start" onClick={() => void clear()}>
        <Trash2 size={14} />{t('reading.clear')}</button>}
  </div>;
  return <div className="reading-stack">
    {!pdfReview && <div className="reading-stack gap-1">
      <div className="reading-actions">
        {!record.paused && <button type="button" data-reading-mode aria-pressed={active}
          onClick={() => { useReadingMode.setState({ key: active ? null : modeKey }); close(); }}>
          <BookOpenCheck size={15} />{t(active ? 'reading.stopReading' : 'reading.startReading')}</button>}
        <button type="button" data-reading-pause onClick={() => {
          if (active) useReadingMode.setState({ key: null });
          updateRecord(source, r => ({ ...r, paused: !r.paused }));
        }}>{record.paused ? <Play size={14} /> : <Pause size={14} />}{t(record.paused ? 'reading.resume' : 'reading.pause')}</button>
        {resume}
      </div>
      <p className="text-control text-ink-muted">{t(record.paused ? 'reading.recordHint' : 'reading.readingHint')}</p>
    </div>}
    {pdfReview ? <div data-reading-log>{log}</div> : (
      <details data-reading-log onToggle={e => setDetails(e.currentTarget.open)}>
        <summary className="text-control">{t('reading.historyDetails')}</summary>
        {log}
      </details>
    )}
  </div>;
}

export function ReadingEntry({ nodeId, data, compact: small }: { nodeId: string; data: ThoughtData; compact?: boolean }) {
  const t = useT();
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const key = readingKey(nodeId, data.stepKind === 'file' ? data.attachments?.[0]?.id : undefined);
  const active = useReadingMode(s => s.key === key);
  if (isViewerMode || !canTrackReading(data)) return null;
  return <>
    <button type="button" ref={toggle} data-reading-entry={nodeId} data-export-omit="edit" aria-haspopup="dialog"
      aria-label={t('reading.entry')} aria-expanded={open} aria-controls={open ? id : undefined}
      className={'nodrag nopan shrink-0 inline-flex items-center justify-center rounded-control hover:bg-wash hover:text-ink aria-expanded:bg-wash '
        + (small ? 'w-6 h-6 ' : 'w-8 h-8 ') + (active ? 'text-accent bg-wash' : 'text-ink-muted')}
      onClick={e => { e.stopPropagation(); setOpen(!open); }}><BookOpenText size={small ? 15 : 17} strokeWidth={1.75} /></button>
    {open && <ReadingPopover id={id} anchor={toggle} source={readingSource(nodeId, data)} close={() => setOpen(false)} />}
  </>;
}

/** A menu item can disappear after activation. Anchor the dialog to the persistent trigger. */
export function ReadingPopover({ id, anchor, source, close }: {
  id?: string; anchor: RefObject<HTMLButtonElement | null>; source: ReadingSource; close: () => void;
}) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: true, refs: [anchor, panel], restoreFocusRef: anchor, dismissOnFocusOutside: true, onDismiss: close });
  useLayoutEffect(() => {
    if (!anchor.current || !panel.current) return;
    const stop = followAnchoredMenu(anchor.current, panel.current, 'end');
    panel.current.focus({ preventScroll: true });
    return stop;
  }, [anchor]);
  return createPortal(<div id={id} tabIndex={-1} ref={panel} role="dialog" aria-label={t('reading.entry')}
      data-type-surface="portal" data-reading-menu data-export-omit="edit" data-selection-menu data-cursor="neutral"
      className="reading-menu nodrag nopan nowheel text-control text-ink bg-card border border-line rounded-panel shadow-lg break-words"
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <ReadingHistory source={source} close={close} />
    </div>, document.body);
}
