import { duration } from './duration';
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { isImeComposing } from '../../utils';
import type { Filter } from './canvas-date';
import { dayOffset, spanDays, localDay } from './canvas-days';
type Day = { date: string; seconds: number; count: number };

export type Metric = 'time' | 'count';
export type ChartProps = {
  rows: Day[];
  metric: Metric;
  period: Filter;
  setPeriod: (p: Filter) => void;
  en: boolean;
};
type Span = [number, number];
type Grip = 'start' | 'end' | 'slide' | 'draw';
type Stroke = { id: number; kind: Grip; at: number; initial: Span; period: Filter; moved: boolean };
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const fmt = (d: string, en: boolean) =>
  en
    ? new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(d + 'T12:00:00'))
    : d.slice(5).replace('-', '/');
const shortTime = (s: number, en: boolean) =>
  duration(s, en)
    .map(([n, u]) => n + ' ' + u)
    .join(' ');
function scale(max: number) {
  const v = Math.max(1, max / 3);
  const power = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * power >= v) ?? 10) * power;
}
function domain(rows: Day[], from: string) {
  const n = Math.max(1, spanDays(from, localDay(new Date())));
  const group = Math.ceil(n / 42);
  const blocks = Array.from({ length: Math.ceil(n / group) }, (_, i) => {
    const l = i * group,
      r = Math.min(n - 1, l + group - 1);
    return { l, r, seconds: 0, count: 0 };
  });
  for (const row of rows) {
    const i = spanDays(from, row.date) - 1;
    const b = blocks[Math.floor(i / group)];
    if (b) {
      b.seconds += row.seconds;
      b.count += row.count;
    }
  }
  return { n, blocks, group };
}

