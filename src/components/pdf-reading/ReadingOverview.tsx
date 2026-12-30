import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { isImeComposing } from '../../utils';
import { DailyTrend, type Metric } from './DailyTrend';
import { dayOffset, pinDay, visibleDays, type PinnedDay } from './canvas-days';
import { duration } from './duration';
import type { Summary } from './summary.mjs';

type OverviewProps = {
  rows: Summary['rows'];
  metric: Metric;
  en: boolean;
  update: (patch: { metric: Metric }) => void;
  countHint: string;
  today: string;
  children: ReactNode;
};

const weekHeight = 28;

function useOverviewLayout() {
  const pane = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const calendar = useRef<HTMLElement>(null);
  const [weeks, setWeeks] = useState(0);
  const [compactTip, setCompactTip] = useState(false);
  useLayoutEffect(() => {
    const layout = pane.current!,
      content = details.current!,
      cal = calendar.current!;
    const viewport = content.parentElement!;
    const chart = layout.querySelector<HTMLElement>('.rc-trend')!;
    const lines = [...content.querySelectorAll<HTMLElement>('[data-time-source]')];
    const show = (line: HTMLElement, visible: boolean) => {
      if (line.inert !== !visible) line.inert = !visible;
      const visibility = visible ? 'visible' : 'hidden';
      if (line.style.visibility !== visibility) line.style.visibility = visibility;
    };
    let natural = -1,
      bottoms: number[] = [],
      currentWeeks = -1,
      compact = false;
    const measure = () => {
      const h = content.offsetHeight;
      if (natural !== h) {
        natural = h;
        bottoms = lines.map((line) => {
          const box = line.querySelector<HTMLElement>('.canvas-routing-toggle') ?? line;
          return Math.min(h, box.offsetTop + box.offsetHeight + (box === line ? 4 : 0));
        });
        layout.style.setProperty('--detail-height', h + 'px');
      }
      const room = viewport.clientHeight;
      const trend = chart.clientHeight;
      const showTrend = trend >= 58;
      const hint = showTrend && trend < 101;
      if (compact !== hint) {
        compact = hint;
        setCompactTip(hint);
      }
      show(chart, showTrend);
      layout.toggleAttribute('data-detail-only', !showTrend);
      const c = cal.clientHeight;
      // The first week enters from the bottom, with the weekday and month above it.
      const count = c < 38 ? 0 : Math.max(1, Math.floor((c - 68) / weekHeight));
      if (count !== currentWeeks) {
        currentWeeks = count;
        setWeeks(count);
      }
      lines.forEach((line, i) => show(line, room >= bottoms[i]));
      show(content, room >= bottoms[0]);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [content, viewport, cal, chart]) observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { pane, details, calendar, weeks, compactTip };
}

const shortTime = (s: number, en: boolean) =>
  duration(s, en)
    .map(([n, u]) => n + ' ' + u)
    .join(' ');

export function ReadingOverview({ rows, metric, en, update, countHint, children, today }: OverviewProps) {
  const { pane, details, calendar, weeks, compactTip } = useOverviewLayout();
  const time = metric === 'time';
  const labels = en ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] : ['一', '二', '三', '四', '五', '六', '日'];
  const [pin, setPin] = useState<PinnedDay | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState<string | null>(null);
  const clear = () => {
    setPeek(null);
    setPin(null);
  };
  useDismissableLayer({
    open: !!pin || !!peek,
    refs: [pane],
    priority: 4,
    dismissOnOutside: false,
    restoreFocus: false,
    onDismiss: clear,
  });
  const current = peek ?? pin?.day;
  const range = visibleDays(today, weeks, pin);
  const { viewFrom, viewTo, start, end, rest, prior } = range;
  function lock(day: string) {
    if (pin?.day === day) return clear();
    setPeek(null);
    setPin(pinDay(day, today, weeks, range));
  }
  const lookup = useMemo(() => new Map(rows.map((r) => [r.date, r] as const)), [rows]);
  const describe = (day: string) => {
    const r = lookup.get(day);
    const stamp = day.slice(5).replace('-', '/');
    const weekday = labels[(new Date(day + 'T12:00:00').getDay() + 6) % 7];
    const when = stamp + ' ' + (en ? '' : '周') + weekday;
    const howLong = shortTime(r?.seconds ?? 0, en);
    const reads = (r?.count ?? 0) + (en ? (r?.count === 1 ? ' read' : ' reads') : ' 次');
    return { when, howLong, reads };
  };
  const info = current ? describe(current) : null;
  const slotProps = (day: string, grid: boolean) => {
    const future = day > today,
      firstVisible = grid ? start : viewFrom,
      lastVisible = grid ? end : viewTo;
    const selected = pin?.day === day;
    const active = keyboard || pin?.day;
    const { when, howLong, reads } = describe(day);
    return {
      disabled: future,
      tabIndex: day === (active && active >= firstVisible && active <= lastVisible ? active : lastVisible) ? 0 : -1,
      'data-linked-day': day,
      'data-tooltip': !grid && compactTip ? undefined : '',
      'data-tooltip-above': !grid && compactTip ? '' : undefined,
      'data-hovered': day === current || undefined,
      'aria-pressed': selected,
      'aria-label': future ? when : when + ' · ' + howLong + ' · ' + reads,
      onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (!future && e.pointerType !== 'touch' && day !== peek) setPeek(day);
      },
      onPointerLeave: () => setPeek((prev) => (prev === day ? null : prev)),
      onFocus: (e: React.FocusEvent<HTMLButtonElement>) => {
        if (e.currentTarget.matches(':focus-visible')) {
          setKeyboard(day);
          setPeek(day);
        }
      },
      onBlur: () => {
        setKeyboard(null);
        setPeek((prev) => (prev === day ? null : prev));
      },
      onClick: () => lock(day),
      onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (isImeComposing(e)) return;
        const delta: Record<string, number> = {
          ArrowLeft: -1,
          ArrowRight: 1,
          ...(grid ? { ArrowUp: -7, ArrowDown: 7 } : {}),
        };
        const target =
          e.key === 'Home'
            ? firstVisible
            : e.key === 'End'
              ? lastVisible
              : delta[e.key] !== undefined
                ? dayOffset(day, delta[e.key])
                : null;
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        const next = target < firstVisible ? firstVisible : target > lastVisible ? lastVisible : target;
        const button = pane.current?.querySelector<HTMLButtonElement>(
          (grid ? '.rc-calendar-grid ' : '.rc-plot ') + '[data-linked-day="' + next + '"]'
        );
        button?.focus({ preventScroll: true });
        setPeek(next);
      },
    };
  };
  const from = new Date(start + 'T12:00:00'),
    to = new Date(end + 'T12:00:00');

  const y = from.getFullYear(),
    m = from.getMonth() + 1,
    endY = to.getFullYear(),
    endM = to.getMonth() + 1;
  const title = en
    ? new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).formatRange(from, to)
    : y !== endY
      ? y + ' 年 ' + m + ' 月 – ' + endY + ' 年 ' + endM + ' 月'
      : y + ' 年 ' + (m === endM ? m : m + '–' + endM) + ' 月';
  const cutoff = time ? 40 : 12;
  return (
    <div className="rc-layout" ref={pane} data-weeks={weeks}>
      <section className="rc-trend">
        <div className="rc-heading">
          <strong>{en ? 'Daily trends' : '每日趋势'}</strong>
          <div className="rc-switch" role="group" aria-label={en ? 'Chart metric' : '图表指标'}>
            <button type="button" aria-pressed={time} onClick={() => update({ metric: 'time' })}>
              {en ? 'Time' : '时长'}
            </button>
            <button
              type="button"
              aria-pressed={!time}
              data-tooltip={countHint}
              onClick={() => update({ metric: 'count' })}
            >
              {en ? 'Count' : '次数'}
            </button>
          </div>
        </div>
        <DailyTrend
          {...{ lookup, metric, en, slotProps, current, info, pinned: pin?.day, clear, today, from: viewFrom }}
        />
      </section>

      <section
        ref={calendar}
        aria-hidden={!weeks || undefined}
        className="rc-calendar"
        aria-label={en ? 'Reading calendar' : '阅读日历'}
      >
        {weeks > 0 && (
          <table>
            <thead>
              <tr>
                <th className="rc-stamp text-control" colSpan={7}>
                  {title}
                </th>
              </tr>
              <tr className="rc-week text-meta">
                {labels.map((l) => (
                  <th key={l} scope="col">
                    {l}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody
              className="rc-calendar-grid text-metadata-value"
              style={{ top: 'calc(max(51px, 100% - ' + rest * weekHeight + 'px) - ' + prior * weekHeight + 'px)' }}
            >
              {Array.from({ length: weeks }, (_, w) => (
                <tr key={dayOffset(start, w * 7)}>
                  {labels.map((label, d) => {
                    const day = dayOffset(start, w * 7 + d);
                    const row = lookup.get(day);
                    const value = row ? (time ? row.seconds / 60 : row.count) : 0;
                    const level = value ? Math.min(4, Math.ceil((4 * value) / cutoff)) : 0;
                    return (
                      <td key={label} data-tone={level} data-future={day > today || undefined}>
                        <button type="button" {...slotProps(day, true)}>
                          <time dateTime={day} aria-current={day === today ? 'date' : undefined}>
                            {Number(day.slice(-2))}
                          </time>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <div className="rc-tail-clip">
        <div className="rc-tail" ref={details}>
          {children}
        </div>
      </div>
    </div>
  );
}
