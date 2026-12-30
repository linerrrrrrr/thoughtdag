import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useStore } from '../../store';
import { ReadingDock } from './ReadingDock';
import { pin, closePdfReview, collapsePdfReview, type ReviewState } from './review';
import { PdfActivityCard, type ReviewOptions } from './PdfActivityCard';
import type { DayBucket } from './summary.mjs';
import { useI18n } from '../../i18n';
import { daily, totals, project } from './summary.mjs';
import { validPalette } from './palette';
import { dayOffset, localDay, trendDays } from './canvas-days';
import { HeatMap } from './Heat';
import { useHeat } from './useHeat';
import './history.css';

const metrics = new WeakMap<ReviewState['v']['book'], ReviewOptions['metric']>();
const defaultConfig = { name: 'Blues', opacity: 0, rev: false };
export default function ReviewPanel({ s, pdf }: { s: ReviewState; pdf: PDFDocumentProxy }) {
  const en = useI18n((k) => k.lang === 'en');
  const { v, bridge } = s,
    detail = v.detail;
  const [days, read] = useState<DayBucket[] | null>(null),
    [error, fail] = useState(false);
  const [width, setWidth] = useState(v.el.clientWidth);
  const reader = v.el.closest('[data-reader-docked]') ?? v.el.closest('.reader-reading-layout');
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    const midnight = new Date(dayOffset(today, 1) + 'T00:00:00');
    const timer = setTimeout(() => setToday(localDay(new Date())), midnight.getTime() - Date.now());
    return () => clearTimeout(timer);
  }, [today]);
  const [opts, change] = useState<ReviewOptions>(() => {
    const stored = bridge.pref('heat.palette', defaultConfig);
    const config = validPalette(stored) ? stored : defaultConfig;
    return {
      metric: metrics.get(v.book) ?? 'time',
      config: bridge.pref('heat.visible', true) ? config : { ...config, opacity: 0 },
      peek: '',
      includeInferred: bridge.pref('heat.inferred', false),
      map: bridge.pref('heat.map', true),
    };
  });
  const update = (patch: Partial<ReviewOptions>) => {
    if (patch.config) {
      bridge.save('heat.palette', patch.config);
      // Retire the old opt-out once the user has chosen an opacity.
      if (!opts.config.opacity && patch.config.opacity && !bridge.pref('heat.visible', true)) bridge.save('heat.visible', true);
    }
    if ('includeInferred' in patch) bridge.save('heat.inferred', patch.includeInferred);
    if ('map' in patch) bridge.save('heat.map', patch.map);
    change((old) => ({ ...old, ...patch }));
  };
  const enabled = opts.config.opacity > 0;
  const overview = opts.map;
  const rail = overview ? Math.min(84, Math.max(38, Math.round(width * 0.105))) : 0;
  useLayoutEffect(() => {
    v.el.toggleAttribute('data-heat', enabled);
  }, [v, enabled]);
  useLayoutEffect(() => {
    const restore = pin(v, bridge);
    v.el.toggleAttribute('data-reading-overview', rail > 0);
    if (rail) v.el.style.setProperty('--heat-rail', rail + 'px');
    else v.el.style.removeProperty('--heat-rail');
    restore();
  }, [v, rail, bridge]);
  const restorePosition = s.restore;
  useLayoutEffect(() => {
    restorePosition();
  }, [v, restorePosition]);
  useLayoutEffect(() => {
    if (!overview) return;
    const ro = new ResizeObserver(() => setWidth(v.el.clientWidth));
    ro.observe(v.el);
    return () => ro.disconnect();
  }, [v, overview]);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let revision = 0;
    const refresh = () => {
      timer = undefined;
      const id = ++revision;
      bridge
        .entries(v)
        .then((data) => {
          if (!live || id !== revision) return;
          read(daily(data, enabled));
          fail(false);
        })
        .catch(() => {
          if (!live || id !== revision) return;
          fail(true);
          read([]);
        });
    };
    const queue = () => {
      if (timer === undefined) timer = setTimeout(refresh, 150);
    };
    const unsubscribe = useStore.subscribe((next, prev) => {
      if (next.readingRecords === prev.readingRecords) return;
      const a = next.readingRecords[v.book.key];
      const b = prev.readingRecords[v.book.key];
      if (a?.pdfJournal !== b?.pdfJournal || (!a?.pdfJournal && a?.reads !== b?.reads) || a?.paused !== b?.paused) queue();
    });
    v.el.addEventListener('pdf-reading-sample', queue);
    refresh();
    return () => {
      live = false;
      unsubscribe();
      v.el.removeEventListener('pdf-reading-sample', queue);
      clearTimeout(timer);
    };
  }, [v, bridge, enabled]);
  useLayoutEffect(() => {
    metrics.set(v.book, opts.metric);
  }, [opts.metric, v.book]);
  const summary = useMemo(
    () => totals(days || [], { from: dayOffset(today, 1 - trendDays), to: today }, opts.includeInferred),
    [days, today, opts.includeInferred],
  );
  const time = opts.metric === 'time';
  const model = useMemo(() => enabled ? project(summary.items, time) : null, [enabled, summary, time]);
  const palette = useMemo(() => (opts.peek ? { ...opts.config, name: opts.peek } : opts.config), [opts.config, opts.peek]);
  const limit = model ? model.top + (time ? (en ? ' s' : ' 秒') : en ? ' reads' : ' 次') : null;
  useHeat(v, bridge, model, palette, en);
  const card = {
    view: v,
    leave: closePdfReview,
    source: v.book.source,
    en,
    summary,
    today,
    opts,
    update,
    close: collapsePdfReview,
    limit,
    loading: !days,
    error,
  };
  return (
    <>
      {rail > 0 && <HeatMap {...{ v, pdf, rail, model, config: palette }} />}
      {detail ? (
        reader && createPortal(
          <div className="hist-detail">
            <PdfActivityCard detail {...card} />
          </div>,
          reader,
        )
      ) : (
        <ReadingDock host={v.el.closest<HTMLElement>('.react-flow__node')} owner={v.book.id}>
          <PdfActivityCard detail={false} {...card} />
        </ReadingDock>
      )}
    </>
  );
}