export function Timeline({ rows, metric, period, setPeriod, en }: ChartProps) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Stroke | null>(null);
  const [held, hold] = useState(false);
  const [focus, track] = useState<number | null>(null);
  const week = dayOffset(localDay(new Date()), -6);
  const firstDay = rows[0]?.date < week ? rows[0].date : week;
  const [base, baseFrom] = useState(firstDay);
  const earlier = period.from && period.from < firstDay ? period.from : firstDay;
  const from = earlier < base ? earlier : base;
  if (!period.from && !held && base !== firstDay) baseFrom(firstDay);
  const { n, blocks, group } = useMemo(() => domain(rows, from), [rows, from]);
  const index = (d?: string) => (d ? clamp(spanDays(from, d) - 1, 0, n - 1) : 0);
  const low = index(period.from),
    high = period.to ? index(period.to) : n - 1;
  const pct = (v: number) => (v / n) * 100 + '%';
  const date = (i: number) => dayOffset(from, i);
  const active = low !== 0 || high !== n - 1;
  const time = metric === 'time';
  const values = blocks.map((b) => (time ? b.seconds : b.count));
  const seconds = time && Math.max(...values) < 120;
  const unit = time ? (seconds ? (en ? 'sec' : '秒') : en ? 'min' : '分') : en ? 'reads' : '次';
  const divisor = time && !seconds ? 60 : 1;
  const step = time ? scale(Math.max(...values) / divisor) : Math.ceil(scale(Math.max(...values)));
  const max = step * 3 * divisor;
  const selected = (a: number, b: number) => {
    const l = clamp(Math.min(a, b), 0, n - 1),
      r = clamp(Math.max(a, b), 0, n - 1);
    const next = l === 0 && r === n - 1 && from === firstDay ? {} : { from: date(l), to: date(r) };
    if (next.from !== period.from || next.to !== period.to) setPeriod(next);
  };
  const at = (x: number) => {
    const rect = root.current!.getBoundingClientRect();
    return clamp(Math.floor(((x - rect.left) * n) / rect.width), 0, n - 1);
  };
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.dataset.pointer = 'true';
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-grip]');
    const proposed = target?.dataset.grip as Grip | undefined;
    const kind = proposed === 'slide' && (!active || low === high) ? 'draw' : proposed || 'draw';
    const i = at(e.clientX);
    if (e.shiftKey) {
      selected(low, i);
      return;
    }
    baseFrom(from);
    drag.current = { id: e.pointerId, kind, at: i, initial: [low, high], period, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (kind === 'start' || kind === 'end') target?.focus({ preventScroll: true });
    else root.current?.focus({ preventScroll: true });
    hold(true);
    track(kind === 'start' ? low : kind === 'end' ? high : i);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const s = drag.current;
    if (!s) {
      if (e.pointerType !== 'touch') track(at(e.clientX));
      return;
    }
    if (s.id !== e.pointerId) return;
    const i = at(e.clientX);
    if (i === s.at && !s.moved) return;
    s.moved = true;
    const [l, r] = s.initial;
    if (s.kind === 'slide') {
      const delta = clamp(i - s.at, -l, n - 1 - r);
      selected(l + delta, r + delta);
      track(null);
    } else if (s.kind === 'start') {
      const x = clamp(l + i - s.at, 0, r);
      selected(x, r);
      track(x);
    } else if (s.kind === 'end') {
      const x = clamp(r + i - s.at, l, n - 1);
      selected(l, x);
      track(x);
    } else {
      selected(s.at, i);
      track(i);
    }
  }
  function finish(abort = false) {
    const s = drag.current;
    if (!s) return;
    drag.current = null;
    if (root.current?.hasPointerCapture(s.id)) root.current.releasePointerCapture(s.id);
    if (abort) setPeriod(s.period);
    else if (!s.moved && (s.kind === 'draw' || s.kind === 'slide')) selected(s.at, s.at);
    hold(false);
    track(null);
  }
  useDismissableLayer({ open: held, refs: [root], priority: 30, restoreFocus: false, onDismiss: () => finish(true) });
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(e) || held) return;
    delete e.currentTarget.dataset.pointer;
    const grip = (e.target as HTMLElement).dataset.grip;
    const point = grip === 'start' ? low : grip === 'end' ? high : (focus ?? high);
    const delta = (
      { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1, PageUp: -7, PageDown: 7 } as Record<string, number>
    )[e.key];
    if (!delta && !['Home', 'End', 'Enter', ' '].includes(e.key)) return;
    e.stopPropagation();
    e.preventDefault();
    baseFrom(from);
    const i = clamp(e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : point + (delta || 0), 0, n - 1);
    if (grip === 'start') {
      selected(Math.min(i, high), high);
      track(Math.min(i, high));
    } else if (grip === 'end') {
      selected(low, Math.max(i, low));
      track(Math.max(i, low));
    } else {
      selected(e.shiftKey ? low : i, i);
      track(i);
    }
  }
  const hover = focus == null ? undefined : blocks[Math.floor(focus / group)];
  const stamp = (i: number) => (i === n - 1 ? (en ? 'Today' : '今天') : fmt(date(i), en));
  const handles = [
    ['start', low, en ? 'Start date' : '开始日期'],
    ['end', high, en ? 'End date' : '结束日期'],
  ] as const;
  const header = hover ? fmt(date(hover.l), en) + (hover.l === hover.r ? '' : ' – ' + fmt(date(hover.r), en)) : '';
  const popup = hover ? shortTime(hover.seconds, en) + ' · ' + hover.count + (en ? ' reads' : ' 次') : '';
  const current = focus ?? high;
  return (
    <div className="rc-graph" data-plot-metric={metric}>
      <div className="rc-scale text-meta" aria-hidden>
        {[3, 2, 1, 0].map((i) => (
          <span key={i} style={{ bottom: (i * 100) / 3 + '%' }}>
            {Number((step * i).toFixed(1))}
            {i === 3 ? ' ' + unit : ''}
          </span>
        ))}
      </div>
      <div
        ref={root}
        className="rc-grid"
        role="group"
        tabIndex={0}
        data-chart-plot
        aria-label={(en ? 'Reading timeline, ' : '阅读时间轴，') + date(current) + (hover ? ' ' + popup : '')}
        onKeyDown={key}
        onFocus={(e) => {
          if (e.target.matches(':focus-visible')) track(e.target.dataset.grip === 'start' ? low : high);
        }}
        onBlur={(e) => {
          if (!held) track(null);
          if (!e.currentTarget.contains(e.relatedTarget)) delete e.currentTarget.dataset.pointer;
        }}
        data-cursor="action"
        data-selecting={held || undefined}
        onPointerDown={start}
        onPointerMove={move}
        onPointerLeave={() => !held && track(null)}
        onPointerUp={(e) => {
          if (drag.current?.id === e.pointerId) {
            move(e);
            finish();
          }
        }}
        onLostPointerCapture={() => finish(true)}
        onPointerCancel={() => finish(true)}
      >
        <div className="rc-plot" aria-hidden>
          {[3, 2, 1, 0].map((i) => (
            <i className="rc-gridline" key={i} style={{ bottom: (i * 100) / 3 + '%' }} />
          ))}
          {active && <span className="rc-selection" style={{ left: pct(low), width: pct(high - low + 1) }} />}
          {blocks.map((b, i) => (
            <div
              className="rc-bin"
              key={b.l}
              data-date={date(b.l)}
              data-seconds={b.seconds}
              data-visits={b.count}
              data-outside={b.l > high || b.r < low || undefined}
              data-hovered={hover === b || undefined}
              style={{ left: pct(b.l), width: pct(b.r - b.l + 1) }}
            >
              {values[i] > 0 && <span className="rc-bar" style={{ height: (values[i] / max) * 100 + '%' }} />}
            </div>
          ))}
          {!values.some((v) => v > 0) && (
            <div className="rc-quiet">
              <span>
                {rows.length
                  ? time
                    ? en
                      ? 'No dwell time'
                      : '暂无停留时长'
                    : en
                      ? 'No selections'
                      : '暂无划读记录'
                  : en
                    ? 'No activity yet'
                    : '暂无阅读记录'}
              </span>
            </div>
          )}
          {hover && (
            <div
              className="rc-bubble text-meta"
              style={{ left: 'clamp(78px, ' + pct((hover.l + hover.r + 1) * 0.5) + ', 100% - 78px)' }}
            >
              <strong>{header}</strong>
              <span>{popup}</span>
            </div>
          )}
        </div>
        <div className="rc-axis" data-timeline>
          <div className="rc-track">
            <span
              data-grip="slide"
              data-cursor={active && low < high ? 'draggable' : 'action'}
              style={{ left: pct(low), width: pct(high - low + 1) }}
            />
          </div>
          {handles.map(([name, value, label]) => (
            <button
              type="button"
              key={name}
              role="slider"
              aria-label={label}
              data-grip={name}
              data-cursor="resize-width"
              aria-valuemin={name === 'start' ? 1 : low + 1}
              aria-valuemax={name === 'end' ? n : high + 1}
              aria-valuenow={value + 1}
              aria-valuetext={date(value)}
              style={{ left: pct(value + (name === 'start' ? 0 : 1)) }}
            >
              <i />
            </button>
          ))}
        </div>
        <div className="rc-ticks text-meta" data-short={n <= 10 || undefined} aria-hidden>
          {Array.from({ length: 7 }, (_, tick) => {
            const i = Math.round((tick * (n - 1)) / 6);
            return (
              <span key={tick} style={{ left: n <= 10 ? pct(i + 0.5) : (tick * 100) / 6 + '%' }}>
                {stamp(i)}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
