import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ArrowLeft, ChartNoAxesColumn, PanelRight } from 'lucide-react';
import { ReadingDock } from './ReadingDock';
import { pin, closePdfReview, setReviewPanel as panel, type ReviewState } from './review';
import { PdfActivityCard, type ReviewOptions } from './PdfActivityCard';
import type { DayBucket } from './summary.mjs';
import { useI18n } from '../../i18n';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { daily, totals, project } from './summary.mjs';
import { gradient, validPalette } from './palette';
import { HeatMap } from './Heat';
import { useHeat } from './useHeat';
import './history.css';

const filters = new WeakMap<ReviewState['v']['book'], Pick<ReviewOptions, 'metric' | 'period'>>();
const defaultConfig = { name: 'Viridis', opacity: 32, rev: false };
export default function ReviewPanel({ s, pdf }: { s: ReviewState; pdf: PDFDocumentProxy }) {
  const en = useI18n((k) => k.lang === 'en');
  const { v, bridge } = s,
    detail = v.detail;
  const el = useRef<HTMLDivElement>(null);
  const [days, read] = useState<DayBucket[] | null>(null),
    [error, fail] = useState(false);
  const [width, setWidth] = useState(v.el.clientWidth);
  const [height, setHeight] = useState(v.sc.clientHeight);
  const [opts, change] = useState<ReviewOptions>(() => {
    const config = bridge.pref('heat.palette', defaultConfig);
    return {
      metric: 'time',
      period: {},
      config: validPalette(config) ? config : defaultConfig,
      peek: '',
      includeInferred: bridge.pref('heat.inferred', false),
      map: bridge.pref('heat.map', true),
      ...filters.get(v.book),
    };
  });
  const update = (patch: Partial<ReviewOptions>) => {
    if (patch.config) bridge.save('heat.palette', patch.config);
    if ('includeInferred' in patch) bridge.save('heat.inferred', patch.includeInferred);
    if ('map' in patch) bridge.save('heat.map', patch.map);
    change((old) => ({ ...old, ...patch }));
  };
  const rail = opts.map ? Math.min(84, Math.max(38, Math.round(width * 0.105))) : 0;
  useLayoutEffect(() => {
    const restore = pin(v, bridge);
    v.el.style.setProperty('--heat-rail', rail + 'px');
    restore();
  }, [v, rail, bridge]);
  const restorePosition = s.restore;
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      setWidth(v.el.clientWidth);
      setHeight(v.sc.clientHeight);
    });
    ro.observe(v.el);
    ro.observe(v.sc);
    restorePosition();
    return () => ro.disconnect();
  }, [v, restorePosition]);
  useEffect(() => {
    let live = true;
    bridge
      .entries(v)
      .then((data) => {
        if (live) read(daily(data));
      })
      .catch(() => {
        if (live) {
          fail(true);
          read([]);
        }
      });
    return () => {
      live = false;
    };
  }, [v, bridge]);
  useLayoutEffect(() => {
    const { metric, period } = opts;
    filters.set(v.book, { metric, period });
  }, [opts, v]);
  useDismissableLayer({
    open: detail && !s.panel,
    refs: [el],
    dismissOnOutside: false,
    restoreFocus: false,
    priority: 1,
    onDismiss: closePdfReview,
  });
  const summary = useMemo(
    () => totals(days || [], opts.period, opts.includeInferred),
    [days, opts.period, opts.includeInferred],
  );
  const time = opts.metric === 'time';
  const model = useMemo(() => project(summary.items, time), [summary, time]);
  const palette = useMemo(() => (opts.peek ? { ...opts.config, name: opts.peek } : opts.config), [opts.config, opts.peek]);
  const limit = model.top + (time ? (en ? ' s' : ' 秒') : en ? ' reads' : ' 次');
  useHeat(v, bridge, model, palette, en);

  const legend = time ? (en ? 'Dwell time' : '停留时长') : en ? 'Selections' : '划读次数';
  const noHits = days && !model.peak;
  const empty = error
    ? en
      ? 'Could not load activity'
      : '记录读取失败'
    : !summary.active
      ? en
        ? 'No activity'
        : '暂无记录'
      : time
        ? en
          ? 'No dwell time'
          : '暂无停留时长'
        : en
          ? 'No selections'
          : '暂无划读';
  const collapse = () => {
    update({ peek: '' });
    panel(false);
  };
  const card = {
    leave: closePdfReview,
    source: v.book.source,
    en,
    summary,
    opts,
    update,
    close: collapse,
    limit,
    loading: !days,
    error,
  };
  return (
    <>
      <div
        className="hist-tools text-control nowheel nodrag nopan"
        ref={el}
        data-review-controls=""
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button type="button" data-reading-return="" onClick={closePdfReview}>
          <ArrowLeft size={16} />
          <span>{en ? 'Original' : '返回原文'}</span>
        </button>
        <button
          type="button"
          className="hist-legend text-meta"
          data-stats-toggle=""
          aria-label={en ? 'Show statistics' : '阅读统计卡片'}
          aria-pressed={s.panel}
          onClick={() => (s.panel ? collapse() : panel(true))}
          data-tooltip={s.panel ? (en ? 'Hide statistics' : '收起统计卡片') : en ? 'Show statistics' : '展开统计卡片'}
        >
          <ChartNoAxesColumn size={16} />
          <span>{noHits ? empty : legend}</span>
          {!noHits && (
            <>
              <i style={{ background: gradient(palette.name, palette.rev) }} />
              <span>{limit}</span>
            </>
          )}
        </button>
        <button
          type="button"
          aria-label={opts.map ? (en ? 'Hide overview' : '收起原文概览') : en ? 'Show overview' : '展开原文概览'}
          aria-pressed={opts.map}
          data-switch-map=""
          onClick={() => update({ map: !opts.map })}
        >
          <PanelRight size={16} />
        </button>
      </div>
      {rail > 0 && <HeatMap {...{ v, pdf, rail, model, config: palette }} />}
      {s.panel &&
        (detail ? (
          <div className="hist-detail" style={{ maxHeight: Math.max(120, height - 76) + 'px' }}>
            <PdfActivityCard detail {...card} />
          </div>
        ) : (
          <ReadingDock host={v.el.closest<HTMLElement>('.react-flow__node')} owner={v.book.id}>
            <PdfActivityCard detail={false} {...card} />
          </ReadingDock>
        ))}
    </>
  );
}
